import { BrowserWindow, clipboard, dialog, ipcMain, screen, shell, systemPreferences } from "electron";
import { randomUUID } from "node:crypto";
import type { ApiResult } from "../server/api";
import { setTimeout as delay } from "node:timers/promises";
import { contains, intersection } from "../../shotGeometry";
import { isPinned } from "../server/pin";
import { nativeDialogOpen, withNativeDialog } from "../server/util/nativeDialog";
import type { ShotAction, ShotPermissionKind } from "../server/schemas";
import { shotOp, type ShotOp, type ShotResult, type Rect, type Frame } from "./protocol";
import { captureScreens, controlTargets, scrollScreen, windowTargets } from "./screens";
import { stopControls } from "./controls";
import { createPopup, handoff, label, outputImage, pinOperation, popups, restorePins, type Popup } from "./popup";
import { initShotKeys, releaseShotKeys, shotSettings } from "./preferences";

let main: BrowserWindow;
let onCaptureEnd: () => void;
interface Capture {
    /** 只在本轮截图会话中保留完整原图。 */
    frames: Frame[];
    /** 同一桌面每屏一个窗口，任一窗退出时整组释放。 */
    layers: Set<Popup>;
    /** 所有屏幕都绘制好后再同时显示。 */
    ready: Set<Popup>;
    /** 只有首先确认快速选区的那块屏幕能写入文字。 */
    reader?: Popup;
    /** 从工具箱隐藏的主窗口，钉住或取消时恢复。 */
    hidden: boolean;
    /** 首帧超时才取消，正常显示和关闭时都及时释放对全屏图的引用。 */
    startup?: ReturnType<typeof setTimeout>;
    /** 转到滚动模式后，只有控制面板保留可见。 */
    long?: { panel: Popup; rect: Rect };
}
let active: Capture | undefined;

/** @returns 截图期间暂停主窗的失焦隐藏和延迟抢焦点。 */
export function capturing(): boolean {
    return !!active;
}

/** @param cancel 取消后返回启动截图的主窗口。 */
function end(cancel = false): void {
    const current = active;
    if (!current) return;
    active = undefined;
    clearTimeout(current.startup);
    stopControls();
    for (const { win } of current.layers) if (!win.isDestroyed()) win.destroy();
    if (current.hidden && !main.isDestroyed()) {
        if (cancel) main.show();
        else if (isPinned()) main.showInactive();
    }
    onCaptureEnd();
}

/** @param kind 需要引导用户授予的权限。 @returns 系统设置能否打开。 */
export async function shotPermission(kind: ShotPermissionKind): Promise<ApiResult<null>> {
    if (process.platform !== "darwin") return { ok: false, error: { kind: "bad-request" } };
    const pane = kind === "screen" ? "ScreenCapture" : "Accessibility";
    try {
        await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${pane}`);
        return { ok: true, data: null };
    } catch {
        return { ok: false, error: { kind: "shot", reason: "permission" } };
    }
}

/** @param error 受限截图或空剪贴板的本地化提示。 */
async function inform(error: "empty" | "permission" | "captureError" | "failed"): Promise<void> {
    const settings = error === "permission";
    const chosen = await withNativeDialog(() =>
        dialog.showMessageBox({
            type: "info",
            title: label("shot.capture"),
            message: label(`shot.${error}`),
            buttons: settings ? [label("shot.allow"), label("shot.cancel")] : [label("shot.accept")],
            cancelId: settings ? 1 : 0,
        }),
    );
    if (settings && chosen.response === 0) await shotPermission("screen");
}

/** @param action 用户触发的操作。 @param fromMain 工具箱和搜索让出屏幕，热键及系统菜单保留原画面。 @returns 是否成功显示目标窗口。 */
export async function startShot(action: ShotAction, fromMain = false): Promise<ApiResult<null>> {
    if (active || nativeDialogOpen() || !main || main.isDestroyed())
        return { ok: false, error: { kind: "shot", reason: "busy" } };
    const isScreen = action === "capture" || action === "quick";
    let current: Capture | undefined;
    try {
        if (action === "image" || action === "paste") {
            const image = action === "paste" ? clipboard.readImage() : undefined;
            if (image?.isEmpty()) {
                await inform("empty");
                return { ok: false, error: { kind: "shot", reason: "empty" } };
            }
            const popup = createPopup(image ? { mode: "pin", png: image.toPNG() } : { mode: "image" });
            if (!(await popup.shown)) throw new Error("window");
        } else {
            current = { frames: [], ready: new Set(), layers: new Set(), hidden: fromMain && main.isVisible() };
            active = current;
            await freeze(current, action);
        }
        return { ok: true, data: null };
    } catch {
        if (current) {
            if (active !== current) return { ok: false, error: { kind: "shot", reason: "failed" } };
            end(true);
        }
        const denied =
            isScreen && process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted";
        await inform(denied ? "permission" : isScreen ? "captureError" : "failed");
        return { ok: false, error: { kind: "shot", reason: denied ? "permission" : "failed" } };
    }
}

/** @param current 本轮截图。 @param action 选区确认后的操作。 @returns 各屏首帧显示完毕后完成。 */
async function freeze(current: Capture, action: "capture" | "quick"): Promise<void> {
    if (current.hidden) {
        main.hide();
        await delay(100);
    }
    const { config } = shotSettings();
    // 系统取屏接口也可能一直没有响应，超时后必须归还主窗口呼出键。
    const timeout = new Promise<never>((_, reject) => {
        current.startup = setTimeout(() => reject(new Error("capture timeout")), 15000).unref();
    });
    const [frames, targets] = await Promise.race([
        Promise.all([captureScreens(config.cursor), config.detect !== "off" ? windowTargets() : Promise.resolve([])]),
        timeout,
    ]);
    clearTimeout(current.startup);
    if (active !== current) throw new Error("cancelled");
    const group = randomUUID();
    const pointer = screen.getCursorScreenPoint();
    current.frames = frames;
    const screens = frames.map(({ bounds, scale }) => ({ bounds, scale }));
    frames.forEach((frame, index) => {
        const pixels = frame.bitmap ? { bitmap: frame.bitmap } : { png: frame.png };
        const popup = createPopup(
            { mode: action, group, index, frames: screens, ...pixels, targets, pointer },
            frame.bounds,
        );
        current.layers.add(popup);
        popup.win.once("closed", () => {
            if (active === current) end(true);
        });
    });
    const displayed = await Promise.all(Array.from(current.layers, (popup) => popup.shown));
    if (!displayed.every(Boolean)) throw new Error("overlay");
}

/** @param popup 已经绘制首帧的窗口。 */
function reveal(popup: Popup): void {
    if (!active?.layers.has(popup)) {
        popup.show();
        return;
    }
    active.ready.add(popup);
    if (active.ready.size !== active.layers.size) return;
    const cursor = screen.getCursorScreenPoint();
    let front = popup.win;
    for (const layer of active.layers) {
        layer.show();
        if (contains(layer.win.getBounds(), cursor)) front = layer.win;
    }
    front.show();
    front.focus();
}

/** @param popup 转为控制窗的遮罩。 @param rect 选区，允许负桌面坐标。 @returns 预览面板尽量避开正文。 */
async function beginLong(popup: Popup, rect: Rect): Promise<ShotResult> {
    if (!active?.layers.has(popup) || active.long) return { error: "failed" };
    const { win } = popup;
    const area = screen.getDisplayMatching(rect).workArea;
    if (!intersection(area, rect)) return { error: "failed" };
    const width = Math.min(268, area.width),
        height = Math.min(462, area.height);
    const y = Math.min(Math.max(rect.y, area.y), area.y + area.height - height);
    const x =
        rect.x + rect.width + width + 10 <= area.x + area.width
            ? rect.x + rect.width + 10
            : rect.x - width - 10 >= area.x
              ? rect.x - width - 10
              : area.x + area.width - width;
    try {
        if (process.platform === "win32") win.setContentProtection(true);
        for (const layer of active.layers) layer.win.hide();
        stopControls();
        win.setMovable(true);
        win.setBounds({ x, y, width, height });
        win.setAlwaysOnTop(true, "floating");
        win.show();
        active.long = { panel: popup, rect };
    } catch {
        // 首帧和选区仍在渲染进程，复原遮罩后用户可以调整或重试。
        if (!win.isDestroyed()) {
            win.setBounds(popup.size);
            win.setAlwaysOnTop(true, "screen-saver");
            win.setMovable(false);
            if (process.platform === "win32") win.setContentProtection(false);
        }
        return { error: "failed" };
    }
    await delay(110);
    return {};
}

/** @param popup 滚动控制窗。 @param scroll 本次是否请求程序代滚。 @returns 排除控制窗的选区像素。 */
async function sample(popup: Popup, scroll: "horizontal" | "vertical" | "manual"): Promise<ShotResult> {
    const current = active?.long;
    if (!current || current.panel !== popup) return { error: "failed" };
    const { rect } = current;
    const { win } = popup;
    if (scroll !== "manual") {
        const point = screen.getCursorScreenPoint();
        if (!contains(rect, point) || contains(win.getBounds(), point)) return { error: "outside" };
        if (!(await scrollScreen(scroll === "horizontal"))) return { error: "permission" };
        await delay(180);
    }
    if (active?.long !== current) return { cancelled: true };
    // macOS 的屏幕录制不保证遵守内容保护。面板与正文重叠时只在采样期间隐去面板。
    const hide = process.platform !== "win32" && intersection(win.getBounds(), rect);
    try {
        if (hide) {
            win.setOpacity(0);
            await delay(48);
        }
        return { frames: await captureScreens(false, rect) };
    } finally {
        if (hide && !win.isDestroyed()) win.setOpacity(1);
    }
}

/** @param popup 本次 IPC 的发送窗口。 @param command 经 zod 校验的动作。 @returns 限定于本窗口的执行结果。 */
async function operate(popup: Popup, command: ShotOp): Promise<ShotResult> {
    const { view, win } = popup;
    if (active?.layers.has(popup) && active.reader && active.reader !== popup && command.op !== "close")
        return { cancelled: true };
    switch (command.op) {
        case "quickRead":
            if (!active?.layers.has(popup) || view.mode !== "quick" || active.reader) return { cancelled: true };
            active.reader = popup;
            break;
        case "init":
            return {
                start: {
                    view,
                    config: shotSettings().config,
                    mac: process.platform === "darwin",
                    canReplace: !!popup.original,
                },
            };
        case "ready":
            if (process.platform === "win32" && active?.layers.has(popup)) {
                // 只回读一个像素，等合成器提交定格图，避免首次显示时露出底色。回读失败不影响原图。
                await win.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 }).catch(() => {});
                if (!active?.layers.has(popup)) return { cancelled: true };
            }
            reveal(popup);
            break;
        case "close":
            if (active?.layers.has(popup)) end(!command.completed);
            else win.destroy();
            break;
        case "screen": {
            if (!active?.layers.has(popup)) return { error: "failed" };
            const frame = active.frames[command.index];
            if (!frame) return { error: "failed" };
            return frame.bitmap ? { bitmap: frame.bitmap } : { png: frame.png };
        }
        case "pinOutput":
            return view.mode === "pin" ? outputImage(popup, { ...command, png: view.png }) : { error: "failed" };
        case "pinDrag":
            if (view.mode !== "pin") return { error: "failed" };
            if (process.platform === "win32") return { space: (await import("./windows")).holdingSpace() };
            if (process.platform === "darwin") return { space: (await import("./mac")).holdingSpace() };
            return { space: false };
        case "focus":
            if (active?.layers.has(popup) && !active.long && contains(popup.size, screen.getCursorScreenPoint()))
                win.focus();
            break;
        case "moveCursor": {
            if (view.mode !== "capture" || (process.platform !== "win32" && process.platform !== "darwin"))
                return { error: "failed" };
            const mac = process.platform === "darwin";
            const { moveCursor } = mac ? await import("./mac") : await import("./windows");
            if (!active?.layers.has(popup) || active.long || !win.isFocused()) return { cancelled: true };
            const scale = mac ? view.frames[view.index].scale : 1;
            const point = moveCursor(command.axis, command.step / scale);
            // 相邻物理像素可能没有独立的移动事件，放大镜和跨屏焦点以系统回读的位置为准。
            if (!contains(popup.size, point)) {
                for (const layer of active.layers) if (contains(layer.size, point)) layer.win.focus();
            }
            return { point };
        }
        case "controls":
            if (
                (view.mode === "capture" || view.mode === "quick") &&
                active?.layers.has(popup) &&
                shotSettings().config.detect === "control"
            )
                return { controls: await controlTargets(view.targets[command.index], command.point) };
            return { controls: [] };
        case "readClipboard": {
            if (view.mode !== "image") return { error: "failed" };
            const image = clipboard.readImage();
            return image.isEmpty() ? {} : { png: image.toPNG() };
        }
        case "output": {
            if (view.mode === "quick" || view.mode === "pin") return { error: "failed" };
            const result = await outputImage(popup, command);
            if (!result.cancelled && !result.error) {
                if (active?.layers.has(popup)) end();
                else if (view.mode === "edit" && !win.isDestroyed()) win.destroy();
            }
            return result;
        }
        case "text":
            if (view.mode === "quick" && active?.reader !== popup) return { error: "failed" };
            clipboard.writeText(command.text);
            break;
        case "url":
            await shell.openExternal(command.url);
            break;
        case "long":
            return beginLong(popup, command.rect);
        case "frame":
            return sample(popup, command.scroll);
        case "finish":
            if (active?.long?.panel !== popup) return { error: "failed" };
            if (!(await handoff(popup, createPopup({ mode: "edit", png: command.png })))) return { error: "failed" };
            if (active?.long?.panel === popup) end();
            break;
        default:
            return view.mode === "pin" ? pinOperation(popup, command) : { error: "failed" };
    }
    return {};
}

/** @param window 主窗口只负责触发操作，不接收截图像素。
 * @param afterCapture 截图窗口退出后重新判断主窗是否失焦。
 */
export function initShots(window: BrowserWindow, afterCapture: () => void): void {
    main = window;
    onCaptureEnd = afterCapture;
    let recording = false;
    ipcMain.on("mp:record-shot-key", (event, value: unknown) => {
        if (event.sender === main.webContents) recording = value === true;
    });
    main.webContents.on("did-navigate", () => {
        recording = false;
    });
    initShotKeys((action) => {
        // 当前应用注册过的组合键先到系统回调，把它送还录制框做冲突检查。
        if (recording && main.isFocused()) {
            main.webContents.send("mp:shot-key", shotSettings().config[action]);
            return;
        }
        void startShot(action);
    });
    ipcMain.handle("mp:shot", async (event, input: unknown): Promise<ShotResult> => {
        const popup = popups.get(event.sender.id);
        const command = shotOp.safeParse(input);
        if (!popup || event.senderFrame !== event.sender.mainFrame || !command.success) return { error: "failed" };
        try {
            return await operate(popup, command.data);
        } catch {
            return { error: "failed" };
        }
    });
    // 贴图可能被系统移动到另一块屏，旧穿透热区不再可靠。
    const cancel = () => {
        restorePins();
        end(true);
    };
    screen.on("display-added", cancel);
    screen.on("display-removed", cancel);
    screen.on("display-metrics-changed", (_e, _d, changes) => {
        if (changes.some((key) => key !== "workArea")) cancel();
        else restorePins();
    });
}

/** 应用退出时主动回收选区、贴图和快捷键。 */
export function disposeShots(): void {
    clearTimeout(active?.startup);
    active = undefined;
    stopControls();
    releaseShotKeys();
    for (const { win } of popups.values()) if (!win.isDestroyed()) win.destroy();
}
