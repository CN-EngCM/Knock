import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { nameCollator } from "@/lib/itemOrder";
import { FileText, Sheet, Folder, Network, Workflow, PanelsTopLeft } from "lucide-react";
import type { BookKind, BookEntry, BookSaved, BookCatalog } from "../../../../main/server/notebookSchemas";
export type {
    BookKind,
    BookEntry,
    BookAction,
    BookDraft,
    BookFile,
    BookVersion,
    BookCatalog,
    BookSaved,
} from "../../../../main/server/notebookSchemas";

export const noteKinds: BookKind[] = ["document", "sheet", "grid", "drawing", "mind"];
export const noteIcons = {
    document: FileText,
    sheet: Sheet,
    grid: PanelsTopLeft,
    drawing: Workflow,
    mind: Network,
    folder: Folder,
};
const empty: BookCatalog = { rows: [], targets: [] };

/** @returns 各窗口各自保存一份轻量目录。读取失败时继续保留已挂载的编辑器。 */
export function useNotebookIndex() {
    const [index, setIndex] = useState<BookCatalog>();
    const [failed, setFailed] = useState(false);
    const sequence = useRef(0);
    const reload = useCallback(async () => {
        const seq = ++sequence.current;
        const result = await api.notebookList().catch(() => null);
        if (seq !== sequence.current) return;
        setFailed(!result?.ok);
        if (result?.ok) setIndex(result.data);
    }, []);
    useEffect(() => {
        const off = window.knock.onBookChanged(reload);
        void reload();
        return () => {
            sequence.current++;
            off();
        };
    }, [reload]);
    useEffect(() => {
        if (!failed) return;
        window.addEventListener("focus", reload);
        return () => window.removeEventListener("focus", reload);
    }, [failed, reload]);
    // 输入时只更新本窗口的关联和时间，主窗口搜索只依赖标题和目录。
    const contentSaved = useCallback((id: number, saved: BookSaved) => {
        const links = [...new Set([...saved.links, ...saved.inline])];
        setIndex(
            (current) =>
                current && {
                    ...current,
                    rows: current.rows.map((n) => (n.id === id ? { ...n, modified: saved.modified, links } : n)),
                },
        );
    }, []);
    return { ...(index ?? empty), loaded: !!index || failed, failed, reload, contentSaved };
}

/** @param entries 笔记目录。@param entry 目标节点。@returns 根目录起的祖先目录列表。 */
export function ancestors(entries: BookEntry[], entry: BookEntry) {
    const parents: BookEntry[] = [];
    let cur: BookEntry | undefined = entry;
    while (cur?.parentId) {
        const id: number = cur.parentId;
        cur = entries.find((n) => n.id === id);
        if (cur) parents.unshift(cur);
    }
    return parents;
}

/** @param entries 全部笔记及目录。@param workspaceId 空值代表左侧全局快捷启动。@returns 当前栏的标题、类型图标和用于区分同名笔记的目录。 */
export function pinnedBooks(entries: BookEntry[], workspaceId: number | null) {
    return entries
        .filter((n) => !n.trashId && n.kind !== "folder" && n.pins.includes(workspaceId))
        .sort((a, b) => nameCollator.compare(a.title, b.title) || a.id - b.id)
        .map((n) => ({
            kind: "notebook" as const,
            id: n.id,
            title: n.title,
            target: ancestors(entries, n)
                .map((parent) => parent.title)
                .join(" / "),
            Icon: noteIcons[n.kind],
        }));
}

export type PinnedBook = ReturnType<typeof pinnedBooks>[number];
