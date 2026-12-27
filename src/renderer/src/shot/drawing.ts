import { intersection, pixelRect } from "../../../shotGeometry";
import type { Frame, Point, Rect, ScreenArea, ShotResult } from "../../../main/shot/protocol";
import { pngBlob } from "./bridge";

export type Photo = ScreenArea & {
    /** 原屏幕像素，绘制时不受当前窗口缩放比例影响。 */
    image: ImageBitmap;
};
export type Pen = "rect" | "ellipse" | "arrow" | "line" | "pen" | "highlight" | "text" | "number" | "mosaic";
export type Mark = {
    /** 标注类别决定绘制方法。 */
    tool: Pen;
    /** 屏幕逻辑坐标，跨屏时共享。 */
    points: Point[];
    /** 绘制时确定的颜色。 */
    color: string;
    /** 文字记录实际字号，其他工具记录笔宽，单位为逻辑像素。 */
    size: number;
    /** 文字或自动序号。 */
    label?: string;
    /** 文字沿字形显示白色描边。 */
    textOutline?: boolean;
    /** 序号的等比缩放倍率。 */
    scale?: number;
};

/**
 * @param source 截图会话提供的原生位图或 PNG。
 * @returns 由浏览器读取原生颜色通道、可直接绘制的图像。
 */
export async function readBitmap(source: Pick<ShotResult, "bitmap" | "png">): Promise<ImageBitmap> {
    const { bitmap, png } = source;
    if (!bitmap) {
        if (!png) throw new Error("image");
        return createImageBitmap(pngBlob(png));
    }
    // 交给浏览器接管此窗口收到的副本，主进程仍持有跨屏合成需要的原始像素。
    const options = {
        format: "BGRA" as const,
        codedWidth: bitmap.width,
        codedHeight: bitmap.height,
        timestamp: 0,
        transfer: [bitmap.bgra.buffer],
    };
    const frame = new VideoFrame(bitmap.bgra, options);
    try {
        return await createImageBitmap(frame);
    } finally {
        frame.close();
    }
}

/** @param frame 主进程拍下的屏幕。 @returns 解码后的图像。 */
export async function decode(frame: Frame): Promise<Photo> {
    return { bounds: frame.bounds, scale: frame.scale, image: await readBitmap(frame) };
}

/** @param a 起点。 @param b 终点。 @returns 正反向拖动都得到正尺寸的选区。 */
export function region(a: Point, b: Point): Rect {
    return {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.max(1, Math.abs(a.x - b.x)),
        height: Math.max(1, Math.abs(a.y - b.y)),
    };
}

/** @param rects 屏幕或选区的可见部分。 @returns 最小外接矩形，保留负坐标。 */
export function union(rects: Rect[]): Rect {
    const x = Math.min(...rects.map((p) => p.x)),
        y = Math.min(...rects.map((p) => p.y));
    return {
        x,
        y,
        width: Math.max(...rects.map((p) => p.x + p.width)) - x,
        height: Math.max(...rects.map((p) => p.y + p.height)) - y,
    };
}

/** @param rect 窗口或微调后的选区。
 * @param screens 每块屏幕在桌面上的边界。
 * @returns 裁掉错位显示器之间没有像素的外边，不打乱跨屏内容的相对位置。
 */
export function visibleRect(rect: Rect, screens: Rect[]): Rect | null {
    const parts = screens.map((bounds) => intersection(rect, bounds)).filter((part) => part !== null);
    return parts.length ? union(parts) : null;
}

/** @param n 请求的坐标。 @param min 最小值。 @param max 最大值。 @returns 可用范围内的坐标。 */
export function clamp(n: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, n));
}

/** @param rect 选区。 @param photos 原屏。 @returns 跨缩放屏按最清晰的一侧合成，单屏按原生比例。 */
export function outputScale(rect: Rect, photos: ScreenArea[]): number {
    const scales = photos.filter((p) => intersection(p.bounds, rect)).map((p) => p.scale);
    return scales.length ? Math.max(...scales) : 1;
}

/** 多屏合成与长图扩容共用单边尺寸和像素总量限制。 */
export const MAX_CANVAS_EDGE = 32760;
export const MAX_CANVAS_PIXELS = 80_000_000;

/** @param w 物理宽度。 @param h 物理高度。 @returns 通过内存和尺寸检查的画布。 */
export function canvasOf(w: number, h: number): HTMLCanvasElement {
    if (w < 1 || h < 1 || w > MAX_CANVAS_EDGE || h > MAX_CANVAS_EDGE || w * h > MAX_CANVAS_PIXELS)
        throw new RangeError("image");
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    return canvas;
}

/** @param mark 文字标注。 @returns 输入预览和成图共用的描边宽度，填色覆盖描边的内半圈。 */
export function textStroke(mark: Mark): number {
    return mark.textOutline ? Math.max(1, mark.size / 9) : 0;
}

/** @param mark 序号标注。 @returns 序号外圆半径。 */
export function numberRadius(mark: Mark): number {
    return (9 + mark.size * 1.5) * (mark.scale ?? 1);
}

/** @param mark 箭头标注。 @returns 箭杆末端和用于填充、点选的三角形。 */
export function arrowHead(mark: Mark) {
    const [a, b] = mark.points;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const length = Math.min(Math.hypot(b.x - a.x, b.y - a.y), mark.size * 3 + 8);
    const end = { x: b.x - Math.cos(angle) * length * 0.7, y: b.y - Math.sin(angle) * length * 0.7 };
    const tip = new Path2D();
    tip.moveTo(b.x, b.y);
    for (const offset of [0.42, -0.42])
        tip.lineTo(b.x - Math.cos(angle + offset) * length, b.y - Math.sin(angle + offset) * length);
    tip.lineTo(end.x, end.y);
    return { end, tip };
}

/** @param mark 线条或几何图形。 @returns 绘制与鼠标命中共用的轮廓，空心图形内部仍可起笔。 */
export function outline(mark: Mark): Path2D {
    const path = new Path2D();
    const a = mark.points[0],
        b = mark.points.at(-1)!;
    if (mark.tool === "rect") path.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    else if (mark.tool === "ellipse") {
        path.ellipse(
            (a.x + b.x) / 2,
            (a.y + b.y) / 2,
            Math.abs(b.x - a.x) / 2,
            Math.abs(b.y - a.y) / 2,
            0,
            0,
            2 * Math.PI,
        );
    } else {
        path.moveTo(a.x, a.y);
        for (const point of mark.points) path.lineTo(point.x, point.y);
    }
    return path;
}

/** @param ctx 已包含之前标注的画布。 @param mark 本次矩形马赛克。 */
function pixelate(ctx: CanvasRenderingContext2D, mark: Mark): void {
    const rect = region(mark.points[0], mark.points.at(-1)!);
    const transform = ctx.getTransform();
    const x = Math.round(rect.x * transform.a + transform.e),
        y = Math.round(rect.y * transform.d + transform.f);
    const width = Math.max(1, Math.round(rect.width * transform.a)),
        height = Math.max(1, Math.round(rect.height * transform.d));
    // 从此刻的可见像素抽样，防止后一次打码把先前已遮挡的内容还原。
    const block = 6 + mark.size * 2;
    const temp = canvasOf(Math.max(1, Math.round(rect.width / block)), Math.max(1, Math.round(rect.height / block)));
    const tiny = temp.getContext("2d")!;
    tiny.imageSmoothingQuality = "high";
    tiny.drawImage(ctx.canvas, x, y, width, height, 0, 0, temp.width, temp.height);
    ctx.resetTransform();
    ctx.imageSmoothingEnabled = false;
    // 透明 PNG 必须先清掉原像素，否则半透明色块叠上去仍会透出字形。
    ctx.clearRect(x, y, width, height);
    ctx.drawImage(temp, x, y, width, height);
}

/** @param ctx 已转换到桌面坐标的画布。 @param mark 标注图元。 */
function draw(ctx: CanvasRenderingContext2D, mark: Mark): void {
    const { points, tool, size, color } = mark;
    const a = points[0];
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = size;
    ctx.lineJoin = ctx.lineCap = "round";
    switch (tool) {
        case "rect":
        case "ellipse":
        case "line":
        case "pen":
            ctx.stroke(outline(mark));
            break;
        case "highlight":
            ctx.globalAlpha = 0.36;
            ctx.lineWidth = 10 + size * 3;
            ctx.stroke(outline(mark));
            break;
        case "arrow": {
            const { end, tip } = arrowHead(mark);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(end.x, end.y);
            ctx.stroke();
            ctx.fill(tip);
            break;
        }
        case "text": {
            ctx.font = `600 ${size}px Outfit,system-ui,sans-serif`;
            ctx.textBaseline = "top";
            const stroke = textStroke(mark);
            ctx.strokeStyle = "#fff";
            if (stroke) ctx.lineWidth = stroke;
            mark.label?.split("\n").forEach((line, index) => {
                const y = a.y + index * size * 1.3;
                if (stroke) ctx.strokeText(line, a.x, y);
                ctx.fillText(line, a.x, y);
            });
            break;
        }
        case "number": {
            const radius = numberRadius(mark);
            ctx.beginPath();
            ctx.arc(a.x, a.y, radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.font = `700 ${radius * 1.2}px Outfit,system-ui,sans-serif`;
            ctx.textBaseline = "middle";
            ctx.textAlign = "center";
            ctx.fillStyle = ["#ffffff", "#fed742", "#48deb5"].includes(color) ? "#15191e" : "white";
            ctx.fillText(mark.label ?? "", a.x, a.y, radius * 1.65);
            break;
        }
        case "mosaic":
            pixelate(ctx, mark);
            break;
    }
    ctx.restore();
}

/** @param photo 单屏原图。 @param rect 整个选区。 @param scale 合成画布的缩放比例。
 * @returns 原图裁剪范围和画布落点。放大镜与合成共用同一组物理像素边界。
 */
export function photoRegion(photo: Photo, rect: Rect, scale: number) {
    const part = intersection(photo.bounds, rect);
    if (!part) return null;
    const source = pixelRect(photo.bounds, part, photo.scale, photo.image);
    const x = Math.round((part.x - rect.x) * scale);
    const y = Math.round((part.y - rect.y) * scale);
    // 对相邻屏幕的公共边只取整一次，避免接缝。
    const width = Math.round((part.x + part.width - rect.x) * scale) - x;
    const height = Math.round((part.y + part.height - rect.y) * scale) - y;
    return { source, target: { x, y, width, height } };
}

/** @param photos 各屏原始像素。 @param rect 目标区域。 @param marks 从底到顶的标注。 @param reuse 绘制笔划时复用同一张画布。 @returns 预览、保存、扫码和识字共用的最终图像。 */
export function compose(
    photos: Photo[],
    rect: Rect,
    marks: Mark[] = [],
    reuse?: HTMLCanvasElement | null,
): HTMLCanvasElement {
    const scale = outputScale(rect, photos);
    const w = Math.round(rect.width * scale),
        h = Math.round(rect.height * scale);
    const canvas = reuse?.width === w && reuse.height === h ? reuse : canvasOf(w, h);
    const ctx = canvas.getContext("2d")!;
    if (canvas === reuse) ctx.reset();
    for (const photo of photos) {
        const region = photoRegion(photo, rect, scale);
        if (!region) continue;
        const { source, target } = region;
        ctx.drawImage(
            photo.image,
            source.x,
            source.y,
            source.width,
            source.height,
            target.x,
            target.y,
            target.width,
            target.height,
        );
    }
    ctx.scale(scale, scale);
    ctx.translate(-rect.x, -rect.y);
    for (const mark of marks) draw(ctx, mark);
    return canvas;
}
