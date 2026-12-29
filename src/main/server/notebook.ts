import db from "./db";
import type { ApiResult } from "./api";
import { collectBookFiles, findFile } from "./notebookFiles";
import { bookAttachments } from "./notebookSchemas";
import type {
    BookAction,
    BookCatalog,
    BookEntry,
    BookDraft,
    BookFile,
    BookSaved,
    BookVersion,
    BookWrite,
} from "./notebookSchemas";

const INTERVAL = 15 * 60 * 1000;
const TRASH_AGE = 30 * 24 * 60 * 60 * 1000;
const KEEP = 50;
const missing = { ok: false, error: { kind: "not-found" } } as const;
const invalid = { ok: false, error: { kind: "bad-request" } } as const;
const conflict = { ok: false, error: { kind: "notebook", reason: "revision" } } as const;
const taken = { ok: false, error: { kind: "notebook", reason: "duplicate" } } as const;

/** @param value 成功返回的数据。@returns IPC 成功结果。 */
function ok<T>(value: T): ApiResult<T> {
    return { ok: true, data: value };
}

/** 数据库不可写时，仍让编辑器保留草稿。
 * @param job 单次笔记操作。@returns 数据或明确的失败原因。
 */
export function bookResult<T>(job: () => ApiResult<T>): ApiResult<T> {
    try {
        return job();
    } catch (error) {
        console.error("[notebook]", error);
        return { ok: false, error: { kind: "notebook", reason: "storage" } };
    }
}
type NodeRow = {
    /** 节点标识。 */
    id: number;
    /** 所属目录。 */
    parent_id: number | null;
    /** 内容类型。 */
    kind: BookEntry["kind"];
    /** 当前标题。 */
    title: string;
    /** 回收站根项。 */
    trash_id: number | null;
    /** 更新时间。 */
    modified: number;
    /** 当前修订。 */
    revision: number;
    /** 上次留版的时间。 */
    archived_at: number;
    /** 上次留版的修订。 */
    archived_revision: number;
};
/** @param id 节点。@returns 包括回收站在内的目录记录。 */
function getNode(id: number) {
    return db.prepare("SELECT * FROM notebook_nodes WHERE id=?").get(id) as NodeRow | undefined;
}

/** @returns 主窗口搜索、快捷栏和笔记窗口共用的目录，不读取正文。 */
export function listEntries(): ApiResult<BookCatalog> {
    const rows = db
        .prepare(
            `SELECT n.id,n.parent_id AS parentId,n.kind,n.title,n.position,n.favorite,n.modified,
        n.trash_id AS trashId,n.deleted_at AS deletedAt,c.links,c.inline_links AS inlineLinks,
        (SELECT json_group_array(p.workspace_id) FROM notebook_pins p WHERE p.node_id=n.id) AS pins
        FROM notebook_nodes n LEFT JOIN notebook_content c ON c.node_id=n.id AND c.archived=0
        ORDER BY n.position,n.id`,
        )
        .all() as (Omit<BookEntry, "links" | "favorite" | "pins"> & {
        /** 主动关联的标识列表。 */
        links: string | null;
        /** 正文中的引用。 */
        inlineLinks: string | null;
        /** SQLite 用整数记录收藏状态。 */
        favorite: number;
        /** 以 JSON 一并取出，避免为每篇笔记单独查一次。 */
        pins: string;
    })[];
    const targets = db
        .prepare("SELECT id,name FROM workspaces WHERE builtin=0 ORDER BY position,id")
        .all() as BookCatalog["targets"];
    return ok({
        targets,
        rows: rows.map(({ links, inlineLinks, favorite, pins, ...row }) => ({
            ...row,
            favorite: !!favorite,
            pins: JSON.parse(pins),
            links: [...new Set<number>([...JSON.parse(links ?? "[]"), ...JSON.parse(inlineLinks ?? "[]")])],
        })),
    });
}
/** @param query 字面查询，支持单字、双字和含标点的代码。@returns 匹配的笔记标识。 */
export function searchEntries(query: string): ApiResult<number[]> {
    const rows = db
        .prepare(
            `SELECT n.id FROM notebook_nodes n JOIN notebook_content c ON c.node_id=n.id AND c.archived=0
        WHERE n.trash_id IS NULL AND (instr(lower(n.title),lower(?)) OR instr(lower(c.plain),lower(?)))
        ORDER BY n.modified DESC,n.id DESC`,
        )
        .all(query, query) as { id: number }[];
    return ok(rows.map((r) => r.id));
}

type Content = {
    /** 对应附件引用的快照标识。 */
    id: number;
    /** 可还原数据。 */
    body: string;
    /** 正文检索文本。 */
    plain: string;
    /** 主动关联。 */
    links: string;
    /** 正文引用。 */
    inline_links: string;
};
/** @param id 笔记标识。@param versionId 历史稿标识，省略时返回当前稿。@returns 快照。 */
function content(id: number, versionId?: number) {
    return versionId === undefined
        ? (db.prepare("SELECT * FROM notebook_content WHERE node_id=? AND archived=0").get(id) as Content | undefined)
        : (db.prepare("SELECT * FROM notebook_content WHERE node_id=? AND id=? AND archived=1").get(id, versionId) as
              Content | undefined);
}
/** @param id 笔记标识。@param versionId 历史稿标识。@returns 单篇快照和它实际使用的文件信息。 */
export function readEntry(id: number, versionId?: number): ApiResult<BookDraft> {
    const row = getNode(id);
    if (!row || row.trash_id !== null) return missing;
    const body = content(id, versionId);
    if (!body) return missing;
    const assets = db
        .prepare(
            `SELECT a.id,a.name,a.mime FROM notebook_asset_refs r JOIN notebook_assets a ON a.id=r.file_id
 WHERE r.content_id=?`,
        )
        .all(body.id) as BookFile[];
    return ok({
        body: body.body,
        links: JSON.parse(body.links),
        inline: JSON.parse(body.inline_links),
        revision: row.revision,
        assets,
    });
}
/** @param id 笔记标识。@returns 按时间倒排的历史列表，不加载正文。 */
export function versions(id: number): ApiResult<BookVersion[]> {
    const row = getNode(id);
    if (!row || row.trash_id !== null || row.kind === "folder") return missing;
    return ok(
        db
            .prepare("SELECT id,stamp AS time FROM notebook_content WHERE node_id=? AND archived=1 ORDER BY id DESC")
            .all(id) as BookVersion[],
    );
}
/** @param contentId 快照。@param files 该快照使用的附件。 */
function referenceFiles(contentId: number, files: string[]) {
    db.prepare("DELETE FROM notebook_asset_refs WHERE content_id=?").run(contentId);
    const add = db.prepare("INSERT INTO notebook_asset_refs(content_id,file_id) VALUES (?,?)");
    for (const f of files) add.run(contentId, f);
}
/** @param source 来源快照。@param dest 目标快照。 */
function copyFiles(source: number, dest: number) {
    db.prepare(
        "INSERT INTO notebook_asset_refs(content_id,file_id) SELECT ?,file_id FROM notebook_asset_refs WHERE content_id=?",
    ).run(dest, source);
}
/** @param id 笔记。@param time 版本时间。@param archived 是否为历史。@param source 来源快照。 */
function cloneContent(id: number, time: number, archived: boolean, source: Content) {
    const insert = db
        .prepare(
            "INSERT INTO notebook_content(node_id,archived,stamp,body,plain,links,inline_links) VALUES(?,?,?,?,?,?,?)",
        )
        .run(id, Number(archived), time, source.body, source.plain, source.links, source.inline_links);
    copyFiles(source.id, Number(insert.lastInsertRowid));
}
/** @param row 笔记。@param time 当前时间。@returns 是否生成了新版本。 */
function archive(row: NodeRow, time: number) {
    if (row.revision === row.archived_revision) return false;
    const draft = content(row.id);
    if (!draft) return false;
    cloneContent(row.id, time, true, draft);
    db.prepare("UPDATE notebook_nodes SET archived_revision=revision, archived_at=? WHERE id=?").run(time, row.id);
    return true;
}
/** @param id 笔记。恢复完成后再淘汰，允许用户选中最早的一版。 */
function trim(id: number) {
    db.prepare(
        `DELETE FROM notebook_content WHERE id IN (
 SELECT id FROM notebook_content WHERE node_id=? AND archived=1 ORDER BY id DESC LIMIT -1 OFFSET ?)`,
    ).run(id, KEEP);
}
/** @param input 编辑器当前快照。@returns 写入后的修订号，迟到的旧稿不能覆盖新稿。 */
export function saveEntry(input: BookWrite): ApiResult<BookSaved> {
    const { id, body, text } = input;
    const row = getNode(id);
    if (!row || row.trash_id !== null || row.kind === "folder") return missing;
    if (row.revision !== input.revision) return conflict;
    const files = bookAttachments(row.kind, body);
    if (!files) return invalid;
    const assets: BookFile[] = [];
    for (const fileId of files) {
        const file = findFile(fileId);
        if (!file) return { ok: false, error: { kind: "notebook", reason: "attachment" } };
        assets.push(file);
    }
    // 保留回收站内可还原的引用，忽略已永久删除的节点。
    const valid = new Set<number>();
    const targets = new Set([...input.links, ...input.inline]);
    targets.delete(id);
    if (targets.size) {
        const lookup = db.prepare("SELECT kind FROM notebook_nodes WHERE id=?");
        for (const target of targets) {
            const link = lookup.get(target) as Pick<NodeRow, "kind"> | undefined;
            if (!link) continue;
            if (link.kind !== "folder") valid.add(target);
        }
    }
    const related = [...new Set(input.links)].filter((target) => valid.has(target));
    const inline = [...new Set(input.inline)].filter((target) => valid.has(target));
    const links = JSON.stringify(related),
        inlineLinks = JSON.stringify(inline);
    const draft = content(id);
    if (!draft) return missing;
    const changed = draft.body !== body || draft.links !== links || draft.inline_links !== inlineLinks;
    const now = Date.now();
    return db.transaction(() => {
        if (changed) {
            db.prepare("UPDATE notebook_content SET body=?,plain=?,links=?,inline_links=?,stamp=? WHERE id=?").run(
                body,
                text,
                links,
                inlineLinks,
                now,
                draft.id,
            );
            referenceFiles(draft.id, files);
            db.prepare("UPDATE notebook_nodes SET revision=revision+1,modified=? WHERE id=?").run(now, id);
            row.revision++;
            row.modified = now;
        }
        if ((input.manual || now - row.archived_at >= INTERVAL) && archive(row, now)) trim(id);
        return ok({ revision: row.revision, modified: row.modified, assets, links: related, inline });
    })();
}

/** @param parent 父目录。@param value 候选标题。@param except 可忽略的自身标识。@returns 是否已占用。 */
function hasTitle(parent: number | null, value: string, except = 0) {
    return !!db
        .prepare(
            `SELECT 1 FROM notebook_nodes WHERE parent_id IS ? AND title=? COLLATE NOCASE
 AND trash_id IS NULL AND id<>?`,
        )
        .get(parent, value, except);
}
/** @param parent 父目录。@param name 首选名称。@returns 同级可用的名称。 */
function freeTitle(parent: number | null, name: string) {
    let result = name;
    for (let i = 2; hasTitle(parent, result); i++) result = name + " " + i;
    return result;
}
/** @param parent 目标目录。@param id 被移动的节点。@returns 目标必须是可用目录，且不在本节点之下。 */
function isParent(parent: number | null, id?: number) {
    while (parent !== null) {
        if (parent === id) return false;
        const row = getNode(parent);
        if (!row || row.kind !== "folder" || row.trash_id !== null) return false;
        parent = row.parent_id;
    }
    return true;
}
/** @param parent 目标目录。@param kind 类型。@param name 名称。@param time 创建时间。@returns 节点标识。 */
function insert(parent: number | null, kind: BookEntry["kind"], name: string, time: number) {
    return Number(
        db
            .prepare(
                `INSERT INTO notebook_nodes(parent_id,kind,title,position,modified,archived_at)
 VALUES(?,?,?,(SELECT coalesce(max(position),-1)+1 FROM notebook_nodes WHERE parent_id IS ?),?,?)`,
            )
            .run(parent, kind, freeTitle(parent, name), parent, time, time).lastInsertRowid,
    );
}
/** @param action 已校验的目录操作。@returns 新建或受影响的节点标识。 */
export function changeEntry(action: BookAction): ApiResult<number> {
    const time = Date.now();
    return db.transaction((): ApiResult<number> => {
        if (action.action === "create") {
            if (!isParent(action.parentId)) return invalid;
            const id = insert(action.parentId, action.kind, action.title, time);
            if (action.kind !== "folder")
                db.prepare("INSERT INTO notebook_content(node_id,stamp) VALUES (?,?)").run(id, time);
            return ok(id);
        }
        const { id } = action;
        const row = getNode(id);
        if (!row) return missing;
        if (action.action === "restore") {
            if (row.trash_id !== id) return missing;
            const parent = isParent(row.parent_id) ? row.parent_id : null;
            const title = freeTitle(parent, row.title);
            db.prepare("UPDATE notebook_nodes SET title=?,parent_id=? WHERE id=?").run(title, parent, id);
            db.prepare("UPDATE notebook_nodes SET trash_id=NULL,deleted_at=NULL WHERE trash_id=?").run(id);
            return ok(id);
        }
        if (row.trash_id !== null) return missing;
        if (action.action === "rename") {
            if (hasTitle(row.parent_id, action.title, id)) return taken;
            db.prepare("UPDATE notebook_nodes SET title=? WHERE id=?").run(action.title, id);
        } else if (action.action === "move") {
            const { parentId, beforeId } = action;
            if (!isParent(parentId, id)) return invalid;
            if (hasTitle(parentId, row.title, id)) return taken;
            const siblings = db
                .prepare(
                    `SELECT id FROM notebook_nodes WHERE parent_id IS ? AND trash_id IS NULL AND id<>? ORDER BY position,id`,
                )
                .all(parentId, id) as { id: number }[];
            const at = beforeId === null ? siblings.length : siblings.findIndex((s) => s.id === beforeId);
            if (at < 0) return invalid;
            siblings.splice(at, 0, { id });
            const move = db.prepare("UPDATE notebook_nodes SET parent_id=?,position=? WHERE id=?");
            siblings.forEach((s, index) => move.run(parentId, index, s.id));
        } else if (action.action === "trash") {
            // 已经单独删除的子项保留自己的时钟和恢复入口。
            db.prepare(
                `WITH RECURSIVE selected(id) AS (
   SELECT ? UNION ALL SELECT n.id FROM notebook_nodes n JOIN selected s ON n.parent_id=s.id
   WHERE n.trash_id IS NULL)
   UPDATE notebook_nodes SET trash_id=?,deleted_at=? WHERE id IN (SELECT id FROM selected)`,
            ).run(id, id, time);
            db.prepare(
                "DELETE FROM notebook_pins WHERE node_id IN (SELECT id FROM notebook_nodes WHERE trash_id=?)",
            ).run(id);
        } else if (row.kind === "folder") return invalid;
        else if (action.action === "copy") {
            const source = content(id);
            if (!source) return missing;
            const copy = insert(row.parent_id, row.kind, action.title, time);
            cloneContent(copy, time, false, source);
            return ok(copy);
        } else if (action.action === "pin") {
            const target = action.workspaceId;
            if (target !== null && !db.prepare("SELECT 1 FROM workspaces WHERE id=? AND builtin=0").get(target))
                return invalid;
            if (action.value) {
                db.prepare("INSERT OR IGNORE INTO notebook_pins(node_id,workspace_id) VALUES (?,?)").run(id, target);
            } else {
                db.prepare("DELETE FROM notebook_pins WHERE node_id=? AND workspace_id IS ?").run(id, target);
            }
        } else if (action.action === "favorite") {
            db.prepare("UPDATE notebook_nodes SET favorite=? WHERE id=?").run(Number(action.value), id);
        } else if (action.action === "archive") {
            if (action.revision !== row.revision) return conflict;
            if (archive(row, time)) trim(id);
        } else if (action.action === "recover") {
            if (action.revision !== row.revision) return conflict;
            const source = content(id, action.versionId);
            const draft = content(id);
            if (!source || !draft) return missing;
            // 先记录待替换的新内容，源版本即使正好是最早的一版也能安全读完。
            archive(row, time);
            db.prepare("DELETE FROM notebook_content WHERE id=?").run(draft.id);
            cloneContent(id, time, false, source);
            db.prepare("UPDATE notebook_nodes SET revision=revision+1,modified=? WHERE id=?").run(time, id);
            trim(id);
        }
        return ok(id);
    })();
}

/** 到点时即使用户已切走也留版。事务完成之后才清理失去全部引用的附件。
 * @param startup 开库时还需回收未提交的废弃附件。
 */
export function maintainNotebook(startup = false) {
    if (!db.open) return;
    const now = Date.now();
    try {
        db.transaction(() => {
            const rows = db
                .prepare(
                    `SELECT * FROM notebook_nodes WHERE trash_id IS NULL AND revision>archived_revision AND archived_at<=?`,
                )
                .all(now - INTERVAL) as NodeRow[];
            for (const row of rows) if (archive(row, now)) trim(row.id);
            db.prepare("DELETE FROM notebook_nodes WHERE deleted_at<=?").run(now - TRASH_AGE);
        })();
        if (startup) collectBookFiles();
    } catch (error) {
        console.error("[notebook] maintenance", error);
    }
}
