import { app, BrowserWindow, dialog } from "electron";
import { open, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Transform } from "node:stream";
import type { IncomingMessage } from "node:http";
import { createBrotliDecompress, createGunzip, createInflate, createZstdDecompress } from "node:zlib";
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
    /** 已解压的字节数，无法解码时为收到的原始字节数。 */
    size: number;
    /** 有未支持的编码时只允许下载原始数据。 */
    rawEncoding?: string;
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
    /** 写入用户选择的位置期间，替换响应不应中断复制。 */
    saving?: boolean;
    /** 另存为时显示的文件名。 */
    name: string;
} & (
    | { kind: "memory"; /** 小响应的完整字节。 */ bytes: Buffer }
    | { kind: "file"; /** 已解除文件名关联的临时文件句柄。 */ file: FileHandle }
);

const bodies = new Map<string, StoredBody>();
const PREVIEW_LIMIT = 2 * 1024 * 1024;

/** @param id 被替换、删除或关掉的请求标识。 */
export function releaseBody(id: string): void {
    const body = bodies.get(id);
    bodies.delete(id);
    if (body?.kind === "file" && !body.saving) void body.file.close().catch(() => {});
}

/** @returns 按帧边界拆分输入，避免内置 zstd 解码器丢掉同一数据块中的后续帧，或把截断的帧当作完整正文。 */
function splitZstdFrames(): Transform {
    let inFrame = false;
    let checksum = 0;
    let skip = 0;
    let tail = Buffer.alloc(0);
    return new Transform({
        transform(chunk: Buffer, _encoding, done) {
            // 常规帧至少 9 字节，可跳过帧至少 8 字节。跨块只需保留不足 8 字节的头部。
            const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
            let pos = skip;
            let sent = 0;
            while (pos < bytes.length) {
                if (!inFrame && pos > 0) {
                    // 头部可能从上一块开始，已经交给解码器的字节不能再送一次。
                    const boundary = pos - tail.length;
                    this.push(chunk.subarray(sent, boundary));
                    sent = boundary;
                }
                if (bytes.length - pos < (inFrame ? 3 : 8)) break;
                if (inFrame) {
                    const block = bytes.readUIntLE(pos, 3);
                    const last = (block & 1) !== 0;
                    // 重复字节块只存一个字节，头部长度字段表示重复次数。
                    const repeated = ((block >> 1) & 3) === 1;
                    pos += 3 + (repeated ? 1 : block >> 3);
                    if (last) pos += checksum;
                    inFrame = !last;
                } else if (bytes.readUInt32LE(pos) >>> 4 === 0x184d2a5) {
                    pos += 8 + bytes.readUInt32LE(pos + 4);
                } else {
                    // 帧描述符决定窗口、字典编号和内容长度各占几个字节。内容校验交给解码器。
                    const flags = bytes[pos + 4];
                    const single = (flags & 32) !== 0;
                    const dictionary = [0, 1, 2, 4][flags & 3];
                    const contentSize = [single ? 1 : 0, 2, 4, 8][flags >> 6];
                    checksum = flags & 4;
                    pos += 5 + (single ? 0 : 1) + dictionary + contentSize;
                    inFrame = true;
                }
            }
            skip = Math.max(0, pos - bytes.length);
            tail = Buffer.from(bytes.subarray(pos));
            done(null, chunk.subarray(sent));
        },
        flush(done) {
            if (inFrame || skip || tail.length) done(Object.assign(new Error("zstd"), { code: "ZSTD_TRUNCATED" }));
            else done();
        },
    });
}

const decoders = new Map<string, () => Transform[]>([
    ["gzip", () => [createGunzip()]],
    ["br", () => [createBrotliDecompress()]],
    ["deflate", () => [createInflate()]],
    ["zstd", () => [splitZstdFrames(), createZstdDecompress()]],
]);

/** @param res 收到响应头的连接。
 * @param head HEAD 和无正文的状态只读响应头。
 * @returns 逐层解压的字节流，遇到未知编码则完整保留原始正文。
 */
function responseBody(
    res: IncomingMessage,
    head: boolean,
): {
    /** 按实际保存的数据逐块读取。 */
    stream: AsyncIterable<Buffer> | Buffer[];
    /** 原样保存时向界面说明无法解码的编码。 */
    rawEncoding?: string;
} {
    if (res.statusCode === 101) return { stream: [] };
    const encoding = res.headers["content-encoding"];
    if (
        head ||
        !encoding ||
        res.statusCode === 204 ||
        res.statusCode === 304 ||
        res.headers["content-length"] === "0"
    ) {
        return { stream: res };
    }
    const layers = encoding
        .toLowerCase()
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name && name !== "identity");
    if (!layers.length) return { stream: res };
    if (layers.some((name) => !decoders.has(name))) return { stream: res, rawEncoding: encoding };

    /** @returns 按编码逆序还原的正文块。空分块响应没有压缩数据，直接结束。 */
    async function* decode() {
        const streams = layers.reverse().flatMap((name) => decoders.get(name)!());
        let received = false;
        res.once("data", () => {
            received = true;
        });
        void pipeline([res, ...streams]).catch(() => {});
        try {
            yield* streams.at(-1)!;
        } catch (error) {
            if (received || !res.complete) throw error;
        }
    }
    return { stream: decode() };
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
    // HEAD 等响应可以描述图片或附件，但没有可供预览的正文。
    if (!bytes.length) return { mime, kind: "text", preview: "" };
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
    const name = suggestedName(res.headers["content-disposition"] ?? "", url);
    let file: FileHandle | undefined;
    const preview: Buffer[] = [];
    let size = 0;
    const { stream, rawEncoding } = responseBody(res, head);
    try {
        for await (const chunk of stream) {
            signal.throwIfAborted();
            const bytes = Buffer.from(chunk);
            if (!file && size + bytes.length > PREVIEW_LIMIT) {
                // 先移除目录项，再通过句柄写正文。即使程序意外退出，系统关闭句柄时也会回收内容。
                const path = join(app.getPath("temp"), "knock-api-" + randomUUID());
                file = await open(path, "wx+", 0o600);
                await unlink(path);
                signal.throwIfAborted();
                await file.writeFile(Buffer.concat(preview));
                signal.throwIfAborted();
            }
            if (file) await file.writeFile(bytes);
            if (size < PREVIEW_LIMIT) preview.push(bytes.subarray(0, PREVIEW_LIMIT - size));
            size += bytes.length;
        }
        signal.throwIfAborted();
    } catch (error) {
        await file?.close();
        throw error;
    }
    const bytes = Buffer.concat(preview);
    bodies.set(id, file ? { kind: "file", name, file } : { kind: "memory", name, bytes });
    const headers: [string, string][] = [];
    for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
    return {
        status: res.statusCode ?? 0,
        statusText: res.statusMessage ?? "",
        elapsed: Math.round(performance.now() - started),
        size,
        headers,
        truncated: size > PREVIEW_LIMIT,
        ...(rawEncoding && size
            ? { kind: "binary" as const, mime: "", preview: "", rawEncoding }
            : previewBody(bytes, res.headers["content-type"] ?? "", size > PREVIEW_LIMIT)),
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
        await writeFile(result.filePath, body.kind === "file" ? storedChunks(body.file) : body.bytes);
        return { ok: true, data: true };
    } catch {
        return { ok: false, error: { kind: "http", reason: "download" } };
    } finally {
        body.saving = false;
        if (body.kind === "file" && !bodies.has(id)) await body.file.close().catch(() => {});
    }
}
