import type { Rect } from "../../../main/shot/protocol";

export interface TextLine extends Rect {
    /** 识别出的单行文字。 */
    text: string;
    /** 每个可选字符的文本和在原图中的水平中心。 */
    glyphs: { text: string; x: number }[];
}

/** @param source 已经合成标注的图片。 @param signal 窗口换图或销毁时停止计算。 @returns 与原图同一坐标系的文字行。 */
export async function recognize(source: Blob, signal: AbortSignal): Promise<TextLine[]> {
    const worker = new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
    try {
        return await new Promise<TextLine[]>((resolve, reject) => {
            signal.onabort = () => reject(new DOMException("Aborted", "AbortError"));
            worker.onerror = () => reject(new Error("OCR worker"));
            worker.onmessage = ({ data }) => (Array.isArray(data) ? resolve(data) : reject(new Error("OCR")));
            if (signal.aborted) reject(new DOMException("Aborted", "AbortError"));
            else worker.postMessage(source);
        });
    } finally {
        signal.onabort = null;
        worker.terminate();
    }
}

/** @param lines 从上到下排列的识别块。 @param merge 保留段落间距，合并段内的换行。 @returns 可直接编辑的文本。 */
export function readableText(lines: TextLine[], merge: boolean): string {
    let result = "";
    let previous: TextLine | undefined;
    for (const line of lines) {
        if (previous) {
            const offset = line.y + line.height / 2 - previous.y - previous.height / 2;
            const spacing = Math.max(line.height, previous.height);
            if (Math.abs(offset) < spacing * 0.5) result += " ";
            else if (!merge) result += "\n";
            else if (offset > spacing * 1.8) result += "\n\n";
            else if (/[a-z0-9]$/i.test(result) && /^[a-z0-9]/i.test(line.text)) result += " ";
        }
        result += line.text;
        previous = line;
    }
    return result;
}
