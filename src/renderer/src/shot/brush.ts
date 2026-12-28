import { clamp, MAX_CANVAS_EDGE, type Pen } from "./drawing";

export const colors = ["#ff4a48", "#fb8935", "#fed742", "#48deb5", "#339cff", "#a07aff", "#ffffff", "#192630"];
export const sizes = [2, 4, 6, 9];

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
