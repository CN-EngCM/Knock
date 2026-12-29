import { app, BrowserWindow, protocol, shell } from "electron";
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, restoreWindowState, trackWindowState } from "./windowState";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { readFontConfig } from "./server/util/settings";

/** 画板脚本与宿主使用不同来源，只提供随包静态文件。 */
export function registerDrawing() {
    // 单独启动构建入口时 getAppPath 指向 out/main，开发环境从项目目录读取静态资源。
    const root = join(app.isPackaged ? app.getAppPath() : process.cwd(), "assets", "drawio");
    const types: Record<string, string> = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
        ".txt": "text/plain; charset=utf-8",
        ".css": "text/css; charset=utf-8",
    };
    protocol.handle("knockdraw", async (request) => {
        const url = new URL(request.url);
        const name = url.pathname.slice(1);
        const mime = types[extname(name)];
        if (
            request.method !== "GET" ||
            url.host !== "editor" ||
            !mime ||
            !/^([a-zA-Z0-9_-]+\/)*[\w.-]+\.\w+$/.test(name)
        )
            return new Response(null, { status: 404 });
        try {
            const bytes = await readFile(join(root, name));
            const headers = new Headers({ "content-type": mime, "x-content-type-options": "nosniff" });
            headers.set(
                "content-security-policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'",
            );
            return new Response(new Uint8Array(bytes), { headers });
        } catch {
            return new Response(null, { status: 404 });
        }
    });
}

let book: BrowserWindow | undefined;
let ready = false;
let requestedId: number | undefined;
let next = 0;
// 多个关闭请求不能共享一次成功回执，尤其是退出与切换目录同时发生时。
let finishing: "saving" | "paused" | undefined;

/** @returns 当前的独立笔记窗口，供主进程校验请求来源和同步外观。 */
export function bookWindow() {
    return book;
}

/** @param win 最小化时先还原，避免从主窗口打开指定笔记后仍然不可见。 */
function show(win: BrowserWindow) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
}

/**
 * @param id 不带标识时只唤回窗口，保留正在编辑的内容。
 * @param backgroundColor 与主窗口一致的首帧底色。
 * @param onFailed 首次加载失败时回到主窗口提示用户重试。
 */
export function openBookWindow(id: number | undefined, backgroundColor: string, onFailed: () => void) {
    if (finishing === "paused") return;
    if (book) {
        if (ready) {
            // 系统还原焦点时可能先激活上次编辑的分栏，随后再定位本次指定的笔记。
            show(book);
            if (id !== undefined) book.webContents.send("mp:book-open", id);
        } else if (id !== undefined) requestedId = id;
        return;
    }
    requestedId = id;
    const state = restoreWindowState("notebook_window_state");
    const win = new BrowserWindow({
        x: state.x,
        y: state.y,
        width: state.width,
        height: state.height,
        minWidth: MIN_WINDOW_WIDTH,
        minHeight: MIN_WINDOW_HEIGHT,
        show: false,
        frame: false,
        autoHideMenuBar: true,
        backgroundColor,
        webPreferences: {
            preload: join(import.meta.dirname, "../preload/index.cjs"),
            additionalArguments: ["--knock-notebook"],
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    // Windows 分数缩放下，构造窗口和 setSize 的取整方式不同。显示前按实际读数校正，
    // 避免每轮打开、保存都把边框和舍入误差累加到下一次尺寸。
    if (process.platform === "win32") {
        let { width, height } = state;
        let actual = win.getNormalBounds();
        for (let i = 0; i < 3; i++) {
            if (actual.width === state.width && actual.height === state.height) break;
            win.setSize(width, height);
            actual = win.getNormalBounds();
            width += state.width - actual.width;
            height += state.height - actual.height;
        }
    }
    book = win;
    const page = win.webContents;
    function loadFailed() {
        if (ready || win.isDestroyed()) return;
        win.destroy();
        onFailed();
    }
    const startup = setTimeout(loadFailed, 20000);
    page.ipc.on("mp:book-load-failed", (event) => {
        if (event.senderFrame === page.mainFrame) loadFailed();
    });
    const updateMaximized = () => page.send("mp:book-maximized", win.isMaximized());
    win.on("maximize", updateMaximized);
    win.on("unmaximize", updateMaximized);
    page.ipc.on("mp:book-ready", (event) => {
        if (event.senderFrame !== page.mainFrame) return;
        page.send("mp:book-fonts", readFontConfig());
        if (!ready) {
            clearTimeout(startup);
            ready = true;
            if (state.maximized) win.maximize();
            show(win);
        }
        updateMaximized();
        if (requestedId !== undefined) page.send("mp:book-open", requestedId);
        requestedId = undefined;
    });
    page.ipc.on("mp:book-control", (event, action: unknown) => {
        if (event.senderFrame !== page.mainFrame) return;
        if (action === "minimize") win.minimize();
        if (action === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
        if (action === "close") win.close();
    });
    const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL;
    /** @param url 编辑器只在系统浏览器中打开外链。开发页面自身的地址不外发。 */
    function externalLink(url: string) {
        if (!/^https?:/i.test(url) || (dev && new URL(url).origin === new URL(dev).origin)) return;
        void shell.openExternal(url);
    }
    page.setWindowOpenHandler(({ url }) => {
        externalLink(url);
        return { action: "deny" };
    });
    page.on("will-navigate", (event, url) => {
        event.preventDefault();
        externalLink(url);
    });
    page.on("will-frame-navigate", (event) => {
        if (!event.isMainFrame && !event.url.startsWith("knockdraw://editor/index.html") && event.url !== "about:blank")
            event.preventDefault();
    });
    page.on("render-process-gone", () => win.destroy());
    win.on("close", (event) => {
        if (!ready) return;
        event.preventDefault();
        void flushBookWindow().then((ok) => {
            if (ok && book === win) closeSavedBookWindow();
        });
    });
    trackWindowState(win, "notebook_window_state");
    win.once("closed", () => {
        clearTimeout(startup);
        ready = false;
        requestedId = undefined;
        book = undefined;
    });
    const loaded = dev
        ? win.loadURL(new URL("/notebook.html", dev).href)
        : win.loadFile(join(import.meta.dirname, "../renderer/notebook.html"));
    void loaded.catch((error) => {
        if (win.isDestroyed()) return;
        console.error("[notebook] load failed", error);
        loadFailed();
    });
}

/** 仅在编辑器全部确认落库后调用，避免系统退出再次触发异步保存。 */
export function closeSavedBookWindow() {
    ready = false;
    book?.close();
    finishing = undefined;
}

/** 放弃退出或切换目录时继续使用原编辑器，保留分栏和撤销记录。 */
export function resumeBookWindow() {
    finishing = undefined;
    if (!book) return;
    if (!book.isEnabled()) book.setEnabled(true);
    book.webContents.send("mp:book-resume");
}

/** @returns 是否在保存或等待目录切换完成，防止退出打断复制。 */
export function finishingBookWindow() {
    return finishing !== undefined;
}

/** @returns 编辑器全部保存并暂停输入后返回 true。失败时回到笔记窗口，保留未写入的内容。 */
export async function flushBookWindow(): Promise<boolean> {
    if (finishing) return false;
    const win = book;
    if (!win || !ready) {
        // 还没有可编辑的页面，切换目录期间也不能再打开它。
        finishing = "paused";
        win?.destroy();
        return true;
    }
    finishing = "saving";
    const page = win.webContents;
    const ipc = page.ipc;
    const token = ++next;
    return new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => {
            clearTimeout(timer);
            ipc.removeListener("mp:book-flushed", reply);
            win.removeListener("closed", closed);
            if (ok) finishing = "paused";
            else {
                resumeBookWindow();
                if (!win.isDestroyed()) show(win);
            }
            resolve(ok);
        };
        const closed = () => done(false);
        const reply = (ev: Electron.IpcMainEvent, id: unknown, ok: unknown) => {
            if (ev.senderFrame === page.mainFrame && id === token) done(ok === true);
        };
        const timer = setTimeout(() => done(false), 20000);
        win.once("closed", closed);
        ipc.on("mp:book-flushed", reply);
        page.send("mp:book-flush", token);
    });
}
