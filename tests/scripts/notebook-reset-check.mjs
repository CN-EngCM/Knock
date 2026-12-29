// node tests/scripts/notebook-reset-check.mjs。脚本及其备份都只使用本次新建的隔离目录。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const project = resolve(import.meta.dirname, "../..");
const parent = join(project, "test-output");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(join(parent, "notebook-reset-"));
const root =
    process.platform === "darwin" ? join(base, "Library", "Application Support", "Knock") : join(base, "Knock");
const dir = join(base, "测试数据");
const assets = join(dir, "notebook-assets");
mkdirSync(root, { recursive: true });
mkdirSync(assets, { recursive: true });
writeFileSync(join(root, "data-location.json"), JSON.stringify({ dir }));
const file = join(dir, "mypage.db");
const first = randomUUID(),
    second = randomUUID(),
    other = randomUUID();
for (const id of [first, second, other]) writeFileSync(join(assets, id), id);
const db = new DatabaseSync(file);
db.exec(`CREATE TABLE items(id INTEGER); INSERT INTO items VALUES(12);
    CREATE TABLE notebook_nodes(id INTEGER, workspace_id INTEGER, kind TEXT);
    INSERT INTO notebook_nodes VALUES(1, 2, 'document');
    CREATE TABLE notebook_content(body TEXT); INSERT INTO notebook_content VALUES('草稿');
    CREATE TABLE notebook_assets(id TEXT, workspace_id INTEGER);`);
for (const id of [first, second]) db.prepare("INSERT INTO notebook_assets VALUES(?, 2)").run(id);
db.close();

// 模拟复制允许、删除被占用的文件，在各平台稳定触发同一失败点。
const blocked = join(base, "blocked.mjs");
writeFileSync(
    blocked,
    `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const unlink = fs.unlinkSync;
fs.unlinkSync = path => {
    if(path === ${JSON.stringify(join(assets, first))}) throw Error("EBUSY");
    unlink(path);
};
syncBuiltinESMExports();`,
);

/** @param args 被测脚本的命令行参数。@param lock 是否模拟占用。@returns 子进程结果。 */
function run(args, lock = false) {
    return spawnSync(
        process.execPath,
        [...(lock ? ["--import", "./blocked.mjs"] : []), join(project, "scripts/reset-notebook.mjs"), ...args],
        {
            cwd: base,
            windowsHide: true,
            encoding: "utf8",
            env: { ...process.env, APPDATA: base, LOCALAPPDATA: base, HOME: base, XDG_CONFIG_HOME: base },
        },
    );
}

const apply = ["--apply", dir];
const original = readFileSync(file);
assert.equal(run([]).status, 0);
assert.equal(run(["--apply", root]).status, 1);
assert.deepEqual(readFileSync(file), original);
const held = run(apply, true);
assert.equal(held.status, 1, held.stderr);
assert.match(held.stderr, /EBUSY/);
assert.ok(existsSync(join(assets, first)));
assert.ok(!existsSync(join(assets, second)));
const pending = new DatabaseSync(file);
const rows = pending.prepare("SELECT * FROM notebook_reset_pending").all();
assert.equal(rows.length, 1);
assert.equal(rows[0].id, first);
assert.equal(pending.prepare("SELECT id FROM items").get().id, 12);
pending.close();
const backup = rows[0].backup;
const copy = new DatabaseSync(join(backup, "mypage.db"), { readOnly: true });
assert.equal(copy.prepare("SELECT body FROM notebook_content").get().body, "草稿");
copy.close();
for (const id of [first, second]) assert.equal(readFileSync(join(backup, "notebook-assets", id), "utf8"), id);
writeFileSync(join(assets, first), "不同文件");
assert.equal(run(apply).status, 1);
assert.equal(readFileSync(join(assets, first), "utf8"), "不同文件");
writeFileSync(join(assets, first), first);
const retry = run(apply);
assert.equal(retry.status, 0, retry.stderr);
assert.ok(!existsSync(join(assets, first)));
assert.equal(readFileSync(join(assets, other), "utf8"), other);
assert.match(run(apply).stdout, /没有需要清理/);
console.log("通过 清理范围、完整备份、占用后续清、保留替换文件和无关附件", base);
