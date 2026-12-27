import type { Point, Rect } from "./main/shot/protocol";

/** @param a 第一个区域。 @param b 第二个区域。 @returns 两者的公共区域，边界相邻时无交集。 */
export function intersection(a: Rect, b: Rect): Rect | null {
    const x = Math.max(a.x, b.x),
        y = Math.max(a.y, b.y);
    const width = Math.min(a.x + a.width, b.x + b.width) - x;
    const height = Math.min(a.y + a.height, b.y + b.height) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** @param rect 桌面逻辑区域。 @param point 桌面坐标。 @returns 是否处在区域内，右下边界归邻屏。 */
export function contains(rect: Rect, point: Point): boolean {
    return point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height;
}

/** @param pixels 贴图的原始像素。 @returns 允许的最大倍率，同时限制透明窗口的长边和像素开销。 */
export function maxPinZoom(pixels: Pick<Rect, "width" | "height">): number {
    return Math.min(
        8,
        16000 / Math.max(pixels.width, pixels.height),
        Math.sqrt(80_000_000 / (pixels.width * pixels.height)),
    );
}
