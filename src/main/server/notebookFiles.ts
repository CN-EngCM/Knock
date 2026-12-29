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

/** @param ids 数据库已解除引用的附件标识。 */
function removeBookFiles(ids: string[]) {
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

/** @param input 用户选择的文件。@returns 笔记库中的不可变附件。 */
export async function uploadBookFile(input: BookUpload): Promise<ApiResult<BookFile>> {
    const { name, mime, bytes } = input;
    const id = randomUUID();
    try {
        await mkdir(join(dataDir(), BOOK_ASSETS_NAME), { recursive: true });
        await writeFile(filePath(id), bytes, { flag: "wx" });
        db.prepare("INSERT INTO notebook_assets(id,name,mime,created) VALUES (?,?,?,?)").run(
            id,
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

/** @param id 附件标识。@returns 已登记的附件。 */
export function findFile(id: string) {
    return db.prepare("SELECT id,name,mime FROM notebook_assets WHERE id=?").get(id) as BookFile | undefined;
}

/** @param id 附件标识。@returns 附件信息和图片预览。 */
export async function readBookFile(id: string): Promise<ApiResult<BookPreview>> {
    try {
        const file = findFile(id);
        if (!file) return { ok: false, error: { kind: "not-found" } };
        const bytes = file.mime.startsWith("image/") ? await readFile(filePath(id)) : undefined;
        return { ok: true, data: { file, bytes } };
    } catch {
        return { ok: false, error: { kind: "notebook", reason: "attachment" } };
    }
}

/** @param id 用户主动打开的附件。@returns 外部编辑只作用于这一次的临时副本。 */
export async function openBookFile(id: string): Promise<ApiResult<null>> {
    try {
        const file = findFile(id);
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
