import { useEffect, useState, useRef, useMemo, type KeyboardEvent } from "react";
import {
    ChevronRight,
    CornerDownLeft,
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
import { formatShortcut } from "@/lib/shortcut";
import { api } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tree, type TreeNode, type TreeHandle } from "@/components/ui/tree";
import { Toolbar, ToolbarGroup, ToolbarSearch } from "@/components/ui/toolbar";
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
import { parentOf, titleError, type CreateNote, type Mutate } from "./actions";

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
    /** 从搜索或收藏进入笔记，并把输入焦点交给目标页。 */
    openResult: (id: number) => void;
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
    openResult,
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
    const query = q.trim();
    const [hits, setHits] = useState<number[] | null>(null);
    const [error, setError] = useState(false);
    const [retry, setRetry] = useState(0);
    const [focused, setFocused] = useState(false);
    const [cursor, setCursor] = useState<number>();
    const enterPending = useRef(false);
    const [favorites, setFavorites] = useState(true);
    const [trashView, setTrashView] = useState(false);
    const [expanded, setExpanded] = useState<string[]>([]);
    const [treeActive, setTreeActive] = useState<string | null>(null);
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
        if (!query) return;
        let alive = true;
        const timer = setTimeout(async () => {
            const r = await api.notebookSearch(query).catch(() => null);
            if (!alive) return;
            setError(!r?.ok);
            setHits((previous) => {
                if (!r?.ok) return [];
                if (!previous) return r.data;
                // 检索按修改时间排序。同一次搜索只增减匹配项，避免自动保存把正在看的行移到顶部。
                const matches = new Set(r.data);
                const known = new Set(previous);
                return [...previous.filter((id) => matches.has(id)), ...r.data.filter((id) => !known.has(id))];
            });
            // 快速输入后直接回车，只打开这次查询的首条结果。
            if (enterPending.current && r?.ok && r.data.length) openResult(r.data[0]);
            enterPending.current = false;
        }, 160);
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [query, entries, retry, openResult]);
    const results = (query && hits ? hits : []).flatMap((id) => {
        const row = byId.get(id);
        return row && !row.trashId ? [row] : [];
    });
    const index = Math.max(
        0,
        results.findIndex((n) => n.id === cursor),
    );
    const highlighted = focused && query ? results[index]?.id : undefined;
    useEffect(() => {
        if (highlighted) document.getElementById(`nb-hit-${highlighted}`)?.scrollIntoView({ block: "nearest" });
    }, [highlighted, index]);
    /** @param e 方向键只移动候选行，输入法选词不触发打开。 */
    function searchKey(e: KeyboardEvent<HTMLInputElement>) {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
            e.preventDefault();
            setQ("");
            enterPending.current = false;
            if (active && selected === active) openResult(active);
            else if (selected && !trashView)
                requestAnimationFrame(() =>
                    document.querySelector<HTMLElement>(".nb-tree [role=tree]")?.focus({ preventScroll: true }),
                );
            else e.currentTarget.blur();
        } else if (query && e.key === "Enter") {
            e.preventDefault();
            if (!hits) enterPending.current = true;
            else if (highlighted) openResult(highlighted);
        } else if (query && results.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            const next = index + (e.key === "ArrowDown" ? 1 : -1);
            setCursor(results[Math.max(0, Math.min(next, results.length - 1))].id);
        }
    }
    const focus = byId.get(naming ?? active ?? 0);
    const path = focus
        ? ancestors(entries, focus)
              .map((n) => n.id)
              .join(",")
        : "";
    useEffect(() => {
        if (path) setExpanded((old) => [...new Set([...old, ...path.split(",")])]);
    }, [path, focus?.id]);
    // 虚拟树在可见时才能定位。搜索期间保留原来的行，退出搜索后再定位新打开的笔记。
    const treeTarget = selected && byId.has(selected) ? String(selected) : null;
    useEffect(() => {
        if (!query && !trashView) setTreeActive(treeTarget);
    }, [query, trashView, treeTarget]);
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
    const favoriteNames = new Map<string, number>();
    for (const n of favoritesList) favoriteNames.set(n.title, (favoriteNames.get(n.title) ?? 0) + 1);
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

    /** @param row 搜索结果或收藏。@param hit 是否参与本次搜索。@returns 快速打开行和同名笔记的目录。 */
    function quickRow(row: BookEntry, hit: boolean) {
        const Icon = noteIcons[row.kind];
        const location =
            hit || (favoriteNames.get(row.title) ?? 0) > 1
                ? ancestors(entries, row)
                      .map((n) => n.title)
                      .join(" / ") || t("book.rootName")
                : "";
        return (
            <Button
                variant="ghost"
                size="sm"
                type="button"
                key={row.id}
                className="nb-result"
                id={hit ? `nb-hit-${row.id}` : undefined}
                role={hit ? "option" : undefined}
                tabIndex={hit ? -1 : undefined}
                aria-selected={hit ? highlighted === row.id : undefined}
                aria-current={row.id === active ? "page" : undefined}
                title={location ? row.title + " · " + location : row.title}
                onClick={() => {
                    if (hit) setCursor(row.id);
                    openResult(row.id);
                }}
            >
                <Icon className={"nb-symbol nb-" + row.kind} />
                <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 wrap-anywhere">{row.title}</span>
                    {location && <small>{location}</small>}
                </span>
                {hit && (
                    <CornerDownLeft
                        className={highlighted === row.id ? "size-3.5 text-muted-foreground" : "invisible size-3.5"}
                    />
                )}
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
                    role="combobox"
                    id="nb-search"
                    aria-expanded={!!query && results.length > 0}
                    aria-controls={query && results.length ? "nb-search-results" : undefined}
                    aria-activedescendant={highlighted ? `nb-hit-${highlighted}` : undefined}
                    aria-autocomplete="list"
                    aria-label={t("book.search")}
                    placeholder={t("book.search")}
                    title={t("book.search") + " · " + formatShortcut("mod+shift+f")}
                    onKeyDown={searchKey}
                    onFocus={(e) => {
                        setFocused(true);
                        // 目录改名失焦提交后会把焦点还给树。用户已转到搜索时，继续让搜索框接收按键。
                        if (e.relatedTarget instanceof Element && e.relatedTarget.matches(".nb-tree input")) {
                            const search = e.target;
                            requestAnimationFrame(() => {
                                if (document.activeElement?.matches(".nb-tree [role=tree]")) search.focus();
                            });
                        }
                    }}
                    onBlur={() => {
                        enterPending.current = false;
                        setFocused(false);
                    }}
                    onChange={(e) => {
                        // 改搜索词时才清空候选，正文自动保存引起的刷新保留列表位置。
                        if (e.target.value.trim() !== query) {
                            setHits(null);
                            setCursor(undefined);
                            enterPending.current = false;
                        }
                        setTrashView(false);
                        setQ(e.target.value);
                    }}
                />
            </div>
            {query ? (
                <div
                    className="nb-result-list"
                    id="nb-search-results"
                    role={results.length ? "listbox" : undefined}
                    aria-label={t("search.results")}
                    aria-busy={!hits}
                >
                    {!hits ? (
                        <Spinner label={t("common.loading")} />
                    ) : error ? (
                        <>
                            <p role="alert">{t("book.failed")}</p>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                    setHits(null);
                                    setRetry((v) => v + 1);
                                    document.getElementById("nb-search")?.focus();
                                }}
                            >
                                {t("book.searchRetry")}
                            </Button>
                        </>
                    ) : !results.length ? (
                        <p role="status">{t("book.noMatch")}</p>
                    ) : (
                        results.map((n) => quickRow(n, true))
                    )}
                </div>
            ) : null}
            {trashView ? (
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
                <div className={query ? "hidden" : "contents"}>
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
                        <div className="nb-favorites">{favoritesList.map((n) => quickRow(n, false))}</div>
                    )}
                    <ContextMenu>
                        <ContextMenuTrigger asChild onContextMenu={(e) => setMenuId(rowId(e.target))}>
                            <div
                                className="nb-tree"
                                onKeyDownCapture={(e) => {
                                    if (e.nativeEvent.isComposing) e.stopPropagation();
                                }}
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
                                        activeId={treeActive}
                                        onActiveChange={setTreeActive}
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
                                            validate: (v, n) => {
                                                const error = titleError(visible, byId.get(Number(n.id))!, v);
                                                // 虚拟树行高固定，校验提示只占一行。
                                                if (!error) return null;
                                                return t(
                                                    error === "book.invalid" ? "book.treeEmpty" : "book.treeTaken",
                                                );
                                            },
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
                                                    <span
                                                        className="flex-1 truncate aria-[current=page]:font-medium"
                                                        data-book-row={n.id}
                                                        aria-current={active === n.id ? "page" : undefined}
                                                    >
                                                        {n.title}
                                                    </span>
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
                                                        <Button
                                                            variant="ghost"
                                                            size="icon-xs"
                                                            className="hidden text-muted-foreground group-hover/tree-row:inline-flex"
                                                            aria-label={t("book.close") + " " + n.title}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                close([n.id]);
                                                            }}
                                                        >
                                                            <X />
                                                        </Button>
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
                </div>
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
