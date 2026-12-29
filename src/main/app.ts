import { app, BrowserWindow, ipcMain, protocol, session, shell } from "electron";
import { join } from "node:path";
// 本文件由 index.ts 在数据目录引导完成后才动态 import：下面这些模块经 server/util/settings → db
// 在 import 求值期同步打开 SQLite，所以静态 import 在这里是安全的，而在 index.ts 里不行
// （数据目录由默认根下的指针文件决定，开库前可能还要弹首次引导 / 恢复对话框，见 dataBoot.ts）。
import { confirmApiDiscard, currentApiPrompt, nativeDialogOpen, setApiPrompt } from "./server/util/nativeDialog";
import { clearHttpRuns } from "./server/httpRequest";
import { finishCollectionSaves, hasCollectionSaves } from "./server/apiCollection";
import { apiDiscardPromptSchema } from "./server/schemas";
import { getSetting, setSetting } from "./server/util/settings";
import { apiHandlers } from "./server/api";
import {
    bookWindow,
    closeSavedBookWindow,
    finishingBookWindow,
    flushBookWindow,
    openBookWindow,
    registerDrawing,
    resumeBookWindow,
} from "./notebookWindow";
import { maintainNotebook } from "./server/notebook";
import { shouldStartHidden } from "./server/autostart";
import { killAllSessions, setPtySink } from "./server/pty";
import { setAiSink } from "./server/ai";
import { setWifiSink, shutdownWifi } from "./server/wifi";
import { serveNoteImage } from "./server/notes";
import { configureClipWatch, freshClipboardText } from "./clipWatch";
import { initHotkey, isBlockedByForeground, shutdownHotkey, unlockForeground } from "./hotkey";
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, restoreWindowState, trackWindowState } from "./windowState";
import { initPin, isPinned, isTopmost, setPinned, setTopmost } from "./server/pin";
import { createTray, trayMenuOpen } from "./tray";
import { capturing, disposeShots, initShots } from "./shot/session";
import { setMenuLang } from "./shot/popup";
import { guardWebviews, initWebView } from "./webView";

// ── 应用主体：窗口 / 托盘 / 热键 / IPC 注册 / mpimg:// 协议 ──
// 单实例托盘常驻应用：业务逻辑（server/api.ts 处理器表 + SQLite）跑在本进程内，
// 渲染进程经 preload 白名单 invoke 调用。入口、单实例锁与 scheme 注册见 index.ts。

// 开发服务器端口由构建工具传入，端口被占用时也能加载实际地址。
const DEV_URL = process.env.ELECTRON_RENDERER_URL;
const startHidden = shouldStartHidden();

let win: BrowserWindow | null = null;
let loadOnShow = startHidden;
let pageReady = false;
let pendingShow:
    | {
          /** 首次呼出时读取一次，加载期间重复唤起不覆盖已取得的素材。 */
          clip: string | null;
          /** 托盘请求进入设置。 */
          settings: boolean;
      }
    | undefined;
let quitting = false; // 托盘「退出」时置位：此时关闭窗口才真正退出
// 呼出序号：每次 showWindow 自增，过期的 120ms 收尾定时器据此让位（见 showWindow）
let summonSeq = 0;

// ── 界面主题（GaN.UI 深浅双主题）──
// 窗口预绘底色随主题走；渲染端令牌见 src/renderer/src/index.css（同源值）
type Theme = "dark" | "light";
let currentTheme: Theme = "dark";
const THEME_BG: Record<Theme, string> = { dark: "#1b1d22", light: "#eff4f5" };

/** 数据目录引导完成后由 index.ts 调用：注册 IPC、协议、权限，建窗口、托盘与热键 */
export function startApp(): void {
    registerDrawing();
    maintainNotebook(true);
    setInterval(() => maintainNotebook(), 60_000).unref();
    // 开发时用的是 Electron 自带的应用包，Dock 图标需要单独指定。
    if (!app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), "assets", "icon.png"));

    // 主题在开窗前读定（settings 表 theme 键，脏值回落深色）：决定窗口预绘底色
    currentTheme = getSetting("theme", "dark") === "light" ? "light" : "dark";
    // 钉住落库、置顶仅内存；启动即读一次，窗口一开就按上次的钉住状态决定失焦是否自动隐藏
    initPin();

    // 首帧前渲染端同步取主题（index.html 内联脚本套 .dark 类防闪色）：
    // sendSync 会阻塞渲染进程，只服务这一个「开窗定色」场景，勿作他用
    ipcMain.on("mp:get-theme-sync", (e) => {
        e.returnValue = currentTheme;
    });

    // 渲染端主题切换的即时同步：只更新窗口底色，
    // 持久化由渲染端走 setTheme RPC（settings 表是唯一权威来源）
    ipcMain.on("mp:set-theme", (_e, v: unknown) => {
        const next = v === "light" ? "light" : "dark";
        if (next === currentTheme) return;
        currentTheme = next;
        bookWindow()?.setBackgroundColor(THEME_BG[next]);
        bookWindow()?.webContents.send("mp:book-theme", next);
        if (!win || win.isDestroyed()) return;
        win.setBackgroundColor(THEME_BG[currentTheme]);
    });

    // 便签图片由默认会话按 id 读取，网页面板使用独立会话。复制图片需要跨源 fetch。
    protocol.handle("mpimg", async (request) => {
        const cors = { "access-control-allow-origin": "*" };
        const { host, pathname } = new URL(request.url);
        const id = pathname.slice(1);
        if (host !== "note" || !/^\d+$/.test(id)) {
            return new Response(null, { status: 404, headers: cors });
        }
        const hit = await serveNoteImage(Number(id));
        if (!hit) return new Response(null, { status: 404, headers: cors });
        return new Response(new Uint8Array(hit.buf), { headers: { ...cors, "content-type": hit.mime } });
    });

    // ── RPC 注册：server/api.ts 的处理器表逐个挂到 ipcMain ──
    // channel 名即方法名（getData / createItem / …），类型契约见 server/api.ts。
    // 参数透传给处理器，由处理器入口的 zod 校验兜底（preload 是通用转发）。
    for (const [channel, handler] of Object.entries(apiHandlers)) {
        // Object.entries 把参数类型抹成 unknown；处理器入口有 zod 校验兜底，此处断回参数元组
        ipcMain.handle(channel, async (event, ...args) => {
            const frame = event.senderFrame;
            const fromMain = frame === win?.webContents.mainFrame;
            const fromNotebook = frame === bookWindow()?.webContents.mainFrame && channel.startsWith("notebook");
            if (!frame || (!fromMain && !fromNotebook)) return { ok: false, error: { kind: "unauthorized" } };
            const result = await handler(...(args as never[]));
            // 主窗口也可以取消固定。只广播目录变更，自动保存正文不触发全量重读。
            const catalogChanged =
                (channel === "notebookChange" && args[0]?.action !== "archive") ||
                channel === "createWorkspace" ||
                channel === "renameWorkspace" ||
                channel === "deleteWorkspace";
            if (catalogChanged && typeof result === "object" && result?.ok) {
                win?.webContents.send("mp:book-changed");
                bookWindow()?.webContents.send("mp:book-changed");
            }
            return result;
        });
    }

    // 启动成功后渲染进程请求隐藏窗口：窗口生命周期是主进程职责，走 mp:* 事件
    // 命名空间而非 MpApi 业务契约（fire-and-forget，无需返回值）。
    // 这是「打开条目成功」的自动退场；钉住时尊重钉子不藏（钉=工作模式）
    ipcMain.on("mp:hide-window", () => {
        if (!isPinned()) hideMainWindow();
    });
    ipcMain.on("mp:api-prompt", (event, prompt: unknown) => {
        if (event.sender !== win?.webContents) return;
        if (prompt === null) return setApiPrompt(null);
        const parsed = apiDiscardPromptSchema.safeParse(prompt);
        if (!parsed.success) return;
        setApiPrompt({
            ...parsed.data,
            onEdit: (action) => {
                showWindow();
                win?.webContents.send("mp:edit-api", action);
            },
        });
    });

    // 钉住 / 置顶按钮的即时同步（fire-and-forget）：状态归 server/pin.ts，
    // 这里只把「实际生效的置顶」映射到窗口；窗口为空（启动早期/已销毁）时跳过
    ipcMain.on("mp:set-pinned", (_e, v: unknown) => {
        setPinned(v === true);
        if (win && !win.isDestroyed()) win.setAlwaysOnTop(isTopmost());
    });
    ipcMain.on("mp:set-topmost", (_e, v: unknown) => {
        setTopmost(v === true);
        if (win && !win.isDestroyed()) win.setAlwaysOnTop(isTopmost());
    });

    // 二次启动唤起已有实例的窗口：引导期间还没有窗口可唤起，引导完成后才挂监听
    app.on("second-instance", () => showWindow());

    // macOS 点 Dock 图标只激活应用不建窗口，窗口藏托盘时必须显式补一次呼出
    app.on("activate", () => {
        if (!capturing()) showWindow();
    });

    // 只放行两个权限，其余保持拒绝，不开口子（request + check 两个口都要放，缺一个仍会被拒）：
    //   local-fonts：设置页枚举本机字体（queryLocalFonts）；
    //   clipboard-sanitized-write：navigator.clipboard 写文本和写图片都要它，
    //   JSON、二维码、翻译、查看器等工具的复制按钮靠它工作。读剪贴板不放行，仍走主进程。
    // Electron 42 的权限类型联合尚未收录 "local-fonts"，故按字符串比较
    const allowed = (permission: string): boolean =>
        permission === "local-fonts" || permission === "clipboard-sanitized-write";
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(allowed(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed(permission));
    // 应用内网页：网页要新开窗口时通知渲染端在当前工作区开新面板（会话与安全设置见 webView.ts）
    initWebView(
        (url) => win?.webContents.send("mp:web-open", url),
        (name) => win?.webContents.send("mp:shortcut", name),
    );
    createWindow();
    // 剪贴板打点：呼出时据此判断最近一次复制是否落在时限内（见 clipWatch.ts）
    configureClipWatch();
    // 隐藏时面板和终端仍在，继续接收输出。
    setPtySink((ev) => win?.webContents.send("mp:pty-event", ev));
    // AI 对话增量流：与 pty 同款出口注入，工具关闭/组件卸载期间事件自然被忽略
    setAiSink((ev) => win?.webContents.send("mp:ai-event", ev));
    setWifiSink((ev) => win?.webContents.send("mp:wifi-state", ev));
    // 隐藏自启时主页面还未读取 localStorage，托盘和截图先用最近一次同步的语言。
    const savedLang = getSetting("menuLang", app.getLocale().startsWith("zh") ? "zh" : "en");
    setMenuLang(savedLang === "zh" ? "zh" : "en");
    const refreshMenu = createTray(
        () => showWindow(true),
        toggleWindow,
        () => showWindow(),
        checkBlur,
    );
    initHotkey(toggleByHotkey, !startHidden);
    initShots(win!, checkBlur);
    ipcMain.on("mp:menu-lang", (event, lang: unknown) => {
        if (event.sender !== win?.webContents || (lang !== "zh" && lang !== "en")) return;
        setMenuLang(lang);
        if (getSetting("menuLang", "") !== lang) setSetting("menuLang", lang);
        refreshMenu();
    });

    let waitingForSaves = false;
    let bookReady = false;
    app.on("before-quit", (event) => {
        if (!bookReady && finishingBookWindow()) {
            event.preventDefault();
            return;
        }
        // 接口树的改名、拖动和复制会直接保存，不一定有草稿。等写入成功后再检查是否需要询问。
        if (waitingForSaves || hasCollectionSaves()) {
            event.preventDefault();
            if (waitingForSaves) return;
            if (bookReady) resumeBookWindow();
            waitingForSaves = true;
            void finishCollectionSaves().then((ok) => {
                waitingForSaves = false;
                if (ok) app.quit();
                else showWindow();
            });
            return;
        }
        // 原生确认期间独立窗口仍可能收到输入，因此在确认之后再收齐最后一轮笔记。
        const prompt = currentApiPrompt();
        if (!bookReady && !confirmApiDiscard("quit")) {
            event.preventDefault();
            return;
        }
        if (!bookReady && bookWindow()) {
            event.preventDefault();
            waitingForSaves = true;
            void flushBookWindow().then((ok) => {
                waitingForSaves = false;
                if (!ok) return;
                // 等待笔记时主窗口也可能新建接口草稿，上一轮确认不覆盖它。
                if (currentApiPrompt() && currentApiPrompt() !== prompt) {
                    resumeBookWindow();
                    app.quit();
                    return;
                }
                bookReady = true;
                app.quit();
                bookReady = false;
            });
            return;
        }
        quitting = true;
        closeSavedBookWindow();
        configureClipWatch(0);
        disposeShots();
        clearHttpRuns();
        shutdownWifi();
        killAllSessions(); // 终端会话随应用退出回收，避免孤儿 shell 进程
        shutdownHotkey(); // 反注册组合键，避免残留系统级注册
    });
}

/** 截图和托盘菜单可能暂时抢走焦点。操作结束后和普通失焦共用同一判断。 */
function checkBlur(): void {
    setTimeout(() => {
        if (quitting || !win || win.isDestroyed() || !win.isVisible() || win.isFocused()) return;
        if (isPinned() || nativeDialogOpen() || capturing() || trayMenuOpen()) return;
        hideMainWindow();
    }, 200);
}

function createWindow(): BrowserWindow {
    const st = restoreWindowState();
    const w = new BrowserWindow({
        width: st.width,
        height: st.height,
        x: st.x,
        y: st.y,
        minWidth: MIN_WINDOW_WIDTH,
        minHeight: MIN_WINDOW_HEIGHT,
        show: !startHidden, // 隐藏启动：首帧就不可见，等热键呼出
        autoHideMenuBar: true,
        frame: false, // 无边框：顶栏空白处可拖动，交互区域由渲染端排除。
        // 预绘帧用应用底色：窗口创建到首帧渲染之间的空窗不闪白，与主题一体
        backgroundColor: THEME_BG[currentTheme],
        webPreferences: {
            preload: join(import.meta.dirname, "../preload/index.cjs"),
            contextIsolation: true, // 隔离：页面拿不到 require/ipcRenderer
            nodeIntegration: false,
            sandbox: true,
            webviewTag: true, // 网页面板用 <webview>；每个 webview 创建前由 guardWebviews 钉死配置
        },
    });
    guardWebviews(w.webContents);
    w.webContents.ipc.on("mp:open-book", (event, id: unknown) => {
        if (event.senderFrame !== w.webContents.mainFrame || quitting) return;
        if (id !== undefined && (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)) return;
        openBookWindow(id, THEME_BG[currentTheme], () => {
            if (w.isDestroyed() || quitting) return;
            showWindow();
            w.webContents.send("mp:book-load-failed");
        });
    });
    w.webContents.on("will-frame-navigate", (ev) => {
        if (!ev.isMainFrame && ev.url !== "about:blank") ev.preventDefault();
    });
    // 主页面重载或崩溃后没有面板可以接管旧会话。隐藏、切换工作区和子帧导航不触发清理。
    function releasePage() {
        pageReady = false;
        killAllSessions();
        clearHttpRuns();
        setApiPrompt(null);
    }
    w.webContents.on("did-navigate", releasePage);
    w.webContents.on("render-process-gone", () => {
        releasePage();
        pendingShow = undefined;
        loadOnShow = true;
    });
    w.webContents.ipc.on("mp:main-ready", (event) => {
        if (event.senderFrame !== w.webContents.mainFrame) return;
        pageReady = true;
        sendShowRequest(w);
    });
    const restoreMaximized = () => {
        if (st.maximized) w.maximize();
        trackWindowState(w);
    };
    // maximize() 会把隐藏窗口显示出来；等用户呼出后再恢复和保存状态。
    if (startHidden) w.once("show", restoreMaximized);
    else restoreMaximized();

    // 关闭按钮 = 隐藏（程序继续常驻托盘）；真正的退出只走托盘菜单
    w.on("close", (e) => {
        if (!quitting) {
            e.preventDefault();
            hideMainWindow();
        }
    });

    // 等任务栏点击或系统菜单归还焦点后判断。
    w.on("blur", checkBlur);
    // 通知渲染端窗口藏起来了（文件树浮层据此自动收起）。不能用页面的 visibilitychange 代替：
    // 钉住时窗口可见但被别的窗口完全盖住，Chromium 也会报 hidden，那不是用户要的收起
    w.on("hide", () => {
        if (!w.webContents.isDestroyed()) w.webContents.send("mp:window-hidden");
    });
    // 与 hide 配对：临时工作区小工具的自动关闭靠这一对事件判断「窗口当前藏没藏」
    w.on("show", () => {
        if (!w.webContents.isDestroyed()) w.webContents.send("mp:window-shown");
    });
    w.on("closed", () => {
        win = null;
    });

    // 书签类条目由前端 window.open 打开：一律交给系统默认浏览器
    w.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/i.test(url)) void shell.openExternal(url);
        return { action: "deny" };
    });
    // 渲染进程卡死探测器:input 持续无响应触发 unresponsive,恢复时 responsive。
    // 输出进主进程控制台(pnpm dev 可见),用于定位「设置界面有时点不动」的偶发卡死
    w.webContents.on("unresponsive", () => {
        console.warn("[diag] renderer unresponsive", new Date().toISOString());
    });
    w.webContents.on("responsive", () => {
        console.warn("[diag] renderer responsive", new Date().toISOString());
    });
    // 页面内导航只允许开发服务器自身（生产态 file:// 无外链）
    w.webContents.on("will-navigate", (e, url) => {
        if (!DEV_URL || new URL(url).origin !== new URL(DEV_URL).origin) {
            e.preventDefault();
            if (/^https?:/i.test(url)) void shell.openExternal(url);
        }
    });

    win = w;
    if (!loadOnShow) loadMainPage(w);
    return w;
}

/** @param w 托盘和截图热键可以在主页面加载前使用同一个隐藏窗口。 */
function loadMainPage(w: BrowserWindow): void {
    loadOnShow = false;
    const loaded =
        !app.isPackaged && DEV_URL
            ? w.loadURL(DEV_URL)
            : w.loadFile(join(import.meta.dirname, "../renderer/index.html"));
    void loaded.catch((error) => {
        if (w.isDestroyed() || error.code === "ERR_ABORTED") return;
        loadOnShow = true;
        pendingShow = undefined;
        console.error("[main] load failed", error);
    });
}

/** @param w 搜索框和设置的监听器均已挂载的主窗口。 */
function sendShowRequest(w: BrowserWindow): void {
    const request = pendingShow;
    pendingShow = undefined;
    if (!request) return;
    w.webContents.send("mp:focus-search", request.clip);
    if (request.settings) w.webContents.send("mp:open-settings");
}

/** @param settings 同时打开托盘请求的设置页。 */
function showWindow(settings = false): void {
    const w = win ?? createWindow();
    if (loadOnShow) loadMainPage(w);
    pendingShow ??= { clip: freshClipboardText(), settings: false };
    if (settings) pendingShow.settings = true;
    if (w.isMinimized()) w.restore();
    // Windows 前台锁：后台进程的 SetForegroundWindow（focus()）会被系统静默拒绝。
    // 破局三步（Windows 启动器类应用的标准配方）：
    //   1) 先瞬置顶：即使激活失败，窗口也压在最前面看得见；
    //   2) show + focus 立刻尝试激活；
    //   3) 临时置顶必须【延迟】收掉——与置顶调用同批次同步连发会被窗口管理器
    //      合并忽略，窗口卡在置顶（表现为点别的软件也盖不住它）。
    //      收尾按 isTopmost() 落定：普通呼出回到不置顶，钉住 + 置顶则保留。
    w.setAlwaysOnTop(true);
    // show 无条件执行：show 参与激活链，跳过它只剩裸 focus() 时后台进程
    // 硬抢前台必被 Windows 前台锁拒（任务栏按钮闪橙、焦点拿不到）
    w.show();
    // 先武装再取焦点（PowerToys Run 等启动器的标准配方）：被拒的 focus() 会让
    // Electron 自认已聚焦（与 OS 脱同步），之后 focus() 沦为 no-op——与其事后
    // blur() 复位（健康路径也会闪一下），不如让第一次激活就合法、被拒不发生
    unlockForeground();
    w.focus();
    // 每次呼出取一个序号：120ms 内又呼出一次时旧定时器直接弃权，
    // 否则它会按旧状态抢先改写置顶（钉住 + 置顶时表现为置顶闪一下就消失）
    const seq = ++summonSeq;
    setTimeout(() => {
        if (w.isDestroyed() || seq !== summonSeq) return;
        // 收掉本次呼出的临时置顶；钉住 + 置顶时改为保留用户要的长置顶
        w.setAlwaysOnTop(isTopmost());
        // 罕见的持续被拒（全屏游戏/高权限进程占前台）再武装重试一次；
        // 仍拿不到焦点时窗口浮着等用户点一下或按热键收掉
        if (w.isVisible() && !w.isFocused() && !capturing()) {
            unlockForeground();
            w.focus();
        }
    }, 120);
    // 呼出即聚焦搜索框（spotlight 式：双击完 Ctrl 直接打字即搜）。
    // payload = 时限内的剪贴板素材（null = 超时/关闭/非文本），渲染端以 chip 呈现
    if (pageReady) sendShowRequest(w);
}

// ── 钉住 / 置顶 ──
// 状态归 server/pin.ts（钉住落库跨重启，置顶仅内存）；主进程只把状态映射成窗口
// 行为：失焦不藏、热键呼出收尾时保留置顶。渲染端按钮经 mp:set-pinned /
// mp:set-topmost 同步，不做反向推送（界面启动时读一次 getPinState 即可）。

/** 隐藏主窗口的统一入口：只负责隐藏。钉住只由用户点按钮取消，隐藏不连带清掉 */
function hideMainWindow(): void {
    win?.hide();
}

// 显隐切换（只有托盘点击用）：未钉住时可见即藏（不判 isFocused——激活被拒的僵死窗口也能被收掉）；
// 钉住时窗口是工作台，已在最前就不动，藏起/最小化/失焦才呼出。
// 呼出热键不走这里：窗口在前时热键不收起，只聚焦搜索框，见 toggleByHotkey
function toggle(summon: () => void): void {
    if (isPinned()) {
        if (nativeDialogOpen()) return;
        if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()) return;
        summon();
        return;
    }
    if (win && win.isVisible() && !win.isMinimized()) hideMainWindow();
    else summon();
}

/** 托盘点击：用户主动操作，不受屏蔽名单约束 */
function toggleWindow(): void {
    toggle(showWindow);
}

/** 窗口此刻是否「在前」：可见、没最小化、有焦点 */
function windowInFront(): boolean {
    return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
}

/** 窗口已经在前面时再按热键：不收起，只把焦点交给搜索框（收起靠 Esc）。
 *  焦点可能正在 <webview> 里（网页是独立进程），先把键盘焦点收回主页面，渲染端的聚焦才算数 */
function refocusSearch(): void {
    if (!win || win.isDestroyed()) return;
    win.webContents.focus();
    win.webContents.send("mp:refocus-search");
}

/** 呼出热键（双击修饰键与组合键预设共用）：窗口在前就聚焦搜索框，否则呼出。
 *  屏蔽名单（比如全屏游戏）只拦「呼出」，被拦时一声不吭——任何提示都会再盖到游戏上；
 *  窗口已在前面时前台就是自己，不用查。原生对话框在场时不动，免得窗口盖到对话框上 */
function toggleByHotkey(): void {
    if (nativeDialogOpen() || capturing()) return;
    if (!loadOnShow && windowInFront()) {
        refocusSearch();
        return;
    }
    if (!isBlockedByForeground()) showWindow();
}
