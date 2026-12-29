import Database from "better-sqlite3";
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import { DB_NAME } from "./dataLocation";

/** @param db 待使用的数据库。@returns 有工作区字段时，只有全部相关表为空才允许重建。 */
export function workspaceNotebookState(db: Database.Database): "none" | "empty" | "protected" {
    const scoped = db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='workspace_id'");
    if (!scoped.get("notebook_nodes") && !scoped.get("notebook_assets")) return "none";
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    for (const table of [
        "notebook_nodes",
        "notebook_content",
        "notebook_assets",
        "notebook_asset_refs",
        "notebook_pins",
    ]) {
        if (exists.get(table) && db.prepare("SELECT 1 FROM " + table + " LIMIT 1").get()) return "protected";
    }
    return "empty";
}

/** @param dir 启动指针或即将搬动的源目录。@returns 是否有必须保留的工作区笔记数据。 */
export function hasProtectedNotebook(dir: string): boolean {
    const candidate = new Database(join(dir, DB_NAME), { readonly: true, fileMustExist: true });
    try {
        return workspaceNotebookState(candidate) === "protected";
    } finally {
        candidate.close();
    }
}

/**
 * @param dir 用户选择的已有数据目录。
 * @param fullCheck 首次选择时检查完整性，等待保存后只复核访问权限和结构。
 * @returns 可以直接使用时返回 null，否则返回失败原因。检查时不能加载会自动建表的 db 模块。
 */
export function checkExistingDataDir(
    dir: string,
    fullCheck = true,
): "missing" | "unavailable" | "invalid" | "legacyNotebook" | null {
    const file = join(dir, DB_NAME);
    try {
        if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return "missing";
        // 正常使用时 SQLite 还需要在同一目录创建 WAL 文件。
        accessSync(dir, constants.W_OK);
        accessSync(file, constants.R_OK | constants.W_OK);
    } catch {
        return "unavailable";
    }

    try {
        const candidate = new Database(file, { readonly: true, fileMustExist: true });
        try {
            // 只检查各版本共有的核心字段，避免把空库或碰巧同名的 SQLite 文件当作敲敲数据。
            candidate.prepare("SELECT key, value FROM settings LIMIT 0");
            candidate.prepare("SELECT id, kind, title, target, args, icon FROM items LIMIT 0");
            if (workspaceNotebookState(candidate) === "protected") return "legacyNotebook";
            return !fullCheck || candidate.pragma("quick_check(1)", { simple: true }) === "ok" ? null : "invalid";
        } finally {
            candidate.close();
        }
    } catch {
        return "invalid";
    }
}
