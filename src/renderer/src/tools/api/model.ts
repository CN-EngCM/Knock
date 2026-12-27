import type { ApiError, HttpField, HttpNode, HttpRequest, HttpResponse } from "@/api/client";
import type { MessageKey } from "@/i18n";

/** 一次发送只属于发起它的接口，切换树节点不改变归属。 */
export type RequestRun = {
    /** 单次发送标识，用于取消、下载和丢弃迟到的响应。 */
    id: string;
} & (
    | { status: "loading" }
    | { status: "done"; /** 可展示的响应预览。 */ response: HttpResponse }
    | { status: "error"; /** 取消或失败的本地化文案。 */ error: MessageKey }
);

/** @param error 主进程返回的判别联合。
 * @returns 可在请求区或对话框里显示的原因。
 */
export function errorKey(error: ApiError): MessageKey {
    return error.kind === "http" ? `api.err.${error.reason}` : "api.err.invalid";
}

/** @returns 用于下一次输入的空行。 */
export function emptyField(): HttpField {
    return { enabled: true, key: "", value: "", description: "" };
}

/** @param a 已保存的行。
 * @param b 正在编辑的行。
 * @returns 比较用户实际看到的字段，兼容没有显式 file 标记的文本行。
 */
function sameFields(a: HttpField[], b: HttpField[]): boolean {
    return (
        a === b ||
        (a.length === b.length &&
            a.every((row, index) => {
                const other = b[index];
                return (
                    row.enabled === other.enabled &&
                    row.key === other.key &&
                    row.value === other.value &&
                    row.description === other.description &&
                    Boolean(row.file) === Boolean(other.file) &&
                    Boolean(row.emptyKey) === Boolean(other.emptyKey)
                );
            }))
    );
}

/** @param saved 上次成功保存的请求。
 * @param draft 当前草稿。
 * @returns 是否能撤下修改标记。避免每次输入都序列化整份请求体。
 */
export function sameRequest(saved: HttpRequest, draft: HttpRequest): boolean {
    return (
        saved.method === draft.method &&
        saved.url === draft.url &&
        saved.ignoreTls === draft.ignoreTls &&
        saved.bodyType === draft.bodyType &&
        saved.body === draft.body &&
        saved.auth.type === draft.auth.type &&
        saved.auth.name === draft.auth.name &&
        saved.auth.secret === draft.auth.secret &&
        saved.auth.location === draft.auth.location &&
        sameFields(saved.params, draft.params) &&
        sameFields(saved.headers, draft.headers) &&
        sameFields(saved.encoded, draft.encoded) &&
        sameFields(saved.form, draft.form)
    );
}

/** @param parentId 首次保存时默认选择的文件夹。
 * @returns 不落库的独立空白请求。
 */
export function newRequest(parentId: string | null): HttpNode {
    return {
        id: crypto.randomUUID(),
        name: "",
        parentId,
        request: {
            method: "GET",
            url: "",
            params: [],
            headers: [],
            auth: { type: "none", name: "", secret: "", location: "header" },
            bodyType: "none",
            body: "",
            encoded: [],
            form: [],
            ignoreTls: false,
        },
    };
}

/** @param row 参数表中的一行。
 * @returns 是否写入地址，区分网址中的空键与尚未填写名称的新行。
 */
export function isQueryParam(row: HttpField): boolean {
    return row.enabled && (!!row.key || !!row.emptyKey);
}

/** @param url 用户直接编辑的地址，允许协议或主机尚未输完。
 * @param previous 已有的参数和说明。
 * @returns 按地址中的顺序展开同名参数，保留已停用行和匹配行的备注。
 */
export function paramsFromUrl(url: string, previous: HttpField[]): HttpField[] {
    const address = url.split("#", 1)[0];
    const start = address.indexOf("?");
    const active = previous.filter(isQueryParam);
    const query = start < 0 ? "" : address.slice(start);
    const result: HttpField[] = Array.from(new URLSearchParams(query), ([key, value]) => ({
        enabled: true,
        key,
        value,
        description: "",
        ...(!key && { emptyKey: true }),
    }));
    // 先为键值都没变的行保留备注，再给改值的行分配剩余同名备注。
    const unmatched: HttpField[] = [];
    for (const row of result) {
        const index = active.findIndex((old) => old.key === row.key && old.value === row.value);
        if (index < 0) unmatched.push(row);
        else row.description = active.splice(index, 1)[0].description;
    }
    for (const row of unmatched) {
        const index = active.findIndex((old) => old.key === row.key);
        if (index >= 0) row.description = active.splice(index, 1)[0].description;
    }
    previous.forEach((row, index) => {
        if (!isQueryParam(row)) result.splice(index, 0, row);
    });
    return result;
}

/** @param url 地址原文。
 * @param params 按表格顺序启用的参数。
 * @returns 保留片段标识的地址，键值交给 URLSearchParams 统一转义。
 */
export function urlWithParams(url: string, params: HttpField[]): string {
    const hash = url.indexOf("#");
    const address = hash < 0 ? url : url.slice(0, hash);
    const base = address.split("?", 1)[0];
    const query = new URLSearchParams();
    for (const row of params) {
        if (isQueryParam(row)) query.append(row.key, row.value);
    }
    // 只写备注或添加空行时，保留原始网址的转义和不带等号的参数。
    const original = new URLSearchParams(address.slice(base.length));
    if (original.toString() === query.toString()) return url;
    return base + (query.size ? "?" + query.toString() : "") + (hash < 0 ? "" : url.slice(hash));
}

/** @param values 以接口标识为键的草稿或响应。
 * @param ids 需要移除的标识。
 * @returns 不影响其他接口的副本。
 */
export function withoutIds<T>(values: Record<string, T>, ids: Set<string>): Record<string, T> {
    const result = { ...values };
    for (const id of ids) delete result[id];
    return result;
}

/** @param nodes 当前工作区的节点。
 * @param root 选中的文件夹或接口。
 * @returns 节点及后代，用于复制和确认删除。
 */
export function subtree(nodes: HttpNode[], root: string): Set<string> {
    const result = new Set([root]);
    for (const id of result) {
        for (const node of nodes) if (node.parentId === id) result.add(node.id);
    }
    return result;
}

/** @param nodes 包含目录层级的工作区节点。
 * @param id 当前目录。
 * @returns 供同名文件夹区分的完整路径。
 */
export function folderPath(nodes: HttpNode[], id: string | null): string {
    const names: string[] = [];
    while (id) {
        const parent = nodes.find((node) => node.id === id);
        if (!parent) break;
        names.unshift(parent.name);
        id = parent.parentId;
    }
    return names.join(" / ");
}

/** @param request 当前的请求体设置。
 * @returns 主进程未收到手动覆盖项时采用的媒体类型。
 */
export function defaultContentType(request: HttpRequest): string {
    switch (request.bodyType) {
        case "none":
            return "";
        case "json":
            return "application/json";
        case "text":
            return "text/plain; charset=utf-8";
        case "urlencoded":
            return "application/x-www-form-urlencoded";
        case "multipart":
            return "multipart/form-data";
    }
}

/** @param text 待排版的 JSON，先校验再只调整引号外的空白，避免把长整型编号四舍五入。
 * @returns 保留重复属性名和数字原文的缩进结果。
 */
export function formatJson(text: string): string {
    const limit = 2 * 1024 * 1024;
    if (text.length > limit) throw new RangeError("JSON preview limit");
    JSON.parse(text);
    let depth = 0;
    // 缩进后的体积也受预览上限约束，深层数组不能靠大量换行撑满渲染进程。
    let remaining = limit;
    const line = () => {
        const spaces = Math.min(depth, 100) * 2;
        remaining -= spaces + 1;
        if (remaining < 0) throw new RangeError("JSON preview limit");
        return "\n" + " ".repeat(spaces);
    };
    const formatted = text.replace(/"(?:[^"\\]|\\.)*"|\{\s*\}|\[\s*\]|\s+|[{}\[\],:]/g, (token) => {
        if (token.startsWith('"')) return token;
        if (!token.trim()) return "";
        if (token.length > 1) return token[0] + token.at(-1);
        if (token === ":") {
            remaining--;
            return ": ";
        }
        if (token === ",") return "," + line();
        if (token === "{" || token === "[") {
            depth++;
            return token + line();
        }
        depth--;
        return line() + token;
    });
    // 只统计最终保留的 UTF-8 字节，原文中的旧缩进不占用新缩进的额度。
    if (new TextEncoder().encode(formatted).length > limit) throw new RangeError("JSON preview limit");
    return formatted;
}
