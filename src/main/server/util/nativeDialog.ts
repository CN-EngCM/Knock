import { BrowserWindow, dialog } from "electron";
import type { ApiDiscardAction, ApiDiscardPrompt } from "../schemas";

// ── 原生对话框抑制计数 ──
// 主窗口「失焦自动隐藏」（src/main/app.ts 的 blur 处理）与原生对话框互斥：
// 文件/目录选择框打开的瞬间主窗口必然失焦，不抑制会被自动藏到弹窗后面。
// 多个原生对话框重叠时，最后一个关闭后才恢复失焦隐藏。
let count = 0;

/** 包住一次原生对话框调用：在框存活期间 nativeDialogOpen() 为真 */
export async function withNativeDialog<T>(fn: () => Promise<T>): Promise<T> {
    count++;
    try {
        return await fn();
    } finally {
        count--;
    }
}

/** blur 自动隐藏的判定用：当前是否有原生对话框在场 */
export function nativeDialogOpen(): boolean {
    return count > 0;
}

type Prompt = ApiDiscardPrompt & {
    /** 用户取消退出或迁移后，应定位到尚未保存的接口。 */
    onEdit: (action: ApiDiscardAction) => void;
};
let apiPrompt: Prompt | null = null;

/** @param prompt 由界面按当前语言提供的标题、说明、取消和放弃按钮。只接收主窗口的消息。 */
export function setApiPrompt(prompt: Prompt | null): void {
    apiPrompt = prompt;
}

/** @returns 当前待确认的接口草稿提示，供异步保存结束后核对是否多了新的草稿。 */
export function currentApiPrompt() {
    return apiPrompt;
}

/** 退出事件必须当场决定是否取消，数据目录迁移也要在复制数据库前完成确认。
 * @param action 引发确认的操作，供返回编辑时恢复界面。
 * @returns 没有未保存的接口，或用户明确选择放弃。
 */
export function confirmApiDiscard(action: ApiDiscardAction): boolean {
    if (!apiPrompt) return true;
    const { title, message, cancel, discard, onEdit } = apiPrompt;
    const parent = BrowserWindow.getFocusedWindow();
    const options = {
        type: "warning" as const,
        title,
        message,
        buttons: [cancel, discard],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
    };
    const choice = parent ? dialog.showMessageBoxSync(parent, options) : dialog.showMessageBoxSync(options);
    if (choice !== 1) onEdit(action);
    return choice === 1;
}
