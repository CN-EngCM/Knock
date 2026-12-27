import { Blob } from "node:buffer";
import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { request as http, validateHeaderName, validateHeaderValue, type IncomingMessage } from "node:http";
import { request as https } from "node:https";
import { pipeline } from "node:stream/promises";
import type { ApiResult } from "./api";
import type { HttpField, HttpRequest } from "./schemas";
import { readHttpResponse, releaseBody, type HttpResponse } from "./httpResponse";

export type HttpErrorReason =
    | "url"
    | "headers"
    | "auth"
    | "file"
    | "timeout"
    | "cancelled"
    | "network"
    | "decode"
    | "certificate"
    | "credentials"
    | "storage"
    | "download";

const runs = new Map<string, AbortController>();
const TIMEOUT = 30_000;

/** @param id 发送时分配的标识，取消与释放最近响应共用此入口。 */
export function releaseHttpRun(id: string): void {
    runs.get(id)?.abort();
    runs.delete(id);
    releaseBody(id);
}

/** 退出或重载渲染页面时，所有面板里的请求都失去了持有者。 */
export function clearHttpRuns(): void {
    for (const id of runs.keys()) releaseHttpRun(id);
}

/** @param field 查询或表单行。
 * @returns 忽略编辑器留给下一条数据的空行。
 */
function active(field: HttpField): boolean {
    return field.enabled && !!field.key.trim();
}

/** @param value 文件名或表单字段名。
 * @returns 避免引号与换行改变 multipart 分段头。
 */
function quoteField(value: string): string {
    return value.replaceAll("\r", "%0D").replaceAll("\n", "%0A").replaceAll('"', "%22");
}

/** @param input 当前接口的编辑快照。
 * @param headers 自动推导的头只在本次发送生效。
 * @param signal 取消后停止检查后续文件。
 * @returns 文件引用组成的 Blob 可直接流式上传，无需将整个文件读进内存。
 */
async function prepareBody(
    input: HttpRequest,
    headers: Record<string, string | string[]>,
    signal: AbortSignal,
): Promise<Blob | null> {
    switch (input.bodyType) {
        case "none":
            return null;
        case "json":
        case "text":
            headers["content-type"] ??= input.bodyType === "json" ? "application/json" : "text/plain; charset=utf-8";
            return new Blob([input.body]);
        case "urlencoded": {
            headers["content-type"] ??= "application/x-www-form-urlencoded";
            const form = new URLSearchParams();
            for (const row of input.encoded.filter(active)) form.append(row.key, row.value);
            return new Blob([form.toString()]);
        }
        case "multipart": {
            const boundary = "----Knock" + randomUUID();
            // 每次发送生成新边界，用户填写的 multipart 类型也必须与正文共用边界。
            const contentType = String(headers["content-type"] ?? "multipart/form-data");
            headers["content-type"] =
                contentType.replace(/;\s*boundary=(?:"[^"]*"|[^;]*)/gi, "") + "; boundary=" + boundary;
            const parts: (string | Blob)[] = [];
            for (const row of input.form.filter(active)) {
                signal.throwIfAborted();
                parts.push("--" + boundary + '\r\nContent-Disposition: form-data; name="' + quoteField(row.key) + '"');
                if (row.file) {
                    if (!isAbsolute(row.value) || !(await stat(row.value)).isFile()) throw new Error("file");
                    signal.throwIfAborted();
                    parts.push(
                        '; filename="' +
                            quoteField(basename(row.value)) +
                            '"\r\nContent-Type: application/octet-stream\r\n\r\n',
                    );
                    // 共用 tsconfig 时 openAsBlob 被声明成 DOM Blob，主进程实际返回 Node 的可流式读取版本。
                    parts.push((await openAsBlob(row.value)) as Blob);
                } else {
                    parts.push("\r\n\r\n", row.value);
                }
                parts.push("\r\n");
            }
            parts.push("--" + boundary + "--\r\n");
            return new Blob(parts);
        }
    }
}

/** @param url 仅修改发送副本，保持无关查询片段的原始转义、重复项和顺序。
 * @param name 身份验证参数名。
 * @param secret 替换同名项或追加的新值。
 */
function setQueryKey(url: URL, name: string, secret: string): void {
    const pair = new URLSearchParams([[name, secret]]).toString();
    const parts: string[] = [];
    let replaced = false;
    if (url.search) {
        for (const part of url.search.slice(1).split("&")) {
            const key = new URLSearchParams("key=" + part.split("=", 1)[0]).get("key");
            if (key !== name) parts.push(part);
            else if (!replaced) {
                parts.push(pair);
                replaced = true;
            }
        }
    }
    if (!replaced) parts.push(pair);
    url.search = "?" + parts.join("&");
}

/** @param input 未经网络处理的请求配置。
 * @param url 只修改发送用的副本，避免把 API Key 回填进地址栏。
 * @returns 头名按大小写无关的方式合并，身份验证页优先于同名的手填值。
 */
function prepareHeaders(input: HttpRequest, url: URL): Record<string, string | string[]> {
    const headers: Record<string, string | string[]> = Object.create(null);
    for (const row of input.headers.filter(active)) {
        const name = row.key.trim().toLowerCase();
        // 传输分帧由实际正文长度决定，不能由手填值改变。
        if (name === "content-length" || name === "transfer-encoding") continue;
        const previous = headers[name];
        headers[name] = previous === undefined ? row.value : [previous, row.value].flat();
    }
    const auth = input.auth;
    if (auth.type === "bearer") headers.authorization = "Bearer " + auth.secret;
    if (auth.type === "basic")
        headers.authorization = "Basic " + Buffer.from(auth.name + ":" + auth.secret).toString("base64");
    if (auth.type === "key") {
        const name = auth.name.trim();
        if (auth.location === "query") setQueryKey(url, name, auth.secret);
        else {
            if (/^(content-length|transfer-encoding)$/i.test(name)) throw new Error("headers");
            headers[name.toLowerCase()] = auth.secret;
        }
    }
    for (const [name, value] of Object.entries(headers)) {
        validateHeaderName(name);
        for (const item of Array.isArray(value) ? value : [value]) validateHeaderValue(name, item);
    }
    return headers;
}

/** @param url 仅限 HTTP 或 HTTPS 目标。
 * @param input 接口配置。
 * @param headers 校验后的请求头。
 * @param body 已知长度的正文。
 * @param signal 取消与总超时共用信号。
 * @returns 不跟随重定向，不借用网页面板的 Cookie，直接返回首个响应。
 */
function connect(
    url: URL,
    input: HttpRequest,
    headers: Record<string, string | string[]>,
    body: Blob | null,
    signal: AbortSignal,
) {
    return new Promise<IncomingMessage>((resolve, reject) => {
        const send = url.protocol === "https:" ? https : http;
        if (body) headers["content-length"] = String(body.size);
        const req = send(
            url,
            {
                method: input.method,
                headers,
                signal,
                agent: false,
                rejectUnauthorized: !input.ignoreTls,
            },
            resolve,
        );
        req.once("error", reject);
        // 协议升级不走普通响应回调。只保留 HTTP 握手，后续协议不属于本次调试。
        req.once("upgrade", (response, socket) => {
            socket.destroy();
            resolve(response);
        });
        if (!body) req.end();
        else void pipeline(body.stream(), req, { signal }).catch(reject);
    });
}

/** @param id 由面板生成的单次发送标识。
 * @param input 点击发送时的快照，之后的编辑不会改变本次请求。
 * @returns 任何 HTTP 状态都带回正文，只有连接、读取和输入错误走失败分支。
 */
export async function sendHttpRequest(id: string, input: HttpRequest): Promise<ApiResult<HttpResponse>> {
    if (runs.has(id)) return { ok: false, error: { kind: "conflict" } };
    const controller = new AbortController();
    runs.set(id, controller);
    const started = performance.now();
    const timer = setTimeout(() => controller.abort("timeout"), TIMEOUT);
    let reason: HttpErrorReason = "url";
    try {
        const url = new URL(input.url.trim());
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("url");
        reason = "auth";
        if (input.auth.type === "key" && !input.auth.name.trim()) throw new Error("auth");
        reason = "headers";
        const headers = prepareHeaders(input, url);
        reason = "file";
        // 文件元数据查询和临时文件读写都可能阻塞。先返回超时，迟到的结果不再发起连接或登记响应。
        const cancelled = new Promise<never>((_, reject) => {
            controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
        });
        const body = await Promise.race([prepareBody(input, headers, controller.signal), cancelled]);
        controller.signal.throwIfAborted();
        reason = "network";
        const res = await Promise.race([connect(url, input, headers, body, controller.signal), cancelled]);
        const data = await Promise.race([
            readHttpResponse(id, res, url, started, controller.signal, input.method === "HEAD"),
            cancelled,
        ]);
        return { ok: true, data };
    } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code ?? "";
        if (controller.signal.aborted) reason = controller.signal.reason === "timeout" ? "timeout" : "cancelled";
        else if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/i.test(code)) reason = "certificate";
        else if (/^(Z_|ZSTD_|ERR_(ZSTD|BROTLI|_ERROR)_)/.test(code)) reason = "decode";
        else if (code === "ENOSPC") reason = "storage";
        releaseHttpRun(id);
        // 错误对象可能含地址、请求头或本机路径，界面仅按原因显示本地化说明。
        return { ok: false, error: { kind: "http", reason } };
    } finally {
        clearTimeout(timer);
    }
}
