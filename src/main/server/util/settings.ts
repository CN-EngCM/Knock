import db from "../db";
import type { FontConfig } from "../schemas";

// settings 表的键值读写。值一律存 TEXT 字符串，调用方自行转换类型。
export function getSetting(key: string, fallback: string): string {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? fallback;
}

export function setSetting(key: string, value: string): void {
    db.prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(key, value);
}

/** @returns 主窗口和笔记窗口共用的字体设置，空串由渲染端补上默认字体栈。 */
export function readFontConfig(): FontConfig {
    return { uiFont: getSetting("uiFont", ""), monoFont: getSetting("monoFont", "") };
}
