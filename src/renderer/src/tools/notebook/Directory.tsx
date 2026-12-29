import { useEffect, useState, useRef, useMemo } from "react";
import {
    ChevronRight,
    Plus,
    FolderPlus,
    FolderOpen,
    Star,
    Trash2,
    RotateCcw,
    Pencil,
    Copy,
    Pin,
    FolderInput,
    ArrowRight,
    PanelRightClose,
    X,
} from "lucide-react";
import { useI18n } from "@/i18n/useI18n";
import { api } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tree, type TreeNode, type TreeHandle } from "@/components/ui/tree";
import { Toolbar, ToolbarGroup, ToolbarSearch } from "@/components/ui/toolbar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
    ContextMenu,
    ContextMenuTrigger,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuCheckboxItem,
    ContextMenuSub,
    ContextMenuSubTrigger,
    ContextMenuSubContent,
    ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { MenuTrigger, MenuContent, MenuItem } from "@/components/ui/menu";
import { Spinner } from "@/components/ui/spinner";
import { TipButton } from "../TipButton";
import { noteKinds, noteIcons, ancestors, type BookCatalog, type BookEntry } from "./catalog";
import { parentOf, type CreateNote, type Mutate } from "./actions";

type Props = {
    /** 笔记及目录，不含正文。 */
    entries: BookEntry[];
    /** 左侧快捷启动以外的所有可固定位置。 */
    targets: BookCatalog["targets"];
    /** 当前笔记，和树内的焦点分开。 */
    active: number | null;
    /** 右侧对照的笔记。 */
    right: number | null;
    /** 已打开的笔记，切换时保留各自的编辑状态。 */
    openIds: number[];
    /** 有未保存内容的笔记。 */
    dirty: number[];
    /** 在右侧打开或切回单栏。 */
    toggleSplit: (id: number) => void;
    /** 保存并关闭指定笔记。 */
    close: (ids: number[]) => void;
    /** 当前新建位置。 */
    selected: number | null;
    /** 改变树的焦点。 */
    select: (id: number | null) => void;
    /** 需要进入重命名的节点。 */
    naming: number | null;
    /** 消费改名请求。 */
    named: () => void;
    /** 打开指定笔记。 */
    open: (id: number) => void;
    /** 新建到指定目录。 */
    create: CreateNote;
    /** 修改目录。 */
    change: Mutate;
    /** 复制当前快照。 */
    copy: (row: BookEntry) => void;
    /** 删除前确认。 */
    trash: (row: BookEntry) => void;
};

/** @param props 新建入口使用的目标目录。@returns 五种独立的编辑器。 */
function CreateMenu({ parent, create }: { parent: number | null; create: CreateNote }) {
    const { t } = useI18n();
    return (
        <MenuTrigger align="end">
            <Button size="icon" variant="ghost" aria-label={t("book.new")}>
                <Plus />
            </Button>
            <MenuContent>
                {noteKinds.map((kind) => {
                    const Icon = noteIcons[kind];
                    return (
                        <MenuItem key={kind} onSelect={() => create(kind, parent)}>
                            <Icon className={"nb-" + kind} />
                            {t(`book.kind.${kind}`)}
                        </MenuItem>
                    );
                })}
            </MenuContent>
        </MenuTrigger>
    );
}

/** @param target 树内的点击目标。@returns 所在行的笔记标识，空白处没有标识。 */
function rowId(target: EventTarget) {
    const row = (target as Element).closest('[role="treeitem"]');
    return Number(row?.querySelector<HTMLElement>("[data-book-row]")?.dataset.bookRow) || undefined;
}

/** @param props 全局目录操作。@returns 支持检索、排序和固定的笔记树。 */
export function Directory({
    entries,
    active,
    right,
    openIds,
    dirty,
    toggleSplit,
    close,
    selected,
    select,
    naming,
    named,
    open,
    create,
    change,
    copy,
    trash,
    targets,
}: Props) {
    const { t } = useI18n();
    const tree = useRef<TreeHandle>(null);
    const byId = useMemo(() => new Map(entries.map((n) => [n.id, n])), [entries]);
    const [q, setQ] = useState("");
    const [hits, setHits] = useState<number[] | null>(null);
    const [error, setError] = useState(false);
    const [favorites, setFavorites] = useState(true);
    const [trashView, setTrashView] = useState(false);
    const [expanded, setExpanded] = useState<string[]>([]);
    const [menuId, setMenuId] = useState<number>();
    const menu = byId.get(menuId ?? 0),
        current = byId.get(selected ?? 0);
    const parent = parentOf(current?.trashId ? undefined : current);
    const visible = useMemo(() => entries.filter((n) => !n.trashId), [entries]);
    const roots = useMemo(() => {
        const nodes = new Map<number, TreeNode>();
        for (const n of visible) nodes.set(n.id, { id: String(n.id), label: n.title });
        const root: TreeNode[] = [];
        for (const n of visible) {
            const p = nodes.get(n.parentId ?? 0),
                node = nodes.get(n.id)!;
            if (p) (p.children ??= []).push(node);
            else root.push(node);
        }
        return root;
    }, [visible]);
    useEffect(() => {
        if (!q.trim()) return;
        let alive = true;
        setHits(null);
        setError(false);
        const timer = setTimeout(async () => {
            const r = await api.notebookSearch(q.trim()).catch(() => null);
            if (!alive) return;
            setError(!r?.ok);
            setHits(r?.ok ? r.data : []);
        }, 300);
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [q, entries]);
    const focus = byId.get(naming ?? active ?? 0);
    const path = focus
        ? ancestors(entries, focus)
              .map((n) => n.id)
              .join(",")
        : "";
    useEffect(() => {
        if (path) setExpanded((old) => [...new Set([...old, ...path.split(",")])]);
    }, [path]);
    useEffect(() => {
        if (!naming || !byId.has(naming)) return;
        setQ("");
        setTrashView(false);
        const frame = requestAnimationFrame(() => {
            tree.current?.startRename(String(naming));
            named();
        });
        return () => cancelAnimationFrame(frame);
    }, [naming, byId, named]);

    const favoritesList = visible.filter((n) => n.favorite);
    const removed = entries.filter((n) => n.trashId === n.id).sort((a, b) => b.deletedAt! - a.deletedAt!);
    const createAt: CreateNote = (kind, id) => {
        setQ("");
        setTrashView(false);
        create(kind, id);
    };
    /** @param note 右键选中的笔记。@param workspaceId 空值代表左侧快捷启动。@param label 目标栏名称。@returns 允许连续勾选多个位置的菜单项。 */
    function pinTarget(note: BookEntry, workspaceId: number | null, label: string) {
        return (
            <ContextMenuCheckboxItem
                key={workspaceId ?? "sidebar"}
                checked={note.pins.includes(workspaceId)}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(value) =>
                    void change({ action: "pin", id: note.id, workspaceId, value: value === true })
                }
            >
                {label}
            </ContextMenuCheckboxItem>
        );
    }

    /** @param row 搜索结果或收藏。@returns 快速打开行和同名笔记的目录。 */
    function quickRow(row: BookEntry) {
        const Icon = noteIcons[row.kind];
        return (
            <Button
                variant="ghost"
                size="sm"
                type="button"
                key={row.id}
                className="nb-result"
                aria-current={row.id === active ? "page" : undefined}
                onClick={() => open(row.id)}
            >
                <Icon className={"nb-symbol nb-" + row.kind} />
                <span className="min-w-0">
                    <span className="line-clamp-2 wrap-anywhere">{row.title}</span>
                    {q.trim() && (
                        <small>
                            {ancestors(entries, row)
                                .map((n) => n.title)
                                .join(" / ") || t("book.rootName")}
                        </small>
                    )}
                </span>
            </Button>
        );
    }
    return (
        <aside className="nb-nav" aria-label={t("book.directory")}>
            <Toolbar className="nb-bar">
                <strong className="truncate text-control">{t("book.directory")}</strong>
                <ToolbarGroup className="ms-auto gap-0">
                    <TipButton
                        variant="ghost"
                        size="icon"
                        label={t("book.folderNew")}
                        aria-label={t("book.folderNew")}
                        onClick={() => createAt("folder", parent)}
                    >
                        <FolderPlus />
                    </TipButton>
                    <CreateMenu create={createAt} parent={parent} />
                </ToolbarGroup>
            </Toolbar>
            <div className="p-2">
                <ToolbarSearch
                    className="w-full"
                    value={q}
                    aria-label={t("book.search")}
                    placeholder={t("book.search")}
                    onChange={(e) => {
                        setTrashView(false);
                        setQ(e.target.value);
                    }}
                />
            </div>
            {q.trim() ? (
                <div className="nb-result-list">
                    {!hits ? (
                        <Spinner />
                    ) : hits.length === 0 ? (
                        <p>{t(error ? "book.failed" : "book.noMatch")}</p>
                    ) : (
                        hits.map((id) => byId.get(id)).map((n) => (n && !n.trashId ? quickRow(n) : null))
                    )}
                </div>
            ) : trashView ? (
                <div className="nb-result-list">
                    <p>{t("book.binHint")}</p>
                    {!removed.length ? (
                        <p>{t("book.emptyBin")}</p>
                    ) : (
                        removed.map((n) => (
                            <div key={n.id} className="nb-result">
                                <span className="min-w-0 truncate flex-1">
                                    {n.title}
                                    <small>{new Date(n.deletedAt!).toLocaleDateString()}</small>
                                </span>
                                <TipButton
                                    variant="ghost"
                                    size="icon"
                                    label={t("book.restore")}
                                    aria-label={t("book.restore")}
                                    onClick={() =>
                                        void change({ action: "restore", id: n.id }).then((id) => {
                                            if (id) setTrashView(false);
                                        })
                                    }
                                >
                                    <RotateCcw />
                                </TipButton>
                            </div>
                        ))
                    )}
                </div>
            ) : (
                <>
                    <Button
                        variant="ghost"
                        className="mx-1 justify-start px-2"
                        onClick={() => setFavorites(!favorites)}
                        aria-expanded={favorites}
                    >
                        <ChevronRight className={favorites ? "size-3.5 rotate-90" : "size-3.5"} />
                        <Star className={favoritesList.length ? "fill-current text-warning" : ""} />
                        {t("book.favorites")}
                        <Badge variant="secondary" className="ml-auto">
                            {favoritesList.length}
                        </Badge>
                    </Button>
                    {favorites && favoritesList.length > 0 && (
                        <div className="nb-favorites">{favoritesList.map(quickRow)}</div>
                    )}
                    <ContextMenu>
                        <ContextMenuTrigger asChild onContextMenu={(e) => setMenuId(rowId(e.target))}>
                            <div
                                className="nb-tree"
                                onAuxClick={(e) => {
                                    if (e.button !== 1) return;
                                    const id = rowId(e.target);
                                    if (id && openIds.includes(id)) close([id]);
                                }}
                            >
                                {!roots.length ? (
                                    <p>{t("book.none")}</p>
                                ) : (
                                    <Tree
                                        commandRef={tree}
                                        nodes={roots}
                                        label={t("book.directory")}
                                        virtual
                                        className="h-full max-h-none!"
                                        rowHeight={30}
                                        indent={13}
                                        indentGuides
                                        selectedIds={selected ? [String(selected)] : []}
                                        onSelectedChange={(ids) => select(Number(ids[0]) || null)}
                                        expandedIds={expanded}
                                        onExpandedChange={setExpanded}
                                        onActivate={(node) => {
                                            if (byId.get(Number(node.id))?.kind !== "folder") open(Number(node.id));
                                        }}
                                        labels={{
                                            rename: t("book.rename"),
                                            collapse: t("ft.collapse"),
                                            expand: t("ft.expand"),
                                            dragHandle: (name) => t("book.drag") + " " + name,
                                        }}
                                        rename={{
                                            enabled: true,
                                            validate: (v) => (v.trim() ? null : t("book.invalid")),
                                            onRename: (n, v) =>
                                                void change({ action: "rename", id: Number(n.id), title: v.trim() }),
                                        }}
                                        dnd={{
                                            reorder: true,
                                            moveInto: true,
                                            canDrop: (_, target, where) =>
                                                where !== "inside" || byId.get(Number(target.id))?.kind === "folder",
                                            onMove: (source, target, where) => {
                                                const row = byId.get(Number(target.id))!;
                                                const id = Number(source.id);
                                                const parentId = where === "inside" ? row.id : row.parentId;
                                                const siblings = visible.filter(
                                                    (n) => n.parentId === parentId && n.id !== id,
                                                );
                                                const beforeId =
                                                    where === "inside"
                                                        ? null
                                                        : where === "before"
                                                          ? row.id
                                                          : (siblings[siblings.indexOf(row) + 1]?.id ?? null);
                                                if (where === "inside")
                                                    setExpanded((old) => [...new Set([...old, target.id])]);
                                                void change({ action: "move", id, parentId, beforeId });
                                            },
                                        }}
                                        renderRow={({ node, expanded: opened }) => {
                                            const n = byId.get(Number(node.id))!;
                                            const Icon = opened && n.kind === "folder" ? FolderOpen : noteIcons[n.kind];
                                            return (
                                                <>
                                                    <Icon className={"nb-symbol nb-" + n.kind} />
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <span
                                                                className="flex-1 truncate aria-[current=page]:font-medium"
                                                                data-book-row={n.id}
                                                                aria-current={active === n.id ? "page" : undefined}
                                                            >
                                                                {n.title}
                                                            </span>
                                                        </TooltipTrigger>
                                                        <TooltipContent>{n.title}</TooltipContent>
                                                    </Tooltip>
                                                    {n.pins.length > 0 && (
                                                        <Pin className="size-3 text-muted-foreground" />
                                                    )}
                                                    {n.favorite && (
                                                        <Star className="size-3 fill-current text-warning" />
                                                    )}
                                                    {dirty.includes(n.id) && (
                                                        <span
                                                            className="size-1.5 shrink-0 rounded-full bg-primary"
                                                            aria-label={t("book.dirty")}
                                                        />
                                                    )}
                                                    {openIds.includes(n.id) && (
                                                        <TipButton
                                                            variant="ghost"
                                                            size="icon-xs"
                                                            className="hidden text-muted-foreground group-hover/tree-row:inline-flex"
                                                            label={t("book.close")}
                                                            aria-label={t("book.close") + " " + n.title}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                close([n.id]);
                                                            }}
                                                        >
                                                            <X />
                                                        </TipButton>
                                                    )}
                                                </>
                                            );
                                        }}
                                    />
                                )}
                            </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                            {menu && menu.kind !== "folder" && (
                                <>
                                    <ContextMenuItem onSelect={() => toggleSplit(menu.id)}>
                                        {right === menu.id ? <PanelRightClose /> : <ArrowRight />}
                                        {t(right === menu.id ? "book.merge" : "book.right")}
                                    </ContextMenuItem>
                                    <ContextMenuSeparator />
                                </>
                            )}
                            {noteKinds.map((kind) => {
                                const Icon = noteIcons[kind];
                                return (
                                    <ContextMenuItem key={kind} onSelect={() => createAt(kind, parentOf(menu))}>
                                        <Icon className={"nb-" + kind} />
                                        {t(`book.kind.${kind}`)}
                                    </ContextMenuItem>
                                );
                            })}
                            <ContextMenuItem onSelect={() => createAt("folder", parentOf(menu))}>
                                <FolderPlus />
                                {t("book.folderNew")}
                            </ContextMenuItem>
                            {menu && (
                                <>
                                    <ContextMenuSeparator />
                                    <ContextMenuItem onSelect={() => tree.current?.startRename(String(menu.id))}>
                                        <Pencil />
                                        {t("book.rename")}
                                    </ContextMenuItem>
                                    {menu.kind !== "folder" && (
                                        <>
                                            <ContextMenuItem onSelect={() => copy(menu)}>
                                                <Copy />
                                                {t("book.copy")}
                                            </ContextMenuItem>
                                            <ContextMenuItem
                                                onSelect={() =>
                                                    void change({
                                                        action: "favorite",
                                                        id: menu.id,
                                                        value: !menu.favorite,
                                                    })
                                                }
                                            >
                                                <Star />
                                                {t(menu.favorite ? "book.unfavorite" : "book.favorite")}
                                            </ContextMenuItem>
                                            <ContextMenuSub>
                                                <ContextMenuSubTrigger>
                                                    <Pin />
                                                    {t("book.pin")}
                                                </ContextMenuSubTrigger>
                                                <ContextMenuSubContent className="max-h-[min(65vh,26rem)] overflow-y-auto">
                                                    {pinTarget(menu, null, t("menu.moveToSidebar"))}
                                                    {targets.length > 0 && <ContextMenuSeparator />}
                                                    {targets.map((target) => pinTarget(menu, target.id, target.name))}
                                                </ContextMenuSubContent>
                                            </ContextMenuSub>
                                        </>
                                    )}
                                    {menu.parentId !== null && (
                                        <ContextMenuItem
                                            onSelect={() =>
                                                void change({
                                                    action: "move",
                                                    parentId: null,
                                                    id: menu.id,
                                                    beforeId: null,
                                                })
                                            }
                                        >
                                            <FolderInput />
                                            {t("book.root")}
                                        </ContextMenuItem>
                                    )}
                                    {openIds.includes(menu.id) && (
                                        <>
                                            <ContextMenuSeparator />
                                            <ContextMenuItem onSelect={() => close([menu.id])}>
                                                <X />
                                                {t("book.close")}
                                            </ContextMenuItem>
                                            {openIds.length > 1 && (
                                                <>
                                                    <ContextMenuItem
                                                        onSelect={() => close(openIds.filter((id) => id !== menu.id))}
                                                    >
                                                        {t("book.otherClose")}
                                                    </ContextMenuItem>
                                                    <ContextMenuItem onSelect={() => close(openIds)}>
                                                        {t("book.closeAll")}
                                                    </ContextMenuItem>
                                                </>
                                            )}
                                        </>
                                    )}
                                    <ContextMenuSeparator />
                                    <ContextMenuItem variant="destructive" onSelect={() => trash(menu)}>
                                        <Trash2 />
                                        {t("book.toTrash")}
                                    </ContextMenuItem>
                                </>
                            )}
                        </ContextMenuContent>
                    </ContextMenu>
                </>
            )}
            <Button
                variant="ghost"
                active={trashView}
                className="m-1 justify-start px-2"
                onClick={() => {
                    setQ("");
                    setTrashView(!trashView);
                }}
            >
                <Trash2 />
                {t("book.bin")}
                <Badge variant="secondary" className="ml-auto">
                    {removed.length}
                </Badge>
            </Button>
        </aside>
    );
}
