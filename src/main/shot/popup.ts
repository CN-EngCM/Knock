import { app, BrowserWindow, screen, Menu, dialog, nativeImage, clipboard } from "electron";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { intersection, maxPinZoom, PIN_MARGIN } from "../../shotGeometry";
import { shotEn, shotZh } from "../../renderer/src/i18n/shot";
import { shotSettings } from "./preferences";
import { withNativeDialog } from "../server/util/nativeDialog";
import type { PinCommand, Point, Rect, ShotInit, ShotOp, ShotResult } from "./protocol";

let lang: "zh" | "en" = "zh";
/** @param locale 主窗口选择的语言。 */
export function setMenuLang(locale: "zh" | "en"): void {
    lang = locale;
}
/** @param name 截图界面和菜单共用的词条。 @returns 当前语言下的文字。 */
export function label(name: keyof typeof shotZh): string {
    return (lang === "en" ? shotEn : shotZh)[name];
}

export interface Popup {
    /** 只向该窗口的主框架交付图片。 */
    win: BrowserWindow;
    /** 窗口内容就绪后展示，选区的焦点由截图会话统一分配。 */
    show: () => void;
    /** 首帧就绪后才允许调用方丢弃原图。 */
    shown: Promise<boolean>;
    /** 定格完成前只加载遮罩页面，不向渲染进程发送空画面。 */
    view: ShotInit | { mode: "pending" };
    /** 编辑或识字期间隐藏的来源贴图，窗口关闭后恢复。 */
    original?: BrowserWindow;
    /** 贴图正在打开的标注或识字窗口，按键连发时只交接一次。 */
    opening?: boolean;
    /** 遮罩原始边界或贴图上次请求的图片大小，不含阴影。 */
    size: Rect;
    /** 贴图以原始像素计算倍率，首次适应屏幕不影响恢复原始大小。 */
    pixels?: Electron.Size;
    /** 在穿透窗口上的恢复热区内重新接受点击。 */
    passTimer?: ReturnType<typeof setInterval>;
}
export const popups = new Map<number, Popup>();

/** @param box 窗口或图片的边界。 @param inset 正值向内取图片，负值向外扩窗口。 @returns 中心不变的边界。 */
function insetPin(box: Rect, inset: number): Rect {
    return {
        x: box.x + inset,
        y: box.y + inset,
        width: box.width - 2 * inset,
        height: box.height - 2 * inset,
    };
}

/** @param view 截图窗口用途。 @param position 遮罩的精确边界或贴图的目标位置。 @param original 重新标注的贴图。 @returns 首帧就绪后才展示的窗口。 */
export function createPopup(
    view: Exclude<Popup["view"], { mode: "capture" }>,
    position?: Rect,
    original?: BrowserWindow,
): Popup {
    const pointer = screen.getCursorScreenPoint();
    const on = screen.getDisplayNearestPoint(position ?? pointer);
    const area = on.workArea;
    const overlay = view.mode === "pending";
    const windowsOverlay = overlay && process.platform === "win32";
    const pin = view.mode === "pin";
    let width = Math.min(area.width, view.mode === "image" ? 920 : 1100),
        height = Math.min(area.height, view.mode === "image" ? 590 : 730);
    const pixels = pin ? nativeImage.createFromBuffer(Buffer.from(view.png)).getSize() : undefined;
    if (pixels) {
        if (!pixels.width || !pixels.height) throw new Error("image");
        const factor = Math.min(
            1 / on.scaleFactor,
            (area.width * 0.85) / pixels.width,
            (area.height * 0.85) / pixels.height,
        );
        width = Math.max(1, Math.round(pixels.width * factor));
        height = Math.max(1, Math.round(pixels.height * factor));
    }
    const center = {
        x: Math.round(area.x + (area.width - width) / 2),
        y: Math.round(area.y + (area.height - height) / 2),
    };
    const bounds =
        overlay && position
            ? position
            : {
                  width,
                  height,
                  x: pin && position ? Math.max(area.x, Math.min(area.x + area.width - width, position.x)) : center.x,
                  y: pin && position ? Math.max(area.y, Math.min(area.y + area.height - height, position.y)) : center.y,
              };
    const windowBounds = pin ? insetPin(bounds, -PIN_MARGIN) : bounds;
    const win = new BrowserWindow({
        ...windowBounds,
        show: false,
        autoHideMenuBar: true,
        frame: !overlay && !pin,
        // Windows 定格后先以透明状态显示遮罩，等各屏首帧就绪后再恢复，跳过窗口动画。
        opacity: windowsOverlay ? 0 : 1,
        skipTaskbar: overlay || pin,
        hasShadow: !overlay && !pin,
        transparent: pin,
        // 遮罩需覆盖菜单栏，放大的长贴图要能越过工作区顶边。
        enableLargerThanScreen: pin || (process.platform === "darwin" && overlay),
        resizable: !pin,
        movable: !overlay,
        fullscreenable: false,
        ...(overlay || pin ? {} : { minWidth: 500, minHeight: 330 }),
        webPreferences: {
            preload: join(import.meta.dirname, "../preload/index.cjs"),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            additionalArguments: ["--knock-shot"],
            backgroundThrottling: !overlay,
        },
    });
    if (overlay || pin) {
        try {
            win.setAlwaysOnTop(true, overlay ? "screen-saver" : "floating");
            if (process.platform === "darwin")
                win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
            win.setBounds(windowBounds);
            if (overlay && process.platform === "darwin") win.setWindowButtonVisibility(false);
        } catch (error) {
            // 此时尚未登记窗口，调用方无法代为清理。
            if (!win.isDestroyed()) win.destroy();
            throw error;
        }
    }
    let show = () => (overlay || pin ? win.showInactive() : win.show());
    const shown = new Promise<boolean>((resolve) => {
        const timeout = setTimeout(() => {
            if (!win.isDestroyed()) win.destroy();
        }, 15000).unref();
        const onShown = () => {
            clearTimeout(timeout);
            resolve(true);
        };
        if (windowsOverlay) {
            // 透明窗口已触发系统的 show 事件，恢复不透明时才算首帧可见。
            show = () => {
                win.setOpacity(1);
                onShown();
            };
        } else win.once("show", onShown);
        win.once("closed", () => {
            clearTimeout(timeout);
            resolve(false);
        });
    });
    const popup: Popup = { win, view, original, size: bounds, pixels, show, shown };
    const id = win.webContents.id;
    popups.set(id, popup);
    win.on("closed", () => {
        clearInterval(popup.passTimer);
        popups.delete(id);
        const pin = popup.original;
        if (pin && !pin.isDestroyed() && !pin.isVisible()) pin.showInactive();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.once("render-process-gone", () => {
        if (!win.isDestroyed()) win.destroy();
    });
    const dev = process.env.ELECTRON_RENDERER_URL;
    const loaded =
        !app.isPackaged && dev
            ? win.loadURL(new URL("/shot.html", dev).href)
            : win.loadFile(join(import.meta.dirname, "../renderer/shot.html"));
    void loaded.catch(() => {
        if (!win.isDestroyed()) win.destroy();
    });
    return popup;
}

/** @param win 要调整的窗口。 @param bounds 请求的位置和尺寸。 仅在边缘保留一块可拖动区域。 */
function placePin(win: BrowserWindow, bounds: Rect): void {
    const area = screen.getDisplayMatching(bounds).workArea;
    const visible = Math.min(24, bounds.width, bounds.height);
    const x = Math.min(area.x + area.width - visible, Math.max(area.x - bounds.width + visible, bounds.x));
    const top = area.y + Math.min(0, area.height - bounds.height);
    const y = Math.min(area.y + area.height - visible, Math.max(top, bounds.y));
    win.setBounds(insetPin({ ...bounds, x, y }, -PIN_MARGIN));
}

/** @param popup 一张贴图。 @param pass 是否穿透。 @returns 可见区域顶部中央的恢复按钮位置，相对贴图左上角。 */
function setPass(popup: Popup, pass: boolean): Point | undefined {
    const { win } = popup;
    clearInterval(popup.passTimer);
    popup.passTimer = undefined;
    win.setIgnoreMouseEvents(pass, { forward: pass });
    if (!pass) return;
    const bounds = insetPin(win.getBounds(), PIN_MARGIN);
    const visible = intersection(bounds, screen.getDisplayMatching(bounds).workArea) ?? bounds;
    const x = visible.x + Math.floor(visible.width / 2);
    const y = visible.y;
    let ignoring = true;
    popup.passTimer = setInterval(() => {
        const p = screen.getCursorScreenPoint();
        const hot = Math.abs(p.x - x) <= 22 && p.y >= y && p.y < y + 36;
        if (hot === ignoring) {
            ignoring = !hot;
            win.setIgnoreMouseEvents(ignoring, { forward: ignoring });
        }
    }, 80);
    return { x: x - bounds.x, y: y - bounds.y };
}

/** 托盘兜底，不要求用户预先绑定退出穿透的全局热键。 */
export function restorePins(): void {
    for (const popup of popups.values()) {
        if (!popup.passTimer) continue;
        setPass(popup, false);
        popup.win.webContents.send("mp:shot-menu", "restore");
    }
}

/** @param popup 已校验归属的贴图。 @param command 窗口位置、缩放、透明度和右键操作。 @returns 穿透按钮位置或菜单执行结果。 */
export function pinOperation(popup: Popup, command: ShotOp): ShotResult {
    const { win, pixels } = popup;
    switch (command.op) {
        case "move":
            // 分数缩放下系统返回的边界会向外取整，拖动时反复写回会使贴图越拖越大。
            placePin(win, { ...popup.size, ...command.point });
            break;
        case "opacity":
            win.setOpacity(command.value);
            break;
        case "zoom": {
            if (!pixels) return { error: "failed" };
            const box = insetPin(win.getBounds(), PIN_MARGIN);
            const factor = Math.min(command.factor, maxPinZoom(pixels)) / screen.getDisplayMatching(box).scaleFactor;
            const width = Math.max(1, Math.round(pixels.width * factor));
            const height = Math.max(1, Math.round(pixels.height * factor));
            const requested = {
                width,
                height,
                // 用上次请求的宽高确定图片中心，避免系统向外取整让中心在反复缩放时漂移。
                x: box.x + Math.floor(popup.size.width / 2) - Math.floor(width / 2),
                y: box.y + Math.floor(popup.size.height / 2) - Math.floor(height / 2),
            };
            placePin(win, requested);
            popup.size = requested;
            break;
        }
        case "pass":
            return { point: setPass(popup, command.value) };
        case "menu": {
            const items: PinCommand[] = ["copy", "save", "image", "edit", "reset", "pass", "close"];
            // 超长贴图的顶部可能在屏外，恢复前就把受限倍率显示在指针旁的菜单里。
            const maximum = pixels ? maxPinZoom(pixels) : 1;
            const reset =
                maximum < 1
                    ? label("shot.resetLimited").replace("{percent}", String(Math.floor(maximum * 100)))
                    : label("shot.reset");
            Menu.buildFromTemplate(
                items.map((action) => ({
                    label: action === "reset" ? reset : label(action === "image" ? "shot.ocr" : `shot.${action}`),
                    click: () => win.webContents.send("mp:shot-menu", action),
                })),
            ).popup({ window: win });
            break;
        }
        default:
            return { error: "failed" };
    }
    return {};
}

/** @param source 原图窗口。 @param target 目标窗口。 @returns 来源在加载途中关闭时一并取消，避免迟到的窗口和意外替换。 */
export async function handoff(source: Popup, target: Popup): Promise<boolean> {
    const cancel = () => {
        if (!target.win.isDestroyed()) target.win.destroy();
    };
    source.win.once("closed", cancel);
    try {
        const shown = await target.shown;
        return shown && !source.win.isDestroyed() && !target.win.isDestroyed();
    } finally {
        source.win.removeListener("closed", cancel);
    }
}

/** @param popup 执行操作的窗口。 @param command 已验证的图像和动作。 @returns 另存为被取消时保留当前画面。 */
export async function outputImage(
    popup: Popup,
    command: Extract<ShotOp, { op: "output" | "pinOutput" }> & { /** 贴图复用本窗口的原图。 */ png: Uint8Array },
): Promise<ShotResult> {
    const { action, png } = command;
    const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
    // 贴图的原图在创建窗口时已经解码过。另存和转交新标注的内容前先确认图片可读。
    if (
        command.op === "output" &&
        (action === "save" || action === "image") &&
        nativeImage.createFromBuffer(bytes).isEmpty()
    )
        return { error: "failed" };
    switch (action) {
        case "copy": {
            const image = nativeImage.createFromBuffer(bytes);
            if (image.isEmpty()) return { error: "failed" };
            clipboard.writeImage(image);
            break;
        }
        case "save": {
            const directory = shotSettings().config.directory || app.getPath("pictures");
            const filename = `Knock-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
            const result = await withNativeDialog(() =>
                dialog.showSaveDialog(popup.win, {
                    title: label("shot.save"),
                    defaultPath: join(directory, filename),
                    filters: [{ name: "PNG", extensions: ["png"] }],
                }),
            );
            if (result.canceled || !result.filePath) return { cancelled: true };
            await writeFile(result.filePath, bytes);
            break;
        }
        case "image":
        case "pin":
        case "edit": {
            const original = action === "pin" ? undefined : popup.view.mode === "pin" ? popup.win : popup.original;
            const bounds = command.op === "output" && action === "pin" ? command.bounds : undefined;
            if (popup.opening || (popup.view.mode === "pin" && !popup.win.isVisible())) return { cancelled: true };
            const next = createPopup({ mode: action, png }, bounds, action === "edit" ? original : undefined);
            popup.opening = true;
            try {
                if (!(await handoff(popup, next))) return { error: "failed" };
            } finally {
                popup.opening = false;
            }
            // 新窗口就绪后再让出置顶位置。编辑器转到识字时由识字窗口负责恢复。
            if (original && !original.isDestroyed()) {
                next.original = original;
                popup.original = undefined;
                original.hide();
            }
            break;
        }
        case "replace": {
            if (!popup.original || popup.original.isDestroyed()) return { error: "failed" };
            const next = createPopup({ mode: "pin", png }, insetPin(popup.original.getBounds(), PIN_MARGIN));
            if (!(await handoff(popup, next))) return { error: "failed" };
            if (!popup.original.isDestroyed()) popup.original.destroy();
            break;
        }
    }
    return {};
}
