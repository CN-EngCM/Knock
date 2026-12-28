import { useCallback, useContext, useEffect, useRef, useState, type PointerEvent } from "react";
import {
    Columns2,
    PanelLeftOpen,
    PanelLeftClose,
    X,
    PanelRightClose,
    ArrowLeft,
    ArrowRight,
    Pin,
    Star,
    Copy,
    Pencil,
    Trash2,
    RotateCw,
} from "lucide-react";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
    ContextMenu,
    ContextMenuTrigger,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { ConfirmDialog } from "@/components/dialogs/ConfirmDialog";
import { useToastManager } from "@/components/ui/toast";
import { useI18n } from "@/i18n/useI18n";
import { TipButton } from "./TipButton";
import { ToolWorkspaceContext, useToolInput } from "./toolInput";
import { Directory, CreateMenu } from "./notebook/Directory";
import { NotePage, type PageControls } from "./notebook/NotePage";
import {
    noteIcons,
    noteKinds,
    useNotebookIndex,
    catalogChanged,
    guardPanel,
    ancestors,
    type BookEntry,
    type BookKind,
} from "./notebook/catalog";
import { message, parentOf, type Mutate, type CreateNote } from "./notebook/actions";
import "./notebook/notebook.css";

type Tabs = {
    /** 打开顺序，左右两侧共用。 */
    ids: number[];
    /** 左栏内容。 */
    left: number | null;
    /** 右栏内容，空表示单栏。 */
    right: number | null;
    /** 当前键盘操作的目标。 */
    active: number | null;
};
const initial: Tabs = { ids: [], left: null, right: null, active: null };

/** @param props 来自搜索或工作区快捷栏的稳定标识。@returns 当前工作区独立的笔记面板。 */
export default function NotebookTool({ initialInput }: { initialInput?: string | null }) {
    const ws = useContext(ToolWorkspaceContext);
    const input = useToolInput("notebook", initialInput);
    return ws === null ? null : <Notebook key={ws} ws={ws} request={Number(input.text)} seq={input.seq} />;
}

/** @param props 从工具或笔记入口打开的工作区。@returns 目录、标签与编辑器。 */
function Notebook({ ws, request, seq }: { ws: number; request: number; seq: number }) {
    const { t, lang } = useI18n();
    const { toast } = useToastManager();
    const { rows, loaded, failed } = useNotebookIndex(ws);
    const [canPin, setCanPin] = useState(false);
    const [tabs, setTabs] = useState<Tabs>(initial);
    const [selected, select] = useState<number | null>(null);
    const [naming, rename] = useState<number | null>(null);
    const [deleting, trash] = useState<BookEntry>();
    const [collapsed, collapse] = useState(false);
    const [sidebar, setSidebar] = useState<number>();
    const [ratio, setRatio] = useState(50);
    const [dirty, setDirty] = useState<number[]>([]);
    const pages = useRef(new Map<number, PageControls>());
    const consumed = useRef(0);
    const root = useRef<HTMLDivElement>(null);
    const readyRef = useRef<HTMLDivElement>(null);
    const byId = new Map(rows.map((n) => [n.id, n]));
    const opened = tabs.ids.flatMap((id) => {
        const row = byId.get(id);
        return row && !row.trashId ? [row] : [];
    });
    const named = useCallback(() => rename(null), []);
    const changeDirty = useCallback((id: number, value: boolean) => {
        setDirty((old) => (old.includes(id) === value ? old : value ? [...old, id] : old.filter((k) => k !== id)));
    }, []);
    useEffect(() => {
        void api.getWorkspaces().then((r) => {
            if (r.ok) setCanPin(r.data.workspaces.some((w) => w.id === ws && !w.builtin));
        });
    }, [ws]);
    const open = useCallback((id: number) => {
        select(id);
        setTabs((state) => {
            if (state.active === id) return state;
            const ids = state.ids.includes(id) ? state.ids : [...state.ids, id];
            return { ids, left: state.right === id ? state.left : id, right: state.right, active: id };
        });
    }, []);
    useEffect(() => {
        if (!loaded || !seq || consumed.current === seq) return;
        consumed.current = seq;
        const target = rows.find((n) => n.id === request && !n.trashId && n.kind !== "folder");
        if (target) open(target.id);
    }, [rows, loaded, request, seq, open]);
    useEffect(() => {
        const strip = readyRef.current;
        const current = strip?.querySelector('[data-current="true"]');
        if (!strip || !current) return;
        // 拖动目录或调整停靠区也会把当前标签挤出视口。
        const observer = new ResizeObserver(() => current.scrollIntoView({ block: "nearest", inline: "nearest" }));
        observer.observe(strip);
        return () => observer.disconnect();
    }, [tabs.active, opened.length]);

    useEffect(() => {
        const panel = root.current;
        if (!panel) return;
        // 表格的输入框由独立的 React 根挂载，合成键盘事件不一定到达外层组件。
        function shortcut(event: KeyboardEvent) {
            if (event.isComposing || !(event.target instanceof Element)) return;
            const page = event.target.closest<HTMLElement>(".nb-page");
            const id = page ? Number(page.dataset.pageId) : tabs.active;
            if (!id || page?.dataset.side === "hidden" || page?.dataset.preview === "true") return;
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                event.stopPropagation();
                void pages.current.get(id)?.save(true);
            } else if (
                event.key === "F2" &&
                !event.target.closest(".nb-tree,.nb-sheet-editor,.nb-table,.nb-map,input,textarea")
            ) {
                event.preventDefault();
                event.stopPropagation();
                collapse(false);
                rename(id);
            }
        }
        function activate(event: Event) {
            if (!(event.target instanceof Element)) return;
            const page = event.target.closest<HTMLElement>(".nb-page");
            if (page && page.dataset.side !== "hidden" && page.dataset.active !== "true")
                open(Number(page.dataset.pageId));
        }
        panel.addEventListener("keydown", shortcut, true);
        panel.addEventListener("pointerdown", activate, true);
        panel.addEventListener("focusin", activate, true);
        return () => {
            panel.removeEventListener("keydown", shortcut, true);
            panel.removeEventListener("pointerdown", activate, true);
            panel.removeEventListener("focusin", activate, true);
        };
    }, [loaded, failed, tabs.active, open]);

    /** @param ids 需要卸载的笔记。@returns 所有未完成的编辑均已提交。 */
    const safe = useCallback(
        async (ids: number[]) => {
            const saved = await Promise.all(
                ids.map(async (id) => ({ id, ok: await pages.current.get(id)?.save(false) })),
            );
            // 画板仍在响应时，用户可能已回到另一个完成保存的标签继续输入。
            const failure = saved.find((s) => s.ok === false || pages.current.get(s.id)?.pending());
            if (failure) open(failure.id);
            return !failure;
        },
        [open],
    );
    useEffect(
        () =>
            guardPanel(ws, {
                save: () => safe([...pages.current.keys()]),
                pending: () => Array.from(pages.current.values()).some((page) => page.pending()),
            }),
        [ws, safe],
    );

    /** @param ids 已经通过保存检查的标签。 */
    function remove(ids: number[]) {
        setTabs((state) => {
            const keep = state.ids.filter((id) => !ids.includes(id));
            let right = state.right && keep.includes(state.right) ? state.right : null;
            let left =
                state.left && keep.includes(state.left) ? state.left : (keep.filter((k) => k !== right).at(-1) ?? null);
            if (!left && right) {
                left = right;
                right = null;
            }
            const active = state.active && keep.includes(state.active) ? state.active : left;
            return { ids: keep, left, right, active };
        });
        setDirty((old) => old.filter((k) => !ids.includes(k)));
        select((cur) => (cur && ids.includes(cur) ? null : cur));
    }
    /** @param ids 用户要求关闭的标签。 */
    async function close(ids: number[]) {
        if (await safe(ids)) remove(ids);
    }
    const change: Mutate = async (op) => {
        const r = await api.notebookChange({ ...op, workspaceId: ws }).catch(() => null);
        if (!r?.ok) {
            toast({ title: t(message(r?.error)), variant: "error" });
            return;
        }
        void catalogChanged(ws);
        return r.data;
    };
    const create: CreateNote = async (kind, parentId) => {
        const id = await change({ action: "create", parentId, kind, title: t(`book.untitled.${kind}`) });
        if (!id) return;
        if (kind === "folder") {
            collapse(false);
            select(id);
            rename(id);
        } else open(id);
    };
    /** @param n 需要先提交当前编辑的源笔记。 */
    async function duplicate(n: BookEntry) {
        if (!(await safe([n.id]))) return;
        const id = await change({ action: "copy", id: n.id, title: n.title + " " + t("book.suffix") });
        if (id) open(id);
    }
    async function discard() {
        if (!deleting) return;
        const related = opened
            .filter((n) => n.id === deleting.id || ancestors(rows, n).some((parent) => parent.id === deleting.id))
            .map((n) => n.id);
        if (!(await safe(related))) return;
        if (await change({ action: "trash", id: deleting.id })) {
            remove(related);
            select(null);
        }
    }
    function split(id: number) {
        setTabs((state) => ({
            ...state,
            right: id,
            left: state.left === id ? (state.ids.filter((i) => i !== id).at(-1) ?? null) : state.left,
            active: id,
        }));
        select(id);
    }
    function combine(id: number | null) {
        setTabs((state) => ({ ...state, left: id ?? state.right, right: null, active: id ?? state.right }));
    }
    function resizing(e: PointerEvent<HTMLDivElement>, side: boolean) {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const rect = e.currentTarget.parentElement!.getBoundingClientRect();
        const offset = e.clientX - rect.left;
        if (side) setSidebar(Math.max(156, Math.min(400, offset)));
        else setRatio(Math.max(24, Math.min(76, (offset * 100) / rect.width)));
    }
    const current = byId.get(selected ?? 0);
    const parent = parentOf(!current?.trashId ? current : undefined);
    const empty = (
        <Empty className="nb-empty">
            <EmptyHeader>
                <EmptyTitle className="text-readout leading-tight">{t("book.empty")}</EmptyTitle>
                {!collapsed && rows.some((row) => !row.trashId && row.kind !== "folder") && (
                    <EmptyDescription className="text-control">{t("book.hint")}</EmptyDescription>
                )}
            </EmptyHeader>
            <div className="nb-create-list">
                {noteKinds.map((kind: BookKind) => {
                    const Icon = noteIcons[kind];
                    return (
                        <Button key={kind} variant="ghost" data-create={kind} onClick={() => create(kind, parent)}>
                            <span className={"nb-kind nb-" + kind}>
                                <Icon className="size-6" strokeWidth={1.65} />
                            </span>
                            {t(`book.kind.${kind}`)}
                        </Button>
                    );
                })}
            </div>
        </Empty>
    );
    if (!loaded)
        return (
            <div className="grid h-full place-items-center">
                <Spinner />
            </div>
        );
    return (
        <div
            className="nb-root"
            data-notebook={ws}
            data-split={!!tabs.right}
            style={{ "--nb-side": sidebar && sidebar + "px" } as React.CSSProperties}
            ref={root}
        >
            {!collapsed && (
                <>
                    <Directory
                        {...{
                            ws,
                            entries: rows,
                            active: tabs.active,
                            canPin,
                            selected,
                            select,
                            naming,
                            named,
                            open,
                            create,
                            change,
                            copy: duplicate,
                            trash,
                        }}
                    />
                    <div
                        className="nb-divider"
                        role="separator"
                        aria-label={t("book.resize")}
                        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                        onPointerMove={(e) => resizing(e, true)}
                    />
                </>
            )}
            <section className="nb-work">
                {failed && (
                    <div className="flex items-center gap-2 p-2 text-destructive" role="alert">
                        {t("book.catalogError")}
                        <Button size="sm" variant="outline" onClick={() => void catalogChanged(ws)}>
                            <RotateCw />
                            {t("book.retryLoad")}
                        </Button>
                    </div>
                )}
                <Toolbar className="nb-bar">
                    <ToolbarGroup>
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t(collapsed ? "book.expand" : "book.collapse")}
                            aria-label={t(collapsed ? "book.expand" : "book.collapse")}
                            onClick={() => collapse(!collapsed)}
                        >
                            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
                        </TipButton>
                    </ToolbarGroup>
                    <div className="nb-tabs" ref={readyRef}>
                        {opened.map((row) => {
                            const id = row.id,
                                Icon = noteIcons[row.kind];
                            const right = tabs.right === id;
                            return (
                                <ContextMenu key={id}>
                                    <ContextMenuTrigger asChild>
                                        <div
                                            className="nb-tab"
                                            data-current={id === tabs.active}
                                            data-visible={tabs.left === id || right}
                                            data-tab={id}
                                            onAuxClick={(e) => {
                                                if (e.button === 1) void close([id]);
                                            }}
                                        >
                                            <TipButton
                                                variant="ghost"
                                                label={row.title}
                                                aria-current={id === tabs.active ? "page" : undefined}
                                                className="nb-tab-title"
                                                onClick={() => open(id)}
                                                onDoubleClick={() => {
                                                    collapse(false);
                                                    rename(id);
                                                }}
                                            >
                                                <Icon className={"nb-symbol nb-" + row.kind} />
                                                <span className="truncate">{row.title}</span>
                                                {dirty.includes(id) && <i aria-label={t("book.dirty")} />}
                                            </TipButton>
                                            <TipButton
                                                variant="ghost"
                                                size="icon-xs"
                                                className="text-muted-foreground hover:text-foreground"
                                                aria-label={t("common.close") + " " + row.title}
                                                label={t("common.close")}
                                                onClick={() => void close([id])}
                                            >
                                                <X />
                                            </TipButton>
                                        </div>
                                    </ContextMenuTrigger>
                                    <ContextMenuContent>
                                        <ContextMenuItem onSelect={() => (right ? combine(id) : split(id))}>
                                            {right ? <ArrowLeft /> : <ArrowRight />}
                                            {t(right ? "book.left" : "book.right")}
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                            onSelect={() => {
                                                collapse(false);
                                                rename(id);
                                            }}
                                        >
                                            <Pencil />
                                            {t("book.rename")}
                                        </ContextMenuItem>
                                        <ContextMenuItem onSelect={() => void duplicate(row)}>
                                            <Copy />
                                            {t("book.copy")}
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                            onSelect={() =>
                                                void change({ action: "favorite", id, value: !row.favorite })
                                            }
                                        >
                                            <Star />
                                            {t(row.favorite ? "book.unfavorite" : "book.favorite")}
                                        </ContextMenuItem>
                                        {canPin && (
                                            <ContextMenuItem
                                                onSelect={() => void change({ action: "pin", id, value: !row.pinned })}
                                            >
                                                <Pin />
                                                {t(row.pinned ? "book.unpin" : "book.pin")}
                                            </ContextMenuItem>
                                        )}
                                        <ContextMenuSeparator />
                                        <ContextMenuItem onSelect={() => void close([id])}>
                                            <X />
                                            {t("common.close")}
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                            disabled={opened.length === 1}
                                            onSelect={() => void close(tabs.ids.filter((k) => k !== id))}
                                        >
                                            {t("book.otherClose")}
                                        </ContextMenuItem>
                                        <ContextMenuItem onSelect={() => void close(tabs.ids)}>
                                            {t("book.closeAll")}
                                        </ContextMenuItem>
                                        <ContextMenuSeparator />
                                        <ContextMenuItem variant="destructive" onSelect={() => trash(row)}>
                                            <Trash2 />
                                            {t("book.toTrash")}
                                        </ContextMenuItem>
                                    </ContextMenuContent>
                                </ContextMenu>
                            );
                        })}
                    </div>
                    <ToolbarGroup className="ms-auto">
                        <CreateMenu create={create} parent={parent} />
                        {tabs.active && (
                            <TipButton
                                size="icon"
                                variant="ghost"
                                active={!!tabs.right}
                                label={t(tabs.right ? "book.merge" : "book.right")}
                                aria-label={t(tabs.right ? "book.merge" : "book.right")}
                                onClick={() => (tabs.right ? combine(tabs.active) : split(tabs.active!))}
                            >
                                {tabs.right ? <PanelRightClose /> : <Columns2 />}
                            </TipButton>
                        )}
                    </ToolbarGroup>
                </Toolbar>
                <div
                    className="nb-pages"
                    style={{
                        gridTemplateColumns: tabs.right
                            ? `minmax(var(--nb-page-min), ${ratio}fr) 5px minmax(var(--nb-page-min), ${100 - ratio}fr)`
                            : "minmax(0,1fr)",
                    }}
                >
                    {tabs.left === null && empty}
                    {tabs.right !== null && (
                        <div
                            className="nb-divider nb-middle"
                            role="separator"
                            aria-label={t("book.resize")}
                            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                            onPointerMove={(e) => resizing(e, false)}
                        />
                    )}
                    {opened.map((row) => (
                        <NotePage
                            key={row.id}
                            ws={ws}
                            row={row}
                            entries={rows}
                            lang={lang}
                            active={row.id === tabs.active}
                            side={row.id === tabs.left ? "left" : row.id === tabs.right ? "right" : null}
                            controls={pages.current}
                            dirty={changeDirty}
                            open={open}
                            change={change}
                            onRename={() => {
                                collapse(false);
                                rename(row.id);
                            }}
                        />
                    ))}
                </div>
            </section>
            {deleting && (
                <ConfirmDialog
                    open
                    title={t("book.toTrash") + " · " + deleting.title}
                    description={t("book.trashHint")}
                    confirmLabel={t("book.toTrash")}
                    onConfirm={discard}
                    onClose={() => trash(undefined)}
                />
            )}
        </div>
    );
}
