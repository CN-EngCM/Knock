import { app, shell } from "electron";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import db from "./db";
import type { ApiResult } from "./api";
import type { BookFile, BookPreview, BookUpload } from "./notebookSchemas";
import { dataDir } from "./util/dataDir";
import { BOOK_ASSETS_NAME } from "./util/dataLocation";

/** @param id 主进程生成的附件 UUID。@returns 只使用标识，不将用户提供的名称拼到数据路径。 */
function filePath(id: string) {
    return join(dataDir(), BOOK_ASSETS_NAME, id);
}

/** @param workspaceId 所属区。@returns 删除整个工作区时需要清理的文件名。 */
export function bookFileIds(workspaceId: number) {
    return (db.prepare("SELECT id FROM notebook_assets WHERE workspace_id=?").all(workspaceId) as { id: string }[]).map(
        (row) => row.id,
    );
}

/** @param ids 数据库已解除引用的附件标识。 */
export function removeBookFiles(ids: string[]) {
    for (const id of ids) void unlink(filePath(id)).catch(() => {});
}

/** 仅在启动时回收无引用附件。运行期间，编辑器的撤销栈和剪贴板仍可能引用它们。 */
export function collectBookFiles() {
    const rows = db
        .prepare(
            "DELETE FROM notebook_assets WHERE NOT EXISTS " +
                "(SELECT 1 FROM notebook_asset_refs r WHERE r.file_id=notebook_assets.id) RETURNING id",
        )
        .all() as { id: string }[];
    removeBookFiles(rows.map((r) => r.id));
}

/** @param input 用户选择的文件。@returns 在指定工作区创建的不可变附件。 */
export async function uploadBookFile(input: BookUpload): Promise<ApiResult<BookFile>> {
    const { workspaceId, name, mime, bytes } = input;
    const id = randomUUID();
    const exists = () => db.prepare("SELECT 1 FROM workspaces WHERE id=?").get(workspaceId);
    try {
        if (!exists()) return { ok: false, error: { kind: "not-found" } };
        await mkdir(join(dataDir(), BOOK_ASSETS_NAME), { recursive: true });
        await writeFile(filePath(id), bytes, { flag: "wx" });
        if (!exists()) {
            removeBookFiles([id]);
            return { ok: false, error: { kind: "not-found" } };
        }
        db.prepare("INSERT INTO notebook_assets(id,workspace_id,name,mime,created) VALUES (?,?,?,?,?)").run(
            id,
            workspaceId,
            name,
            mime,
            Date.now(),
        );
        return { ok: true, data: { id, name, mime } };
    } catch {
        removeBookFiles([id]);
        return { ok: false, error: { kind: "notebook", reason: "attachment" } };
    }
}

/** @param workspaceId 当前工作区。@param id 附件标识。@returns 当前区可读的附件。 */
export function findFile(workspaceId: number, id: string) {
    return db.prepare("SELECT id,name,mime FROM notebook_assets WHERE workspace_id=? AND id=?").get(workspaceId, id) as
        BookFile | undefined;
}

/** @param workspaceId 所属工作区。@param id 附件标识。@returns 本区附件信息和图片预览。 */
export async function readBookFile(workspaceId: number, id: string): Promise<ApiResult<BookPreview>> {
    try {
        const file = findFile(workspaceId, id);
        if (!file) return { ok: false, error: { kind: "not-found" } };
        const bytes = file.mime.startsWith("image/") ? await readFile(filePath(id)) : undefined;
        return { ok: true, data: { file, bytes } };
    } catch {
        return { ok: false, error: { kind: "notebook", reason: "attachment" } };
    }
}

/** @param workspaceId 所属工作区。@param id 用户主动打开的附件。@returns 外部编辑只作用于这一次的临时副本。 */
export async function openBookFile(workspaceId: number, id: string): Promise<ApiResult<null>> {
    try {
        const file = findFile(workspaceId, id);
        if (!file) return { ok: false, error: { kind: "not-found" } };
        const dir = await mkdtemp(join(app.getPath("temp"), "knock-attachment-"));
        const name = file.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
        const dest = join(dir, name || "file");
        await copyFile(filePath(id), dest);
        if (await shell.openPath(dest)) return { ok: false, error: { kind: "notebook", reason: "attachment" } };
        return { ok: true, data: null };
    } catch {
        return { ok: false, error: { kind: "notebook", reason: "attachment" } };
    }
}
