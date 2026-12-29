import type { BookAction, BookEntry, BookKind } from "./catalog";
import type { ApiError } from "@/api/client";
import type { MessageKey } from "@/i18n/zh";

/** @param op 本次目录操作。@returns 成功时为目标标识，失败提示后返回 undefined。 */
export type Mutate = (op: BookAction) => Promise<number | undefined>;
/** @param kind 新建笔记或文件夹的类型。@param parent 所在文件夹，空值表示根目录。 */
export type CreateNote = (kind: BookKind | "folder", parent: number | null) => void;

/** @param failure 服务端拒绝的原因。@returns 保留具体原因的本地化提示。 */
export function message(failure?: ApiError): MessageKey {
    if (failure?.kind === "notebook") return ("book." + failure.reason) as MessageKey;
    if (failure?.kind === "not-found") return "book.unavailable";
    return "book.failed";
}
/** @param node 选中的文件夹或笔记。@returns 默认在当前目录或笔记旁边新建。 */
export function parentOf(node?: BookEntry) {
    return node?.kind === "folder" ? node.id : (node?.parentId ?? null);
}

/** @param entries 目录。@param row 正在改名的节点。@param value 输入的名称。@returns 提交前能发现的错误，保留输入供用户修正。 */
export function titleError(entries: BookEntry[], row: BookEntry, value: string) {
    const title = value.trim();
    if (!title) return "book.invalid";
    if (title === row.title) return;
    // 和目录的 SQLite NOCASE 比较保持一致，只折叠 ASCII 大写字母。
    const key = (name: string) => name.replace(/[A-Z]/g, (c) => c.toLowerCase());
    const next = key(title);
    if (entries.some((n) => !n.trashId && n.id !== row.id && n.parentId === row.parentId && key(n.title) === next))
        return "book.duplicate";
}
