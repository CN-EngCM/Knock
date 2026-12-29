import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, createCodeBlockSpec } from "@blocknote/core";
import { zh, en } from "@blocknote/core/locales";
import { HistoryExtension, PlaceholderExtension, SuggestionMenu } from "@blocknote/core/extensions";
import {
    BasicTextStyleButton,
    BlockNoteViewEditor,
    BlockTypeSelect,
    createReactInlineContentSpec,
    FilePanel,
    FilePanelController,
    type FilePanelProps,
    FormattingToolbar,
    UploadTab,
    SuggestionMenuController,
    useBlockNoteEditor,
    useCreateBlockNote,
    useEditorState,
} from "@blocknote/react";
import { BlockNoteView } from "@blocknote/shadcn";
import { codeBlockOptions, syntaxHighlighter } from "@blocknote/code-block";
import {
    ChevronRight,
    FilePlus2,
    List,
    ListOrdered,
    MoveHorizontal,
    PanelRight,
    Plus,
    Quote,
    Redo2,
    SquareCheck,
    Undo2,
} from "lucide-react";
import { useI18n } from "@/i18n/useI18n";
import { Toolbar, ToolbarGroup, ToolbarSeparator } from "@/components/ui/toolbar";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TipButton } from "../TipButton";
import { matchText } from "@/lib/pinyinMatch";
import { assetPrefix, type EditorProps } from "./editor";
import "@blocknote/shadcn/style.css";
import "./document.css";

const References = createContext<Pick<EditorProps, "entries" | "open"> | null>(null);
/** @param props 稳定的笔记标识。@returns 改名与删除后仍由目录决定的显示名称。 */
function Reference({ id }: { id: number }) {
    const context = useContext(References);
    const { t } = useI18n();
    const target = context?.entries.find((n) => n.id === id && !n.trashId);
    return (
        <Button
            variant="ghost"
            size="xs"
            type="button"
            data-note={id}
            contentEditable={false}
            className="nb-reference"
            disabled={!target}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => context?.open(id)}
        >
            @{target?.title ?? t("book.removed")}
        </Button>
    );
}
const noteLink = createReactInlineContentSpec(
    { type: "noteLink", propSchema: { noteId: { default: 0 } }, content: "none" },
    {
        render: ({ inlineContent }) => <Reference id={inlineContent.props.noteId} />,
    },
);
// 音视频与其他文件统一作为附件管理，避免生成需要外部播放源的独立媒体块。
const { audio: _audio, video: _video, ...blocks } = defaultBlockSpecs;
const schema = BlockNoteSchema.create({
    blockSpecs: { ...blocks, codeBlock: createCodeBlockSpec(codeBlockOptions) },
    inlineContentSpecs: { ...defaultInlineContentSpecs, noteLink },
});
const quickBlocks = [
    { type: "bulletListItem", icon: List, label: "book.bullets" },
    { type: "numberedListItem", icon: ListOrdered, label: "book.numbers" },
    { type: "checkListItem", icon: SquareCheck, label: "book.checklist" },
    { type: "quote", icon: Quote, label: "book.quote" },
] as const;
/** @param props 窄栏只常驻基础格式，其余工具在选中文字时显示。@returns 跟随当前文档选区的编辑命令。 */
function EditTools({ compact }: { /** 工具栏宽度有限。 */ compact: boolean }) {
    const { t } = useI18n();
    const editor = useBlockNoteEditor(schema);
    const history = editor.getExtension(HistoryExtension);
    /** @returns 选区覆盖的段落，空选区取光标所在段落。 */
    const selectedBlocks = () => editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
    const { undo, redo, canConvert, blockType } = useEditorState({
        editor,
        selector: () => {
            const blocks = selectedBlocks();
            const type = blocks[0]?.type;
            return {
                undo: history?.undoCommand(editor.prosemirrorState),
                redo: history?.redoCommand(editor.prosemirrorState),
                // 整个选区都只包含行内内容时才允许转换，避免误改表格或附件。
                canConvert: blocks.every((b) => Array.isArray(b.content) && b.type !== "codeBlock"),
                blockType: blocks.every((b) => b.type === type) ? type : undefined,
            };
        },
    });
    return (
        <>
            <ToolbarGroup onMouseDown={(e) => e.preventDefault()}>
                <TipButton
                    size="icon"
                    variant="ghost"
                    className="nb-doc-insert"
                    label={t("book.insert")}
                    aria-label={t("book.insert")}
                    onClick={() => editor.getExtension(SuggestionMenu)?.openSuggestionMenu("/")}
                >
                    <Plus />
                </TipButton>
                <ToolbarSeparator />
                <TipButton
                    size="icon"
                    variant="ghost"
                    label={t("book.undo")}
                    aria-label={t("book.undo")}
                    disabled={!undo}
                    onClick={() => {
                        editor.focus();
                        editor.undo();
                    }}
                >
                    <Undo2 />
                </TipButton>
                <TipButton
                    size="icon"
                    variant="ghost"
                    label={t("book.redo")}
                    aria-label={t("book.redo")}
                    disabled={!redo}
                    onClick={() => {
                        editor.focus();
                        editor.redo();
                    }}
                >
                    <Redo2 />
                </TipButton>
            </ToolbarGroup>
            <ToolbarSeparator />
            {compact ? (
                <FormattingToolbar>
                    <BlockTypeSelect />
                    <BasicTextStyleButton basicTextStyle="bold" />
                    <BasicTextStyleButton basicTextStyle="italic" />
                    <BasicTextStyleButton basicTextStyle="underline" />
                </FormattingToolbar>
            ) : (
                <FormattingToolbar />
            )}
            {!compact && (
                <ToolbarGroup className="nb-doc-blocks" onMouseDown={(e) => e.preventDefault()}>
                    <ToolbarSeparator />
                    {quickBlocks.map(({ type, icon: Icon, label }) => (
                        <TipButton
                            key={type}
                            size="icon"
                            variant="ghost"
                            label={t(label)}
                            aria-label={t(label)}
                            active={blockType === type}
                            disabled={!canConvert}
                            onClick={() => {
                                editor.focus();
                                const blocks = selectedBlocks();
                                // 一次转换多个段落时，一次撤销就能恢复整个选区。
                                editor.transact(() => {
                                    for (const block of blocks)
                                        editor.updateBlock(block, { type: blockType === type ? "paragraph" : type });
                                });
                            }}
                        >
                            <Icon />
                        </TipButton>
                    ))}
                </ToolbarGroup>
            )}
        </>
    );
}

/** @param props 需要添加本地内容的块。@returns 仅提供附件上传，避免留下断网后失效的嵌入地址。 */
function LocalFilePanel(props: FilePanelProps) {
    const { t } = useI18n();
    const [loading, setLoading] = useState(false);
    return (
        <div aria-busy={loading}>
            <FilePanel
                {...props}
                tabs={[{ name: t("book.assetAdd"), tabPanel: <UploadTab {...props} setLoading={setLoading} /> }]}
            />
        </div>
    );
}
type Heading = {
    /** 标题块标识，同名标题也能独立定位。 */
    id: string;
    /** 正文中的标题层级。 */
    level: number;
    /** 大纲显示的文字。 */
    name: string;
};

type OutlineProps = {
    /** 正文中按阅读顺序排列的标题。 */
    headings: Heading[];
    /** 光标或只读预览当前所在的标题。 */
    current?: string;
    /** @param id 要在正文中定位的标题块。 */
    jump: (id: string) => void;
};

/** @param props 当前文档的标题与定位操作。@returns 可独立滚动和折叠的章节大纲。 */
function Outline({ headings, current, jump }: OutlineProps) {
    const { t } = useI18n();
    const [collapsed, setCollapsed] = useState<string[]>([]);
    const list = useRef<HTMLDivElement>(null);
    const rows = [];
    let parent: Heading | undefined;
    let active = current;
    for (const [index, heading] of headings.entries()) {
        if (parent && heading.level > parent.level) {
            // 折叠只影响导航，正在编辑的子章节仍由它的父标题标记。
            if (current === heading.id) active = parent.id;
            continue;
        }
        const branch = headings[index + 1]?.level > heading.level;
        const folded = branch && collapsed.includes(heading.id);
        parent = folded ? heading : undefined;
        rows.push({ heading, branch, folded });
    }
    useEffect(() => {
        list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
    }, [active]);
    return (
        <aside className="nb-outline" aria-label={t("book.outline")}>
            <h2>{t("book.outline")}</h2>
            <div className="nb-outline-list" ref={list}>
                {rows.map(({ heading: h, branch, folded }) => {
                    const label = h.name || t("book.kind.document");
                    return (
                        <div
                            key={h.id}
                            className="nb-outline-row"
                            style={{ "--indent": h.level - 1 } as React.CSSProperties}
                        >
                            {branch && (
                                <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-expanded={!folded}
                                    aria-label={t(folded ? "ft.expand" : "ft.collapse") + " " + label}
                                    onClick={() =>
                                        setCollapsed((ids) =>
                                            folded ? ids.filter((id) => id !== h.id) : [...ids, h.id],
                                        )
                                    }
                                >
                                    <ChevronRight />
                                </Button>
                            )}
                            <Button
                                variant="ghost"
                                size="sm"
                                className="nb-outline-link"
                                aria-current={active === h.id ? "location" : undefined}
                                title={label}
                                onClick={() => jump(h.id)}
                            >
                                <span className="line-clamp-2 wrap-anywhere">{label}</span>
                            </Button>
                        </div>
                    );
                })}
            </div>
        </aside>
    );
}
/** @param nodes 嵌套块、表格和行内片段。@returns 大纲、各块所属的标题与可搜索文本，包含折叠内容。 */
function describe(nodes: (typeof schema.Block)[]) {
    const outline: Heading[] = [],
        headingByBlock = new Map<string, string | undefined>(),
        refs = new Set<number>(),
        lines: string[] = [];
    function inline(item: unknown): string {
        if (Array.isArray(item)) return item.map(inline).join("");
        if (typeof item === "string") return item;
        if (!item || typeof item !== "object") return "";
        if ("text" in item && typeof item.text === "string") return item.text;
        if ("type" in item && item.type === "noteLink" && "props" in item) {
            refs.add((item.props as { noteId: number }).noteId);
            return "";
        }
        if ("rows" in item && Array.isArray(item.rows))
            return item.rows.map((r: { cells: unknown[] }) => r.cells.map(inline).join(" ")).join("\n");
        if ("content" in item) return inline(item.content);
        return "";
    }
    function visit(block: typeof schema.Block) {
        const text = inline(block.content) || ("name" in block.props ? String(block.props.name) : "");
        if (block.type === "heading") outline.push({ id: block.id, level: block.props.level, name: text });
        // 按正文顺序记录最近的标题，移动光标时无需重新遍历文档。
        headingByBlock.set(block.id, outline.at(-1)?.id);
        lines.push(text);
        block.children.forEach(visit);
    }
    nodes.forEach(visit);
    return {
        outline,
        headingByBlock,
        startsWithTitle: nodes[0]?.type === "heading" && nodes[0].props.level === 1,
        text: lines.join("\n"),
        inline: [...refs],
        count: [...lines.join("").replace(/\s/g, "")].length,
    };
}

/** @param props 当前稿或历史稿。@returns 连续编辑的块文档。 */
export default function DocumentEditor({
    data,
    title,
    titleInput,
    onRename,
    entries,
    files,
    change,
    connect,
    open,
    openFile,
    dark,
    readOnly,
    error,
    noteId,
}: EditorProps) {
    const { t, lang } = useI18n();
    const [toc, showToc] = useState(true);
    const [compact, setCompact] = useState(false);
    const [outlineOpen, setOutlineOpen] = useState(false);
    const [fullWidth, setFullWidth] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    // 切换笔记会保留编辑器实例，粘贴时需按最新目录判断归属。
    const directory = useRef(entries);
    directory.current = entries;
    const language = lang === "zh" ? zh : en;
    const [toolsLang, setToolsLang] = useState(lang);
    const editor = useCreateBlockNote({
        schema,
        initialContent: data ? (data as (typeof schema.PartialBlock)[]) : undefined,
        // 每个编辑器保留自己的词典对象，语言切换时不改动共享的语言包。
        dictionary: { ...language },
        tables: { splitCells: true, headers: true, cellBackgroundColor: true, cellTextColor: true },
        extensions: [syntaxHighlighter],
        uploadFile: async (file) => {
            try {
                return await files.upload(file);
            } catch (e) {
                error("book.attachment");
                throw e;
            }
        },
        resolveFileUrl: async (ref) => files.resolve(ref),
        pasteHandler: ({ event, editor, defaultPasteHandler }) => {
            const html = event.clipboardData?.getData("blocknote/html");
            if (!html || (!html.includes("data-note-id") && !html.includes(assetPrefix)))
                return defaultPasteHandler({ plainTextAsMarkdown: true });
            const template = document.createElement("template");
            template.innerHTML = html;
            for (const link of template.content.querySelectorAll<HTMLElement>("[data-note-id]")) {
                const target = Number(link.dataset.noteId);
                if (
                    target === noteId ||
                    !directory.current.some((n) => n.id === target && !n.trashId && n.kind !== "folder")
                )
                    link.replaceWith(link.textContent ?? "");
            }
            // 复制块只携带地址。先从笔记库加载附件，避免生成无法保存或打开的块。
            async function paste() {
                for (const block of template.content.querySelectorAll<HTMLElement>("[data-url]")) {
                    const ref = block.dataset.url;
                    if (!ref?.startsWith(assetPrefix) || (await files.include(ref))) continue;
                    const paragraph = document.createElement("p");
                    paragraph.textContent = block.dataset.name || t("book.removed");
                    block.replaceWith(paragraph);
                    error("book.pasteFile");
                }
                editor.pasteHTML(template.innerHTML, true);
            }
            void paste().catch(() => error("book.failed"));
            return true;
        },
    });
    useLayoutEffect(() => {
        if (editor.dictionary.placeholders === language.placeholders) return;
        Object.assign(editor.dictionary, language);
        // 占位符由插件在创建时缓存，单独更换它即可保留正文、选区和撤销记录。
        editor.replaceExtension("placeholder", PlaceholderExtension({ placeholders: language.placeholders }));
        // 段落菜单会缓存首次渲染时的文案，等词典生效后只重建工具栏。
        setToolsLang(lang);
    }, [editor, language, lang]);
    const [meta, setMeta] = useState(() => describe(editor.document));
    const root = useRef<HTMLDivElement>(null);
    const [currentHeading, setCurrentHeading] = useState<string>();
    const hasOutline = meta.outline.length > 0;
    useLayoutEffect(() => {
        // 分栏和附件面板都会改变正文可用宽度，窗口宽度无法反映它们的变化。
        const observer = new ResizeObserver(([entry]) => {
            const width = entry.contentRect.width;
            if (width) setCompact(width < 780);
            if (!width || width >= 780) setOutlineOpen(false);
        });
        observer.observe(root.current!);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (!hasOutline || readOnly) return;
        const syncHeading = () => {
            const { id } = editor.getTextCursorPosition().block;
            // 回车产生的新段落要等大纲刷新才有记录，期间保留原高亮，避免闪烁。
            if (meta.headingByBlock.has(id)) setCurrentHeading(meta.headingByBlock.get(id));
        };
        syncHeading();
        return editor.onSelectionChange(syncHeading);
    }, [editor, hasOutline, meta.headingByBlock, readOnly]);
    useEffect(() => {
        if (readOnly) return;
        // 菜单关闭时会把焦点归还给触发按钮，等焦点归还后再进入新文档。
        const frame = requestAnimationFrame(() => {
            const el = root.current;
            const page = el?.closest('.nb-page[data-active="true"]');
            if (!el?.clientWidth || !page) return;
            // 已有正文仅在外部入口把焦点交给本页时自动接管键盘。
            if (data && document.activeElement !== page) return;
            if (document.activeElement?.matches("input,textarea")) return;
            editor.focus();
        });
        return () => cancelAnimationFrame(frame);
    }, [editor, data, readOnly]);
    useEffect(() => {
        let timer = 0;
        const off = editor.onChange(() => {
            change();
            clearTimeout(timer);
            timer = window.setTimeout(() => setMeta(describe(editor.document)), 160);
        });
        connect({
            capture: () => {
                const data = editor.document;
                const { text, inline } = describe(data);
                return { data, text, inline };
            },
        });
        return () => {
            clearTimeout(timer);
            off?.();
            connect(null);
        };
    }, [editor, change, connect]);
    /** @param file 当前文档中插入的图片或普通附件。 */
    async function addFile(file: File) {
        try {
            const url = await files.upload(file);
            const kind = file.type.startsWith("image/") ? "image" : "file";
            editor.insertBlocks(
                [{ type: kind, props: { url, name: file.name } }],
                editor.getTextCursorPosition().block,
                "after",
            );
        } catch {
            error("book.attachment");
        }
    }
    /** @param id 标题块标识。预览只滚动，不改变只读文档的选区。 */
    function jump(id: string) {
        if (compact) setOutlineOpen(false);
        if (readOnly) setCurrentHeading(id);
        else {
            editor.setTextCursorPosition(id, "start");
            editor.focus();
        }
        root.current?.querySelector('[data-id="' + CSS.escape(id) + '"]')?.scrollIntoView({ block: "start" });
    }
    const outline = hasOutline && <Outline headings={meta.outline} current={currentHeading} jump={jump} />;
    return (
        <div className="nb-doc" ref={root}>
            <References.Provider value={{ entries, open }}>
                <BlockNoteView
                    editor={editor}
                    editable={!readOnly}
                    filePanel={false}
                    renderEditor={false}
                    formattingToolbar={compact}
                    theme={dark ? "dark" : "light"}
                >
                    <Toolbar className="nb-doc-bar">
                        {!readOnly && (
                            <>
                                <EditTools key={toolsLang} compact={compact} />
                                <ToolbarSeparator />
                                <TipButton
                                    variant="ghost"
                                    size="icon"
                                    label={t("book.assetAdd")}
                                    aria-label={t("book.assetAdd")}
                                    onClick={() => input.current?.click()}
                                >
                                    <FilePlus2 />
                                </TipButton>
                                <input
                                    hidden
                                    type="file"
                                    ref={input}
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (file) void addFile(file);
                                        e.target.value = "";
                                    }}
                                />
                            </>
                        )}
                        <ToolbarGroup className="nb-doc-view">
                            <span className="nb-doc-count">
                                {meta.count} {t("book.count")}
                            </span>
                            <TipButton
                                variant="ghost"
                                size="icon"
                                active={fullWidth}
                                label={t("book.fullWidth")}
                                aria-label={t("book.fullWidth")}
                                onClick={() => setFullWidth(!fullWidth)}
                            >
                                <MoveHorizontal />
                            </TipButton>
                            {compact ? (
                                <Popover open={outlineOpen && hasOutline} onOpenChange={setOutlineOpen}>
                                    <PopoverTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t("book.outline")}
                                            title={t("book.outline")}
                                            disabled={!hasOutline}
                                        >
                                            <PanelRight />
                                        </Button>
                                    </PopoverTrigger>
                                    <PopoverContent
                                        align="end"
                                        className="nb-outline-popover"
                                        onCloseAutoFocus={(e) => {
                                            if (editor.isFocused()) e.preventDefault();
                                        }}
                                    >
                                        {outline}
                                    </PopoverContent>
                                </Popover>
                            ) : (
                                <TipButton
                                    variant="ghost"
                                    size="icon"
                                    active={toc && hasOutline}
                                    disabled={!hasOutline}
                                    label={t("book.outline")}
                                    aria-label={t("book.outline")}
                                    onClick={() => showToc(!toc)}
                                >
                                    <PanelRight />
                                </TipButton>
                            )}
                        </ToolbarGroup>
                    </Toolbar>
                    <div
                        className="nb-doc-scroll"
                        data-full-width={fullWidth}
                        onClickCapture={(e) => {
                            const block = (e.target as Element)
                                .closest('[data-content-type="file"]')
                                ?.closest<HTMLElement>("[data-id]")?.dataset.id;
                            if (!block) return;
                            const item = editor.getBlock(block);
                            if (item?.type !== "file") return;
                            const file = files.files.get(item.props.url);
                            if (file) {
                                e.preventDefault();
                                e.stopPropagation();
                                openFile(file);
                            }
                        }}
                    >
                        <div className="nb-doc-sheet">
                            {/* 首段切为一级标题时，先保留还需要用户修正的笔记名。 */}
                            {(titleInput || !meta.startsWithTitle) && (
                                <h1 className="nb-doc-title">
                                    {titleInput ??
                                        (readOnly ? (
                                            title
                                        ) : (
                                            <button type="button" title={t("book.rename")} onClick={onRename}>
                                                {title}
                                            </button>
                                        ))}
                                </h1>
                            )}
                            <BlockNoteViewEditor>
                                {!readOnly && <FilePanelController filePanel={LocalFilePanel} />}
                                <SuggestionMenuController
                                    triggerCharacter="@"
                                    getItems={async (q) =>
                                        entries
                                            .filter(
                                                (n) =>
                                                    n.id !== noteId &&
                                                    n.kind !== "folder" &&
                                                    !n.trashId &&
                                                    (!q || matchText(n.title, q.toLowerCase())),
                                            )
                                            .map((n) => ({
                                                title: n.title,
                                                subtext: t(`book.kind.${n.kind}`),
                                                onItemClick: () =>
                                                    editor.insertInlineContent([
                                                        { type: "noteLink", props: { noteId: n.id } },
                                                        " ",
                                                    ]),
                                            }))
                                    }
                                />
                            </BlockNoteViewEditor>
                        </div>
                        {!compact && toc && outline}
                    </div>
                </BlockNoteView>
            </References.Provider>
        </div>
    );
}
