import { globalShortcut, systemPreferences, dialog } from "electron";
import { uIOhook, UiohookKey } from "uiohook-napi";
import { getSetting, setSetting } from "./server/util/settings";
import { foregroundExeName } from "./server/foreground";
import type { HotkeyId } from "./server/schemas";

// ── 全局呼出热键 ──
// 两类机制：
//   double-*  —— 双击修饰键（Ctrl/Command/Alt/Shift，300ms 内两次）。Electron 的
//                globalShortcut 只能注册静态组合键，做不到双击检测，
//                因此走 uiohook-napi 的低级键盘钩子。
//   组合键    —— globalShortcut 直接注册。
// 预设 id 的唯一事实来源在 server/schemas.ts（前端下拉与后端校验共用）。

export type HotkeyResult = { ok: true } | { ok: false; error: "unknown" | "conflict" | "unauthorized" };

/** 双击判定的窗口期；两次按下间隔超过它就不算 */
const DOUBLE_INTERVAL = 300;

// uiohook-napi 对左右修饰键用不同键码，两种都要认
// （键名来自 libuiohook：左 Ctrl=Ctrl、右 Ctrl=CtrlRight，Alt 同理叫 Alt/AltRight；
//   Command 在 libuiohook 里叫 Meta——mac 才有此键，其余平台选了也按不出双击）
const DOUBLE_KEYS: Record<string, number[]> = {
    "double-ctrl": [UiohookKey.Ctrl, UiohookKey.CtrlRight],
    "double-cmd": [UiohookKey.Meta, UiohookKey.MetaRight],
    "double-alt": [UiohookKey.Alt, UiohookKey.AltRight],
    "double-shift": [UiohookKey.Shift, UiohookKey.ShiftRight],
};

// 平台默认预设：macOS 惯例双击 Command（双击 Ctrl 与编辑器撤销/重做连按冲突频繁），
// 其余平台维持双击 Ctrl；只在用户没保存过偏好时生效
const DEFAULT_HOTKEY: HotkeyId = process.platform === "darwin" ? "double-cmd" : "double-ctrl";

const COMBO_ACCELERATORS: Partial<Record<HotkeyId, string>> = {
    "alt-space": "Alt+Space",
    "ctrl-alt-space": "Control+Alt+Space",
};

/** 当前生效热键（启动时由 initHotkey 读出并应用） */
let active: HotkeyId | null = null;

/** 热键动作（窗口在前就聚焦搜索框，否则呼出），由 app.ts 注入，本模块不持有窗口引用 */
let onToggle: (() => void) | null = null;

// 双击检测状态：
//   lastPress   上次目标键按下的时间戳
//   sawOtherKey 两次按下之间是否夹了别的键——夹了就不是「双击」而是连招
//               （例如编辑器里 Ctrl+Z Ctrl+Z 不应误触发呼出）
//   downKeys    当前按住的目标键。按住不放时 OS 会连发自动重复的 keydown
//               （约 30ms 一次），不过滤的话双击判定会被喂成连续触发——
//               必须只认「抬起后再按下」的边沿。
let lastPress = 0;
let sawOtherKey = false;
const downKeys = new Set<number>();

function handleKeyup(e: { keycode: number }): void {
    downKeys.delete(e.keycode);
}

function handleKeydown(e: { keycode: number }): void {
    if (!onToggle || !active) return;
    const targets = DOUBLE_KEYS[active];
    if (!targets) return;
    if (targets.includes(e.keycode)) {
        if (downKeys.has(e.keycode)) return; // 自动重复，不是新的一次按下
        downKeys.add(e.keycode);
        const now = Date.now();
        if (!sawOtherKey && now - lastPress < DOUBLE_INTERVAL) {
            lastPress = 0; // 触发后重置，防三连击误触发两次
            onToggle();
        } else {
            lastPress = now;
            sawOtherKey = false;
        }
    } else {
        sawOtherKey = true;
    }
}

/** 注销当前热键（双击类撤钩子监听，组合类反注册快捷键） */
function deactivate(): void {
    if (!active) return;
    const acc = COMBO_ACCELERATORS[active];
    if (acc) globalShortcut.unregister(acc);
    else {
        uIOhook.removeListener("keydown", handleKeydown);
        uIOhook.removeListener("keyup", handleKeyup);
    }
    downKeys.clear();
    active = null;
}

/** macOS 辅助功能引导：未授权时双击热键的键盘钩子（CGEventTap）无法工作 */
async function promptAccessibility(): Promise<void> {
    const r = await dialog.showMessageBox({
        type: "info",
        message: "敲敲需要「辅助功能」权限",
        detail: "双击呼出依赖全局键盘监听，需要在系统设置的隐私与安全性中授权敲敲。" + "授权后请重启敲敲生效。",
        buttons: ["去授权", "暂不"],
        defaultId: 0,
        cancelId: 1,
    });
    // 传 true 让系统弹出授权确认框（把本应用加入辅助功能列表）
    if (r.response === 0) systemPreferences.isTrustedAccessibilityClient(true);
}

/**
 * 应用一个热键预设。失败（组合键被其他程序占用）时不改变现有热键。
 * 启动时与设置页改键（PUT /api/hotkey）都走这里。
 */
export function applyHotkey(id: HotkeyId, promptForPermission = true): HotkeyResult {
    const isDouble = id in DOUBLE_KEYS;
    const acc = COMBO_ACCELERATORS[id];
    if (!isDouble && !acc) return { ok: false, error: "unknown" };

    // macOS 硬前提：键盘钩子要「辅助功能」授权，未授权时启动会失败/静默失效——
    // 先检测再启动，弹原生引导并报 unauthorized（不覆盖已保存的偏好）
    if (isDouble && process.platform === "darwin" && !systemPreferences.isTrustedAccessibilityClient(false)) {
        if (promptForPermission) void promptAccessibility();
        return { ok: false, error: "unauthorized" };
    }

    if (id === active) return { ok: true };

    if (acc) {
        // 先注册新组合键，成功后才注销旧热键，避免冲突时连旧入口也失效。
        const ok = globalShortcut.register(acc, () => onToggle?.());
        if (!ok) return { ok: false, error: "conflict" };
    }
    deactivate();
    if (!acc) {
        lastPress = 0;
        sawOtherKey = false;
        downKeys.clear();
        uIOhook.on("keydown", handleKeydown);
        uIOhook.on("keyup", handleKeyup);
        uIOhook.start(); // 幂等：已启动时重复调用无副作用
    }
    active = id;
    return { ok: true };
}

/** 进程启动时调用一次：注入呼出动作并应用已保存的热键 */
export function initHotkey(toggle: () => void, promptForPermission: boolean): void {
    onToggle = toggle;
    const saved = getSetting("hotkey", DEFAULT_HOTKEY) as HotkeyId;
    const r = applyHotkey(saved, promptForPermission);
    // 仅「被占用」才回退默认（保证呼出永远可用）；unauthorized（mac 未授权辅助功能）
    // 时回退也会失败，且不能覆盖用户保存的偏好——等授权重启后自然生效
    if (!r.ok && r.error === "conflict") {
        applyHotkey(DEFAULT_HOTKEY, promptForPermission);
        setSetting("hotkey", DEFAULT_HOTKEY);
    }
}

/** 当前生效的预设 id（GET /api/hotkey 用） */
export function currentHotkey(): HotkeyId {
    return (active ?? getSetting("hotkey", DEFAULT_HOTKEY)) as HotkeyId;
}

/** 退出前反注册，否则组合键注册会残留在系统里直到进程死亡 */
export function shutdownHotkey(): void {
    deactivate();
}

// ── 前台程序屏蔽名单 ──
// 名单里的程序在最前面（典型：全屏游戏）时，呼出热键不响应，免得手滑双击 Ctrl 把窗口盖到游戏上。
// 存 settings 表的 hotkeyBlockApps（JSON 字符串数组），每次呼出现读，改了立刻生效。
// 只管「呼出」：守卫的接入点在 app.ts 的 toggleByHotkey。
const BLOCK_KEY = "hotkeyBlockApps";

/** 整理成统一形状：去引号与空白、只留路径最后一段（粘贴整条路径也行）、小写、补 .exe、去重。
 *  存和读都过一遍，匹配时就只需 includes */
export function normalizeBlockApps(raw: string[]): string[] {
    const names = raw
        .map((s) => (s.replace(/"/g, "").trim().split(/[\\/]/).at(-1) ?? "").toLowerCase())
        .filter((s) => s !== "")
        .map((s) => (s.endsWith(".exe") ? s : `${s}.exe`));
    return [...new Set(names)];
}

export function readBlockApps(): string[] {
    try {
        const v: unknown = JSON.parse(getSetting(BLOCK_KEY, "[]"));
        return Array.isArray(v) ? normalizeBlockApps(v.filter((x): x is string => typeof x === "string")) : [];
    } catch {
        return []; // 库里的值被手改坏了，当空名单
    }
}

/** 保存名单，返回整理后的结果（设置页据此刷新文本框） */
export function writeBlockApps(raw: string[]): string[] {
    const list = normalizeBlockApps(raw);
    setSetting(BLOCK_KEY, JSON.stringify(list));
    return list;
}

/** 前台程序在名单里吗？查不到前台（非 Windows、权限不足）当作不在，宁可漏拦也不能让热键失灵 */
export function isBlockedByForeground(): boolean {
    const list = readBlockApps();
    if (list.length === 0) return false; // 空名单不必去问系统
    const exe = foregroundExeName();
    return exe !== null && list.includes(exe);
}

/** Windows 前台锁兜底：合成一次 F13 击键。后台进程的 SetForegroundWindow 会被
 *  系统静默拒绝（任务栏按钮闪橙、焦点拿不到），但「收到最后一次输入事件的进程」
 *  除外——注入击键后紧随的 focus() 即被放行。F13 在常见键盘上不存在、应用几乎
 *  不响应，是最安全的合成键；注入也会经过自家钩子（记为「夹了别的键」），对
 *  双击判定无害。 */
export function unlockForeground(): void {
    if (process.platform === "win32") uIOhook.keyTap(UiohookKey.F13);
}
