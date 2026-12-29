import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { PanelLeftOpen, PanelLeftClose, PanelRightClose, RotateCw } from "lucide-react";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/dialogs/ConfirmDialog";
import { useToastManager } from "@/components/ui/toast";
import { useI18n } from "@/i18n/useI18n";
import { TipButton } from "./TipButton";
import { Directory } from "./notebook/Directory";
import { NotePage, type PageControls } from "./notebook/NotePage";
import { noteIcons, noteKinds, useNotebookIndex, ancestors, type BookEntry, type BookKind } from "./notebook/catalog";
import { message, parentOf, type Mutate, type CreateNote } from "./notebook/actions";
import "./notebook/notebook.css";

type OpenNotes = {
    /** 打开顺序，左右两侧共用。 */
    ids: number[];
    /** 左栏内容。 */
    left: number | null;
    /** 右栏内容，空表示单栏。 */
    right: number | null;
    /** 当前键盘操作的目标。 */
    active: number | null;
};
const initial: OpenNotes = { ids: [], left: null, right: null, active: null };

/** @returns 独立窗口中的全局笔记目录和编辑器。 */
export default function NotebookTool() {
    const { t, lang } = useI18n();
    const { toast } = useToastManager();
    const { rows, targets, loaded, failed, reload, contentSaved } = useNotebookIndex();
    const [request, setRequest] = useState<number>();
    const [notes, setNotes] = useState<OpenNotes>(initial);
    const [selected, select] = useState<number | null>(null);
    const [naming, rename] = useState<number | null>(null);
    const [deleting, trash] = useState<BookEntry>();
    const [collapsed, collapse] = useState(false);
    const [sidebar, setSidebar] = useState<number>();
    const [ratio, setRatio] = useState(50);
    const [dirty, setDirty] = useState<number[]>([]);
    const pages = useRef(new Map<number, PageControls>());
    const root = useRef<HTMLDivElement>(null);
    const byId = new Map(rows.map((n) => [n.id, n]));
    const opened = notes.ids.flatMap((id) => {
        const row = byId.get(id);
        return row && !row.trashId ? [row] : [];
    });
    const named = useCallback(() => rename(null), []);
    const changeDirty = useCallback((id: number, value: boolean) => {
        setDirty((old) => (old.includes(id) === value ? old : value ? [...old, id] : old.filter((k) => k !== id)));
    }, []);
    const open = useCallback((id: number) => {
        select(id);
        setNotes((state) => {
            if (state.active === id) return state;
            const ids = state.ids.includes(id) ? state.ids : [...state.ids, id];
            return { ids, left: state.right === id ? state.left : id, right: state.right, active: id };
        });
    }, []);
    useLayoutEffect(() => {
        if (!loaded || failed || !request) return;
        const target = rows.find((n) => n.id === request && !n.trashId && n.kind !== "folder");
        if (!target) {
            toast({ title: t("book.unavailable"), variant: "error" });
        } else {
            open(target.id);
            if (notes.active !== target.id) return;
            // 两栏都能接收键盘输入。先等目标页显示，再把光标移出旧分栏。
            const page = root.current?.querySelector<HTMLElement>(`.nb-page[data-page-id="${target.id}"]`);
            const editor = page?.querySelector<HTMLElement>(
                '.nb-surface:not([hidden]) :is(.ProseMirror[contenteditable="true"], iframe)',
            );
            (editor ?? page)?.focus({ preventScroll: true });
        }
        setRequest(undefined);
    }, [rows, loaded, failed, request, notes.active, open, toast, t]);
    useEffect(() => {
        const panel = root.current;
        if (!panel) return;
        // 表格的输入框由独立的 React 根挂载，合成键盘事件不一定到达外层组件。
        function shortcut(event: KeyboardEvent) {
            if (event.isComposing || !(event.target instanceof Element)) return;
            const page = event.target.closest<HTMLElement>(".nb-page");
            const id = page ? Number(page.dataset.pageId) : notes.active;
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
    }, [loaded, failed, notes.active, open]);

    /** @param ids 需要卸载的笔记。@returns 所有未完成的编辑均已提交。 */
    const safe = useCallback(
        async (ids: number[]) => {
            const saved = await Promise.all(
                ids.map(async (id) => ({ id, ok: await pages.current.get(id)?.save(false) })),
            );
            // 等待慢写时，用户可能已回到另一篇完成保存的笔记继续输入。
            const failure = saved.find((s) => s.ok === false || pages.current.get(s.id)?.pending());
            if (failure) open(failure.id);
            return !failure;
        },
        [open],
    );
    useEffect(
        () =>
            window.book.onFlush(async (pause) => {
                // 画板文字结束编辑后才上报。先等待其他页面，暂停输入后再收齐所有画板的最后一笔。
                const other = [...pages.current].filter(([, page]) => page.kind !== "drawing").map(([id]) => id);
                if (!(await safe(other)) || !pause()) return false;
                const drawings = [...pages.current].filter(([, page]) => page.kind === "drawing").map(([id]) => id);
                if (drawings.length && !(await safe(drawings))) return false;
                // 保存过程中可以从主窗口打开另一篇笔记并继续输入。
                for (const [id, page] of pages.current) {
                    if (page.pending()) {
                        open(id);
                        return false;
                    }
                }
                return true;
            }),
        [open, safe],
    );
    useEffect(
        () =>
            window.book.onOpen((id) => {
                // 目录加载或重试期间，键入内容也不能误入上一次编辑的笔记。
                const previous = document.activeElement;
                if (
                    previous instanceof HTMLElement &&
                    previous.closest<HTMLElement>(".nb-page")?.dataset.pageId !== String(id)
                )
                    previous.blur();
                setRequest(id);
            }),
        [],
    );

    /** @param ids 已经通过保存检查的笔记。 */
    function remove(ids: number[]) {
        setNotes((state) => {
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
    /** @param ids 用户要求关闭的笔记。 */
    async function close(ids: number[]) {
        if (await safe(ids)) remove(ids);
    }
    const change: Mutate = async (op) => {
        const r = await api.notebookChange(op).catch(() => null);
        if (!r?.ok) {
            toast({ title: t(message(r?.error)), variant: "error" });
            return;
        }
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
    /** @param id 从目录直接在右栏打开的笔记，已在右栏时将它切回单栏。 */
    function toggleSplit(id: number) {
        setNotes((state) => {
            if (state.right === id) return { ...state, left: id, right: null, active: id };
            const ids = state.ids.includes(id) ? state.ids : [...state.ids, id];
            const left =
                state.left === id ? (state.ids.filter((i) => i !== id).at(-1) ?? null) : (state.left ?? state.right);
            return { ids, left, right: id, active: id };
        });
        select(id);
    }
    function resizing(e: PointerEvent<HTMLDivElement>, side: boolean) {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const rect = e.currentTarget.parentElement!.getBoundingClientRect();
        const offset = e.clientX - rect.left;
        if (side) setSidebar(Math.max(156, Math.min(400, offset)));
        else setRatio(Math.max(24, Math.min(76, (offset * 100) / rect.width)));
    }
    const currentId = selected ?? notes.active;
    const current = byId.get(currentId ?? 0);
    const parent = parentOf(!current?.trashId ? current : undefined);
    const directoryToggle = (
        <TipButton
            variant="ghost"
            size="icon"
            label={t(collapsed ? "book.expand" : "book.collapse")}
            aria-label={t(collapsed ? "book.expand" : "book.collapse")}
            onClick={() => collapse(!collapsed)}
        >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </TipButton>
    );
    const empty = (
        <Empty className="nb-empty relative">
            <div className="absolute start-2 top-1">{directoryToggle}</div>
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
            data-split={!!notes.right}
            style={{ "--nb-side": sidebar && sidebar + "px" } as React.CSSProperties}
            ref={root}
        >
            {!collapsed && (
                <>
                    <Directory
                        {...{
                            entries: rows,
                            active: notes.active,
                            right: notes.right,
                            openIds: notes.ids,
                            dirty,
                            toggleSplit,
                            close,
                            targets,
                            selected: currentId,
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
                        <Button size="sm" variant="outline" onClick={() => void reload()}>
                            <RotateCw />
                            {t("book.retryLoad")}
                        </Button>
                    </div>
                )}
                <div
                    className="nb-pages"
                    style={{
                        gridTemplateColumns: notes.right
                            ? `minmax(var(--nb-page-min), ${ratio}fr) 5px minmax(var(--nb-page-min), ${100 - ratio}fr)`
                            : "minmax(0,1fr)",
                    }}
                >
                    {notes.left === null && empty}
                    {notes.right !== null && (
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
                            contentSaved={contentSaved}
                            row={row}
                            entries={rows}
                            lang={lang}
                            active={row.id === notes.active}
                            side={row.id === notes.left ? "left" : row.id === notes.right ? "right" : null}
                            navigation={
                                row.id === notes.left ? (
                                    directoryToggle
                                ) : row.id === notes.right ? (
                                    <TipButton
                                        variant="ghost"
                                        size="icon"
                                        label={t("book.merge")}
                                        aria-label={t("book.merge")}
                                        onClick={() => toggleSplit(row.id)}
                                    >
                                        <PanelRightClose />
                                    </TipButton>
                                ) : null
                            }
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
