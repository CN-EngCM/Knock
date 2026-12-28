import db from "./db";
import type { ApiResult } from "./api";
import { collectBookFiles, findFile } from "./notebookFiles";
import { bookAttachments } from "./notebookSchemas";
import type {
    BookAction,
    BookEntry,
    BookKind,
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
    /** 工作区。 */
    workspace_id: number;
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
/** @param ws 工作区。@param id 节点。@returns 包括已删除项的本区记录。 */
function getNode(ws: number, id: number) {
    return db.prepare("SELECT * FROM notebook_nodes WHERE workspace_id=? AND id=?").get(ws, id) as NodeRow | undefined;
}
/** @param ws 工作区。@returns 临时工作区标识，工作区不存在时返回 undefined。 */
function workspace(ws: number) {
    return db.prepare("SELECT builtin FROM workspaces WHERE id=?").get(ws) as { builtin: number } | undefined;
}
/** @param ws 工作区。@returns 目录、收藏、固定项和链接，包含回收站的根和子项。 */
export function listEntries(ws: number): ApiResult<BookEntry[]> {
    if (!workspace(ws)) return missing;
    const rows = db
        .prepare(
            `SELECT n.id, n.parent_id AS parentId, n.kind,n.title,n.position,n.favorite,n.pinned,n.modified,
 n.trash_id AS trashId,n.deleted_at AS deletedAt,c.links,c.inline_links AS inlineLinks
 FROM notebook_nodes n LEFT JOIN notebook_content c ON c.node_id=n.id AND c.archived=0
 WHERE n.workspace_id=? ORDER BY n.position,n.id`,
        )
        .all(ws) as (Omit<BookEntry, "links" | "favorite" | "pinned"> & {
        links: string | null;
        inlineLinks: string | null;
        favorite: number;
        pinned: number;
    })[];
    return ok(
        rows.map(({ links, inlineLinks, favorite, pinned, ...row }) => ({
            ...row,
            favorite: !!favorite,
            pinned: !!pinned,
            links: [...new Set<number>([...JSON.parse(links ?? "[]"), ...JSON.parse(inlineLinks ?? "[]")])],
        })),
    );
}
/** @param ws 工作区。@returns 删除整个工作区时包括回收站在内的笔记数量。 */
export function countEntries(ws: number): ApiResult<number> {
    if (!workspace(ws)) return missing;
    const row = db
        .prepare("SELECT count(*) AS count FROM notebook_nodes WHERE workspace_id=? AND kind!='folder'")
        .get(ws) as { count: number };
    return ok(row.count);
}
/** @param ws 工作区。@param query 字面查询，支持单字、双字和含标点的代码。@returns 匹配的笔记标识。 */
export function searchEntries(ws: number, query: string): ApiResult<number[]> {
    const rows = db
        .prepare(
            `SELECT n.id FROM notebook_nodes n JOIN notebook_content c ON c.node_id=n.id AND c.archived=0
 WHERE n.workspace_id=? AND n.trash_id IS NULL AND (instr(lower(n.title),lower(?)) OR instr(lower(c.plain),lower(?)))
 ORDER BY n.modified DESC,n.id DESC`,
        )
        .all(ws, query, query) as { id: number }[];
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
/** @param id 已校验归属的笔记。@param versionId 历史稿标识，省略时返回当前稿。@returns 快照。 */
function content(id: number, versionId?: number) {
    return versionId === undefined
        ? (db.prepare("SELECT * FROM notebook_content WHERE node_id=? AND archived=0").get(id) as Content | undefined)
        : (db.prepare("SELECT * FROM notebook_content WHERE node_id=? AND id=? AND archived=1").get(id, versionId) as
              Content | undefined);
}
/** @param ws 工作区。@param id 笔记标识。@param versionId 历史稿标识。@returns 单篇快照和它实际使用的文件信息。 */
export function readEntry(ws: number, id: number, versionId?: number): ApiResult<BookDraft> {
    const row = getNode(ws, id);
    if (!row || row.trash_id !== null) return missing;
    const body = content(id, versionId);
    if (!body) return missing;
    const assets = db
        .prepare(
            `SELECT a.id,a.name,a.mime FROM notebook_asset_refs r JOIN notebook_assets a ON a.id=r.file_id
 WHERE r.content_id=? AND a.workspace_id=?`,
        )
        .all(body.id, ws) as BookFile[];
    return ok({
        body: body.body,
        links: JSON.parse(body.links),
        inline: JSON.parse(body.inline_links),
        revision: row.revision,
        assets,
    });
}
/** @param ws 工作区。@param id 笔记标识。@returns 按时间倒排的历史列表，不加载正文。 */
export function versions(ws: number, id: number): ApiResult<BookVersion[]> {
    const row = getNode(ws, id);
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
    const { id, workspaceId: ws, body, text } = input;
    const row = getNode(ws, id);
    if (!row || row.trash_id !== null || row.kind === "folder") return missing;
    if (row.revision !== input.revision) return conflict;
    const files = bookAttachments(row.kind, body);
    if (!files) return invalid;
    const assets: BookFile[] = [];
    for (const fileId of files) {
        const file = findFile(ws, fileId);
        if (!file) return { ok: false, error: { kind: "notebook", reason: "attachment" } };
        assets.push(file);
    }
    // 已过期的目标自然消失，仍然存在的其他区目标不能建立关联。
    const valid = new Set<number>();
    const targets = new Set([...input.links, ...input.inline]);
    targets.delete(id);
    if (targets.size) {
        const lookup = db.prepare("SELECT workspace_id,kind FROM notebook_nodes WHERE id=?");
        for (const target of targets) {
            const link = lookup.get(target) as Pick<NodeRow, "workspace_id" | "kind"> | undefined;
            if (!link) continue;
            if (link.workspace_id !== ws) return invalid;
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

/** @param ws 工作区。@param parent 父目录。@param value 候选标题。@param except 可忽略的自身标识。@returns 是否已占用。 */
function hasTitle(ws: number, parent: number | null, value: string, except = 0) {
    return !!db
        .prepare(
            `SELECT 1 FROM notebook_nodes WHERE workspace_id=? AND parent_id IS ? AND title=? COLLATE NOCASE
 AND trash_id IS NULL AND id<>?`,
        )
        .get(ws, parent, value, except);
}
/** @param ws 工作区。@param parent 父目录。@param name 首选名称。@returns 同级可用的名称。 */
function freeTitle(ws: number, parent: number | null, name: string) {
    let result = name;
    for (let i = 2; hasTitle(ws, parent, result); i++) result = name + " " + i;
    return result;
}
/** @param ws 工作区。@param parent 目标目录。@param id 被移动的节点。@returns 目标必须是同区在线目录，且不在本节点之下。 */
function isParent(ws: number, parent: number | null, id?: number) {
    while (parent !== null) {
        if (parent === id) return false;
        const row = getNode(ws, parent);
        if (!row || row.kind !== "folder" || row.trash_id !== null) return false;
        parent = row.parent_id;
    }
    return true;
}
/** @param ws 工作区。@param parent 目标目录。@param kind 类型。@param name 名称。@param time 创建时间。@returns 节点标识。 */
function insert(ws: number, parent: number | null, kind: BookEntry["kind"], name: string, time: number) {
    return Number(
        db
            .prepare(
                `INSERT INTO notebook_nodes(workspace_id,parent_id,kind,title,position,modified,archived_at)
 VALUES(?,?,?,?,(SELECT coalesce(max(position),-1)+1 FROM notebook_nodes WHERE workspace_id=? AND parent_id IS ?),?,?)`,
            )
            .run(ws, parent, kind, freeTitle(ws, parent, name), ws, parent, time, time).lastInsertRowid,
    );
}
/** @param action 已校验的本区目录操作。@returns 新建或受影响的节点标识。 */
export function changeEntry(action: BookAction): ApiResult<number> {
    const ws = action.workspaceId;
    const target = workspace(ws);
    if (!target) return missing;
    const time = Date.now();
    return db.transaction((): ApiResult<number> => {
        if (action.action === "create") {
            if (!isParent(ws, action.parentId)) return invalid;
            const id = insert(ws, action.parentId, action.kind, action.title, time);
            if (action.kind !== "folder")
                db.prepare("INSERT INTO notebook_content(node_id,stamp) VALUES (?,?)").run(id, time);
            return ok(id);
        }
        const { id } = action;
        const row = getNode(ws, id);
        if (!row) return missing;
        if (action.action === "restore") {
            if (row.trash_id !== id) return missing;
            const parent = isParent(ws, row.parent_id) ? row.parent_id : null;
            const title = freeTitle(ws, parent, row.title);
            db.prepare("UPDATE notebook_nodes SET title=?,parent_id=? WHERE id=?").run(title, parent, id);
            db.prepare(
                "UPDATE notebook_nodes SET trash_id=NULL,deleted_at=NULL WHERE workspace_id=? AND trash_id=?",
            ).run(ws, id);
            return ok(id);
        }
        if (row.trash_id !== null) return missing;
        if (action.action === "rename") {
            if (hasTitle(ws, row.parent_id, action.title, id)) return taken;
            db.prepare("UPDATE notebook_nodes SET title=? WHERE id=?").run(action.title, id);
        } else if (action.action === "move") {
            const { parentId, beforeId } = action;
            if (!isParent(ws, parentId, id)) return invalid;
            if (hasTitle(ws, parentId, row.title, id)) return taken;
            const siblings = db
                .prepare(
                    `SELECT id FROM notebook_nodes WHERE workspace_id=? AND parent_id IS ? AND trash_id IS NULL AND id<>? ORDER BY position,id`,
                )
                .all(ws, parentId, id) as { id: number }[];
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
   WHERE n.workspace_id=? AND n.trash_id IS NULL)
   UPDATE notebook_nodes SET trash_id=?,deleted_at=?,pinned=0 WHERE id IN (SELECT id FROM selected)`,
            ).run(id, ws, id, time);
        } else if (row.kind === "folder") return invalid;
        else if (action.action === "copy") {
            const source = content(id);
            if (!source) return missing;
            const copy = insert(ws, row.parent_id, row.kind, action.title, time);
            cloneContent(copy, time, false, source);
            return ok(copy);
        } else if (action.action === "pin") {
            if (target.builtin) return invalid;
            db.prepare("UPDATE notebook_nodes SET pinned=? WHERE id=?").run(Number(action.value), id);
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

/** 带 claimed 标记的库可能有跨笔记粘贴的附件未登记。回收前按工作区补齐当前稿和历史引用。 */
function repairAttachmentRefs() {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('notebook_assets') WHERE name='claimed'").get()) return;
    const snapshots = db
        .prepare(
            `SELECT c.id, n.kind, n.workspace_id FROM notebook_content c
        JOIN notebook_nodes n ON n.id=c.node_id WHERE instr(c.body,'mpimg://notebook/')>0`,
        )
        .all() as (Pick<NodeRow, "id" | "workspace_id"> & { /** 快照对应的编辑器。 */ kind: BookKind })[];
    const read = db.prepare("SELECT body FROM notebook_content WHERE id=?");
    const add = db.prepare(`INSERT OR IGNORE INTO notebook_asset_refs(content_id,file_id)
        SELECT ?, id FROM notebook_assets WHERE id=? AND workspace_id=?`);
    for (const row of snapshots) {
        const { body } = read.get(row.id) as Pick<Content, "body">;
        for (const file of bookAttachments(row.kind, body) ?? []) add.run(row.id, file, row.workspace_id);
    }
    db.exec("ALTER TABLE notebook_assets DROP COLUMN claimed");
}

/** 到点时即使用户已切走也留版。事务完成之后才清理失去全部引用的附件。
 * @param startup 开库时还需回收未提交的废弃附件。
 */
export function maintainNotebook(startup = false) {
    if (!db.open) return;
    const now = Date.now();
    try {
        db.transaction(() => {
            if (startup) repairAttachmentRefs();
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
