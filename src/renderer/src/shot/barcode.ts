import { BinaryBitmap, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from "@zxing/library";

/** @param canvas 已应用所有标注的选区。 @returns 条码文字，仅供用户查看和主动操作。 */
export function readCode(canvas: HTMLCanvasElement): string {
    const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height));
    const thumb = document.createElement("canvas");
    const w = (thumb.width = Math.max(1, Math.round(canvas.width * scale)));
    const h = (thumb.height = Math.max(1, Math.round(canvas.height * scale)));
    const ctx = thumb.getContext("2d", { willReadFrequently: true })!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(canvas, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const grey = new Uint8ClampedArray(w * h);
    for (let i = 0; i < grey.length; i++) grey[i] = (data[4 * i] + 2 * data[4 * i + 1] + data[4 * i + 2]) >> 2;
    const source = new RGBLuminanceSource(grey, w, h);
    // decodeWithState 会在首次解码前初始化一维码和二维码读取器。
    try {
        return new MultiFormatReader().decodeWithState(new BinaryBitmap(new HybridBinarizer(source))).getText();
    } catch {
        return "";
    }
}
