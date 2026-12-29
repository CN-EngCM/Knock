import { app, dialog, protocol } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolveDataDirOnBoot } from "./dataBoot";

// ── Electron 主进程入口 ──
// 只做必须赶在「开库之前」的事：注册 scheme、抢单实例锁、确定数据目录。
// 其余（窗口 / 托盘 / 热键 / IPC / mpimg 协议处理器）全在 app.ts。
//
// 为什么 app.ts 要动态 import：server 侧模块与 clipWatch/hotkey/windowState 都经
// server/util/settings → db 在 import 求值期同步打开 SQLite；而数据目录由默认根下的
// 指针文件决定，开库前可能还要弹首次引导 / 恢复对话框（dataBoot.ts）。所以 app.ts 必须
// 推迟到 whenReady 且数据目录引导完成后才加载，它内部再用普通静态 import 即可。

// 自定义协议在应用就绪前注册，便签的 <img> 与复制图片时的跨源 fetch 共用它。
protocol.registerSchemesAsPrivileged([
    { scheme: "knockdraw", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: "mpimg", privileges: { standard: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
]);

app.setAppUserModelId("com.knock.app"); // Windows 托盘/任务栏分组标识

// ── 单实例锁：二次启动只唤起已有实例的窗口（second-instance 监听在 app.ts） ──
if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    // Chromium 初始化前固定会话位置，避免缓存跟随业务数据目录变化。
    const browserDir = join(app.getPath("userData"), "browser-data");
    mkdirSync(browserDir, { recursive: true });
    app.setPath("sessionData", browserDir);
    app.whenReady()
        .then(async () => {
            if (!(await resolveDataDirOnBoot())) {
                app.exit(1);
                return;
            }
            // 目录已定，此刻才加载会开库的模块
            (await import("./app")).startApp();
        })
        .catch(showBootFailure);

    // 窗口被隐藏而非关闭，永远不会全部关闭；不退出（macOS 惯例同样处理）
    app.on("window-all-closed", () => {});
}

// ── 启动失败 ──
// 开库、建表、迁移都在启动链上。任何一步出错时进程不会自己退出：没有窗口也没有托盘，
// 还占着单实例锁，用户再双击也只是把启动请求交给这个看不见的进程，表现为「打不开」。
// 所以必须明确提示并退出。文案内联双语，理由同 dataBoot.ts（主进程不引渲染层的 i18n）。
function showBootFailure(e: unknown): void {
    console.error("[boot] failed:", e);
    const zh = app.getLocale().startsWith("zh");
    const reason = e instanceof Error ? e.message : String(e);
    if (reason === "legacyNotebook") {
        dialog.showErrorBox(
            zh ? "数据目录需要重新选择" : "Choose a different data folder",
            zh
                ? "检测到工作区笔记，数据已保留。请重新启动敲敲并选择其他目录。"
                : "Workspace notes were found and preserved. Restart Knock to choose another folder.",
        );
        app.exit(1);
        return;
    }
    dialog.showErrorBox(
        zh ? "敲敲启动失败" : "Knock failed to start",
        zh
            ? `${reason}\n\n如果刚换过程序版本，请改用最新版本。`
            : `${reason}\n\nIf you recently switched versions, use the latest one.`,
    );
    app.exit(1);
}
