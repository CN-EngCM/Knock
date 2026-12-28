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

/** @param bounds 显示器在桌面上的逻辑边界。
 * @param rect 此屏内需要截取的逻辑区域。
 * @param scale 显示器缩放比例。
 * @param size 实际图像尺寸。系统缩略图可能没有达到原生分辨率。
 * @returns 相对屏幕原点的物理像素范围，首帧裁剪和滚动采样使用相同的取整。
 */
export function pixelRect(
    bounds: Rect,
    rect: Rect,
    scale: number,
    size = {
        width: Math.round(bounds.width * scale),
        height: Math.round(bounds.height * scale),
    },
): Rect {
    const sx = Math.abs(size.width - bounds.width * scale) < 1 ? scale : size.width / bounds.width;
    const sy = Math.abs(size.height - bounds.height * scale) < 1 ? scale : size.height / bounds.height;
    const width = Math.min(size.width, Math.max(1, Math.round(rect.width * sx)));
    const height = Math.min(size.height, Math.max(1, Math.round(rect.height * sy)));
    return {
        x: Math.min(size.width - width, Math.round((rect.x - bounds.x) * sx)),
        y: Math.min(size.height - height, Math.round((rect.y - bounds.y) * sy)),
        width,
        height,
    };
}

/** 贴图窗口四周留给阴影和外发光的逻辑像素，不计入图片尺寸。 */
export const PIN_MARGIN = 16;

/** @param pixels 贴图的原始像素。 @returns 允许的最大倍率，同时限制透明窗口的长边和像素开销。 */
export function maxPinZoom(pixels: Pick<Rect, "width" | "height">): number {
    return Math.min(
        8,
        16000 / Math.max(pixels.width, pixels.height),
        Math.sqrt(80_000_000 / (pixels.width * pixels.height)),
    );
}
