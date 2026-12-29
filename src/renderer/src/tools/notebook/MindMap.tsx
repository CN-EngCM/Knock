import { useId, useRef, useEffect, useState } from "react";
import MindElixir, { type MindElixirData, type NodeObj } from "mind-elixir";
import "mind-elixir/style.css";
import { Pencil, Plus, Undo2, Redo2, Maximize, ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { FormRow } from "@/components/dialogs/settings/shared";
import { FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/dialogs/dialog";
import { useI18n } from "@/i18n/useI18n";
import type { I18n } from "@/i18n";
import { TipButton } from "../TipButton";
import type { EditorProps, Files } from "./editor";

/** @param tree 序列化后的导图。@returns 包括折叠节点、标签、关系线与概要的文本。 */
function searchable(tree: MindElixirData) {
    const text: string[] = [];
    function visit(n: NodeObj) {
        text.push(n.topic, n.hyperLink ?? "", ...(n.tags?.map((v) => (typeof v === "string" ? v : v.text)) ?? []));
        n.children?.forEach(visit);
    }
    visit(tree.nodeData);
    return [...text, ...(tree.arrows?.map((a) => a.label) ?? []), ...(tree.summaries?.map((a) => a.label) ?? [])].join(
        "\n",
    );
}
type DialogDraft = {
    /** 用户还未确认的属性值不能由退出操作替用户提交。 */
    dirty: boolean;
    /** 已确认的图片解码和节点写入需等待完成。 */
    saving?: Promise<void>;
};
type Properties = {
    /** 让宿主可以检查独立弹窗中的输入。 */
    draft: DialogDraft;
    /** 当前选择的节点。 */
    node: NodeObj;
    /** 附件读写。 */
    files: Files;
    /** 更新属性并写入撤销栈。 */
    commit: (value: Partial<NodeObj>) => Promise<void>;
    /** 取消编辑。 */
    close: () => void;
};
/** @param props 导图节点属性面板。@returns 样式与媒体设置。 */
function NodeDialog({ node, files, commit, close, draft }: Properties) {
    const id = useId();
    const picture = useRef<HTMLInputElement>(null);
    const { t } = useI18n();
    const [topic, setTopic] = useState(node.topic);
    const [icon, setIcon] = useState(node.icons?.join("") ?? "");
    const [tags, setTags] = useState(node.tags?.map((v) => (typeof v === "string" ? v : v.text)).join(", ") ?? "");
    const [href, setHref] = useState(node.hyperLink ?? "");
    const [color, setColor] = useState(node.style?.color ?? "");
    const [bg, setBg] = useState(node.style?.background ?? "");
    const [photo, setPhoto] = useState<File>();
    const [remove, setRemove] = useState(false);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    async function apply() {
        if (href.trim() && !/^https?:\/\//i.test(href.trim())) {
            setError(t("book.map.badUrl"));
            return;
        }
        setSaving(true);
        try {
            let image = node.image;
            if (remove) image = undefined;
            if (photo) {
                const thumb = await createImageBitmap(photo);
                const width = Math.min(240, thumb.width);
                const height = Math.max(1, Math.round((thumb.height * width) / thumb.width));
                thumb.close();
                image = { url: await files.upload(photo), width, height, fit: "contain" };
            }
            await commit({
                topic: topic.trim(),
                icons: icon ? [icon] : [],
                tags: tags
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                hyperLink: href.trim(),
                style: { ...node.style, color, background: bg },
                image,
            });
            close();
        } catch {
            setError(t("book.attachment"));
        } finally {
            setSaving(false);
        }
    }
    return (
        <Dialog
            open
            onOpenChange={(v) => {
                if (!v && !saving) close();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("book.map.edit")}</DialogTitle>
                </DialogHeader>
                <form
                    className="grid gap-3"
                    onChangeCapture={() => {
                        draft.dirty = true;
                    }}
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (topic.trim() && !saving) {
                            draft.dirty = true;
                            draft.saving = apply().finally(() => {
                                draft.saving = undefined;
                            });
                        }
                    }}
                >
                    <FormRow>
                        <FieldLabel htmlFor={id}>{t("book.map.topic")}</FieldLabel>
                        <Input id={id} autoFocus value={topic} onChange={(e) => setTopic(e.target.value)} />
                    </FormRow>
                    <FormRow>
                        <FieldLabel htmlFor={id + "-tags"}>{t("book.map.tags")}</FieldLabel>
                        <Input
                            id={id + "-tags"}
                            value={tags}
                            placeholder={t("book.map.tagsHint")}
                            onChange={(e) => setTags(e.target.value)}
                        />
                    </FormRow>
                    <FormRow>
                        <FieldLabel htmlFor={id + "-icon"}>{t("book.map.icon")}</FieldLabel>
                        <Input id={id + "-icon"} value={icon} onChange={(e) => setIcon(e.target.value)} />
                    </FormRow>
                    <div className="grid grid-cols-2 gap-3">
                        <FormRow>
                            <FieldLabel htmlFor={id + "-color"}>{t("book.map.color")}</FieldLabel>
                            <Input
                                id={id + "-color"}
                                type="color"
                                className="p-0.5"
                                value={color || "#192630"}
                                onChange={(e) => setColor(e.target.value)}
                            />
                        </FormRow>
                        <FormRow>
                            <FieldLabel htmlFor={id + "-bg"}>{t("book.map.bg")}</FieldLabel>
                            <Input
                                id={id + "-bg"}
                                type="color"
                                className="p-0.5"
                                value={bg || "#ffffff"}
                                onChange={(e) => setBg(e.target.value)}
                            />
                        </FormRow>
                    </div>
                    <FormRow>
                        <FieldLabel htmlFor={id + "-url"}>{t("book.map.url")}</FieldLabel>
                        <Input id={id + "-url"} type="url" value={href} onChange={(e) => setHref(e.target.value)} />
                    </FormRow>
                    <FormRow>
                        <FieldLabel htmlFor={id + "-picture"}>{t("book.image")}</FieldLabel>
                        <Button
                            type="button"
                            id={id + "-picture"}
                            variant="outline"
                            onClick={() => picture.current?.click()}
                        >
                            <ImagePlus />
                            <span className="truncate">{photo?.name ?? t("book.assetAdd")}</span>
                        </Button>
                        <input
                            hidden
                            ref={picture}
                            type="file"
                            accept="image/*"
                            onChange={(e) => {
                                setPhoto(e.target.files?.[0]);
                                setRemove(false);
                            }}
                        />
                    </FormRow>
                    {node.image && !photo && (
                        <FormRow>
                            <FieldLabel htmlFor={id + "-remove"}>{t("book.removeImage")}</FieldLabel>
                            <Switch
                                id={id + "-remove"}
                                checked={remove}
                                onCheckedChange={(value) => {
                                    draft.dirty = true;
                                    setRemove(value);
                                }}
                            />
                        </FormRow>
                    )}
                    {error && (
                        <p role="alert" className="text-destructive">
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" disabled={saving} onClick={close}>
                            {t("common.cancel")}
                        </Button>
                        <Button type="submit" variant="primary" disabled={saving || !topic.trim()}>
                            {t("common.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** @param t 当前语言。@returns 思维导图内置菜单和连线提示。 */
function menuLabels(t: I18n["t"]) {
    return {
        addChild: t("book.map.add"),
        addParent: t("book.map.parent"),
        addSibling: t("book.map.sibling"),
        removeNode: t("book.map.remove"),
        focus: t("book.map.focus"),
        cancelFocus: t("book.map.cancelFocus"),
        moveUp: t("book.map.up"),
        moveDown: t("book.map.down"),
        link: t("book.map.link"),
        linkBidirectional: t("book.map.both"),
        clickTips: t("book.map.target"),
        summary: t("book.map.summary"),
    };
}

/** @param map 当前导图。@param t 新语言。菜单插件只在初始化时创建 DOM，原地更新以保留节点编辑和撤销记录。 */
function translateMenu(map: MindElixir, t: I18n["t"]) {
    map.newTopicName = t("book.node");
    const menu = map.contextMenu;
    if (typeof menu !== "object" || !menu.locale) return;
    const next = menuLabels(t);
    const labels = new Map<string, string>();
    for (const key of Object.keys(next) as (keyof typeof next)[]) labels.set(menu.locale[key], next[key]);
    Object.assign(menu.locale, next);
    const edit = menu.extend?.[0];
    if (edit) {
        labels.set(edit.name, t("book.map.edit"));
        edit.name = t("book.map.edit");
    }
    for (const item of map.container.querySelectorAll(".context-menu li > span:first-child, .tips")) {
        const value = labels.get(item.textContent);
        if (value) item.textContent = value;
    }
}

/** @param props 导图快照与本地附件。@returns 可独立撤销的思维导图。 */
export default function MindMap({ data, title, readOnly, connect, files, dark, change, error }: EditorProps) {
    const { t } = useI18n();
    const box = useRef<HTMLDivElement>(null);
    const mind = useRef<MindElixir | null>(null);
    const [target, setTarget] = useState<NodeObj>();
    const draft = useRef<DialogDraft>({ dirty: false });
    const [layout, setLayout] = useState((data as MindElixirData | null)?.direction ?? MindElixir.SIDE);
    const init = useRef({ title, dark, t });
    init.current = { title, dark, t };
    useEffect(() => {
        let stopped = false,
            stopHistory: (() => void) | undefined;
        async function start() {
            if (stopped || !box.current) return;
            const { t, dark, title } = init.current;
            const tree = data ? structuredClone(data as MindElixirData) : MindElixir.new(title);
            const locale = menuLabels(t);
            const map = new MindElixir({
                el: box.current,
                editable: !readOnly,
                toolBar: false,
                alignment: "nodes",
                allowUndo: !readOnly,
                keypress: !readOnly,
                contextMenu: readOnly
                    ? false
                    : {
                          locale,
                          extend: [{ name: t("book.map.edit"), onclick: () => setTarget(map.currentNode?.nodeObj) }],
                      },
                newTopicName: t("book.node"),
                imageProxy: files.resolve,
                before: {
                    // 节点粘贴时需要同步绘制图片，先核实整棵子树的附件都可用。
                    copyNodes: async (topics) => {
                        const nodes = topics.map((topic) => topic.nodeObj);
                        for (const node of nodes) {
                            if (node.image && !(await files.include(node.image.url))) {
                                error("book.attachment");
                                return false;
                            }
                            if (node.children) nodes.push(...node.children);
                        }
                        return !stopped;
                    },
                },
                direction: tree.direction ?? MindElixir.SIDE,
                theme: dark ? MindElixir.DARK_THEME : MindElixir.THEME,
            });
            mind.current = map;
            const problem = await map.init(tree);
            if (stopped) return;
            if (problem) throw problem;
            if (t !== init.current.t) translateMenu(map, init.current.t);
            if (map.container.clientWidth && map.container.clientHeight) map.scaleFit();
            map.bus.addListener("operation", (o) => {
                if (o.name !== "beginEdit") change();
            });
            map.bus.addListener("changeDirection", () => {
                setLayout(map.direction);
                change();
            });
            map.bus.addListener("updateArrowDelta", change);
            stopHistory = map.historyStack?.subscribe(change);
            connect({
                editing: () => draft.current.dirty || !!box.current?.querySelector('[contenteditable="true"]:focus'),
                finish: async () => {
                    await draft.current.saving;
                    const edit = document.activeElement;
                    if (edit instanceof HTMLElement && box.current?.contains(edit) && edit.isContentEditable) {
                        edit.blur();
                        await new Promise((resolve) => setTimeout(resolve, 0));
                    }
                    return true;
                },
                capture: () => {
                    const { nodeData, arrows, summaries, direction } = map.getData();
                    const tree = { nodeData, arrows, summaries, direction };
                    return { data: tree, text: searchable(tree) };
                },
            });
        }
        void Promise.resolve()
            .then(start)
            .catch(() => {
                if (!stopped) error("book.readError");
            });
        return () => {
            stopped = true;
            stopHistory?.();
            connect(null);
            mind.current?.destroy();
            mind.current = null;
        };
    }, [data, files, connect, readOnly, change, error]);
    useEffect(() => {
        mind.current?.changeTheme(dark ? MindElixir.DARK_THEME : MindElixir.THEME);
    }, [dark]);
    useEffect(() => {
        if (mind.current) translateMenu(mind.current, t);
    }, [t]);
    function edit() {
        const node = mind.current?.currentNode;
        if (!node) error("book.map.pick");
        else setTarget(node.nodeObj);
    }
    return (
        <>
            <Toolbar className="nb-editorbar">
                <ToolbarGroup>
                    {!readOnly && (
                        <>
                            <TipButton
                                size="icon"
                                variant="ghost"
                                label={t("book.map.add")}
                                aria-label={t("book.map.add")}
                                onClick={() => {
                                    const m = mind.current;
                                    if (m) void m.addChild(m.currentNode ?? m.findEle(m.nodeData.id));
                                }}
                            >
                                <Plus />
                            </TipButton>
                            <TipButton
                                size="icon"
                                variant="ghost"
                                label={t("book.map.edit")}
                                aria-label={t("book.map.edit")}
                                onClick={edit}
                            >
                                <Pencil />
                            </TipButton>
                            <TipButton
                                size="icon"
                                variant="ghost"
                                label={t("book.undo")}
                                aria-label={t("book.undo")}
                                onClick={() => mind.current?.undo()}
                            >
                                <Undo2 />
                            </TipButton>
                            <TipButton
                                size="icon"
                                variant="ghost"
                                label={t("book.redo")}
                                aria-label={t("book.redo")}
                                onClick={() => mind.current?.redo()}
                            >
                                <Redo2 />
                            </TipButton>
                        </>
                    )}
                    <TipButton
                        size="icon"
                        variant="ghost"
                        label={t("book.map.fit")}
                        aria-label={t("book.map.fit")}
                        onClick={() => mind.current?.scaleFit()}
                    >
                        <Maximize />
                    </TipButton>
                </ToolbarGroup>
                {!readOnly && (
                    <ToolbarGroup>
                        <Button
                            variant="ghost"
                            size="sm"
                            active={layout === 2}
                            onClick={() => mind.current?.initSide()}
                        >
                            {t("book.map.side")}
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            active={layout === 1}
                            onClick={() => mind.current?.initRight()}
                        >
                            {t("book.map.right")}
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            active={layout === 0}
                            onClick={() => mind.current?.initLeft()}
                        >
                            {t("book.map.left")}
                        </Button>
                    </ToolbarGroup>
                )}
            </Toolbar>
            <div className="nb-fit nb-map" ref={box} />
            {target && (
                <NodeDialog
                    node={target}
                    files={files}
                    draft={draft.current}
                    close={() => {
                        draft.current.dirty = false;
                        setTarget(undefined);
                    }}
                    commit={async (patch) => {
                        const map = mind.current;
                        if (map) await map.reshapeNode(map.findEle(target.id), patch);
                    }}
                />
            )}
        </>
    );
}
