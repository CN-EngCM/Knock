import { app, Tray, Menu, nativeImage } from "electron";
import { join } from "node:path";
import { label, restorePins } from "./shot/popup";
import { startShot } from "./shot/session";

// ── 托盘 ──
// 左键单击 = 切换主窗口显隐（呼出热键不是：窗口在前时热键只聚焦搜索框，不收起）；
// 系统菜单直接触发截图，避免先显示主窗口改变桌面内容。
// 显隐动作由 app.ts 注入（onToggle/onShow）：呼出走 showWindow 的前台锁破局流程，
// 隐藏与钉住状态都归 app.ts / server/pin.ts 管，托盘不再自持窗口操作。

/** @returns macOS 菜单栏的透明模板图，或其他平台的彩色托盘图标。 */
function trayIcon(): Electron.NativeImage {
    const assets = join(app.getAppPath(), "assets");
    if (process.platform === "darwin") {
        // 系统按透明度绘制明暗两种图标。保留 Electron 自动加载的 @2x 图层，避免 Retina 屏模糊。
        const icon = nativeImage.createFromPath(join(assets, "trayTemplate.png"));
        icon.setTemplateImage(true);
        return icon;
    }
    return nativeImage.createFromPath(join(assets, "icon.png")).resize({ width: 16, height: 16 });
}

let menuOpen = false;
/** @returns 系统菜单打开时主窗口保留在原位。 */
export function trayMenuOpen(): boolean {
    return menuOpen;
}

/**
 * @param onSettings 打开设置
 * @param onToggle 切换主窗口显隐
 * @param onShow 显示主窗口
 * @param onMenuClosed 菜单关闭后补做主窗失焦检查。
 * @returns 语言变化时重绘托盘菜单的函数
 */
export function createTray(
    onSettings: () => void,
    onToggle: () => void,
    onShow: () => void,
    onMenuClosed: () => void,
): () => void {
    const tray = new Tray(trayIcon());
    tray.setToolTip("敲敲 Knock");

    let closing: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
        const menu = Menu.buildFromTemplate([
            { label: label("shot.showMain"), click: onShow },
            { label: label("shot.preferences"), click: onSettings },
            { type: "separator" },
            ...(["capture", "quick", "image", "paste"] as const).map((action) => ({
                label: label(`shot.${action}`),
                click: () => {
                    setTimeout(() => void startShot(action), 80);
                },
            })),
            { label: label("shot.restoreAll"), click: restorePins },
            { type: "separator" },
            {
                label: label("shot.quit"),
                click: () => {
                    app.quit();
                },
            },
        ]);
        menu.on("menu-will-show", () => {
            clearTimeout(closing);
            menuOpen = true;
        });
        menu.on("menu-will-close", () => {
            closing = setTimeout(() => {
                menuOpen = false;
                onMenuClosed();
            }, 180);
        });
        tray.setContextMenu(menu);
    };
    update();

    // Windows 习惯：左键单击托盘切换窗口显隐
    if (process.platform !== "darwin") tray.on("click", onToggle);

    return update;
}
