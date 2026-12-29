import { api } from "@/api/client";
import { useI18n } from "@/i18n/useI18n";
import { useToastManager } from "@/components/ui/toast";
import { ContextMenuContent, ContextMenuItem } from "@/components/ui/context-menu";
import { message } from "@/tools/notebook/actions";

type Props = {
    /** 快捷方式指向的笔记。 */
    id: number;
    /** 空值只取消左侧快捷启动的固定。 */
    workspaceId: number | null;
};

/** @param props 当前快捷入口。@returns 原笔记的编辑和删除操作仅在笔记窗口提供。 */
export function PinnedBookMenu({ id, workspaceId }: Props) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    async function unpin() {
        const result = await api.notebookChange({ workspaceId, id, action: "pin", value: false }).catch(() => null);
        if (!result?.ok) toast({ title: t(message(result?.error)), variant: "error" });
    }
    return (
        <ContextMenuContent>
            <ContextMenuItem onSelect={() => window.knock.openBook(id)}>{t("book.open")}</ContextMenuItem>
            <ContextMenuItem onSelect={() => void unpin()}>{t("book.unpin")}</ContextMenuItem>
        </ContextMenuContent>
    );
}
