import { intersection } from "../../../shotGeometry";
import type { Frame, Point, Rect } from "../../../main/shot/protocol";
import { pngBlob } from "./bridge";

export type Photo = Omit<Frame, "png"> & {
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
    /** 逻辑像素线宽。 */
    size: number;
    /** 文字或自动序号。 */
    label?: string;
};

/** @param frame 主进程拍下的屏幕。 @returns 解码后的图像。 */
export async function decode(frame: Frame): Promise<Photo> {
    return { bounds: frame.bounds, scale: frame.scale, image: await createImageBitmap(pngBlob(frame.png)) };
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

/** @param photos 全部显示器。 @returns 包围桌面的逻辑矩形，保留负坐标。 */
export function union(photos: Photo[]): Rect {
    const x = Math.min(...photos.map((p) => p.bounds.x)),
        y = Math.min(...photos.map((p) => p.bounds.y));
    return {
        x,
        y,
        width: Math.max(...photos.map((p) => p.bounds.x + p.bounds.width)) - x,
        height: Math.max(...photos.map((p) => p.bounds.y + p.bounds.height)) - y,
    };
}

/** @param n 请求的坐标。 @param min 最小值。 @param max 最大值。 @returns 可用范围内的坐标。 */
export function clamp(n: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, n));
}

/** @param rect 选区。 @param photos 原屏。 @returns 跨缩放屏按最清晰的一侧合成，单屏按原生比例。 */
export function outputScale(rect: Rect, photos: Photo[]): number {
    const scales = photos.filter((p) => intersection(p.bounds, rect)).map((p) => p.scale);
    return scales.length ? Math.max(...scales) : 1;
}

/** @param w 物理宽度。 @param h 物理高度。 @returns 通过内存和尺寸检查的画布。 */
export function canvasOf(w: number, h: number): HTMLCanvasElement {
    // 为三个高分屏的混合缩放合成留出空间，同时限制异常长图的单帧内存。
    if (w < 1 || h < 1 || w > 32760 || h > 32760 || w * h > 80_000_000) throw new RangeError("image");
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    return canvas;
}

/** @param ctx 画布。 @param points 连续描画的轨迹。 */
function stroke(ctx: CanvasRenderingContext2D, points: Point[]): void {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const p of points) ctx.lineTo(p.x, p.y);
    ctx.stroke();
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
    const a = points[0],
        b = points.at(-1)!;
    const dx = b.x - a.x,
        dy = b.y - a.y;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = size;
    ctx.lineJoin = ctx.lineCap = "round";
    switch (tool) {
        case "rect":
            ctx.strokeRect(a.x, a.y, dx, dy);
            break;
        case "ellipse":
            ctx.beginPath();
            ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, 2 * Math.PI);
            ctx.stroke();
            break;
        case "line":
        case "pen":
            stroke(ctx, points);
            break;
        case "highlight":
            ctx.globalAlpha = 0.36;
            ctx.lineWidth = 10 + size * 3;
            stroke(ctx, points);
            break;
        case "arrow": {
            const angle = Math.atan2(dy, dx);
            const length = Math.min(Math.hypot(dx, dy), size * 3 + 8);
            const head = { x: b.x - Math.cos(angle) * length * 0.7, y: b.y - Math.sin(angle) * length * 0.7 };
            stroke(ctx, [a, head]);
            ctx.beginPath();
            ctx.moveTo(b.x, b.y);
            for (const offset of [0.42, -0.42])
                ctx.lineTo(b.x - Math.cos(angle + offset) * length, b.y - Math.sin(angle + offset) * length);
            ctx.lineTo(head.x, head.y);
            ctx.fill();
            break;
        }
        case "text": {
            const font = 12 + size * 3;
            ctx.font = `600 ${font}px Outfit,system-ui,sans-serif`;
            ctx.textBaseline = "top";
            mark.label?.split("\n").forEach((line, index) => ctx.fillText(line, a.x, a.y + index * font * 1.3));
            break;
        }
        case "number": {
            const radius = 9 + size * 1.5;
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
    for (const { bounds, image } of photos) {
        const part = intersection(bounds, rect);
        if (!part) continue;
        const x = (col: number) => Math.round((col - rect.x) * scale);
        const y = (row: number) => Math.round((row - rect.y) * scale);
        const u = (col: number) => Math.round(((col - bounds.x) * image.width) / bounds.width);
        const v = (row: number) => Math.round(((row - bounds.y) * image.height) / bounds.height);
        const endX = part.x + part.width,
            endY = part.y + part.height;
        const width = x(endX) - x(part.x),
            height = y(endY) - y(part.y);
        const native =
            Math.abs(image.width - bounds.width * scale) < 1 && Math.abs(image.height - bounds.height * scale) < 1;
        const sw = native ? width : u(endX) - u(part.x),
            sh = native ? height : v(endY) - v(part.y);
        ctx.drawImage(
            image,
            Math.min(image.width - sw, u(part.x)),
            Math.min(image.height - sh, v(part.y)),
            sw,
            sh,
            x(part.x),
            y(part.y),
            width,
            height,
        );
    }
    ctx.scale(scale, scale);
    ctx.translate(-rect.x, -rect.y);
    for (const mark of marks) draw(ctx, mark);
    return canvas;
}
