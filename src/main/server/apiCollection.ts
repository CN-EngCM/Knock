import { safeStorage } from "electron";
import { z } from "zod";
import db from "./db";
import { httpCollectionSchema, httpRequestSchema, type HttpNode } from "./schemas";
import { getSetting, setSetting } from "./util/settings";
import type { ApiResult } from "./api";

// 凭据和手填请求头可能都携带令牌。两者一起加密，避免换成自定义头名就明文落库。
const credentialsSchema = z.record(z.uuid(), httpRequestSchema.pick({ auth: true, headers: true }));
const storageError = { ok: false, error: { kind: "http", reason: "storage" } } as const;
const secretError = { ok: false, error: { kind: "http", reason: "credentials" } } as const;
// 重命名后马上关掉面板再打开时，加密可能还没完成。新的读取必须看到已提交的那一版。
const saving = new Map<number, Promise<ApiResult<null>>>();

/** @returns 退出前是否仍有接口树在等待加密或写入。 */
export function hasCollectionSaves(): boolean {
    return saving.size > 0;
}

/** @returns 退出或迁移备份前，已提交的接口写入是否全部成功。 */
export async function finishCollectionSaves(): Promise<boolean> {
    const results = await Promise.all(saving.values());
    return results.every((result) => result.ok);
}

/** @param workspaceId 需要删除的工作区。
 * @returns 确认框显示的接口数量，不含文件夹。
 */
export async function countRequests(workspaceId: number): Promise<ApiResult<number>> {
    await saving.get(workspaceId);
    try {
        const row = db.prepare("SELECT request_count FROM api_collections WHERE workspace_id = ?").get(workspaceId) as
            { request_count: number } | undefined;
        return { ok: true, data: row?.request_count ?? 0 };
    } catch {
        return storageError;
    }
}

/** @param workspaceId 当前工具面板的工作区。
 * @returns 解密后的编辑内容。读取失败时不返回空树，防止下一次保存覆盖原数据。
 */
export async function loadCollection(workspaceId: number): Promise<ApiResult<HttpNode[]>> {
    await saving.get(workspaceId);
    let nodes: HttpNode[];
    let encrypted: string;
    try {
        const row = db.prepare("SELECT nodes FROM api_collections WHERE workspace_id = ?").get(workspaceId) as
            { nodes: string } | undefined;
        if (!row) return { ok: true, data: [] };
        nodes = httpCollectionSchema.parse(JSON.parse(row.nodes));
        // 网址中确实存在的空键需要和表格待填行分开，读入时按值和出现次数补齐标识。
        for (const { request } of nodes) {
            if (
                !request ||
                request.params.some((field) => field.emptyKey) ||
                !request.params.some((field) => field.enabled && !field.key)
            )
                continue;
            const address = request.url.split("#", 1)[0];
            const start = address.indexOf("?");
            if (start < 0) continue;
            const values = new URLSearchParams(address.slice(start)).getAll("");
            for (const field of request.params) {
                if (!field.enabled || field.key) continue;
                const match = values.indexOf(field.value);
                if (match < 0) continue;
                field.emptyKey = true;
                values.splice(match, 1);
            }
        }
        encrypted = getSetting(`apiCredentials:${workspaceId}`, "");
    } catch {
        return storageError;
    }
    if (encrypted) {
        try {
            const { result } = await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"));
            const secrets = credentialsSchema.parse(JSON.parse(result));
            for (const node of nodes) {
                if (node.request && secrets[node.id]) Object.assign(node.request, secrets[node.id]);
            }
        } catch {
            return secretError;
        }
    }
    return { ok: true, data: nodes };
}

/** @param workspaceId 只写入这个工作区。
 * @param nodes 由面板提交的已保存节点，其他接口的未保存草稿不在其中。
 * @returns 树和密文一起提交的结果，系统加密不可用时保留原数据。
 */
export async function saveCollection(workspaceId: number, nodes: HttpNode[]): Promise<ApiResult<null>> {
    if (saving.has(workspaceId)) return { ok: false, error: { kind: "conflict" } };
    const task = writeCollection(workspaceId, nodes);
    saving.set(workspaceId, task);
    try {
        return await task;
    } finally {
        saving.delete(workspaceId);
    }
}

/** @param workspaceId 存储目标。
 * @param nodes 经处理器校验后独立持有的副本。
 * @returns 系统加密或事务写入的结果。
 */
async function writeCollection(workspaceId: number, nodes: HttpNode[]): Promise<ApiResult<null>> {
    const secrets: z.infer<typeof credentialsSchema> = {};
    let count = 0;
    for (const { id, request } of nodes) {
        if (!request) continue;
        count++;
        if (request.auth.type === "none" && !request.auth.secret && !request.headers.length) continue;
        // 处理器入口的 zod 校验返回独立副本，清空后这份 JSON 才能进入集合表。
        secrets[id] = { auth: request.auth, headers: request.headers };
        request.auth = { type: "none", name: "", secret: "", location: "header" };
        request.headers = [];
    }
    let cipher = "";
    if (Object.keys(secrets).length) {
        try {
            if (!(await safeStorage.isAsyncEncryptionAvailable())) return secretError;
            cipher = (await safeStorage.encryptStringAsync(JSON.stringify(secrets))).toString("base64");
        } catch {
            return secretError;
        }
    }
    try {
        db.transaction(() => {
            db.prepare(
                `INSERT INTO api_collections(workspace_id, nodes, request_count) VALUES (?, ?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET nodes=excluded.nodes, request_count=excluded.request_count`,
            ).run(workspaceId, JSON.stringify(nodes), count);
            const key = `apiCredentials:${workspaceId}`;
            if (cipher) setSetting(key, cipher);
            else db.prepare("DELETE FROM settings WHERE key = ?").run(key);
        })();
        return { ok: true, data: null };
    } catch {
        return storageError;
    }
}
