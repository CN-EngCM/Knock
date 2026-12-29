import { useLayoutEffect } from "react";
import { useI18n } from "@/i18n/useI18n";

// 主窗口只需要知道哪些面板不能直接关闭，不持有接口内容或响应。
const dirtyWorkspaces = new Map<number, () => void>();
const pendingSaves = new Set<Promise<void>>();

/** @param pending 当前工作区有正在写入或排队的保存操作。 */
export function usePendingApiSaves(pending: boolean): void {
    useLayoutEffect(() => {
        if (!pending) return;
        let finish: () => void;
        const task = new Promise<void>((resolve) => {
            finish = resolve;
        });
        pendingSaves.add(task);
        return () => {
            pendingSaves.delete(task);
            finish();
        };
    }, [pending]);
}

/** @returns 迁移时等各面板发送完已排队的快照，主进程才能备份完整数据。 */
export async function waitForApiSaves(): Promise<void> {
    await Promise.all(pendingSaves);
}

/** @param workspaceId 面板归属。
 * @returns 这个工作区是否有需要确认的修改。
 */
export function hasApiEdits(workspaceId: number): boolean {
    return dirtyWorkspaces.has(workspaceId);
}

/** @param preferred 优先定位到当前工作区的草稿。
 * @returns 需要激活的工作区，所有修改已保存时不切换。
 */
export function selectApiDraft(preferred: number | null) {
    const id = preferred !== null && dirtyWorkspaces.has(preferred) ? preferred : dirtyWorkspaces.keys().next().value;
    if (id !== undefined) dirtyWorkspaces.get(id)?.();
    return id;
}

/** @param workspaceId 面板归属。
 * @param currentId 优先继续编辑当前接口。
 * @param dirty 每次修改后生成的未保存接口集合。
 * @param select 返回编辑时选择该接口。
 */
export function useApiEditGuard(
    workspaceId: number,
    currentId: string,
    dirty: ReadonlySet<string>,
    select: (id: string) => void,
): void {
    const { t, lang } = useI18n();
    const draftId = dirty.has(currentId) ? currentId : dirty.values().next().value;
    const hasDraft = !!draftId;
    useLayoutEffect(() => {
        if (!draftId) return;
        dirtyWorkspaces.set(workspaceId, () => select(draftId));
        // 等待笔记保存期间，同一接口的新输入也需要重新确认。仅传提示文案，不发送草稿内容。
        window.knock.setApiPrompt({
            title: t("api.discardTitle"),
            message: t("api.discardExit"),
            cancel: t("api.return"),
            discard: t("api.discard"),
        });
    }, [workspaceId, draftId, dirty, select, lang]);
    // 普通输入期间始终保留保护，只有本工作区已无草稿或面板卸载时才撤销。
    useLayoutEffect(() => {
        if (!hasDraft) return;
        return () => {
            dirtyWorkspaces.delete(workspaceId);
            if (!dirtyWorkspaces.size) window.knock.setApiPrompt(null);
        };
    }, [workspaceId, hasDraft]);
}
