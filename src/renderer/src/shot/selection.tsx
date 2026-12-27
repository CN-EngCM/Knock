import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { contains, pixelRect } from "../../../shotGeometry";
import type { Point, Rect, ShotInit } from "../../../main/shot/protocol";
import { useI18n } from "@/i18n/useI18n";
import { clamp, photoRegion, type Photo } from "./drawing";
import { send } from "./bridge";

export type Overlay = Extract<ShotInit, { mode: "capture" | "quick" }>;

/** @param view 屏幕遮罩。 @param point 指针位置，拖选时暂停自动查找。
 * @param detectControls 仅在控件模式下向主进程查询子控件。
 * @returns 当前选中层级和切换操作。
 */
export function useTarget(view: Overlay | undefined, point: Point | null, detectControls: boolean) {
    const [children, setChildren] = useState<Rect[]>([]);
    const [level, setLevel] = useState(0);
    const index = view && point ? view.targets.findIndex((box) => contains(box, point)) : -1;
    const parent = view?.targets[index];
    useEffect(() => {
        if (!detectControls) return;
        setChildren([]);
        setLevel(0);
        if (!parent || !point) return;
        let live = true;
        const timer = setTimeout(async () => {
            const result = await send({
                op: "controls",
                point: { x: Math.round(point.x), y: Math.round(point.y) },
                index,
            });
            if (live && result.controls) setChildren(result.controls);
        }, 95);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [detectControls, index, point, parent]);
    const choices = parent ? [...children, parent] : [];
    return {
        target: choices[Math.min(level, choices.length - 1)] ?? null,
        cycle: (delta: number) => setLevel((old) => clamp(old + Math.sign(delta), 0, Math.max(0, choices.length - 1))),
    };
}

/** @param photo 当前屏幕原图。 @param point 桌面逻辑坐标。 @param canvas 放大镜画布。
 * @param box 截图选区。 @param preview 包含标注和马赛克的选区预览。 @returns 同一中心像素的 HEX 和 RGB 值。
 */
function inspectPixel(
    photo: Photo,
    point: Point,
    canvas: HTMLCanvasElement,
    box: Rect | null,
    preview?: HTMLCanvasElement | null,
) {
    const side = canvas.width;
    const mid = Math.floor(side / 2);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // 先确定鼠标指向的原图像素。用实际裁剪起点对齐预览，避免分数缩放下对相对位置再次取整。
    const pixel = 1 / photo.scale;
    const { x, y } = pixelRect(photo.bounds, { ...point, width: pixel, height: pixel }, photo.scale, photo.image);
    ctx.drawImage(photo.image, x - mid, y - mid, side, side, 0, 0, side, side);
    const region = box && preview && photoRegion(photo, box, photo.scale);
    if (preview && region) {
        const { source, target } = region;
        ctx.drawImage(
            preview,
            target.x,
            target.y,
            target.width,
            target.height,
            mid + source.x - x,
            mid + source.y - y,
            source.width,
            source.height,
        );
    }
    const [r, g, b] = ctx.getImageData(mid, mid, 1, 1).data;
    const channels = [r, g, b];
    return {
        /** 色块和快捷键复制共用大写的十六进制值。 */
        hex:
            "#" +
            channels
                .map((n) => n.toString(16).padStart(2, "0"))
                .join("")
                .toUpperCase(),
        /** 红、绿、蓝三个通道的十进制值。 */
        rgb: channels.join(", "),
    };
}

export interface LensHandle {
    /** 放大镜中带 C 标记的完整色值。 */
    color: string;
    /** 选区预览绘制完成后从最新画面取色。 */
    refresh: (preview?: HTMLCanvasElement | null) => void;
}

interface LensProps {
    /** 编辑器负责在预览绘制后触发取色。 */
    ref: Ref<LensHandle>;
    /** 当前屏幕的原图。 */
    photo: Photo;
    /** 鼠标在桌面上的位置。 */
    point: Point;
    /** 当前截图选区。 */
    box: Rect | null;
    /** 本次截图是否以 RGB 格式复制颜色。 */
    copyRgb: boolean;
    /** 输入文字时字母键留给输入框。 */
    typing: boolean;
    /** 快捷识字不提供取色快捷键。 */
    quick: boolean;
    /** 能否单击选择窗口。 */
    smart: boolean;
}

/** @param props 鼠标位置和取色结果。 @returns 跟随鼠标的像素预览和颜色。 */
export function Lens({ ref, photo, point, box, copyRgb, typing, quick, smart }: LensProps) {
    const panel = useRef<HTMLElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [color, setColor] = useState({ hex: "", rgb: "" });
    const { t } = useI18n();
    const rgb = `${t("shot.rgb")}(${color.rgb})`;
    const copyKey = !quick && !typing && <kbd>C</kbd>;
    // 颜色随每个像素变化，只刷新放大镜，避免整条工具栏重复渲染。
    useImperativeHandle(ref, () => ({
        color: copyRgb ? rgb : color.hex,
        refresh: (preview) => {
            const next = inspectPixel(photo, point, canvas.current!, box, preview);
            if (next.hex !== color.hex) setColor(next);
        },
    }));
    useLayoutEffect(() => {
        const el = panel.current!;
        const { offsetWidth: width, offsetHeight: height } = el;
        const x = point.x - photo.bounds.x;
        const y = point.y - photo.bounds.y;
        const gap = 22;
        const right = x + gap;
        const below = y + gap;
        const left = right + width <= innerWidth ? right : x - gap - width;
        const top = below + height <= innerHeight ? below : y - gap - height;
        el.style.left = clamp(left, 0, innerWidth - width) + "px";
        el.style.top = clamp(top, 0, innerHeight - height) + "px";
    }, [point, photo, box, typing]);
    return (
        <aside className="shot-lens" ref={panel}>
            <div>
                <canvas ref={canvas} width={15} height={15} />
            </div>
            <p>
                <i style={{ background: color.hex }} />
                {color.hex}
                {!copyRgb && copyKey}
            </p>
            <span className="shot-lens-rgb">
                {rgb}
                {copyRgb && copyKey}
            </span>
            {!box && <small>{t(quick ? "shot.quick" : smart ? "shot.select" : "shot.manual")}</small>}
        </aside>
    );
}

interface GuideProps {
    /** 选区相对当前屏幕的位置，跨屏时可以是负坐标。 */
    box: Rect;
    /** 放大镜中心在本屏的位置，鼠标离开本屏时为空。 */
    point: Point | null;
}

/** @param props 本屏的选区和指针。 @returns 只用于对齐的图层，不参与取色和截图合成。 */
export function Guides({ box, point }: GuideProps) {
    const { x, y, width, height } = box;
    const right = x + width;
    const bottom = y + height;
    const midX = x + width / 2;
    const midY = y + height / 2;
    // 按物理像素取整，避免分数缩放时同一条线在拖动中忽粗忽细。
    const pixel = 1 / devicePixelRatio;
    const thickness = Math.round(1.5 * devicePixelRatio) * pixel;
    const cross = point && `M${point.x} 0V${innerHeight} M0 ${point.y}H${innerWidth}`;
    return (
        <svg className="shot-guides" aria-hidden="true">
            <g stroke="var(--edge)" strokeWidth={thickness} strokeDasharray="10 4">
                {/* 四条边只向框外延伸，避免虚线盖住选框的实线。 */}
                {[x, right].map((left) => (
                    <g key={left}>
                        <line x1={left} x2={left} y2={y} />
                        <line x1={left} x2={left} y1={bottom} y2="100%" />
                    </g>
                ))}
                {[y, bottom].map((top) => (
                    <g key={top}>
                        <line y1={top} y2={top} x2={x} />
                        <line y1={top} y2={top} x1={right} x2="100%" />
                    </g>
                ))}
                <line x1={midX} x2={midX} y2="100%" />
                <line y1={midY} y2={midY} x2="100%" />
            </g>
            {cross && (
                <g>
                    <path d={cross} stroke="#0004" strokeWidth={3 * pixel} />
                    <path d={cross} stroke="#fffd" strokeWidth={pixel} />
                </g>
            )}
        </svg>
    );
}

export type Edge = "nw" | "n" | "ne" | "w" | "e" | "sw" | "s" | "se";
export const edges: Edge[] = ["nw", "n", "ne", "w", "e", "sw", "s", "se"];
const arrowEdges: Record<string, Edge> = { ArrowLeft: "w", ArrowRight: "e", ArrowUp: "n", ArrowDown: "s" };

/** @param key 方向键。 @param expand 是否向外扩。 @param shrink 是否向内缩。 @returns 方向选边，只有收缩时位移与箭头相反。 */
export function arrowStep(key: string, expand: boolean, shrink: boolean) {
    const edge = arrowEdges[key];
    if (!edge || (expand && shrink)) return null;
    const step = shrink ? -1 : 1;
    const handle: Edge | "move" = expand || shrink ? edge : "move";
    return {
        handle,
        delta: { x: edge === "w" ? -step : edge === "e" ? step : 0, y: edge === "n" ? -step : edge === "s" ? step : 0 },
    };
}

/** @param rect 起始区域。 @param handle 拖动的边或整个区域。 @param delta 相对起点的逻辑位移。 @param limit 桌面或图片范围。 @returns 保持对边不动，最小为一像素的矩形。 */
export function adjust(rect: Rect, handle: Edge | "move", delta: Point, limit: Rect): Rect {
    const right = rect.x + rect.width,
        bottom = rect.y + rect.height;
    const maxX = limit.x + limit.width,
        maxY = limit.y + limit.height;
    if (handle === "move") {
        return {
            ...rect,
            x: clamp(rect.x + delta.x, limit.x, maxX - rect.width),
            y: clamp(rect.y + delta.y, limit.y, maxY - rect.height),
        };
    }
    // 水平线和垂直线可能本来就没有高度或宽度，向内收缩时不应反向撑开。
    const minWidth = Math.min(1, rect.width);
    const minHeight = Math.min(1, rect.height);
    const x = handle.includes("w") ? clamp(rect.x + delta.x, limit.x, right - minWidth) : rect.x;
    const y = handle.includes("n") ? clamp(rect.y + delta.y, limit.y, bottom - minHeight) : rect.y;
    const endX = handle.includes("e") ? clamp(right + delta.x, x + minWidth, maxX) : right;
    const endY = handle.includes("s") ? clamp(bottom + delta.y, y + minHeight, maxY) : bottom;
    return { x, y, width: endX - x, height: endY - y };
}
