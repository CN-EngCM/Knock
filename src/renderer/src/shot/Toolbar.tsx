import { Toolbar as ToolStrip, ToolbarSeparator } from "@/components/ui/toolbar";
import { TipButton } from "@/tools/TipButton";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
    ArrowUpRight,
    Check,
    Circle,
    Copy,
    createLucideIcon,
    ExternalLink,
    Highlighter,
    Minus,
    Pencil,
    Pin,
    Plus,
    Redo2,
    Save,
    ScanBarcode,
    ScanText,
    ScrollText,
    Square,
    SquaresIntersect,
    Type,
    TypeOutline,
    Undo2,
    X,
    type LucideIcon,
} from "lucide-react";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n";
import type { Rect } from "../../../main/shot/protocol";
import { intersection } from "../../../shotGeometry";
import { send } from "./bridge";
import { clamp, MAX_CANVAS_EDGE, type Pen } from "./drawing";

const CircleOne = createLucideIcon("CircleOne", [
    ["circle", { cx: "12", cy: "12", r: "10", key: "circle" }],
    ["path", { d: "M9.5 9 12.5 7v10M9.5 17h6", key: "one" }],
]);

const tools: [Pen, LucideIcon][] = [
    ["rect", Square],
    ["ellipse", Circle],
    ["arrow", ArrowUpRight],
    ["line", Minus],
    ["pen", Pencil],
    ["highlight", Highlighter],
    ["text", Type],
    ["number", CircleOne],
    ["mosaic", SquaresIntersect],
];
const colors = ["#ff4a48", "#fb8935", "#fed742", "#48deb5", "#339cff", "#a07aff", "#ffffff", "#192630"];
const sizes = [2, 4, 6, 9];

export type Action = "undo" | "redo" | "copy" | "pin" | "save" | "image" | "long" | "replace" | "close";
export type Brush = {
    /** 选中工具，再点一次恢复选区拖动。 */
    tool: Pen | null;
    /** 当前颜色。 */
    color: string;
    /** 笔宽，同时影响马赛克块大小。 */
    size: number;
    /** 文字单独记忆字号，避免把大字号用作其他画笔的线宽。 */
    fontSize: number;
    /** 是否在文字外侧描白边。 */
    textOutline: boolean;
};

/** @returns 上次使用的画笔和文字样式，截图内容不会保存在偏好里。 */
export function initialBrush(): Brush {
    const brush: Brush = { tool: null, color: colors[0], size: sizes[0], fontSize: 18, textOutline: true };
    try {
        const saved = JSON.parse(
            localStorage.getItem("mypage-screenshot-brush") ?? localStorage.getItem("knock-brush") ?? "{}",
        );
        if (colors.includes(saved.color)) brush.color = saved.color;
        if (sizes.includes(saved.size)) {
            brush.size = saved.size;
            // 仅保存笔宽的偏好按对应字号初始化。
            brush.fontSize = 12 + brush.size * 3;
        }
        if (Number.isFinite(saved.fontSize)) brush.fontSize = clamp(saved.fontSize, 1, MAX_CANVAS_EDGE);
        if (typeof saved.textOutline === "boolean") brush.textOutline = saved.textOutline;
    } catch {
        /* 存储不可用时使用默认画笔。 */
    }
    return brush;
}

interface Props {
    /** 窗口内的选区位置，图片编辑时留空。 */
    anchor?: Rect;
    /** 当前标注样式。 */
    brush: Brush;
    /** 输入框可能随换行和字号变化而增高，工具栏需要避开它。 */
    textInput?: RefObject<HTMLTextAreaElement | null>;
    /** 输入多位字号时，连续变更合并成一次撤销。 */
    change: (value: Brush, merge?: boolean) => void;
    /** 可回退的标注。 */
    undo: boolean;
    /** 可重新应用的标注。 */
    redo: boolean;
    /** 编辑现有贴图时显示更新动作。 */
    replace: boolean;
    /** 识别出的条码或二维码。 */
    code: string;
    /** 命令键使用平台对应的符号。 */
    mac: boolean;
    /** 执行一次按钮操作。 */
    run: (action: Action) => void;
}

/** @param props 选区和工具状态。 @returns 靠近选区并避开屏幕边界的工具栏。 */
export function Toolbar({ anchor, brush, textInput, change, undo, redo, replace, code, mac, run }: Props) {
    const { t } = useI18n();
    const ref = useRef<HTMLDivElement>(null);
    const [details, setDetails] = useState(false);
    const [copied, setCopied] = useState(false);
    const [sizeDraft, setSizeDraft] = useState<string | null>(null);
    const sizeStart = useRef<number | null>(null);
    const mod = mac ? "⌘" : "Ctrl+";
    useLayoutEffect(() => {
        const bar = ref.current;
        if (!bar || !anchor) return;
        const position = () => {
            const { offsetWidth: w, offsetHeight: h } = bar;
            const below = anchor.y + anchor.height + 10;
            const above = anchor.y - h - 10;
            const top = below + h <= innerHeight - 6 ? below : above >= 6 ? above : innerHeight - h - 12;
            bar.style.left = clamp(anchor.x + anchor.width - w, 6, innerWidth - w - 6) + "px";
            bar.style.top = clamp(top, 6, innerHeight - h - 6) + "px";
        };
        position();
        const observer = new ResizeObserver(position);
        observer.observe(bar);
        return () => observer.disconnect();
    }, [anchor]);
    useLayoutEffect(() => {
        const bar = ref.current;
        const field = textInput?.current;
        if (!bar || !field) return;
        // 只在遮挡文字时挪动，失焦时保持按钮位置，避免按下和松开落在不同位置。
        const observer = new ResizeObserver(() => {
            const text = field.getBoundingClientRect();
            const rect = bar.getBoundingClientRect();
            if (!intersection(rect, text)) return;
            const above = text.top - rect.height - 10;
            const below = text.bottom + 10;
            if (above >= 6) bar.style.top = above + "px";
            else if (below + rect.height <= innerHeight - 6) bar.style.top = below + "px";
        });
        observer.observe(field);
        return () => observer.disconnect();
    }, [textInput]);
    /** @param next 新的画笔选择。 @param merge 是否仍在键入同一个字号。 */
    function apply(next: Brush, merge = false) {
        change(next, merge);
        try {
            const { color, size, fontSize, textOutline } = next;
            localStorage.setItem("mypage-screenshot-brush", JSON.stringify({ color, size, fontSize, textOutline }));
        } catch {
            /* 仍允许本次绘制。 */
        }
    }
    /** @param value 输入或微调后的实际字号。 @param typing 是否正在键入数字。 */
    function setFontSize(value: number, typing = false) {
        if (!Number.isFinite(value)) return;
        const fontSize = clamp(value, 1, MAX_CANVAS_EDGE);
        if (fontSize === brush.fontSize) return;
        const merge = typing && sizeStart.current !== null;
        if (typing) sizeStart.current ??= brush.fontSize;
        apply({ ...brush, fontSize }, merge);
    }
    /** @param name 动作。 @param key 文案键。 @param Icon 图标。 @param hotkey 按键提示。 @param disabled 是否禁用。 @returns 工具栏按钮。 */
    function action(name: Action, key: MessageKey, Icon: LucideIcon, hotkey = "", disabled = false) {
        return (
            <TipButton
                variant="ghost"
                size="icon"
                type="button"
                data-action={name}
                aria-label={t(key)}
                label={t(key) + (hotkey ? ` (${hotkey})` : "")}
                disabled={disabled}
                onClick={() => run(name)}
            >
                <Icon />
            </TipButton>
        );
    }
    return (
        <div
            ref={ref}
            className="shot-bar"
            data-anchored={!!anchor}
            onPointerDown={(e) => {
                e.stopPropagation();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
            }}
        >
            <ToolStrip
                className="shot-strip gan-no-drag h-auto border-0 bg-none px-0 shadow-none"
                aria-label={t("shot.draw")}
            >
                {tools.map(([tool, Icon]) => (
                    <TipButton
                        variant="ghost"
                        size="icon"
                        key={tool}
                        data-pen={tool}
                        active={brush.tool === tool}
                        label={t(`shot.${tool}`)}
                        aria-label={t(`shot.${tool}`)}
                        onClick={() => apply({ ...brush, tool: brush.tool === tool ? null : tool })}
                    >
                        <Icon />
                    </TipButton>
                ))}
                <ToolbarSeparator className="mx-1" />
                {action("undo", "shot.undo", Undo2, mod + "Z", !undo)}
                {action("redo", "shot.redo", Redo2, mod + "Shift+Z", !redo)}
                <ToolbarSeparator className="mx-1" />
                {anchor && action("long", "shot.scroll", ScrollText, "L")}
                {action("image", "shot.ocr", ScanText, "O")}
                {code && (
                    <TipButton
                        variant="ghost"
                        size="icon"
                        data-action="code"
                        aria-label={t("shot.barcode")}
                        label={t("shot.barcode")}
                        aria-expanded={details}
                        onClick={() => setDetails(!details)}
                    >
                        <ScanBarcode />
                    </TipButton>
                )}
                {action("pin", "shot.pin", Pin, mod + "T")}
                {action("save", "shot.save", Save, mod + "S")}
                <ToolbarSeparator className="mx-1" />
                {action("close", "shot.cancel", X, "Esc")}
                {replace && action("replace", "shot.replace", Check)}
                {action("copy", "shot.copyExit", replace ? Copy : Check, "Enter")}
            </ToolStrip>
            {brush.tool && (
                <div
                    className="shot-palette"
                    onPointerDown={(e) => {
                        // 让文字框保留焦点和选区，点颜色或字号不会触发失焦提交。
                        if (textInput && !(e.target instanceof HTMLInputElement)) {
                            e.preventDefault();
                            textInput.current?.focus({ preventScroll: true });
                        }
                    }}
                >
                    {brush.tool !== "mosaic" &&
                        colors.map((color) => (
                            <TipButton
                                variant="ghost"
                                size="icon"
                                key={color}
                                label={color}
                                aria-label={t("shot.color") + " " + color}
                                active={brush.color === color}
                                onClick={() => apply({ ...brush, color })}
                            >
                                <span style={{ background: color }} />
                            </TipButton>
                        ))}
                    {brush.tool !== "mosaic" && <ToolbarSeparator className="mx-1" />}
                    {brush.tool === "text" ? (
                        <>
                            <div className="shot-font-size">
                                <TipButton
                                    variant="ghost"
                                    size="icon"
                                    label={t("shot.smaller")}
                                    aria-label={t("shot.smaller")}
                                    disabled={brush.fontSize <= 1}
                                    onClick={() => setFontSize(brush.fontSize - 1)}
                                >
                                    <Minus />
                                </TipButton>
                                <input
                                    type="number"
                                    aria-label={t("shot.fontSize")}
                                    min={1}
                                    max={MAX_CANVAS_EDGE}
                                    value={sizeDraft ?? Number(brush.fontSize.toFixed(2))}
                                    onFocus={(e) => e.currentTarget.select()}
                                    onChange={(e) => {
                                        setSizeDraft(e.currentTarget.value);
                                        setFontSize(e.currentTarget.valueAsNumber, true);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key !== "Enter" && e.key !== "Escape") return;
                                        e.preventDefault();
                                        if (e.key === "Escape" && sizeStart.current !== null)
                                            setFontSize(sizeStart.current, true);
                                        if (textInput?.current) textInput.current.focus({ preventScroll: true });
                                        else e.currentTarget.blur();
                                    }}
                                    onBlur={() => {
                                        setSizeDraft(null);
                                        sizeStart.current = null;
                                    }}
                                />
                                <TipButton
                                    variant="ghost"
                                    size="icon"
                                    label={t("shot.larger")}
                                    aria-label={t("shot.larger")}
                                    disabled={brush.fontSize >= MAX_CANVAS_EDGE}
                                    onClick={() => setFontSize(brush.fontSize + 1)}
                                >
                                    <Plus />
                                </TipButton>
                            </div>
                            <TipButton
                                className="shot-outline-toggle"
                                variant="ghost"
                                size="icon"
                                aria-label={t("shot.textOutline")}
                                label={t("shot.textOutline")}
                                active={brush.textOutline}
                                onClick={() => apply({ ...brush, textOutline: !brush.textOutline })}
                            >
                                <TypeOutline />
                                {t("shot.textOutline")}
                            </TipButton>
                        </>
                    ) : (
                        sizes.map((size) => {
                            const label = t("shot.thickness") + " " + size;
                            return (
                                <TipButton
                                    variant="ghost"
                                    size="icon"
                                    key={size}
                                    aria-label={label}
                                    active={brush.size === size}
                                    label={label}
                                    onClick={() => apply({ ...brush, size })}
                                >
                                    <span style={{ width: size + 3, height: size + 3 }} />
                                </TipButton>
                            );
                        })
                    )}
                </div>
            )}
            {code && details && (
                <div className="shot-code">
                    <span>{code}</span>
                    <TipButton
                        variant="ghost"
                        size="icon"
                        label={t("shot.scanCopy")}
                        aria-label={t("shot.scanCopy")}
                        onClick={async () => {
                            if (!(await send({ op: "text", text: code })).error) {
                                setCopied(true);
                                setTimeout(() => setCopied(false), 1300);
                            }
                        }}
                    >
                        {copied ? <Check /> : <Copy />}
                    </TipButton>
                    {/^https?:\/\//i.test(code) && (
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t("shot.open")}
                            aria-label={t("shot.open")}
                            onClick={() => void send({ op: "url", url: code })}
                        >
                            <ExternalLink />
                        </TipButton>
                    )}
                </div>
            )}
        </div>
    );
}
