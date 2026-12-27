import { Toolbar as ToolStrip, ToolbarSeparator } from "@/components/ui/toolbar";
import { TipButton } from "@/tools/TipButton";
import { useLayoutEffect, useRef, useState } from "react";
import {
    ArrowUpRight,
    Check,
    Circle,
    CircleDot,
    Copy,
    ExternalLink,
    Highlighter,
    Minus,
    Pencil,
    Pin,
    Redo2,
    Save,
    ScanBarcode,
    ScanText,
    ScrollText,
    Square,
    SquaresIntersect,
    Type,
    Undo2,
    X,
    type LucideIcon,
} from "lucide-react";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n";
import type { Rect } from "../../../main/shot/protocol";
import { send } from "./bridge";
import { clamp, type Pen } from "./drawing";

const tools: [Pen, LucideIcon][] = [
    ["rect", Square],
    ["ellipse", Circle],
    ["arrow", ArrowUpRight],
    ["line", Minus],
    ["pen", Pencil],
    ["highlight", Highlighter],
    ["text", Type],
    ["number", CircleDot],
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
    /** 笔宽，同时影响文字字号和马赛克块大小。 */
    size: number;
};

/** @returns 上次使用的颜色和笔宽，截图内容不会保存在偏好里。 */
export function initialBrush(): Brush {
    const brush: Brush = { tool: null, color: colors[0], size: sizes[0] };
    try {
        const saved = JSON.parse(
            localStorage.getItem("mypage-screenshot-brush") ?? localStorage.getItem("knock-brush") ?? "{}",
        );
        if (colors.includes(saved.color)) brush.color = saved.color;
        if (sizes.includes(saved.size)) brush.size = saved.size;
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
    /** 更新画笔。 */
    change: (value: Brush) => void;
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
export function Toolbar({ anchor, brush, change, undo, redo, replace, code, mac, run }: Props) {
    const { t } = useI18n();
    const ref = useRef<HTMLDivElement>(null);
    const [details, setDetails] = useState(false);
    const [copied, setCopied] = useState(false);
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
    /** @param next 新的画笔选择，只记住颜色和粗细。 */
    function apply(next: Brush) {
        change(next);
        try {
            localStorage.setItem("mypage-screenshot-brush", JSON.stringify({ color: next.color, size: next.size }));
        } catch {
            /* 仍允许本次绘制。 */
        }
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
                <div className="shot-palette">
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
                    {sizes.map((size) => (
                        <TipButton
                            variant="ghost"
                            size="icon"
                            key={size}
                            aria-label={t("shot.thickness") + " " + size}
                            active={brush.size === size}
                            label={String(size)}
                            onClick={() => apply({ ...brush, size })}
                        >
                            <span style={{ width: size + 3, height: size + 3 }} />
                        </TipButton>
                    ))}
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
