import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { FileText, Sheet, Folder, Network, Workflow, PanelsTopLeft } from "lucide-react";
import type { BookKind, BookEntry, BookSaved } from "../../../../main/server/notebookSchemas";
export type {
    BookKind,
    BookEntry,
    BookAction,
    BookDraft,
    BookFile,
    BookVersion,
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
const empty: BookEntry[] = [];
type Index = {
    /** 工作区。 */
    id: number;
    /** 最近一次成功读取的目录，失败时继续保留。 */
    rows: BookEntry[];
    /** 是否需要提示重新加载。 */
    failed: boolean;
};
type Catalog = {
    /** 顶栏与面板共享一份目录。 */
    index?: Index;
    /** 只接受最新请求的结果。 */
    seq: number;
    /** 最后一个使用者离开时释放目录。 */
    listeners: Set<(value: Index) => void>;
};
const catalogs = new Map<number, Catalog>();

/** @param catalog 工作区目录。@param index 需要同步给顶栏与面板的结果。 */
function publish(catalog: Catalog, index: Index) {
    catalog.index = index;
    for (const notify of catalog.listeners) notify(index);
}
/** @param workspaceId 目录结构变更或用户主动重试的工作区。 */
export async function catalogChanged(workspaceId: number) {
    const catalog = catalogs.get(workspaceId);
    if (!catalog) return;
    const seq = ++catalog.seq;
    const result = await api.notebookList(workspaceId).catch(() => null);
    if (seq !== catalog.seq) return;
    publish(catalog, {
        id: workspaceId,
        rows: result?.ok ? result.data : (catalog.index?.rows ?? empty),
        failed: !result?.ok,
    });
}

/** @param ws 工作区。@param id 笔记。@param saved 已保存的关联和更新时间。 */
export function contentSaved(ws: number, id: number, saved: BookSaved) {
    const catalog = catalogs.get(ws);
    const index = catalog?.index;
    if (!catalog || !index) return;
    const links = [...new Set([...saved.links, ...saved.inline])];
    const rows = index.rows.map((n) => (n.id === id ? { ...n, modified: saved.modified, links } : n));
    publish(catalog, { ...index, rows });
}

/** @param workspaceId 当前归属。@returns 与其他使用者共享的本区目录。 */
export function useNotebookIndex(workspaceId: number | null) {
    const [index, setIndex] = useState<Index>();
    useEffect(() => {
        if (workspaceId === null) return;
        let catalog = catalogs.get(workspaceId);
        if (!catalog) {
            catalog = { seq: 0, listeners: new Set() };
            catalogs.set(workspaceId, catalog);
            void catalogChanged(workspaceId);
        }
        catalog.listeners.add(setIndex);
        if (catalog.index) setIndex(catalog.index);
        return () => {
            catalog.listeners.delete(setIndex);
            if (!catalog.listeners.size) catalogs.delete(workspaceId);
        };
    }, [workspaceId]);
    const current = index?.id === workspaceId ? index : undefined;
    return { rows: current?.rows ?? empty, loaded: !!current, failed: current?.failed ?? false };
}
/** @param entries 同区目录索引。@param entry 目标节点。@returns 根目录起的祖先目录列表。 */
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
type Panel = {
    /** 先提交所有输入框。 */
    save: () => Promise<boolean>;
    /** 复查所有已打开的笔记，包含等待其他工作区保存时新打开的笔记。 */
    pending: () => boolean;
};
const bookPanels = new Map<number, Panel>();
let stop: (() => void) | undefined;
/** @param workspaceId 面板归属。@param panel 本区保存和复查入口。@returns 解除退出保护。 */
export function guardPanel(workspaceId: number, panel: Panel) {
    if (!bookPanels.size) stop = window.knock.onBookFlush(() => flushNotebook());
    bookPanels.set(workspaceId, panel);
    return () => {
        bookPanels.delete(workspaceId);
        if (!bookPanels.size) stop?.();
    };
}
/** @param workspaceId 关面板时指定工作区，迁移和退出时覆盖全部工作区。@returns 等待结束后能否关闭。 */
export async function flushNotebook(workspaceId?: number) {
    const panels = () => Array.from(bookPanels).filter(([ws]) => workspaceId === undefined || ws === workspaceId);
    const saved = await Promise.all(panels().map(([, panel]) => panel.save()));
    return saved.every(Boolean) && !panels().some(([, panel]) => panel.pending());
}
