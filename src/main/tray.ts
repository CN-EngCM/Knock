import { app, Tray, Menu, nativeImage } from "electron";
import { join } from "node:path";

// ── 托盘 ──
// 左键单击 = 切换主窗口显隐（呼出热键不是：窗口在前时热键只聚焦搜索框，不收起）；
// 右键菜单 = 显示主窗口 / 设置 / 退出——「退出」是程序唯一退出入口。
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

/**
 * @param onSettings 打开设置
 * @param onToggle 切换主窗口显隐
 * @param onShow 显示主窗口
 * @returns 带快捷菜单的托盘实例
 */
export function createTray(onSettings: () => void, onToggle: () => void, onShow: () => void): Tray {
    const tray = new Tray(trayIcon());
    tray.setToolTip("敲敲 Knock");

    tray.setContextMenu(
        Menu.buildFromTemplate([
            { label: "显示主窗口", click: onShow },
            { label: "设置", click: onSettings },
            { type: "separator" },
            {
                label: "退出",
                click: () => {
                    app.quit();
                },
            },
        ]),
    );

    // Windows 习惯：左键单击托盘切换窗口显隐
    tray.on("click", onToggle);

    return tray;
}
