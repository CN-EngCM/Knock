import type { I18n } from "@/i18n";

/** 报错的位置：行列（从 1 数）、末尾缺内容、或者定不了位 */
export type JsonError = { line: number; col: number } | "end" | "unknown";

/** @param input 用户输入的 JSON 原文。
 * @param e JSON.parse 返回的解析错误。
 * @returns 用原文计算行列和光标位置，允许末尾缺内容或引擎未提供位置。
 */
export function locateError(input: string, e: unknown): { error: JsonError; pos: number | null } {
    const message = e instanceof Error ? e.message : String(e);
    if (/end of JSON input/i.test(message)) return { error: "end", pos: input.length };
    const m = /position (\d+)/.exec(message);
    if (!m) return { error: "unknown", pos: null };
    const pos = Number(m[1]);
    const before = input.slice(0, pos);
    // 列号 = 到上一个换行的距离；没有换行时 lastIndexOf 是 -1，刚好得到从 1 数的列
    return { error: { line: before.split("\n").length, col: pos - before.lastIndexOf("\n") }, pos };
}

/** @param error 解析失败的位置或原因。
 * @param t 当前语言的翻译函数。
 * @returns 可以直接展示的错误说明。
 */
export function jsonErrorText(error: JsonError, t: I18n["t"]): string {
    if (error === "end") return t("json.errEnd");
    if (error === "unknown") return t("json.errUnknown");
    return t("json.errAt").replace("{line}", String(error.line)).replace("{col}", String(error.col));
}

/** @param el 用户主动请求定位的编辑框。
 * @param pos 出错字符的位置，无法确定时只聚焦输入框。
 */
export function focusJsonError(el: HTMLTextAreaElement | null, pos: number | null): void {
    if (!el) return;
    el.focus();
    if (pos === null) return;
    el.setSelectionRange(pos, Math.min(pos + 1, el.value.length));
    // Chromium 需要重新聚焦才会把选中的字符滚到可见区域。
    el.blur();
    el.focus();
}

/** @param text 编辑中的 JSON 或已格式化的内容。
 * @returns 按键名、字符串和其他值区分颜色，保留原文供选取和复制。
 */
export function highlightJson(text: string) {
    // 大结果保留单个文本节点，避免海量标签拖慢输入和滚动。
    if (text.length > 50000) return text;
    const parts = text.split(/("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/g);
    if (parts.length > 4001) return text;
    return parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const key = /^\s*:/.test(parts[i + 1]);
        const color = key ? "text-info" : part.startsWith('"') ? "text-primary" : "text-warning";
        return (
            <span key={i} className={color}>
                {part}
            </span>
        );
    });
}
