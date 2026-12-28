// pnpm exec electron tests/scripts/data-dir-window-check.mjs。仅在新建的隔离目录模拟选择文件夹和重启。
import { app, BrowserWindow, clipboard, dialog, globalShortcut } from "electron";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const parent = resolve(import.meta.dirname, "../../test-output");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(join(parent, "data-dir-"));
process.env.APPDATA = process.env.HOME = process.env.XDG_CONFIG_HOME = base;
const root =
    process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Knock") : join(base, "Knock");
assert.ok(root.startsWith(base));
mkdirSync(root, { recursive: true });
app.setPath("userData", root);
const pointer = join(root, "data-location.json");
const current = join(base, "首次打开");
const target = join(base, "KnockData");
const empty = join(base, "missing");
const blank = join(base, "blank");
const corrupt = join(base, "corrupt");
const foreign = join(base, "foreign");
for (const dir of [current, target, empty, blank, corrupt, foreign]) mkdirSync(dir);
writeFileSync(join(blank, "mypage.db"), "");
writeFileSync(join(corrupt, "mypage.db"), "invalid");
const other = new Database(join(foreign, "mypage.db"));
other.exec("CREATE TABLE unrelated(id INTEGER)");
other.close();
for (const dir of [current, target]) {
    const db = new Database(join(dir, "mypage.db"));
    db.exec(`
        CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO settings VALUES('hotkey','alt-space'),('pinned','1');
        CREATE TABLE items(id INTEGER PRIMARY KEY, kind TEXT, title TEXT, target TEXT, args TEXT, icon TEXT);
    `);
    db.prepare("INSERT INTO items(kind,title,target) VALUES('bookmark',?,'https://example.test')").run(dir);
    db.close();
    mkdirSync(join(dir, "notebook-assets"));
    writeFileSync(join(dir, "notebook-assets", "marker"), dir);
}
const original = readFileSync(join(target, "mypage.db"));
const choices = [null, empty, corrupt, foreign, current];
let warnings = 0;
dialog.showMessageBox = async (options) => {
    assert.ok(!existsSync(pointer));
    if (options.type === "warning") {
        warnings++;
        return { response: 0 };
    }
    assert.match(options.buttons[2], /使用已有数据目录|Use existing data directory/);
    return { response: 2 };
};
dialog.showOpenDialog = async () => {
    assert.ok(choices.length);
    const dir = choices.shift();
    return { canceled: !dir, filePaths: dir ? [dir] : [] };
};
globalShortcut.register = () => true;
globalShortcut.unregister = () => {};
clipboard.readText = () => "";
const exit = app.exit.bind(app);
dialog.showErrorBox = (title, message) => {
    console.error(title, message);
    exit(1);
};
let restarted = false;
app.relaunch = () => {
    restarted = true;
};
app.exit = (code) => assert.ok(restarted && code === 0);

/** @param read 窗口就绪条件。 @returns 首个有效结果。 */
async function until(read) {
    for (let i = 0; i < 200; i++) {
        const result = await read();
        if (result) return result;
        await delay(50);
    }
    throw new Error("等待超时 " + read);
}

/** @returns 检查首次选择、失败保护和设置页直接切换。 */
async function check() {
    await import("../../out/main/index.js");
    const main = await until(() =>
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() && !w.webContents.isLoading()),
    );
    const run = (code) => main.webContents.executeJavaScript(code, true);
    const invoke = (...args) => run(`window.knock.invoke(...${JSON.stringify(args)})`);
    await until(() => run("!!window.knock && !!document.getElementById('search')"));
    assert.equal(warnings, 3);
    assert.equal((await invoke("getData")).data.items[0].title, current);
    assert.ok(!existsSync(join(root, "mypage.db")) && !existsSync(join(empty, "mypage.db")));
    console.log("通过 首次启动取消重选、拒绝缺失和无效数据库、直接读取已有数据");

    for (const [dir, reason] of [
        [current, "same"],
        [empty, "missing"],
        [blank, "invalid"],
        [corrupt, "invalid"],
        [foreign, "invalid"],
    ]) {
        assert.equal((await invoke("changeDataDir", dir, "existing")).error.reason, reason);
    }
    assert.equal((await invoke("changeDataDir", null, "existing")).error.kind, "bad-request");
    assert.equal((await invoke("changeDataDir", target)).error.reason, "occupied");
    await run("window.stopFlush = window.knock.onBookFlush(async () => false); true");
    assert.equal((await invoke("changeDataDir", target, "existing")).error.reason, "failed");
    await run("window.stopFlush()");
    let asked = false;
    dialog.showMessageBoxSync = () => {
        asked = true;
        return 0;
    };
    await run("window.knock.setApiPrompt({title:'API', message:'保留草稿', cancel:'返回', discard:'放弃'})");
    assert.ok((await invoke("changeDataDir", target, "existing")).ok && asked);
    await run("window.knock.setApiPrompt(null)");
    assert.deepEqual(JSON.parse(readFileSync(pointer, "utf8")), { dir: current });
    assert.equal(readFileSync(join(blank, "mypage.db")).length, 0);
    assert.equal(readFileSync(join(corrupt, "mypage.db"), "utf8"), "invalid");
    assert.ok(!restarted);
    console.log("通过 同目录、错误目录、笔记保存失败与接口草稿保护，迁移仍拒绝非空目录");

    main.webContents.send("mp:open-settings");
    const button = `Array.from(document.querySelectorAll('[role=dialog] button')).find(b => /使用已有数据目录|Use existing data directory/.test(b.textContent))`;
    await until(() => run(`!!${button}`));
    await run(`${button}.scrollIntoView({block:'center'})`);
    assert.ok(await run(`${button}.getBoundingClientRect().width > 0`));
    choices.push(null, target);
    await run(`${button}.click()`);
    await until(() => choices.length === 1);
    assert.ok(!restarted);
    await run(`${button}.click()`);
    await until(() => restarted);
    assert.deepEqual(JSON.parse(readFileSync(pointer, "utf8")), { dir: target });
    assert.deepEqual(readFileSync(join(target, "mypage.db")), original);
    for (const dir of [current, target]) {
        assert.equal(readFileSync(join(dir, "notebook-assets", "marker"), "utf8"), dir);
        const db = new Database(join(dir, "mypage.db"), { readonly: true });
        assert.equal(db.prepare("SELECT title FROM items").get().title, dir);
        db.close();
    }
    console.log("通过 设置页直接使用已有目录，保留两边数据库和附件", base);
}
check()
    .then(() => exit(0))
    .catch((error) => {
        console.error(error);
        exit(1);
    });
