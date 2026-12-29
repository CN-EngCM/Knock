// 退出敲敲后运行 node scripts/reset-notebook.mjs，核对预览后附加 --apply 和当前数据目录的绝对路径。
// 只处理指针指定且仍按工作区存储的笔记。应用启动、构建和安装都不调用这个脚本。
import { DatabaseSync } from "node:sqlite";
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { BOOK_ASSETS_NAME, DB_NAME, readPointer, samePath } from "../src/main/server/util/dataLocation.ts";

const dir = readPointer();
if (!dir || !isAbsolute(dir)) throw Error("数据目录指针无效。");
const root = realpathSync(dir);
const file = join(root, DB_NAME);
const assets = join(root, BOOK_ASSETS_NAME);
const backups = join(process.env.LOCALAPPDATA || homedir(), "Knock", "backups");
const [mode, target] = process.argv.slice(2);
const apply = mode === "--apply";
if (mode && (!apply || !target || !isAbsolute(target) || !samePath(realpathSync(target), root)))
    throw Error("只允许处理敲敲当前使用的数据目录。");
if (!lstatSync(file).isFile()) throw Error("数据库必须是普通文件。");

const db = new DatabaseSync(file, { readOnly: !apply });
try {
    if (apply) {
        // 持有独占访问再做备份，确保备份和清理针对同一份数据。
        db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notebook_reset_pending'").get()) {
        const count = db.prepare("SELECT count(*) AS n FROM notebook_reset_pending").get().n;
        console.log(root, "待清理的已备份附件", count);
        if (apply) cleanPending();
    } else if (!db.prepare("SELECT 1 FROM pragma_table_info('notebook_nodes') WHERE name='workspace_id'").get()) {
        console.log("没有需要清理的工作区笔记，未修改数据。");
    } else {
        const counts = db
            .prepare(
                `SELECT count(*) AS nodes, count(*) FILTER(WHERE kind<>'folder') AS notes,
            (SELECT count(*) FROM notebook_content) AS drafts FROM notebook_nodes`,
            )
            .get();
        const ids = db
            .prepare("SELECT id FROM notebook_assets")
            .all()
            .map((row) => row.id);
        console.log(root, { ...counts, assets: ids.length });
        if (apply) reset(ids);
        else console.log("仅预览，未修改数据。");
    }
} finally {
    db.close();
}

/** @param ids 指针所选数据库登记的附件 UUID，其他文件原样保留。 */
function reset(ids) {
    if (
        db.prepare("SELECT 1 FROM sqlite_master WHERE name='notebook_pins'").get() ||
        !db.prepare("SELECT 1 FROM pragma_table_info('notebook_assets') WHERE name='workspace_id'").get()
    )
        throw Error("笔记库结构不符，停止处理。");
    if (existsSync(assets) && !lstatSync(assets).isDirectory()) throw Error("附件目录无效。");
    const files = ids.filter(hasAsset);
    mkdirSync(backups, { recursive: true, mode: 0o700 });
    const backup = mkdtempSync(join(backups, "notebook-"));
    const copy = join(backup, DB_NAME);
    db.prepare("VACUUM INTO ?").run(copy);
    const saved = new DatabaseSync(copy, { readOnly: true });
    try {
        if (saved.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw Error("备份校验失败。");
    } finally {
        saved.close();
    }
    if (files.length) mkdirSync(join(backup, BOOK_ASSETS_NAME));
    for (const id of files) copyFileSync(join(assets, id), join(backup, BOOK_ASSETS_NAME, id));
    console.log("数据库和笔记附件备份", backup);

    // 清单和删表一起提交。即使进程在删除文件时中断，重试也只会碰这批已备份的附件。
    db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE notebook_reset_pending (id TEXT PRIMARY KEY, directory TEXT NOT NULL, backup TEXT NOT NULL);
        DROP TABLE IF EXISTS notebook_asset_refs;
        DROP TABLE notebook_content;
        DROP TABLE notebook_assets;
        DROP TABLE notebook_nodes;`);
    const add = db.prepare("INSERT INTO notebook_reset_pending VALUES(?, ?, ?)");
    for (const id of files) add.run(id, root, backup);
    db.exec("COMMIT");
    cleanPending();
}

/** @param id 原库登记的附件标识。@returns 对应文件是否还在当前附件目录。 */
function hasAsset(id) {
    if (typeof id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))
        throw Error("附件标识无效。");
    const stat = lstatSync(join(assets, id), { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw Error("附件必须是普通文件。");
    return !!stat;
}

/** 只清理同一数据目录中与备份逐字节相符、且未被笔记库重新使用的文件。 */
function cleanPending() {
    if (existsSync(assets) && !lstatSync(assets).isDirectory()) throw Error("附件目录无效。");
    const pending = db.prepare("SELECT * FROM notebook_reset_pending").all();
    const done = db.prepare("DELETE FROM notebook_reset_pending WHERE id=?");
    const live = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notebook_assets'").get()
        ? db.prepare("SELECT 1 FROM notebook_assets WHERE id=?")
        : null;
    let failed = 0;
    for (const { id, directory, backup } of pending) {
        try {
            if (!samePath(root, directory) || !samePath(dirname(realpathSync(backup)), realpathSync(backups)))
                throw Error("清单与当前数据目录或备份目录不符。");
            if (hasAsset(id) && !live?.get(id)) {
                const path = join(assets, id);
                const copy = join(backup, BOOK_ASSETS_NAME, id);
                if (!lstatSync(copy).isFile() || !readFileSync(copy).equals(readFileSync(path)))
                    throw Error("附件内容与备份不符，已保留。");
                unlinkSync(path);
            }
            done.run(id);
        } catch (error) {
            failed++;
            console.error("附件未清理", id, error.message);
        }
    }
    if (failed) {
        process.exitCode = 1;
        console.error("请关闭占用文件的程序并核对备份后，使用相同的 --apply 命令重试。");
        return;
    }
    db.exec("DROP TABLE notebook_reset_pending");
    console.log("工作区笔记清理完成。");
}
