import type { ShotBridge, ShotOp, ShotResult } from "../../../main/shot/protocol";

declare global {
    interface Window {
        /** 截图窗口没有访问主界面业务数据的权限。 */
        shot: ShotBridge;
        /** 页面解析时已发出的初始化请求，渲染入口接收后清空。 */
        shotStart?: Promise<ShotResult>;
    }
}

/** @param command 专用窗口请求。 @returns IPC 中断时仍可提示失败和取消操作。 */
export async function send(command: ShotOp): Promise<ShotResult> {
    try {
        return await window.shot.invoke(command);
    } catch {
        return { error: "failed" };
    }
}

/** @param bytes 从 Electron 接收的 PNG。 @returns 可直接预览和识别的图片。 */
export function pngBlob(bytes: Uint8Array): Blob {
    return new Blob([new Uint8Array(bytes)], { type: "image/png" });
}

/** @param canvas 已合成的图像。 @returns 只包含最终像素的 PNG 文件。 */
export function encode(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG"))), "image/png"),
    );
}
