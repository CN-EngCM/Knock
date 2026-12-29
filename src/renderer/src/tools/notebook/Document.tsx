import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, createCodeBlockSpec } from "@blocknote/core";
import { zh, en } from "@blocknote/core/locales";
import { PlaceholderExtension } from "@blocknote/core/extensions";
import {
    createReactInlineContentSpec,
    FilePanel,
    FilePanelController,
    type FilePanelProps,
    UploadTab,
    SuggestionMenuController,
    useCreateBlockNote,
} from "@blocknote/react";
import { BlockNoteView } from "@blocknote/shadcn";
import { codeBlockOptions, syntaxHighlighter } from "@blocknote/code-block";
import { FilePlus2, ListTree } from "lucide-react";
import { useI18n } from "@/i18n/useI18n";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
type Heading = { /** 块标识。 */ id: string; /** 标题层级。 */ level: number; /** 目录显示文字。 */ name: string };
/** @param nodes 嵌套块、表格和行内片段。@returns 目录与可搜索文本，包含折叠内容。 */
function describe(nodes: (typeof schema.Block)[]) {
    const outline: Heading[] = [],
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
        lines.push(text);
        block.children.forEach(visit);
    }
    nodes.forEach(visit);
    return { outline, text: lines.join("\n"), inline: [...refs], count: [...lines.join("").replace(/\s/g, "")].length };
}

/** @param props 当前稿或历史稿。@returns 连续编辑的块文档。 */
export default function DocumentEditor({
    data,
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
    const input = useRef<HTMLInputElement>(null);
    // 切换笔记会保留编辑器实例，粘贴时需按最新目录判断归属。
    const directory = useRef(entries);
    directory.current = entries;
    const language = lang === "zh" ? zh : en;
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
    }, [editor, language]);
    const [meta, setMeta] = useState(() => describe(editor.document));
    const root = useRef<HTMLDivElement>(null);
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
    return (
        <div className="nb-doc" ref={root}>
            <Toolbar className="nb-doc-bar">
                <ToolbarGroup>
                    <TipButton
                        variant="ghost"
                        size="sm"
                        active={toc}
                        label={t("book.outline")}
                        aria-label={t("book.outline")}
                        onClick={() => showToc(!toc)}
                    >
                        <ListTree />
                        <span className="nb-doc-label">{t("book.outline")}</span>
                    </TipButton>
                    {!readOnly && (
                        <>
                            <TipButton
                                variant="ghost"
                                size="sm"
                                label={t("book.assetAdd")}
                                aria-label={t("book.assetAdd")}
                                onClick={() => input.current?.click()}
                            >
                                <FilePlus2 />
                                <span className="nb-doc-label">{t("book.assetAdd")}</span>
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
                </ToolbarGroup>
                <Badge variant="ghost">
                    {meta.count} {t("book.count")}
                </Badge>
            </Toolbar>
            <div className="nb-doc-content">
                {toc && meta.outline.length > 0 && (
                    <aside className="nb-outline" aria-label={t("book.outline")}>
                        {meta.outline.map((h) => (
                            <Button
                                variant="ghost"
                                size="sm"
                                type="button"
                                key={h.id}
                                style={{ "--indent": h.level - 1 } as React.CSSProperties}
                                data-level={h.level}
                                onClick={() => {
                                    if (!readOnly) {
                                        editor.setTextCursorPosition(h.id, "start");
                                        editor.focus();
                                    }
                                    root.current
                                        ?.querySelector('[data-id="' + CSS.escape(h.id) + '"]')
                                        ?.scrollIntoView({ block: "center" });
                                }}
                            >
                                {h.name || t("book.kind.document")}
                            </Button>
                        ))}
                    </aside>
                )}
                <div
                    className="nb-doc-scroll"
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
                    <References.Provider value={{ entries, open }}>
                        <BlockNoteView
                            editor={editor}
                            editable={!readOnly}
                            filePanel={false}
                            theme={dark ? "dark" : "light"}
                        >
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
                        </BlockNoteView>
                    </References.Provider>
                </div>
            </div>
        </div>
    );
}
