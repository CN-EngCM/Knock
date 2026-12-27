import { contains } from "../../../shotGeometry";
import type { Point, Rect } from "../../../main/shot/protocol";
import { arrowHead, clamp, numberRadius, outline, union, type Mark, type Pen } from "./drawing";
import { adjust, edges, type Edge } from "./selection";

export type Grip = Edge | "start" | "end" | "move";

// 只用画布做文字测量和轮廓命中，手柄由界面单独显示，不写进截图。
const measure = document.createElement("canvas").getContext("2d")!;
measure.lineCap = measure.lineJoin = "round";

/** @param mark 已确认或正在调整的标注。 @returns 桌面坐标里的控制框，描边粗细不改变图形的几何尺寸。 */
export function markBounds(mark: Mark): Rect {
    const a = mark.points[0];
    if (mark.tool === "number") {
        const radius = numberRadius(mark);
        return { x: a.x - radius, y: a.y - radius, width: radius * 2, height: radius * 2 };
    }
    if (mark.tool === "text") {
        const font = mark.size;
        measure.font = `600 ${font}px Outfit,system-ui,sans-serif`;
        const lines = (mark.label ?? "").split("\n");
        const width = lines.reduce((max, line) => Math.max(max, measure.measureText(line).width), 1);
        return { ...a, width, height: lines.length * font * 1.3 };
    }
    let left = a.x,
        right = a.x,
        top = a.y,
        bottom = a.y;
    for (const p of mark.points) {
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
        top = Math.min(top, p.y);
        bottom = Math.max(bottom, p.y);
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
}

/** @param marks 按绘制顺序排列的标注。 @param tool 当前工具。 @param p 桌面位置。 @returns 最上层同类标注的下标，空白处为 -1。 */
export function hitMark(marks: Mark[], tool: Pen, p: Point): number {
    for (let i = marks.length - 1; i >= 0; i--) {
        const mark = marks[i];
        if (mark.tool !== tool) continue;
        if (tool === "number") {
            const center = mark.points[0];
            if (Math.hypot(p.x - center.x, p.y - center.y) <= numberRadius(mark)) return i;
        } else if (tool === "text" || tool === "mosaic") {
            if (contains(markBounds(mark), p)) return i;
        } else {
            const width = tool === "highlight" ? 10 + mark.size * 3 : mark.size;
            measure.lineWidth = width + 8;
            if (measure.isPointInStroke(outline(mark), p.x, p.y)) return i;
            if (tool === "arrow" && measure.isPointInPath(arrowHead(mark).tip, p.x, p.y)) return i;
        }
    }
    return -1;
}

/** @param mark 已选中的图形。 @param p 按下位置。 @returns 只在选中时允许从空心图形内部拖动，取消选中后仍能在内部起笔。 */
export function insideShape(mark: Mark, p: Point): boolean {
    return (mark.tool === "rect" || mark.tool === "ellipse") && measure.isPointInPath(outline(mark), p.x, p.y);
}

/** @param start 标注左边或上边。 @param length 原长度。 @param anchor 锚点在本轴上的比例。 @param min 最小坐标。 @param max 最大坐标。 @returns 等比放大时，该轴能容纳的最大倍率。 */
function maxScale(start: number, length: number, anchor: number, min: number, max: number): number {
    const fixed = start + length * anchor;
    const left = anchor === 0 ? Infinity : (fixed - min) / (length * anchor);
    const right = anchor === 1 ? Infinity : (max - fixed) / (length * (1 - anchor));
    return Math.min(left, right);
}

/** @param mark 原标注。 @param handle 当前手柄。 @param delta 相对按下时的位移。 @param desktop 桌面或图片范围。 @returns 只改变本次选中对象，保留笔迹走向及箭头朝向。 */
export function transformMark(mark: Mark, handle: Grip, delta: Point, desktop: Rect): Mark {
    const { points } = mark;
    if (handle === "start" || handle === "end") {
        const index = handle === "start" ? 0 : 1;
        const p = points[index];
        const next = {
            x: clamp(p.x + delta.x, desktop.x, desktop.x + desktop.width),
            y: clamp(p.y + delta.y, desktop.y, desktop.y + desktop.height),
        };
        if (points.some((point) => point.x === next.x && point.y === next.y)) return mark;
        const moved = points.slice();
        moved[index] = next;
        return { ...mark, points: moved };
    }
    const before = markBounds(mark);
    // 文字和序号可以部分超出图片，开始拖动时不能突然跳到另一侧。
    const limit = union([desktop, before]);
    const next = adjust(before, handle, delta, limit);
    if (before.x === next.x && before.y === next.y && before.width === next.width && before.height === next.height)
        return mark;
    if (handle === "move") {
        return { ...mark, points: points.map((p) => ({ x: p.x + next.x - before.x, y: p.y + next.y - before.y })) };
    }
    if (mark.tool === "text" || mark.tool === "number") {
        // 以对边或对角为锚点等比缩放，避免字形被拉扁、序号变成椭圆。
        const ax = handle.includes("w") ? 1 : handle.includes("e") ? 0 : 0.5;
        const ay = handle.includes("n") ? 1 : handle.includes("s") ? 0 : 0.5;
        const sx = next.width / before.width,
            sy = next.height / before.height;
        const factor = clamp(
            Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy,
            1 / Math.min(before.width, before.height),
            Math.min(
                maxScale(before.x, before.width, ax, limit.x, limit.x + limit.width),
                maxScale(before.y, before.height, ay, limit.y, limit.y + limit.height),
            ),
        );
        if (factor === 1) return mark;
        const origin = mark.tool === "number" ? 0.5 : 0;
        const x = points[0].x + (ax - origin) * before.width * (1 - factor);
        const y = points[0].y + (ay - origin) * before.height * (1 - factor);
        return mark.tool === "text"
            ? { ...mark, points: [{ x, y }], size: mark.size * factor }
            : { ...mark, points: [{ x, y }], scale: (mark.scale ?? 1) * factor };
    }
    // 水平或垂直的笔划在一条轴上没有跨度，首次拉开时按落笔顺序分配位移。
    return {
        ...mark,
        points: points.map((p, i) => ({
            x: next.x + next.width * (before.width ? (p.x - before.x) / before.width : i / (points.length - 1)),
            y: next.y + next.height * (before.height ? (p.y - before.y) / before.height : i / (points.length - 1)),
        })),
    };
}

/** @param props 当前标注和截图范围。 @returns 直线及箭头仅在端点显示手柄，其他标注显示八个手柄。 */
export function MarkHandles({ mark, box }: { /** 正在编辑的对象。 */ mark: Mark; /** 截图或图片边界。 */ box: Rect }) {
    const rect = markBounds(mark);
    const line = mark.tool === "line" || mark.tool === "arrow";
    return (
        <div className="shot-mark-clip">
            <div
                className="shot-mark"
                data-tool={mark.tool}
                style={{
                    left: rect.x - box.x,
                    top: rect.y - box.y,
                    width: rect.width,
                    height: rect.height,
                }}
            >
                {line
                    ? mark.points.map((point, i) => (
                          <span
                              key={i}
                              data-grip={i ? "end" : "start"}
                              style={{ left: point.x - rect.x, top: point.y - rect.y }}
                          />
                      ))
                    : edges.map((edge) => <span key={edge} data-grip={edge} data-edge={edge} />)}
            </div>
        </div>
    );
}
