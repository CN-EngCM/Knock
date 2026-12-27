import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { api, type HttpNode, type HttpRequest } from "@/api/client";
import type { TreeDropPosition } from "@/components/ui/tree";
import { useToastManager } from "@/components/ui/toast";
import type { MessageKey } from "@/i18n";
import { useI18n } from "@/i18n/useI18n";
import { usePendingApiSaves } from "./dirty";
import { errorKey, newRequest, sameRequest, subtree, withoutIds } from "./model";

/** @param workspaceId 本面板所属工作区。
 * @param release 删除节点时释放对应发送任务与响应。
 * @returns 已保存的集合、每个叶子的独立草稿和当前选择。
 */
export function useCollection(workspaceId: number, release: (ids: Set<string>) => void) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const [saved, setSaved] = useState<HttpNode[] | null>(null);
    const [drafts, setDrafts] = useState<Record<string, HttpNode>>({});
    const [blank, setBlank] = useState(() => newRequest(null));
    const [selected, setSelected] = useState("");
    const [naming, setNaming] = useState<HttpNode | null>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [savingId, setSavingId] = useState<string | null>(null);
    const [queued, setQueued] = useState<HttpNode[]>([]);
    const [saveError, setSaveError] = useState<MessageKey | null>(null);
    const busy = savingId !== null;
    const [error, setError] = useState<MessageKey | null>(null);
    const [attempt, setAttempt] = useState(0);
    usePendingApiSaves(busy || (queued.length > 0 && !naming));

    useEffect(() => {
        let active = true;
        setError(null);
        void api
            .httpCollection(workspaceId)
            .then((result) => {
                if (!active) return;
                if (result.ok) setSaved(result.data);
                else setError(errorKey(result.error));
            })
            .catch(() => {
                if (active) setError("toast.error");
            });
        return () => {
            active = false;
        };
    }, [workspaceId, attempt]);

    const dirty = useMemo(() => new Set(Object.keys(drafts)), [drafts]);
    const nodes = useMemo(() => {
        const remaining = new Map(Object.entries(drafts));
        const list = (saved ?? []).map((node) => {
            const draft = remaining.get(node.id);
            remaining.delete(node.id);
            // 改名和拖动只提交树的元数据，编辑器仍然使用未保存的请求内容。
            return draft ? { ...node, request: draft.request } : node;
        });
        return list.concat([...remaining.values()]);
    }, [drafts, saved]);
    const current = nodes.find((node) => node.id === selected && node.request) ?? blank;
    const deleting = deleteId ? nodes.find((node) => node.id === deleteId) : undefined;
    const canSave = dirty.has(current.id);

    /** @param next 此次要提交的已保存节点，不能直接写入包含其他接口草稿的显示树。
     * @param id 保存请求时记录叶子标识，调整目录只提交结构。
     * @returns 写入成功才更新内存基线。
     */
    async function persist(next: HttpNode[], id = "tree"): Promise<boolean> {
        if (busy || !saved) return false;
        setSavingId(id);
        setSaveError(null);
        try {
            const result = await api.httpSave(workspaceId, next);
            if (!result.ok) {
                setSaveError(errorKey(result.error));
                return false;
            }
            setSaved(next);
            return true;
        } catch {
            setSaveError("api.saveFailed");
            return false;
        } finally {
            setSavingId(null);
        }
    }

    /** @param parentId 新请求在首次保存时预选的文件夹。 */
    function start(parentId: string | null) {
        setBlank(newRequest(parentId));
        setSelected("");
    }

    /** @param changes 仅更新选中叶子的草稿。 */
    function edit(changes: Partial<HttpRequest>) {
        if (!current.request) return;
        const request = { ...current.request, ...changes };
        // 未命名接口以空白请求为基线。手动改名和复制产生的草稿即使内容为空也要保留。
        const base = current.name ? saved?.find((node) => node.id === current.id)?.request : blank.request;
        const awaitingSave = savingId === current.id || queued.some((node) => node.id === current.id);
        if (base && !awaitingSave && sameRequest(base, request)) {
            const ids = new Set([current.id]);
            if (!current.name) {
                // 从其他草稿切回来后，清空仍在原目录继续编辑。消失的节点不再持有响应。
                setBlank({ ...current, request });
                release(ids);
            }
            setDrafts((old) => withoutIds(old, ids));
        } else {
            setDrafts((old) => ({ ...old, [current.id]: { ...current, request } }));
        }
        setSelected(current.id);
    }

    /** @param node 已填写名称和目标目录的请求或文件夹。
     * @returns 仅在写入成功后关闭命名对话框。
     */
    async function saveNode(node: HttpNode) {
        if (!saved) return;
        const exists = saved.some((item) => item.id === node.id);
        const next = exists ? saved.map((item) => (item.id === node.id ? node : item)) : [...saved, node];
        if (!(await persist(next, node.id))) return;
        if (node.request && !exists) setSelected(node.id);
        setNaming(null);
        toast({ title: t("api.saved").replace("{name}", () => node.name), variant: "success" });
    }

    /** 只保存点击时的当前接口快照，取消命名或写入失败时保留草稿。 */
    function save() {
        if (!saved || !canSave) return;
        if (busy) {
            // 只排队用户明确点过保存的快照，不能连带保存后来继续输入的内容。
            setQueued((old) => [...old.filter((node) => node.id !== current.id), current]);
        } else if (saved.some((node) => node.id === current.id)) void saveNode(current);
        else setNaming(current);
    }

    // 整棵树一次提交。上一笔完成后，下一笔必须从最新的树合并自己那片叶子。
    useEffect(() => {
        if (busy || !saved || !queued.length || naming) return;
        const [node, ...rest] = queued;
        setQueued(rest);
        const stored = saved.find((item) => item.id === node.id);
        if (stored) void saveNode({ ...stored, request: node.request });
        else if (drafts[node.id]) setNaming(node);
    }, [busy, saved, queued, naming]);

    // 连续保存 A、B 后又输入 A，首个回包和草稿相同，但最终落库的是 B。
    // 等所有明确提交的快照写完，才能按最终结果移除草稿。
    useLayoutEffect(() => {
        if (busy || queued.length || !saved) return;
        setDrafts((old) => {
            const clean = new Set<string>();
            for (const node of saved) {
                const draft = old[node.id]?.request;
                if (node.request && draft && sameRequest(node.request, draft)) clean.add(node.id);
            }
            return clean.size ? withoutIds(old, clean) : old;
        });
    }, [busy, queued, saved]);

    /** @param id 右键或 F2 选中的节点标识。
     * @param name 已校验的新名称。
     */
    function rename(id: string, name: string) {
        const node = nodes.find((item) => item.id === id);
        if (!saved || !node || name === node.name) return;
        if (!saved.some((item) => item.id === id)) {
            setDrafts((old) => ({ ...old, [id]: { ...node, name } }));
            return;
        }
        void persist(saved.map((item) => (item.id === id ? { ...item, name } : item)));
    }

    /** @param source 拖动节点标识。
     * @param target 放置目标标识。
     * @param position 插入相邻位置或移入文件夹。
     */
    function move(source: string, target: string, position: TreeDropPosition) {
        if (!saved) return;
        const node = saved.find((item) => item.id === source);
        const next = saved.filter((item) => item.id !== source);
        const index = next.findIndex((item) => item.id === target);
        if (!node || index < 0) return;
        const parentId = position === "inside" ? target : next[index].parentId;
        const at = position === "inside" ? next.length : index + (position === "after" ? 1 : 0);
        next.splice(at, 0, { ...node, parentId });
        void persist(next);
    }

    /** @param source 复制文件夹时仅复制已保存的子项，单个正在编辑的请求则建立独立草稿。
     * @returns 完成复制后选中新的请求，文件夹保留原选择。
     */
    async function copy(source: string) {
        const node = nodes.find((item) => item.id === source);
        if (!saved || !node) return;
        const name = ((node.name || t("api.untitled")).slice(0, 92) + " " + t("api.copySuffix")).slice(0, 100);
        const id = crypto.randomUUID();
        if (node.request && dirty.has(node.id)) {
            setDrafts((old) => ({ ...old, [id]: { ...node, id, name } }));
            setSelected(id);
            return;
        }
        const children = subtree(saved, node.id);
        const copies = new Map([...children].map((key) => [key, key === node.id ? id : crypto.randomUUID()]));
        const added = saved
            .filter((item) => children.has(item.id))
            .map((item) => ({
                ...item,
                id: copies.get(item.id)!,
                parentId: item.id === node.id ? item.parentId : copies.get(item.parentId!)!,
                name: item.id === node.id ? name : item.name,
            }));
        if ((await persist([...saved, ...added])) && node.request) setSelected(id);
    }

    /** @returns 删除成功后才释放请求和草稿，写入失败时保留原树。 */
    async function remove() {
        if (!deleting || !saved) return;
        const ids = subtree(nodes, deleting.id);
        const next = saved.filter((node) => !ids.has(node.id));
        if (next.length !== saved.length && !(await persist(next))) return;
        release(ids);
        setDrafts((old) => withoutIds(old, ids));
        if (ids.has(current.id) || (blank.parentId && ids.has(blank.parentId))) {
            setBlank(newRequest(null));
            if (ids.has(current.id)) setSelected("");
        }
        setDeleteId(null);
        toast({ title: t("toast.deleted"), variant: "success" });
    }

    return {
        saved,
        nodes,
        current,
        dirty,
        busy,
        canSave,
        saveError,
        error,
        retry: () => setAttempt((value) => value + 1),
        start,
        edit,
        select: setSelected,
        save,
        naming,
        setNaming,
        saveNode,
        rename,
        move,
        copy,
        deleting,
        setDeleteId,
        remove,
    };
}
