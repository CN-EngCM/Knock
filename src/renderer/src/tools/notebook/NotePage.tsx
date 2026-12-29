import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
    Star,
    History,
    Link2,
    X,
    Save,
    Undo2,
    Link2Off,
    Paperclip,
    Plus,
    ArrowLeft,
    PanelRightClose,
    RotateCw,
    ArrowUpRight,
    Pencil,
    Check,
} from "lucide-react";
import { api } from "@/api/client";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n/zh";
import type { Lang } from "@/i18n";
import { useToastManager } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Toolbar, ToolbarGroup, ToolbarSearch, ToolbarSeparator } from "@/components/ui/toolbar";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/dialogs/ConfirmDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/dialogs/dialog";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { TipButton } from "../TipButton";
import { TitleInput, type TitleEdit } from "./TitleInput";
import { readSession, type BookSession, type Status } from "./session";
import { assetPrefix } from "./editor";
import { noteIcons, type BookEntry, type BookFile, type BookSaved, type BookVersion } from "./catalog";
import type { Mutate } from "./actions";
import { matchText } from "@/lib/pinyinMatch";

const editors = {
    document: lazy(() => import("./Document")),
    sheet: lazy(() => import("./Spreadsheet")),
    grid: lazy(() => import("./DataTable")),
    drawing: lazy(() => import("./Drawing")),
    mind: lazy(() => import("./MindMap")),
};
export type PageControls = Pick<BookSession, "kind" | "save" | "pending">;
type Props = {
    /** 保存后将该篇笔记的关联和修改时间同步到目录。 */
    contentSaved: (id: number, saved: BookSaved) => void;
    /** 不随改名变化的目录项。 */
    row: BookEntry;
    /** 全库引用候选。 */
    entries: BookEntry[];
    /** 当前使用的语言。 */
    lang: Lang;
    /** 接收快捷键的笔记。 */
    active: boolean;
    /** 同时存在于同一个网格中，切栏不销毁组件。 */
    side: "left" | "right" | null;
    /** 合并分栏，单独显示右侧笔记。 */
    onMerge: () => void;
    /** 笔记窗口在关闭之前等待这里的每一页。 */
    controls: Map<number, PageControls>;
    /** 未保存时在目录项上显示提示。 */
    dirty: (id: number, value: boolean) => void;
    /** 跳转到笔记。 */
    open: (id: number) => void;
    /** 修改目录或恢复历史。 */
    change: Mutate;
};
type Pane = "links" | "history" | "assets";
type Display = {
    /** 用户正在查看的快照。 */
    session: BookSession;
    /** 历史稿标识。 */
    version: number;
};

/** @param page 当前显示的笔记。编辑器尚未加载时由页面先接收焦点，避免按键落到旧分栏。 */
export function focusPage(page: HTMLElement | null) {
    const editor = page?.querySelector<HTMLElement>(
        '.nb-surface:not([hidden]) :is(.ProseMirror[contenteditable="true"], iframe)',
    );
    (editor ?? page)?.focus({ preventScroll: true });
}

/** @param props 当前页的元数据和关闭保护。@returns 编辑器、状态与版本预览。 */
export function NotePage({
    contentSaved,
    row,
    entries,
    controls,
    dirty,
    open,
    side,
    onMerge,
    active,
    change,
    lang,
}: Props) {
    const { t } = useI18n();
    const { toast, dismiss } = useToastManager();
    const { id, kind } = row;
    const [status, setStatus] = useState<Status>("saved");
    const [session, setSession] = useState<BookSession>();
    const page = useRef<HTMLElement>(null);
    const titleEdit = useRef<TitleEdit>(null);
    const resumeEditing = useRef(false);
    const [renaming, setRenaming] = useState<"bar" | "document">();
    const [failed, setFailed] = useState(false);
    const [attempt, retry] = useState(0);
    const [pane, setPane] = useState<Pane>();
    const [filter, search] = useState("");
    const [versions, setVersions] = useState<BookVersion[]>([]);
    const [version, selectVersion] = useState<number>();
    const [preview, setPreview] = useState<Display>();
    const [restore, confirmRestore] = useState(false);
    const [file, openFile] = useState<BookFile>();
    const [, render] = useState(0);
    const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
    const last = useRef({ t, toast, dismiss });
    last.current = { t, toast, dismiss };
    const saveErrorId = "book-save-" + id;
    const showError = useCallback(
        (key: MessageKey = "book.failed") => last.current.toast({ title: last.current.t(key), variant: "error" }),
        [],
    );

    useEffect(() => {
        const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
        observer.observe(document.documentElement, { attributeFilter: ["class"] });
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (kind === "folder") return;
        let closed = false,
            loaded: BookSession | undefined;
        setSession(undefined);
        setFailed(false);
        setStatus("saved");
        void readSession({
            contentSaved,
            id,
            kind,
            status: (s) => {
                if (!closed) {
                    setStatus(s);
                    dirty(id, s !== "saved");
                    if (s === "saved") last.current.dismiss(saveErrorId);
                }
            },
            error: (key) => last.current.toast({ id: saveErrorId, title: last.current.t(key), variant: "error" }),
            refresh: () => render((v) => v + 1),
        })
            .then((value) => {
                if (closed) {
                    value.dispose();
                    return;
                }
                loaded = value;
                setSession(value);
            })
            .catch(() => {
                if (!closed) setFailed(true);
            });
        return () => {
            closed = true;
            loaded?.dispose();
        };
    }, [id, contentSaved, kind, attempt, dirty, saveErrorId]);
    // 标题与正文分开存储。即使正文还在加载，也不能丢掉用户输入的名称。
    const save = useCallback(
        async (manual: boolean) => {
            const [named, written] = await Promise.all([titleEdit.current?.save(), session?.save(manual)]);
            return named !== false && written !== false;
        },
        [session],
    );
    useLayoutEffect(() => {
        if (kind === "folder") return;
        controls.set(id, {
            kind,
            save,
            pending: () => !!titleEdit.current?.pending() || !!session?.pending(),
        });
        return () => {
            controls.delete(id);
        };
    }, [controls, id, kind, save, session]);
    useEffect(() => {
        if (!version || kind === "folder") return;
        let live = true,
            loaded: BookSession | undefined;
        void readSession({ id, kind, versionId: version, status: () => {}, error: showError, refresh: () => {} })
            .then((value) => {
                if (!live) {
                    value.dispose();
                    return;
                }
                loaded = value;
                setPreview({ session: value, version });
            })
            .catch(() => {
                if (live) {
                    selectVersion(undefined);
                    showError("book.readError");
                }
            });
        return () => {
            live = false;
            loaded?.dispose();
            setPreview(undefined);
        };
    }, [id, kind, version, showError]);
    useLayoutEffect(() => {
        if (renaming || !resumeEditing.current) return;
        resumeEditing.current = false;
        if (active && document.activeElement === document.body) focusPage(page.current);
    }, [renaming, active]);
    if (kind === "folder") return null;
    const Editor = editors[kind];
    const TitleIcon = noteIcons[kind];
    /** @param site 改名入口。两个入口共用一份输入，避免报错时点另一处丢掉草稿。 */
    function editTitle(site: "bar" | "document") {
        if (renaming) page.current?.querySelector<HTMLInputElement>(".nb-title-edit input")?.focus();
        else setRenaming(site);
    }
    const titleInput = (
        <TitleInput
            ref={titleEdit}
            row={row}
            entries={entries}
            onDone={(returnFocus) => {
                resumeEditing.current = returnFocus;
                setRenaming(undefined);
            }}
        />
    );
    const image = file && (preview?.session ?? session)?.files.resolve(assetPrefix + file.id);
    const label = version
        ? "book.preview"
        : status === "error"
          ? "book.retry"
          : status === "dirty"
            ? "book.dirty"
            : status === "saving"
              ? "book.saving"
              : "book.saved";
    /** @param view 侧栏类型。在显示历史或附件前完成编辑，保证读到最新版本。 */
    async function toggle(view: Pane) {
        if (pane === view) {
            setPane(undefined);
            return;
        }
        if (!session || !(await save(false))) return;
        if (view === "history") {
            const r = await api.notebookVersions(id);
            if (!r.ok) {
                showError();
                return;
            }
            setVersions(r.data);
        }
        search("");
        setPane(view);
    }
    /** 恢复前保存其他入口产生的修改，恢复后重新创建当前编辑器。 */
    async function recover() {
        if (!session || !version || !(await save(false))) return;
        if (await change({ action: "recover", id, versionId: version, revision: session.revision() })) {
            selectVersion(undefined);
            setPane(undefined);
            retry((v) => v + 1);
        }
    }
    const inline = session?.inline() ?? [];
    const direct = session?.links() ?? [];
    const showLinks = pane === "links" && !version && !!side;
    const reference = showLinks ? [...new Set([...direct, ...inline])] : [];
    const reverse = showLinks ? entries.filter((n) => !n.trashId && n.links.includes(id)) : [];
    const candidates =
        showLinks && !session?.incomplete
            ? entries.filter(
                  (n) =>
                      !n.trashId &&
                      n.kind !== "folder" &&
                      n.id !== id &&
                      !reference.includes(n.id) &&
                      (!filter.trim() || matchText(n.title, filter.trim().toLowerCase())),
              )
            : [];
    /** @param target 需要打开或关联的笔记。@param action 引用方向。@returns 引用或候选行。 */
    function link(target: number, action: "active" | "add" | "back") {
        const entry = entries.find((n) => n.id === target);
        const missing = !entry || !!entry.trashId;
        const Icon = noteIcons[entry?.kind ?? "document"];
        return (
            <div className="nb-link-row" key={target}>
                <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    className="nb-result"
                    disabled={missing}
                    onClick={() => {
                        if (action === "add") session?.toggle(target);
                        else open(target);
                    }}
                >
                    <Icon className={"nb-symbol nb-" + entry?.kind} />
                    <span className="truncate">{missing ? t("book.removed") : entry.title}</span>
                    {action === "add" ? (
                        <Plus className="ml-auto size-3" />
                    ) : (
                        !missing && <ArrowUpRight className="ml-auto size-3" />
                    )}
                </Button>
                {action === "active" && !session?.incomplete && direct.includes(target) && (
                    <TipButton
                        label={t("book.unlink")}
                        size="icon"
                        variant="ghost"
                        aria-label={t("book.unlink")}
                        onClick={() => session?.toggle(target)}
                    >
                        <Link2Off />
                    </TipButton>
                )}
                {action === "active" && inline.includes(target) && <small>{t("book.inline")}</small>}
            </div>
        );
    }
    /** @param source 当前稿或所选历史。@param readonly 是否禁止修改。 */
    function surface(source: BookSession, readonly: boolean) {
        return (
            <ErrorBoundary>
                <Suspense
                    fallback={
                        <div className="nb-loading">
                            <Spinner />
                        </div>
                    }
                >
                    <Editor
                        noteId={id}
                        data={source.data}
                        title={row.title}
                        titleInput={!readonly && renaming === "document" ? titleInput : null}
                        onRename={() => editTitle("document")}
                        files={source.files}
                        connect={source.connect}
                        change={source.change}
                        save={source.save}
                        error={showError}
                        readOnly={readonly || source.incomplete}
                        entries={entries}
                        open={open}
                        openFile={openFile}
                        dark={dark}
                        instance={id + "-" + (readonly ? version : "current")}
                    />
                </Suspense>
            </ErrorBoundary>
        );
    }
    return (
        <article
            ref={page}
            className="nb-page outline-none"
            tabIndex={-1}
            data-page-id={id}
            data-note-kind={kind}
            data-side={side ?? "hidden"}
            data-active={active}
            data-preview={!!version}
            inert={!side}
        >
            <Toolbar className="nb-bar nb-page-bar">
                <div className="nb-page-title">
                    {side === "right" && (
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t("book.merge")}
                            aria-label={t("book.merge")}
                            onClick={onMerge}
                        >
                            <PanelRightClose />
                        </TipButton>
                    )}
                    {version && (
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t("book.back")}
                            aria-label={t("book.back")}
                            onClick={() => selectVersion(undefined)}
                        >
                            <ArrowLeft />
                        </TipButton>
                    )}
                    {renaming === "bar" ? (
                        <>
                            <TitleIcon className={"nb-symbol nb-" + kind} />
                            {titleInput}
                        </>
                    ) : (
                        <TipButton
                            variant="ghost"
                            className="nb-heading group justify-start"
                            label={row.title + " · " + t("book.rename")}
                            onClick={() => editTitle("bar")}
                            disabled={!!version}
                        >
                            <TitleIcon className={"nb-symbol nb-" + kind} />
                            <span className="truncate">{row.title}</span>
                            {!version && (
                                <Pencil className="size-3 text-muted-foreground opacity-0 group-focus-visible:opacity-100 group-hover:opacity-100" />
                            )}
                        </TipButton>
                    )}
                    {session && (!session.incomplete || version) && (!renaming || status !== "saved") && (
                        <span className="nb-save-state" data-save={status} role="status">
                            {!version && status === "saved" && <Check className="size-3.5" />}
                            {t(label)}
                        </span>
                    )}
                </div>
                {version ? (
                    <Button
                        size="sm"
                        variant="outline"
                        className="ms-auto"
                        disabled={preview?.version !== version || preview?.session.incomplete}
                        onClick={() => confirmRestore(true)}
                    >
                        <Undo2 />
                        {t("book.recover")}
                    </Button>
                ) : (
                    <ToolbarGroup className="ms-auto gap-0">
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t(row.favorite ? "book.unfavorite" : "book.favorite")}
                            aria-label={t(row.favorite ? "book.unfavorite" : "book.favorite")}
                            active={row.favorite}
                            onClick={() => void change({ action: "favorite", id, value: !row.favorite })}
                        >
                            <Star className={row.favorite ? "fill-current text-warning" : ""} />
                        </TipButton>
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t("book.links")}
                            aria-label={t("book.links")}
                            disabled={!session}
                            active={pane === "links"}
                            onClick={() => void toggle("links")}
                        >
                            <Link2 />
                        </TipButton>
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t("book.assets")}
                            aria-label={t("book.assets")}
                            disabled={!session}
                            active={pane === "assets"}
                            onClick={() => void toggle("assets")}
                        >
                            <Paperclip />
                        </TipButton>
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t("book.history")}
                            aria-label={t("book.history")}
                            disabled={!session}
                            active={pane === "history"}
                            onClick={() => void toggle("history")}
                        >
                            <History />
                        </TipButton>
                        <ToolbarSeparator className="mx-1.5 h-4" />
                        <TipButton
                            variant="ghost"
                            size="icon"
                            disabled={!session || session.incomplete}
                            label={t(status === "error" ? "book.retry" : "common.save")}
                            aria-label={t(status === "error" ? "book.retry" : "common.save")}
                            onClick={() => void save(true)}
                        >
                            {status === "error" ? <RotateCw className="text-destructive" /> : <Save />}
                        </TipButton>
                    </ToolbarGroup>
                )}
            </Toolbar>
            {(version ? preview?.session : session)?.incomplete && (
                <div role="alert" className="flex items-center gap-2 p-2 text-warning">
                    {t("book.imageMissing")}
                    {!version && (
                        <Button variant="outline" size="sm" onClick={() => retry((v) => v + 1)}>
                            {t("book.retryLoad")}
                        </Button>
                    )}
                </div>
            )}
            <div className="nb-body">
                <div className="nb-surface" hidden={!!version}>
                    {failed ? (
                        <div className="nb-loading">
                            <span>{t("book.readError")}</span>
                            <Button onClick={() => retry((v) => v + 1)}>{t("book.retryLoad")}</Button>
                        </div>
                    ) : session ? (
                        surface(session, false)
                    ) : (
                        <div className="nb-loading">
                            <Spinner />
                        </div>
                    )}
                </div>
                {version && (
                    <div key={version} className="nb-surface nb-preview">
                        {preview?.version === version ? surface(preview.session, true) : <Spinner />}
                    </div>
                )}
                {pane && !version && session && (
                    <aside className="nb-detail">
                        <div className="flex items-center justify-between">
                            <strong>{t(`book.${pane}`)}</strong>
                            <TipButton
                                variant="ghost"
                                size="icon"
                                label={t("common.close")}
                                aria-label={t("common.close")}
                                onClick={() => setPane(undefined)}
                            >
                                <X />
                            </TipButton>
                        </div>
                        {pane === "links" && (
                            <>
                                <h4>
                                    {t("book.outgoing")} <Badge variant="secondary">{reference.length}</Badge>
                                </h4>
                                {reference.map((target) => link(target, "active"))}
                                <h4>
                                    {t("book.incoming")} <Badge variant="secondary">{reverse.length}</Badge>
                                </h4>
                                {reverse.map((n) => link(n.id, "back"))}
                                {!session.incomplete && (
                                    <>
                                        <h4>{t("book.addLink")}</h4>
                                        <ToolbarSearch
                                            className="w-full"
                                            aria-label={t("book.addLink")}
                                            placeholder={t("home.kbd.search")}
                                            value={filter}
                                            onChange={(e) => search(e.target.value)}
                                        />
                                        {candidates.map((n) => link(n.id, "add"))}
                                    </>
                                )}
                            </>
                        )}
                        {pane === "history" && (
                            <>
                                <p>{t("book.historyHint")}</p>
                                {!versions.length && <p>{t("book.historyEmpty")}</p>}
                                {versions.map((v) => (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        type="button"
                                        className="nb-result"
                                        key={v.id}
                                        onClick={() => selectVersion(v.id)}
                                    >
                                        <History className="size-4" />
                                        {new Date(v.time).toLocaleString(lang === "zh" ? "zh-CN" : "en-US")}
                                    </Button>
                                ))}
                            </>
                        )}
                        {pane === "assets" && (
                            <>
                                <p>{t("book.assetHint")}</p>
                                {session.assets().map((f) => (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        type="button"
                                        className="nb-result"
                                        key={f.id}
                                        onClick={() => openFile(f)}
                                    >
                                        {f.mime.startsWith("image/") ? (
                                            <img
                                                className="size-9 object-contain"
                                                src={session.files.resolve(assetPrefix + f.id)}
                                                alt=""
                                            />
                                        ) : (
                                            <Paperclip className="size-4" />
                                        )}
                                        <span className="truncate">{f.name}</span>
                                    </Button>
                                ))}
                            </>
                        )}
                    </aside>
                )}
            </div>
            {restore && (
                <ConfirmDialog
                    open
                    title={t("book.recover")}
                    description={t("book.recoverHint")}
                    confirmLabel={t("book.recover")}
                    onClose={() => confirmRestore(false)}
                    onConfirm={recover}
                />
            )}
            {file && image ? (
                <Dialog
                    open
                    onOpenChange={(open) => {
                        if (!open) openFile(undefined);
                    }}
                >
                    <DialogContent className="w-fit max-w-[92vw]!" aria-describedby={undefined}>
                        <DialogHeader>
                            <DialogTitle className="max-w-[78vw] truncate pe-6">{file.name}</DialogTitle>
                        </DialogHeader>
                        <img className="mx-auto max-h-[72vh] max-w-[85vw] object-contain" src={image} alt={file.name} />
                    </DialogContent>
                </Dialog>
            ) : (
                file && (
                    <ConfirmDialog
                        open
                        title={file.name}
                        description={t("book.assetHint")}
                        confirmLabel={t("book.assetOpen")}
                        onClose={() => openFile(undefined)}
                        onConfirm={async () => {
                            const r = await api.notebookOpen(file.id).catch(() => null);
                            if (!r?.ok) showError("book.attachment");
                        }}
                    />
                )
            )}
        </article>
    );
}
