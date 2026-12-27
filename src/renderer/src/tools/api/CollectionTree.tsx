import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Copy, FilePlus2, Folder, FolderOpen, FolderPlus, Pencil, Trash2 } from "lucide-react";
import type { HttpNode } from "@/api/client";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Spinner } from "@/components/ui/spinner";
import { Toolbar, ToolbarGroup, ToolbarSearch } from "@/components/ui/toolbar";
import { Tree, type TreeDropPosition, type TreeHandle, type TreeNode } from "@/components/ui/tree";
import { useI18n } from "@/i18n/useI18n";
import { TipButton } from "../TipButton";
import type { RequestRun } from "./model";

type TreeData = {
    /** 草稿和已保存节点合并后的显示顺序。 */
    nodes: HttpNode[];
    /** 只有已保存节点可以参与持久化排序。 */
    saved: HttpNode[];
    /** 正在编辑的叶子。 */
    currentId: string;
    /** 变更标记不写入节点数据。 */
    dirty: Set<string>;
    /** 接口树上显示对应请求的进行中状态。 */
    runs: Record<string, RequestRun>;
    /** 提交期间暂停所有结构性编辑。 */
    busy: boolean;
};

type Props = TreeData & {
    /** 单击叶子切换请求。 */
    onSelect: (id: string) => void;
    /** 在指定父目录里开始编辑空白请求。 */
    onNew: (parentId: string | null) => void;
    /** 创建子目录。 */
    onFolder: (parentId: string | null) => void;
    /** 提交行内重命名。 */
    onRename: (node: HttpNode, name: string) => void;
    /** 复制接口或整个文件夹。 */
    onCopy: (node: HttpNode) => void;
    /** 确认删除一个节点及其后代。 */
    onDelete: (node: HttpNode) => void;
    /** 拖到目标前、后或文件夹中。 */
    onMove: (source: string, target: string, position: TreeDropPosition) => void;
};

/** @param props 当前工作区的树和编辑操作。
 * @returns 搜索时显示命中行与祖先，不改变原树排序。
 */
export function CollectionTree(props: Props) {
    // 正文编辑无需重绘整棵树，菜单操作仍应读取最近一次提交到界面的草稿。
    const latest = useRef(props);
    useLayoutEffect(() => {
        latest.current = props;
    });
    const { nodes, saved, dirty, currentId, runs, busy } = props;
    return (
        <TreeView
            latest={latest}
            nodes={nodes}
            saved={saved}
            dirty={dirty}
            currentId={currentId}
            runs={runs}
            busy={busy}
        />
    );
}

/** @param a 上一帧的节点和状态。
 * @param b 当前节点和状态。
 * @returns 只比较影响显示、筛选、排序的字段。
 */
function sameTree(a: TreeData, b: TreeData): boolean {
    if (
        a.saved !== b.saved ||
        a.busy !== b.busy ||
        a.currentId !== b.currentId ||
        a.runs !== b.runs ||
        a.nodes.length !== b.nodes.length
    )
        return false;
    return a.nodes.every((node, i) => {
        const other = b.nodes[i];
        if (node.id !== other.id || a.dirty.has(node.id) !== b.dirty.has(node.id)) return false;
        return (
            node === other ||
            (node.name === other.name &&
                node.parentId === other.parentId &&
                node.request?.method === other.request?.method &&
                node.request?.url === other.request?.url)
        );
    });
}

/** @param props 树上可见内容及操作所需的最新快照。
 * @returns 接口树与右键菜单。
 */
const TreeView = memo(function TreeView({
    nodes,
    saved,
    currentId,
    dirty,
    runs,
    busy,
    latest,
}: TreeData & { /** 让异步菜单读取最新正文和回调。 */ latest: RefObject<Props> }) {
    /** @param id 菜单或重命名命中的节点。
     * @returns 包含所有未保存字段的节点。
     */
    function currentNode(id: string) {
        return latest.current.nodes.find((node) => node.id === id)!;
    }
    const { t } = useI18n();
    const [filter, setFilter] = useState("");
    const [selected, setSelected] = useState(currentId);
    const [contextId, setContextId] = useState("");
    const [expanded, setExpanded] = useState(() => nodes.filter((node) => !node.request).map((node) => node.id));
    const tree = useRef<TreeHandle>(null);
    const keyword = filter.trim().toLowerCase();
    const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const savedIds = useMemo(() => new Set(saved.map((node) => node.id)), [saved]);
    const selectedNode = byId.get(selected);
    const contextNode = byId.get(contextId);

    /** @param node 文件夹内新建子项，选择叶子则在同级新建。
     * @returns 默认的父目录。
     */
    function parentOf(node?: HttpNode) {
        return !node ? null : node.request ? node.parentId : node.id;
    }

    // 保存到折叠的文件夹，或拖入新目录后，让正在编辑的接口仍然可见。
    const parentId = byId.get(currentId)?.parentId;
    useEffect(() => {
        setSelected(currentId);
        const parents: string[] = [];
        let id = parentId;
        while (id) {
            parents.push(id);
            id = byId.get(id)?.parentId;
        }
        if (parents.length) setExpanded((old) => [...new Set([...old, ...parents])]);
    }, [currentId, parentId]);

    const treeNodes = useMemo(() => {
        const entries = new Map<string, TreeNode>();
        for (const node of nodes) {
            entries.set(node.id, {
                id: node.id,
                label: node.name || node.request?.url || t("api.untitled"),
                data: node,
            });
        }
        const roots: TreeNode[] = [];
        for (const node of nodes) {
            const item = entries.get(node.id)!;
            const parent = node.parentId && entries.get(node.parentId);
            if (parent) (parent.children ??= []).push(item);
            else roots.push(item);
        }
        if (!keyword) return roots;
        /** @param item 仅过滤本次显示的树副本。
         * @returns 本节点或其子节点是否命中名称或网址。
         */
        function matches(item: TreeNode): boolean {
            const node = byId.get(item.id)!;
            if (node.name.toLowerCase().includes(keyword) || node.request?.url.toLowerCase().includes(keyword))
                return true;
            item.children = item.children?.filter(matches);
            return !!item.children?.length;
        }
        return roots.filter(matches);
    }, [nodes, keyword, byId, t]);

    /** @param folder 区分新建请求和新建目录。
     * @param node 右键目标或当前选中行。
     */
    function create(folder: boolean, node?: HttpNode) {
        setFilter("");
        if (folder) latest.current.onFolder(parentOf(node));
        else latest.current.onNew(parentOf(node));
    }

    return (
        <aside className="api-collection flex h-full min-w-0 flex-col bg-panel" aria-label={t("api.collection")}>
            <Toolbar className="api-toolbar">
                <strong className="truncate text-xs font-semibold">{t("api.collection")}</strong>
                <ToolbarGroup className="ms-auto gap-0">
                    <TipButton
                        variant="ghost"
                        size="icon"
                        label={t("api.new")}
                        aria-label={t("api.new")}
                        disabled={busy}
                        onClick={() => create(false, selectedNode)}
                    >
                        <FilePlus2 />
                    </TipButton>
                    <TipButton
                        variant="ghost"
                        size="icon"
                        label={t("api.newFolder")}
                        aria-label={t("api.newFolder")}
                        disabled={busy}
                        onClick={() => create(true, selectedNode)}
                    >
                        <FolderPlus />
                    </TipButton>
                </ToolbarGroup>
            </Toolbar>
            <div className="p-2">
                <ToolbarSearch
                    className="w-full"
                    placeholder={t("api.search")}
                    aria-label={t("api.search")}
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                />
            </div>
            <ContextMenu>
                <ContextMenuTrigger
                    asChild
                    onContextMenu={(e) => {
                        const row = (e.target as Element).closest('[role="treeitem"]');
                        const target = row?.querySelector<HTMLElement>("[data-api-node]")?.dataset.apiNode;
                        setContextId(target ?? (e.target === e.currentTarget ? selected : ""));
                    }}
                >
                    <div className="min-h-0 flex-1">
                        {treeNodes.length === 0 ? (
                            <Empty className="h-full gap-1 overflow-auto p-3">
                                <EmptyHeader>
                                    <EmptyMedia className="text-dim-foreground">
                                        <FolderOpen />
                                    </EmptyMedia>
                                    <EmptyTitle>{t(keyword ? "api.noMatch" : "api.emptyTree")}</EmptyTitle>
                                    {!keyword && <EmptyDescription>{t("api.emptyHint")}</EmptyDescription>}
                                </EmptyHeader>
                            </Empty>
                        ) : (
                            <Tree
                                commandRef={tree}
                                nodes={treeNodes}
                                label={t("api.collection")}
                                className="h-full"
                                selectedIds={selected ? [selected] : []}
                                onSelectedChange={([id]) => setSelected(id)}
                                onActivate={(node) => {
                                    if (byId.get(node.id)?.request) latest.current.onSelect(node.id);
                                }}
                                expandedIds={keyword ? [...byId.keys()] : expanded}
                                onExpandedChange={(ids) => {
                                    if (!keyword) setExpanded(ids);
                                }}
                                rowHeight={29}
                                indent={13}
                                indentGuides
                                labels={{
                                    rename: t("api.rename"),
                                    collapse: t("ft.collapse"),
                                    expand: t("ft.expand"),
                                    dragHandle: (name) => t("api.drag") + " " + name,
                                }}
                                rename={{
                                    enabled: !busy,
                                    validate: (value) =>
                                        !value.trim() || value.trim().length > 100 ? t("api.invalidName") : null,
                                    onRename: (item, value) =>
                                        latest.current.onRename(currentNode(item.id), value.trim()),
                                }}
                                dnd={
                                    !keyword && !busy
                                        ? {
                                              reorder: true,
                                              moveInto: true,
                                              canDrop: (drag, target, position) =>
                                                  Boolean(
                                                      savedIds.has(drag.id) &&
                                                      savedIds.has(target.id) &&
                                                      (position !== "inside" || !byId.get(target.id)?.request),
                                                  ),
                                              onMove: (drag, target, position) => {
                                                  if (position === "inside")
                                                      setExpanded((ids) => [...new Set([...ids, target.id])]);
                                                  latest.current.onMove(drag.id, target.id, position);
                                              },
                                          }
                                        : undefined
                                }
                                renderRow={({ node, expanded: open }) => {
                                    const item = byId.get(node.id)!;
                                    const method = item.request?.method;
                                    const run = runs[item.id];
                                    return (
                                        <>
                                            {method ? (
                                                <span className={`api-method api-method-${method}`}>{method}</span>
                                            ) : open ? (
                                                <FolderOpen className="size-4 shrink-0 text-warning" />
                                            ) : (
                                                <Folder className="size-4 shrink-0 text-warning" />
                                            )}
                                            <span className="min-w-0 flex-1 truncate" data-api-node={node.id}>
                                                {node.label}
                                            </span>
                                            {run?.status === "loading" && <Spinner decorative className="size-3" />}
                                            {dirty.has(node.id) && (
                                                <span className="api-dirty" role="img" aria-label={t("api.dirty")} />
                                            )}
                                        </>
                                    );
                                }}
                            />
                        )}
                    </div>
                </ContextMenuTrigger>
                <ContextMenuContent>
                    <ContextMenuItem disabled={busy} onSelect={() => create(false, contextNode)}>
                        <FilePlus2 />
                        {t("api.new")}
                    </ContextMenuItem>
                    <ContextMenuItem disabled={busy} onSelect={() => create(true, contextNode)}>
                        <FolderPlus />
                        {t("api.newFolder")}
                    </ContextMenuItem>
                    {contextNode && (
                        <>
                            <ContextMenuSeparator />
                            <ContextMenuItem disabled={busy} onSelect={() => tree.current?.startRename(contextNode.id)}>
                                <Pencil />
                                {t("api.rename")}
                            </ContextMenuItem>
                            <ContextMenuItem
                                disabled={busy}
                                onSelect={() => {
                                    setFilter("");
                                    latest.current.onCopy(currentNode(contextNode.id));
                                }}
                            >
                                <Copy />
                                {t("api.copy")}
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                                disabled={busy}
                                variant="destructive"
                                onSelect={() => latest.current.onDelete(currentNode(contextNode.id))}
                            >
                                <Trash2 />
                                {t("common.delete")}
                            </ContextMenuItem>
                        </>
                    )}
                </ContextMenuContent>
            </ContextMenu>
        </aside>
    );
}, sameTree);
