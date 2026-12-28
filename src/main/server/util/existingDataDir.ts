import Database from "better-sqlite3";
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import { DB_NAME } from "./dataLocation";

/**
 * @param dir 用户选择的已有数据目录。
 * @returns 可以直接使用时返回 null，否则返回失败原因。检查时不能加载会自动建表的 db 模块。
 */
export function checkExistingDataDir(dir: string): "missing" | "unavailable" | "invalid" | null {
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
            return candidate.pragma("quick_check(1)", { simple: true }) === "ok" ? null : "invalid";
        } finally {
            candidate.close();
        }
    } catch {
        return "invalid";
    }
}
