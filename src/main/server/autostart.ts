import { app } from "electron";
import { join } from "node:path";

// ── 开机自启 ──
// 交给 Electron 注册登录项：Windows 写 HKCU Run，macOS 13+ 走 SMAppService。

export type AutostartStatus = { supported: boolean; enabled: boolean };

const HIDDEN_ARG = "--hidden";

export function shouldStartHidden(): boolean {
    // macOS 的主应用登录项不传命令行参数，由系统提供本次启动来源。
    return (
        process.argv.includes(HIDDEN_ARG) ||
        (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin)
    );
}

function loginItemOpts(): Electron.LoginItemSettingsOptions {
    if (process.platform !== "win32") return {};
    // Windows 的 path 和 args 参与状态匹配；便携版注册固定路径，避免指向临时解压目录。
    const dir = process.env.PORTABLE_EXECUTABLE_DIR;
    const file = process.env.PORTABLE_EXECUTABLE_FILE;
    const path = dir && file ? join(dir, file) : process.execPath;
    return { path, args: [HIDDEN_ARG] };
}

export function autostartStatus(): AutostartStatus {
    // macOS 开发环境注册的会是通用 Electron.app，无法在登录时带上项目路径。
    const supported = process.platform === "win32" || (process.platform === "darwin" && app.isPackaged);
    return { supported, enabled: supported && app.getLoginItemSettings(loginItemOpts()).openAtLogin };
}

export function setAutostart(enabled: boolean): boolean {
    if (!autostartStatus().supported) return false;
    app.setLoginItemSettings({ ...loginItemOpts(), openAtLogin: enabled });
    // Electron 不返回成败，开关都要读回，避免把系统拒绝当成功。
    return autostartStatus().enabled === enabled;
}
