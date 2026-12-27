import type { HttpField } from "./main/server/schemas";

/** @param name 用户填写的请求头名。
 * @returns 是否必须由发送端根据实际正文确定传输方式。
 */
export function isManagedHeader(name: string): boolean {
    return /^(content-length|transfer-encoding)$/i.test(name.trim());
}

/** @param row 请求头编辑行。
 * @returns 界面计数和发送时采用同一组有效的手填请求头。
 */
export function isActiveHeader(row: HttpField): boolean {
    return row.enabled && !!row.key.trim() && !isManagedHeader(row.key);
}
