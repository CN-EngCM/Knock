import { z } from "zod";

const id = z.number().int().positive();
const title = z.string().trim().min(1);
const address = { id };
export const bookKind = z.enum(["document", "sheet", "grid", "drawing", "mind"]);
export type BookKind = z.infer<typeof bookKind>;
export const bookNode = z.object(address);
export const bookRead = bookNode.extend({ versionId: id.optional() });
export const bookQuery = z.string();
export const bookAction = z.discriminatedUnion("action", [
    z.object({
        action: z.literal("create"),
        parentId: id.nullable(),
        kind: z.union([bookKind, z.literal("folder")]),
        title,
    }),
    z.object({ action: z.literal("rename"), ...address, title }),
    z.object({ action: z.literal("move"), ...address, parentId: id.nullable(), beforeId: id.nullable() }),
    z.object({ action: z.literal("favorite"), ...address, value: z.boolean() }),
    z.object({ action: z.literal("pin"), ...address, workspaceId: id.nullable(), value: z.boolean() }),
    z.object({ action: z.literal("copy"), ...address, title }),
    z.object({ action: z.literal("trash"), ...address }),
    z.object({ action: z.literal("restore"), ...address }),
    z.object({ action: z.literal("archive"), ...address, revision: z.number().int().nonnegative() }),
    z.object({ action: z.literal("recover"), ...address, versionId: id, revision: z.number().int().nonnegative() }),
]);
export type BookAction = z.infer<typeof bookAction>;

// 只校验打开编辑器所必需的外层结构，保留各组件原生格式里的其余属性。
const table = z
    .object({
        id: z.string().min(1),
        name: title,
        fields: z.array(z.object({ key: title, kind: title })).min(1),
        rows: z.array(z.object({ id: title })),
        current: title,
        views: z.array(z.object({ id: title })).min(1),
    })
    .refine((t) => t.views.some((v) => v.id === t.current));
const formats = {
    document: z.array(z.object({ type: title })).min(1),
    sheet: z
        .object({ sheetOrder: z.array(title).min(1), sheets: z.record(z.string(), z.unknown()) })
        .refine((s) => s.sheetOrder.every((id) => !!s.sheets[id])),
    grid: z
        .object({ active: title, tables: z.array(table).min(1) })
        .refine((b) => b.tables.some((t) => t.id === b.active)),
    drawing: z.string().regex(/^\s*<mxfile\b[\s\S]*<\/mxfile>\s*$/),
    mind: z.object({ nodeData: z.object({ id: title, topic: z.string() }) }),
};
/** @param kind 目录中的固定类型。@param body 原始 JSON。@returns 实际引用的附件标识，快照无效时返回 null。 */
export function bookAttachments(kind: BookKind, body: string): string[] | null {
    try {
        const value = JSON.parse(body);
        if (value?.version !== 1 || value.kind !== kind || !formats[kind].safeParse(value.data).success) return null;
        const prefix = "mpimg://notebook/";
        if (!body.includes(prefix)) return [];
        const ids = new Set<string>();
        const fileKey = kind === "grid" ? "id" : kind === "sheet" ? "source" : "url";
        /** @param item 只检查原生文件字段，忽略正文和代码块内的地址示例。 */
        function visit(item: unknown) {
            if (!item || typeof item !== "object") return;
            for (const [key, child] of Object.entries(item)) {
                if (child && typeof child === "object") visit(child);
                if (key !== fileKey || typeof child !== "string" || !child.startsWith(prefix)) continue;
                if (kind !== "grid" || "name" in item) ids.add(child.slice(prefix.length));
            }
        }
        if (kind === "drawing") {
            for (const match of body.matchAll(/image=mpimg:\/\/notebook\/([\da-f-]{36})/gi)) ids.add(match[1]);
        } else {
            visit(value.data);
            // Univer 浮动图片存放在另一层序列化的插件数据里。
            if (kind === "sheet") {
                const drawing = value.data.resources?.find((r: { name: string }) => r.name === "SHEET_DRAWING_PLUGIN");
                if (drawing?.data) visit(JSON.parse(drawing.data));
            }
        }
        return [...ids];
    } catch {
        return null;
    }
}
export const bookWrite = z.object({
    ...address,
    /** 打开时读到的当前稿修订号。 */
    revision: z.number().int().nonnegative(),
    /** 组件自有数据的 JSON，附件用稳定标识代替。 */
    body: z.string().min(1),
    /** 可以直接查找的正文，包含嵌套内容。 */
    text: z.string(),
    /** 关联面板里主动添加的笔记。 */
    links: z.array(id),
    /** 文档行内引用的目标。 */
    inline: z.array(id),
    /** 用户显式保存时立即检查是否需要留版。 */
    manual: z.boolean(),
});
export type BookWrite = z.infer<typeof bookWrite>;
export const bookFile = z.uuid();
export const bookUpload = z.object({ name: title, mime: z.string(), bytes: z.instanceof(Uint8Array) });
export type BookUpload = z.infer<typeof bookUpload>;

/** 目录和顶栏搜索共用的轻量行，不含编辑器快照。 */
export interface BookEntry {
    /** 笔记库内目标的长期标识。 */
    id: number;
    /** 顶层项的父目录为空。 */
    parentId: number | null;
    /** 文件夹或五种内容类型。 */
    kind: BookKind | "folder";
    /** 同一层目录下唯一的名称。 */
    title: string;
    /** 手动排序位置。 */
    position: number;
    /** 是否收藏。 */
    favorite: boolean;
    /** 普通工作区标识，null 对应左侧全局快捷启动。 */
    pins: (number | null)[];
    /** 删除批次的根项标识。 */
    trashId: number | null;
    /** 放入回收站的时间。 */
    deletedAt: number | null;
    /** 最后一次内容修改时间。 */
    modified: number;
    /** 指向的笔记，包括正文引用。 */
    links: number[];
}
export interface BookCatalog {
    /** 全部笔记及文件夹，包含回收站。 */
    rows: BookEntry[];
    /** 供固定菜单选择的普通工作区，只需要名称和标识。 */
    targets: { /** 工作区标识。 */ id: number; /** 工作区名称。 */ name: string }[];
}
export interface BookFile {
    /** 附件的随机标识，磁盘文件使用这个名字。 */
    id: string;
    /** 原始显示名。 */
    name: string;
    /** 预览内容的类型。 */
    mime: string;
}
export interface BookVersion {
    /** 历史稿标识。 */
    id: number;
    /** 留存时间。 */
    time: number;
}
export interface BookPreview {
    /** 附件的文件信息。 */
    file: BookFile;
    /** 图片预览所需字节，普通文件只在打开时复制。 */
    bytes?: Uint8Array;
}
export interface BookDraft {
    /** 当前稿修订号，防止迟到的保存覆盖恢复后的内容。 */
    revision: number;
    /** 可编辑的 JSON 快照，空白页为 null。 */
    body: string;
    /** 主动关联。 */
    links: number[];
    /** 文档正文引用。 */
    inline: number[];
    /** 此份快照依赖的附件。 */
    assets: BookFile[];
}
export interface BookSaved {
    /** 当前快照实际登记的附件，含从其他页面粘贴的文件。 */
    assets: BookFile[];
    /** 实际保留的主动关联。 */
    links: number[];
    /** 实际保留的正文引用。 */
    inline: number[];
    /** 落库后的修订号。 */
    revision: number;
    /** 当前稿的修改时间。 */
    modified: number;
}
