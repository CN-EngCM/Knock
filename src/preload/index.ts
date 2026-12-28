import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { PtyEvent } from "../main/server/pty";
import type { AiEvent } from "../main/server/ai";
import type { ApiDiscardAction, ApiDiscardPrompt, AppShortcut } from "../main/server/schemas";
import type { ShotBridge } from "../main/shot/protocol";

// ── 渲染进程的唯一暴露面：进程边界即安全边界 ──
// 不开 nodeIntegration，页面只能通过这几个白名单接口接触主进程：
//   invoke         —— 发起 RPC（channel 必须是 server/api.ts 注册过的处理器名，
//                     参数由处理器入口的 zod 校验兜底）
//   hideWindow     —— 渲染进程启动成功后请求隐藏窗口（首个渲染→主进程方向的 send，
//                     fire-and-forget，无需返回值）
//   setPinned      —— 钉子按钮同步钉住状态（mp:set-pinned，同上）；钉住落库、跨重启保持
//   setTopmost     —— 钉住下的置顶开关（mp:set-topmost，同上）；仅内存，重启复位
//   onOpenSettings —— 订阅托盘菜单「设置」事件
//   onFocusSearch  —— 订阅窗口呼出事件（双击 Ctrl 等，渲染端聚焦搜索框）
//   onRefocusSearch —— 订阅「窗口已在前面时又按了呼出热键」：只聚焦搜索框并全选，不收起
//   onShortcut     —— 订阅网页面板里按下的窗口内快捷键（切工作区、切面板）：<webview> 吃掉按键，
//                     只能由主进程拦下转来；其余位置渲染端自己监听 keydown
//   onWindowHidden —— 订阅窗口被藏起来的事件（失焦自动隐藏、热键/托盘收起），返回退订函数
//   onWindowShown  —— 订阅窗口被显示出来的事件，与 onWindowHidden 配对，返回退订函数
//   onWebOpen      —— 订阅「网页要新开窗口」事件（target=_blank / window.open），渲染端在当前工作区开新网页面板
//   onPtyEvent     —— 订阅终端输出流（v2.2：pty data/exit 下行事件），返回退订函数：
//                     React 开发态 StrictMode 会把 effect 跑两遍，没有退订就会
//                     挂两个监听器，每份数据写两遍 xterm（表现为终端整屏双行）。
//   onAiEvent      —— 订阅 AI 对话增量流（delta/done/abort/error），返回退订函数，理由同上。
//   filePathFor    —— 拖拽导入取本机路径：Electron 32+ 渲染进程 File 对象不再带 .path，
//                     必须经 webUtils 在 preload 里换（页面自己拿不到）。
// 沙箱中的预加载脚本构建为单个 CommonJS 文件。
// PtyEvent / AiEvent 都是 type import（编译期擦除），不会把 server 代码带进渲染进程。

// 截图窗口只接收自己的图像和菜单操作，不暴露终端、网络或工作区接口。
// 嵌入的画板只通过消息和宿主通信，不向子帧暴露任何主进程接口。
if (process.isMainFrame && process.argv.includes("--knock-shot")) {
    const shot: ShotBridge = {
        invoke: (command) => ipcRenderer.invoke("mp:shot", command),
        onMenu: (callback) => {
            const handler = (_event: unknown, command: Parameters<typeof callback>[0]) => callback(command);
            ipcRenderer.on("mp:shot-menu", handler);
            return () => {
                ipcRenderer.removeListener("mp:shot-menu", handler);
            };
        },
    };
    contextBridge.exposeInMainWorld("shot", shot);
    contextBridge.exposeInMainWorld("knock", { getThemeSync: () => ipcRenderer.sendSync("mp:get-theme-sync") });
} else if (process.isMainFrame)
    contextBridge.exposeInMainWorld("knock", {
        /** @param lang 系统菜单使用与主窗口相同的语言。 */
        setMenuLang: (lang: string): void => ipcRenderer.send("mp:menu-lang", lang),
        /** @param callback 再次按下当前截图键时结束录制。 @returns 停止录制并恢复热键。 */
        recordShotKey: (callback: () => void) => {
            const listener = () => callback();
            ipcRenderer.on("mp:shot-key", listener);
            ipcRenderer.send("mp:record-shot-key", true);
            return () => {
                ipcRenderer.removeListener("mp:shot-key", listener);
                ipcRenderer.send("mp:record-shot-key", false);
            };
        },
        /** 无线任务在主进程执行，订阅仅负责显示。 */
        onWifiState: (cb: (value: import("../main/server/schemas").WifiState) => void): (() => void) => {
            const handler = (_e: unknown, value: import("../main/server/schemas").WifiState) => cb(value);
            ipcRenderer.on("mp:wifi-state", handler);
            return () => {
                ipcRenderer.removeListener("mp:wifi-state", handler);
            };
        },
        invoke: (channel: string, ...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(channel, ...args),
        /** @param save 退出和迁移前提交工作区中的笔记。@returns 关闭最后一个笔记面板时取消监听。 */
        onBookFlush: (save: () => Promise<boolean>) => {
            const request = async (_evt: unknown, token: number) => {
                const ok = await save().catch(() => false);
                ipcRenderer.send("mp:book-flushed", token, ok);
            };
            ipcRenderer.on("mp:book-flush", request);
            ipcRenderer.send("mp:book-active", true);
            return () => {
                ipcRenderer.removeListener("mp:book-flush", request);
                ipcRenderer.send("mp:book-active", false);
            };
        },
        /** 首帧前同步取持久化主题（index.html 内联脚本用；值来自主进程已读的 settings 表） */
        getThemeSync: (): "dark" | "light" => ipcRenderer.sendSync("mp:get-theme-sync") ?? "dark",
        hideWindow: (): void => {
            ipcRenderer.send("mp:hide-window");
        },
        /** @param prompt 未保存接口的确认文案，null 表示所有工作区均已保存。 */
        setApiPrompt: (prompt: ApiDiscardPrompt | null): void => {
            ipcRenderer.send("mp:api-prompt", prompt);
        },
        /** @param cb 取消退出或迁移时跳回接口编辑器。
         * @returns 窗口卸载时的退订函数。
         */
        onEditApi: (cb: (action: ApiDiscardAction) => void): (() => void) => {
            const handler = (_event: unknown, action: ApiDiscardAction) => cb(action);
            ipcRenderer.on("mp:edit-api", handler);
            return () => ipcRenderer.removeListener("mp:edit-api", handler);
        },
        setPinned: (v: boolean): void => {
            ipcRenderer.send("mp:set-pinned", v);
        },
        setTopmost: (v: boolean): void => {
            ipcRenderer.send("mp:set-topmost", v);
        },
        setTheme: (theme: "dark" | "light"): void => {
            ipcRenderer.send("mp:set-theme", theme);
        },
        filePathFor: (file: File): string => webUtils.getPathForFile(file),
        mainReady: (): void => ipcRenderer.send("mp:main-ready"),
        onOpenSettings: (cb: () => void): (() => void) => {
            const handler = () => cb();
            ipcRenderer.on("mp:open-settings", handler);
            return () => {
                ipcRenderer.removeListener("mp:open-settings", handler);
            };
        },
        onFocusSearch: (cb: (clip: string | null) => void): (() => void) => {
            const handler = (_e: unknown, clip: string | null) => cb(clip);
            ipcRenderer.on("mp:focus-search", handler);
            return () => ipcRenderer.removeListener("mp:focus-search", handler);
        },
        onRefocusSearch: (cb: () => void): (() => void) => {
            const handler = () => cb();
            ipcRenderer.on("mp:refocus-search", handler);
            return () => ipcRenderer.removeListener("mp:refocus-search", handler);
        },
        onShortcut: (cb: (name: AppShortcut) => void): (() => void) => {
            const handler = (_e: unknown, name: AppShortcut) => cb(name);
            ipcRenderer.on("mp:shortcut", handler);
            return () => ipcRenderer.removeListener("mp:shortcut", handler);
        },
        onWindowHidden: (cb: () => void): (() => void) => {
            const handler = () => cb();
            ipcRenderer.on("mp:window-hidden", handler);
            return () => ipcRenderer.removeListener("mp:window-hidden", handler);
        },
        onWindowShown: (cb: () => void): (() => void) => {
            const handler = () => cb();
            ipcRenderer.on("mp:window-shown", handler);
            return () => ipcRenderer.removeListener("mp:window-shown", handler);
        },
        onWebOpen: (cb: (url: string) => void): (() => void) => {
            const handler = (_e: unknown, url: string) => cb(url);
            ipcRenderer.on("mp:web-open", handler);
            return () => ipcRenderer.removeListener("mp:web-open", handler);
        },
        onPtyEvent: (cb: (e: PtyEvent) => void): (() => void) => {
            const handler = (_e: unknown, ev: PtyEvent) => cb(ev);
            ipcRenderer.on("mp:pty-event", handler);
            return () => ipcRenderer.removeListener("mp:pty-event", handler);
        },
        onAiEvent: (cb: (e: AiEvent) => void): (() => void) => {
            const handler = (_e: unknown, ev: AiEvent) => cb(ev);
            ipcRenderer.on("mp:ai-event", handler);
            return () => ipcRenderer.removeListener("mp:ai-event", handler);
        },
    });
