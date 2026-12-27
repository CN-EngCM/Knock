import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import detector from "./models/det.onnx?url";
import reader from "./models/rec.onnx?url";
import dictionary from "./models/characters.txt?raw";
import type { Rect } from "../../../main/shot/protocol";
import type { TextLine } from "./ocr";

import { intersection } from "../../../shotGeometry";

// 字典按行拆分，不能丢弃全角空格或把多码位的字符拆开。索引 0 为 CTC 空白。
const chars = ["", ...dictionary.trimEnd().split(/\r?\n/), " "];
env.wasm.numThreads = 1;
env.logLevel = "error";

/** @param path Vite 生成的本地资源地址。 @returns 包内模型或运行库。 */
async function bytes(path: string): Promise<ArrayBuffer> {
    const response = await fetch(path);
    if (!response.ok) throw new Error("OCR asset");
    return response.arrayBuffer();
}

/** @param model 检测或识别模型。 @param data 按 BGR 通道排列的输入。 @param w 输入宽度。 @param h 输入高度。 @returns 一幅概率图或一组字符概率。 */
async function run(model: InferenceSession, data: Float32Array, w: number, h: number): Promise<Float32Array> {
    const tensor = new Tensor("float32", data, [1, 3, h, w]);
    const result = await model.run({ [model.inputNames[0]]: tensor });
    return result[model.outputNames[0]].data as Float32Array;
}

/** @param image 原图。 @param box 要采样的区域。 @param width 模型宽度。 @param height 模型高度。 @param detect 检测与识别采用不同的归一化。 @returns 通道优先的张量数据。 */
function prepare(image: ImageBitmap, box: Rect, width: number, height: number, detect: boolean): Float32Array {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, box.x, box.y, box.width, box.height, 0, 0, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const plane = width * height;
    const data = new Float32Array(plane * 3);
    const mean = detect ? [0.485, 0.456, 0.406] : [0.5, 0.5, 0.5];
    const std = detect ? [0.229, 0.224, 0.225] : [0.5, 0.5, 0.5];
    for (let channel = 0; channel < 3; channel++) {
        for (let i = 0; i < plane; i++) {
            data[channel * plane + i] = (rgba[i * 4 + 2 - channel] / 255 - mean[channel]) / std[channel];
        }
    }
    return data;
}

/** @param mask 检测概率图，遍历时原地标记。 @param w 模型宽。 @param h 模型高。 @param tile 长图分片。 @returns 展开到完整字高的文本区域。 */
function detectBoxes(mask: Float32Array, w: number, h: number, tile: Rect): Rect[] {
    const stack = new Int32Array(mask.length);
    const boxes: Rect[] = [];
    for (let seed = 0; seed < mask.length; seed++) {
        if (mask[seed] < 0.3) continue;
        let left = w,
            top = h,
            right = 0,
            bottom = 0,
            score = mask[seed],
            total = 1,
            pending = 1;
        stack[0] = seed;
        mask[seed] = 0;
        // 同一行的文字在检测图中连为一片，直接按连通区域提取水平文本框。
        while (pending) {
            const i = stack[--pending],
                x = i % w,
                y = Math.floor(i / w);
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
            for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
                for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
                    const offset = v * w + u;
                    if (mask[offset] < 0.3) continue;
                    stack[pending++] = offset;
                    score += mask[offset];
                    total++;
                    mask[offset] = 0;
                }
            }
        }
        const bw = right - left + 1,
            bh = bottom - top + 1;
        if (bw < 3 || bh < 3 || total < 9 || score / total < 0.52) continue;
        const pad = Math.max(2, (0.75 * bw * bh) / (bw + bh));
        const x = Math.max(0, Math.floor(((left - pad) * tile.width) / w));
        const y = Math.max(0, Math.floor(((top - pad) * tile.height) / h));
        const width = Math.min(tile.width, Math.ceil(((right + 1 + pad) * tile.width) / w)) - x;
        const height = Math.min(tile.height, Math.ceil(((bottom + 1 + pad) * tile.height) / h)) - y;
        boxes.push({ x: x + tile.x, y: y + tile.y, width, height });
    }
    return boxes;
}

/** @param source 整张图片。 @param model 文本检测模型。 @returns 去除分片接缝处重复行后的框，按阅读顺序排列。 */
async function locate(source: ImageBitmap, model: InferenceSession): Promise<Rect[]> {
    const boxes: Rect[] = [];
    // 上下按行中心归属，横跨左右分片的长行在识别前合成一个框。
    const stride = 1640,
        pad = 104;
    for (let top = 0; top < source.height; top += stride) {
        for (let left = 0; left < source.width; left += stride) {
            const x = Math.max(0, left - pad),
                y = Math.max(0, top - pad);
            const tile = {
                x,
                y,
                width: Math.min(source.width, left + stride + pad) - x,
                height: Math.min(source.height, top + stride + pad) - y,
            };
            const longest = Math.max(tile.width, tile.height);
            const scale = Math.min(2, Math.max(1, 720 / longest), 1280 / longest);
            const size = (n: number) => Math.max(32, Math.round((n * scale) / 32) * 32);
            const w = size(tile.width),
                h = size(tile.height);
            const mask = await run(model, prepare(source, tile, w, h, true), w, h);
            for (const box of detectBoxes(mask, w, h, tile)) {
                const cy = box.y + box.height / 2;
                if (cy < top || cy >= top + stride || box.x >= left + stride || box.x + box.width <= left) continue;
                const sibling =
                    left > 0 &&
                    box.x < left + pad &&
                    boxes.find((other) => {
                        if (other.x >= left || other.x + other.width <= left - pad) return false;
                        const shared = intersection(box, other);
                        return (
                            shared &&
                            shared.height >= 0.65 * Math.min(box.height, other.height) &&
                            shared.width >= Math.min(pad / 3, Math.min(box.width, other.width) * 0.5)
                        );
                    });
                if (sibling) {
                    const bottom = Math.max(sibling.y + sibling.height, box.y + box.height);
                    sibling.y = Math.min(sibling.y, box.y);
                    sibling.height = bottom - sibling.y;
                    sibling.width = Math.max(sibling.width, box.x + box.width - sibling.x);
                } else boxes.push(box);
            }
        }
    }
    return boxes.sort((a, b) => {
        const center = a.y + a.height / 2 - b.y - b.height / 2;
        return Math.abs(center) < Math.min(a.height, b.height) * 0.45 ? a.x - b.x : center;
    });
}

/** @param scores 识别模型输出的每个时间步字符分数。 @param box 对应的原图位置。 @returns 折叠重复预测后的字符及定位，低置信度则丢弃。 */
function decode(scores: Float32Array, box: Rect): TextLine | null {
    const steps = scores.length / chars.length;
    const glyphs: TextLine["glyphs"] = [];
    let previous = 0,
        sum = 0;
    for (let step = 0; step < steps; step++) {
        const base = step * chars.length;
        let best = 0;
        for (let i = 1; i < chars.length; i++) if (scores[base + i] > scores[base + best]) best = i;
        if (best && best !== previous) {
            glyphs.push({ text: chars[best], x: box.x + ((step + 0.5) * box.width) / steps });
            sum += scores[base + best];
        }
        previous = best;
    }
    const text = glyphs.map((g) => g.text).join("");
    if (!text.trim() || sum / glyphs.length < 0.48) return null;
    return { ...box, text, glyphs };
}

/** @param file 用户选择的本地图片。 @returns 识字结果。 */
async function recognize(file: Blob): Promise<TextLine[]> {
    const image = await createImageBitmap(file);
    const [runtime, det, rec] = await Promise.all([bytes(wasm), bytes(detector), bytes(reader)]);
    env.wasm.wasmBinary = runtime;
    const detection = await InferenceSession.create(det, { executionProviders: ["wasm"], logSeverityLevel: 3 });
    const boxes = await locate(image, detection);
    await detection.release();
    // 识别模型假设输入中一定有文字。没有检测框时不要让它猜字符并覆盖剪贴板。
    if (!boxes.length) {
        image.close();
        return [];
    }
    const recognition = await InferenceSession.create(rec, { executionProviders: ["wasm"], logSeverityLevel: 3 });
    const lines: TextLine[] = [];
    for (const box of boxes) {
        const width = Math.min(3200, Math.max(32, Math.ceil(((box.width / box.height) * 48) / 8) * 8));
        const scores = await run(recognition, prepare(image, box, width, 48, false), width, 48);
        const line = decode(scores, box);
        if (line) lines.push(line);
    }
    image.close();
    await recognition.release();
    return lines;
}

self.onmessage = async (event: MessageEvent<Blob>) => {
    try {
        self.postMessage(await recognize(event.data));
    } catch (error) {
        console.error("[OCR]", error);
        self.postMessage(null);
    }
};
