import { app, BrowserWindow, dialog } from "electron";
import { open, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { pipeline } from "node:stream/promises";
import type { ApiResult } from "./api";
import { withNativeDialog } from "./util/nativeDialog";

export type HttpResponse = {
    /** 服务器实际返回的 HTTP 状态码。 */
    status: number;
    /** 原始状态说明。 */
    statusText: string;
    /** 从发起到读完响应的时间，单位毫秒。 */
    elapsed: number;
    /** 解压后正文的字节数。 */
    size: number;
    /** 保留重复的响应头和原始大小写。 */
    headers: [string, string][];
    /** 不带字符集的媒体类型。 */
    mime: string;
    /** 可安全显示的纯文本、位图或只允许下载的文件。 */
    kind: "text" | "image" | "binary";
    /** 文本片段或图片的 data URL，完整内容由主进程保管。 */
    preview: string;
    /** 超过上限时只展示开头，另存为仍写出完整响应。 */
    truncated: boolean;
};

type StoredBody = {
    /** 小响应只在内存保留一份原始字节。 */
    bytes?: Buffer;
    /** 大响应只保留已解除文件名关联的句柄。 */
    file?: FileHandle;
    /** 写入用户选择的位置期间，替换响应不应中断复制。 */
    saving?: boolean;
    /** 另存为时显示的文件名。 */
    name: string;
};

const bodies = new Map<string, StoredBody>();
const PREVIEW_LIMIT = 2 * 1024 * 1024;

/** @param id 被替换、删除或关掉的请求标识。 */
export function releaseBody(id: string): void {
    const body = bodies.get(id);
    bodies.delete(id);
    if (body?.file && !body.saving) void body.file.close().catch(() => {});
}

/** @param res 收到响应头的连接。
 * @param head HEAD 只读响应头，不解压空正文。
 * @returns 按响应编码解压的流，网络错误和解压错误一起交给发送方处理。
 */
function decodedStream(res: IncomingMessage, head: boolean) {
    if (head || res.statusCode === 204 || res.statusCode === 304) return res;
    const encoding = res.headers["content-encoding"]?.toLowerCase();
    const decoder =
        encoding === "gzip"
            ? createGunzip()
            : encoding === "br"
              ? createBrotliDecompress()
              : encoding === "deflate"
                ? createInflate()
                : null;
    if (!decoder) return res;
    // pipeline 将连接中断传给解压流，下游的异步迭代会收到同一个错误。
    void pipeline(res, decoder).catch(() => {});
    return decoder;
}

/** @param disposition 下载头。
 * @param url 实际请求地址。
 * @returns 只用文件名作为建议，不允许服务器决定本机保存目录。
 */
function suggestedName(disposition: string, url: URL): string {
    const value =
        /filename\*=utf-8''([^;]+)/i.exec(disposition)?.[1] ??
        /filename="([^"]+)"/i.exec(disposition)?.[1] ??
        /filename=([^;]+)/i.exec(disposition)?.[1] ??
        url.pathname.split("/").pop() ??
        "";
    let name = value.trim();
    try {
        name = decodeURIComponent(name);
    } catch {
        // 服务器的文件名可能含有未转义的百分号。
    }
    return (
        name
            .split(/[\\/]/)
            .pop()
            ?.replace(/[<>:"|?*\x00-\x1f]/g, "_")
            .replace(/[. ]+$/, "")
            .slice(0, 180) || "response"
    );
}

/** @param bytes 预览范围中的字节。
 * @param contentType 服务器声明的类型和编码。
 * @param truncated 完整图片放不下时只允许下载。
 * @returns 不执行服务器返回的 HTML 或脚本，文本按字符集解码。
 */
function previewBody(
    bytes: Buffer,
    contentType: string,
    truncated: boolean,
): Pick<HttpResponse, "mime" | "kind" | "preview"> {
    const mime = contentType.split(";")[0].trim().toLowerCase();
    if (!truncated && /^image\/(png|jpeg|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)$/.test(mime)) {
        return { mime, kind: "image", preview: "data:" + mime + ";base64," + bytes.toString("base64") };
    }
    if (
        mime.startsWith("text/") ||
        /(?:json|xml|javascript|x-www-form-urlencoded|yaml)$/.test(mime) ||
        (!mime && !bytes.subarray(0, 1024).includes(0))
    ) {
        const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1];
        let text: string;
        try {
            text = new TextDecoder(charset).decode(bytes, { stream: truncated });
        } catch {
            text = bytes.toString("utf8");
        }
        return { mime, kind: "text", preview: text };
    }
    return { mime, kind: "binary", preview: "" };
}

/** @param id 本次发送标识。
 * @param res 响应流，包含非成功状态的正文。
 * @param url 用于推导下载文件名的地址。
 * @param started 开始计时的时间。
 * @param signal 取消或超时后不再登记结果。
 * @param head 是否只读取响应头。
 * @returns 有界的界面预览及响应信息。
 */
export async function readHttpResponse(
    id: string,
    res: IncomingMessage,
    url: URL,
    started: number,
    signal: AbortSignal,
    head: boolean,
): Promise<HttpResponse> {
    const body: StoredBody = { name: suggestedName(res.headers["content-disposition"] ?? "", url) };
    const preview: Buffer[] = [];
    let size = 0;
    try {
        for await (const chunk of decodedStream(res, head)) {
            signal.throwIfAborted();
            const bytes = Buffer.from(chunk);
            if (!body.file && size + bytes.length > PREVIEW_LIMIT) {
                // 先移除目录项，再通过句柄写正文。即使程序意外退出，系统关闭句柄时也会回收内容。
                const path = join(app.getPath("temp"), "knock-api-" + randomUUID());
                body.file = await open(path, "wx+", 0o600);
                await unlink(path);
                signal.throwIfAborted();
                await body.file.writeFile(Buffer.concat(preview));
                signal.throwIfAborted();
            }
            if (body.file) await body.file.writeFile(bytes);
            if (size < PREVIEW_LIMIT) preview.push(bytes.subarray(0, PREVIEW_LIMIT - size));
            size += bytes.length;
        }
        signal.throwIfAborted();
    } catch (error) {
        await body.file?.close();
        throw error;
    }
    bodies.set(id, body);
    const bytes = Buffer.concat(preview);
    if (!body.file) body.bytes = bytes;
    const headers: [string, string][] = [];
    for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
    return {
        status: res.statusCode ?? 0,
        statusText: res.statusMessage ?? "",
        elapsed: Math.round(performance.now() - started),
        size,
        headers,
        truncated: size > PREVIEW_LIMIT,
        ...previewBody(bytes, res.headers["content-type"] ?? "", size > PREVIEW_LIMIT),
    };
}

/** @param file 只从指定位置读取，目标写入失败时仍保留响应句柄，方便重新另存为。
 * @returns 每次保存都从正文开头读取的字节流。
 */
async function* storedChunks(file: FileHandle) {
    let position = 0;
    while (true) {
        const buffer = Buffer.allocUnsafe(64 * 1024);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
        if (!bytesRead) return;
        position += bytesRead;
        yield buffer.subarray(0, bytesRead);
    }
}

/** @param id 只能从本次会话的响应中选择，不接受渲染端提供的文件路径。
 * @returns 是否完成保存，取消对话框时为 false。
 */
export async function saveHttpResponse(id: string): Promise<ApiResult<boolean>> {
    const body = bodies.get(id);
    if (!body) return { ok: false, error: { kind: "not-found" } };
    if (body.saving) return { ok: false, error: { kind: "conflict" } };
    body.saving = true;
    try {
        const options = { defaultPath: body.name };
        const parent = BrowserWindow.getFocusedWindow();
        const result = await withNativeDialog(() =>
            parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options),
        );
        if (result.canceled) return { ok: true, data: false };
        if (body.file) await writeFile(result.filePath, storedChunks(body.file));
        else if (body.bytes) await writeFile(result.filePath, body.bytes);
        else return { ok: false, error: { kind: "not-found" } };
        return { ok: true, data: true };
    } catch {
        return { ok: false, error: { kind: "http", reason: "download" } };
    } finally {
        body.saving = false;
        if (body.file && !bodies.has(id)) await body.file.close().catch(() => {});
    }
}
