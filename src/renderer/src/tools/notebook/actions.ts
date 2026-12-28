import type { BookAction, BookEntry, BookKind } from "./catalog";
import type { ApiError } from "@/api/client";
import type { MessageKey } from "@/i18n/zh";

/** 工作区由面板统一补上。 */
export type Mutation = BookAction extends infer A ? (A extends BookAction ? Omit<A, "workspaceId"> : never) : never;
export type Mutate = (op: Mutation) => Promise<number | undefined>;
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
