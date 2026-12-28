/// <reference lib="es2024.arraybuffer" />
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
import { initShotKey, releaseShotKey, shotSettings } from "./preferences";

let main: BrowserWindow;
let onCaptureEnd: () => void;
interface Capture {
    /** 跨屏合成需要的原图，单屏在首帧就绪后即可释放。 */
    frames: Frame[];
    /** 遮罩可能先载入，初始化请求等本轮所有屏幕完成定格。 */
    frozen?: Promise<void>;
    /** 同一桌面每屏一个窗口，任一窗退出时整组释放。 */
    layers: Set<Popup>;
    /** 所有屏幕都绘制好后再同时显示。 */
    ready: Set<Popup>;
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

/** @param current 主进程不再需要提供跨屏原图的截图会话。 */
function releaseFrames(current: Capture): void {
    // 每张 GDI 位图独占一块缓冲区，及时释放，避免连续截图时等待下一轮垃圾回收。
    for (const frame of current.frames) {
        const buffer = frame.bitmap?.bgra.buffer;
        if (buffer instanceof ArrayBuffer) buffer.transfer(0);
    }
    current.frames = [];
}

/** @param cancel 取消后返回启动截图的主窗口。 */
function end(cancel = false): void {
    const current = active;
    if (!current) return;
    active = undefined;
    clearTimeout(current.startup);
    stopControls();
    for (const { win } of current.layers) if (!win.isDestroyed()) win.destroy();
    releaseFrames(current);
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

/** @param error 截图或打开图片窗口失败时的本地化提示。 */
async function inform(error: "permission" | "captureError" | "failed"): Promise<void> {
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
    const isScreen = action === "capture";
    let current: Capture | undefined;
    try {
        if (action === "image") {
            const popup = createPopup({ mode: "image" });
            if (!(await popup.shown)) throw new Error("window");
        } else {
            current = { frames: [], ready: new Set(), layers: new Set(), hidden: fromMain && main.isVisible() };
            active = current;
            await openCapture(current);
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

/** @param current 本轮截图。 @returns 各屏首帧显示完毕后完成。 */
async function openCapture(current: Capture): Promise<void> {
    // 隐藏主窗口的等待时间可用于加载页面，遮罩在取屏和枚举窗口时必须不可见。
    if (current.hidden) main.hide();
    const hidden = current.hidden ? delay(100) : undefined;
    const displays = screen.getAllDisplays();
    for (const display of displays) {
        const popup = createPopup({ mode: "pending" }, display.bounds);
        current.layers.add(popup);
        popup.win.once("closed", () => {
            if (active === current) end(true);
        });
    }
    current.frozen = freeze(current, displays, hidden);
    await current.frozen;
    const displayed = await Promise.all(Array.from(current.layers, (popup) => popup.shown));
    if (!displayed.every(Boolean)) throw new Error("overlay");
}

/** @param current 本轮截图。 @param displays 创建遮罩时的显示器顺序。 @param hidden 主窗口隐藏动画。
 * @returns 定格完成并为每个窗口分配好本屏图像后完成。
 */
async function freeze(current: Capture, displays: Electron.Display[], hidden?: Promise<void>): Promise<void> {
    if (hidden) await hidden;
    if (active !== current) throw new Error("cancelled");
    const { config } = shotSettings();
    // 系统取屏接口也可能一直没有响应，超时后必须归还主窗口呼出键。
    const timeout = new Promise<never>((_, reject) => {
        current.startup = setTimeout(() => reject(new Error("capture timeout")), 15000).unref();
    });
    const [frames, targets] = await Promise.race([
        Promise.all([
            captureScreens(config.cursor, undefined, displays),
            config.detect !== "off" ? windowTargets() : Promise.resolve([]),
        ]),
        timeout,
    ]);
    clearTimeout(current.startup);
    if (active !== current) throw new Error("cancelled");
    const group = randomUUID();
    const pointer = screen.getCursorScreenPoint();
    current.frames = frames;
    const screens = frames.map(({ bounds, scale }) => ({ bounds, scale }));
    Array.from(current.layers).forEach((popup, index) => {
        const frame = frames[index];
        const pixels = frame.bitmap ? { bitmap: frame.bitmap } : { png: frame.png };
        popup.view = { mode: "capture", group, index, frames: screens, ...pixels, targets, pointer };
        // Windows 先以零透明度显示，让合成器准备首帧，所有屏幕就绪后统一恢复。
        if (process.platform === "win32") popup.win.showInactive();
    });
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
    if (popup.view.mode === "pending" && command.op === "init") await active?.frozen;
    const { view, win } = popup;
    if (view.mode === "pending" || win.isDestroyed()) return { cancelled: true };
    switch (command.op) {
        case "init":
            if (view.mode === "capture" && view.bitmap?.bgra.byteLength === 0) return { cancelled: true };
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
                // 单屏已经交给渲染进程，多屏仍要允许相邻窗口按需取图。
                if (active.frames.length === 1) releaseFrames(active);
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
            if (view.mode === "capture" && active?.layers.has(popup) && shotSettings().config.detect === "control")
                return { controls: await controlTargets(view.targets[command.index], command.point) };
            return { controls: [] };
        case "readClipboard": {
            if (view.mode !== "image") return { error: "failed" };
            const image = clipboard.readImage();
            return image.isEmpty() ? {} : { png: image.toPNG() };
        }
        case "output": {
            if (view.mode === "pin") return { error: "failed" };
            const result = await outputImage(popup, command);
            if (!result.cancelled && !result.error) {
                if (active?.layers.has(popup)) end();
                else if (view.mode === "edit" && !win.isDestroyed()) win.destroy();
            }
            return result;
        }
        case "text":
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
    initShotKey(() => {
        // 按下当前截图键时只结束录制，避免弹出截图窗口。
        if (recording && main.isFocused()) {
            main.webContents.send("mp:shot-key");
            return;
        }
        void startShot("capture");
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
    releaseShotKey();
    for (const { win } of popups.values()) if (!win.isDestroyed()) win.destroy();
}
