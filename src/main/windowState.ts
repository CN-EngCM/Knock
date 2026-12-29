import { screen, type BrowserWindow } from "electron";
import { getSetting, setSetting } from "./server/util/settings";

// ── 窗口状态记忆（记住上次位置/尺寸/是否最大化）──
// 主窗口和笔记窗口各自存入 SQLite settings 表，与业务数据同库同备份。
// 主进程独占写、仅此处读写，无并发问题。

export type WinState = {
    /** 窗口还原后的屏幕横坐标。 */
    x?: number;
    /** 窗口还原后的屏幕纵坐标。 */
    y?: number;
    /** 非最大化时的宽度。 */
    width: number;
    /** 非最大化时的高度。 */
    height: number;
    /** 再次打开时是否最大化。 */
    maximized: boolean;
};

/** 两个窗口首次打开时的尺寸。 */
const DEFAULT: WinState = { width: 1180, height: 760, maximized: false };
const KEY = "window_state";
/** 主窗口和笔记窗口单独记忆尺寸，互不覆盖。 */
type WindowKey = typeof KEY | "notebook_window_state";
export const MIN_WINDOW_WIDTH = 840;
export const MIN_WINDOW_HEIGHT = 520;

function isInt(v: unknown): v is number {
    return typeof v === "number" && Number.isInteger(v);
}

/** @param key 窗口对应的设置名。@returns 上次保存的位置和尺寸，缺失或损坏时使用默认值。 */
function loadWindowState(key: WindowKey = KEY): WinState {
    const raw = getSetting(key, "");
    if (!raw) return DEFAULT;
    try {
        const s = JSON.parse(raw) as Partial<WinState>;
        if (!isInt(s.width) || !isInt(s.height)) return DEFAULT;
        return {
            width: Math.max(s.width, MIN_WINDOW_WIDTH),
            height: Math.max(s.height, MIN_WINDOW_HEIGHT),
            x: isInt(s.x) ? s.x : undefined,
            y: isInt(s.y) ? s.y : undefined,
            maximized: s.maximized === true,
        };
    } catch {
        return DEFAULT;
    }
}

/** @param key 窗口种类。@returns 当前屏幕可见的窗口状态。 */
export function restoreWindowState(key: WindowKey = KEY): WinState {
    const state = loadWindowState(key);
    const { x, y } = state;

    // 屏幕可以位于主屏左边或上方。检查顶栏是否有足够空间露在屏幕上，避免只剩一条边可见。
    if (x !== undefined && y !== undefined) {
        const titleBarVisible = screen.getAllDisplays().some(({ workArea }) => {
            const left = Math.max(x, workArea.x);
            const right = Math.min(x + state.width, workArea.x + workArea.width);
            return right - left >= 100 && y >= workArea.y && y + 24 <= workArea.y + workArea.height;
        });
        if (titleBarVisible) return state;
    }

    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.max(MIN_WINDOW_WIDTH, Math.min(state.width, area.width));
    const height = Math.max(MIN_WINDOW_HEIGHT, Math.min(state.height, area.height));
    return {
        x: area.x + Math.floor(Math.max(0, area.width - width) / 2),
        y: area.y + Math.floor(Math.max(0, area.height - height) / 2),
        width,
        height,
        maximized: state.maximized,
    };
}

// 被跟踪窗口的模块级引用：changeDataDir 迁移时要取「当前」bounds 补写进新库
// 副本（旧库随后被删，防抖未落盘的最后一段状态不补就丢了），需从外部够到窗口
let tracked: BrowserWindow | null = null;

/** @param win 位置和尺寸变化时延迟写盘，关闭时立即保存。@param key 不同窗口各自使用的设置名。 */
export function trackWindowState(win: BrowserWindow, key: WindowKey = KEY): void {
    if (key === KEY) tracked = win;
    let timer: NodeJS.Timeout | undefined;

    const save = () => {
        // 窗口位置写入失败时仍要让关闭和正文保存流程正常结束。
        try {
            setSetting(key, JSON.stringify(currentWindowState(win)));
        } catch (error) {
            console.warn("[window] failed to save", key, error);
        }
    };
    const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(save, 500);
    };

    win.on("resize", schedule);
    win.on("move", schedule);
    win.on("close", (event) => {
        if (key === "notebook_window_state" && event.defaultPrevented) return;
        clearTimeout(timer);
        save();
    });
    win.once("closed", () => clearTimeout(timer));
}

/** @param win 迁移时需要写入副本的窗口，默认使用主窗口。@returns 当前还原尺寸及最大化状态。 */
export function currentWindowState(win: BrowserWindow | null = tracked): WinState {
    if (!win || win.isDestroyed()) return loadWindowState();
    const b = win.getNormalBounds();
    return {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        maximized: win.isMaximized(),
    };
}
