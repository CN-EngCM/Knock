import { canvasOf } from "./drawing";

/** 每行保留多个横向灰度样本，横向长图交换行列，沿用同一套对齐算法。 */
export const samples = 56;

/** @param canvas 一次滚动的完整画面。 @param horizontal 是否沿水平方向拼接。 @returns 沿滚动轴逐像素排列的灰度特征。 */
export function signature(canvas: HTMLCanvasElement, horizontal: boolean): Uint8Array {
    const length = horizontal ? canvas.width : canvas.height;
    const scaled = canvasOf(samples, length);
    const ctx = scaled.getContext("2d", { willReadFrequently: true })!;
    if (horizontal) ctx.transform(0, 1, 1, 0, 0, 0);
    ctx.drawImage(canvas, 0, 0, horizontal ? length : samples, horizontal ? samples : length);
    const rgba = ctx.getImageData(0, 0, samples, length).data;
    const grey = new Uint8Array(samples * length);
    for (let i = 0; i < grey.length; i++) grey[i] = (rgba[i * 4] + rgba[i * 4 + 1] * 2 + rgba[i * 4 + 2]) >> 2;
    return grey;
}

/** @param previous 上次成功匹配的帧。 @param next 当前画面。 @returns 新增像素数，0 表示静止，负数表示无法可靠拼接。 */
export function displacement(previous: Uint8Array, next: Uint8Array): number {
    if (previous.length !== next.length) return -1;
    const height = previous.length / samples;
    const border = Math.floor(height * 0.05);
    /** @param shift 待验证的滚动像素。 @param step 取样行距，1 表示逐行核对。 @returns 平均误差与画面细节。 */
    function measure(shift: number, step: number) {
        const end = height - border - shift;
        let diff = 0,
            detail = 0,
            count = 0;
        // 每隔几行错开取样，减少整段只落在列表空白处的情况。
        for (let y = border, i = 0; y < end; y += step + (step > 1 ? i++ % 4 : 0)) {
            const row = y * samples,
                ref = row + shift * samples;
            for (let x = 2; x < samples - 2; x++) {
                diff += Math.min(64, Math.abs(previous[ref + x] - next[row + x]));
                detail += Math.abs(next[row + x] - next[row + x - 1]);
                count++;
            }
        }
        return { error: diff / count, contrast: detail / count };
    }
    // 静止判定和看似完全相同的候选必须逐行核对，否则容易漏掉间隔行或差一个像素。
    const still = measure(0, 1);
    if (still.error < 0.24) return 0;
    let best = 0,
        lowest = still.error,
        contrast = still.contrast;
    const errors = [lowest];
    for (let shift = 1; shift <= Math.floor(height * 0.78); shift++) {
        const step = Math.max(1, Math.floor((height - 2 * border - shift) / 54));
        let score = measure(shift, step);
        if (step > 1 && score.error === 0) score = measure(shift, 1);
        const { error } = score;
        if (lowest === 0 && error === 0 && shift - best > 2) return -1;
        errors.push(error);
        if (error < lowest) {
            lowest = error;
            best = shift;
            contrast = score.contrast;
        }
    }
    if (lowest > Math.min(3, contrast * 0.5 + 0.4) || best === 0) return -1;
    // 相同的表格行有时能在多个偏移量上匹配，无法分辨时不推进长图。
    const tolerance = lowest === 0 ? 0 : lowest * 1.35 + 0.04;
    if (errors.some((error, shift) => Math.abs(shift - best) > 2 && error <= tolerance)) return -1;
    return best;
}

/** @param previous 上一张已拼接长图。 @param next 已匹配的当前画面。 @param shift 新增长度。 @param horizontal 是否横向。 @returns 接缝取重叠区中间，避免重复固定的头尾栏。 */
export function appendFrame(
    previous: HTMLCanvasElement,
    next: HTMLCanvasElement,
    shift: number,
    horizontal: boolean,
): HTMLCanvasElement {
    const width = previous.width + (horizontal ? shift : 0);
    const height = previous.height + (horizontal ? 0 : shift);
    const output = canvasOf(width, height);
    const ctx = output.getContext("2d")!;
    const overlap = (horizontal ? next.width : next.height) - shift;
    // 首帧可能含有马赛克。后续原始帧只能追加在首帧之后，禁止覆盖已处理的区域。
    const first = horizontal ? next.width : next.height;
    const cut = Math.max(Math.floor(overlap / 2), first * 2 - (horizontal ? width : height));
    ctx.drawImage(previous, 0, 0);
    const x = horizontal ? cut : 0,
        y = horizontal ? 0 : cut;
    ctx.drawImage(
        next,
        x,
        y,
        next.width - x,
        next.height - y,
        width - next.width + x,
        height - next.height + y,
        next.width - x,
        next.height - y,
    );
    return output;
}
