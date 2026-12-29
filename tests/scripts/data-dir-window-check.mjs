// pnpm exec electron tests/scripts/data-dir-window-check.mjs。仅在新建的隔离目录模拟选择文件夹和重启。
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain } from "electron";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
const legacy = join(base, "旧工作区笔记");
for (const dir of [current, target, empty, blank, corrupt, foreign, legacy]) mkdirSync(dir);
writeFileSync(join(blank, "mypage.db"), "");
writeFileSync(join(corrupt, "mypage.db"), "invalid");
const other = new Database(join(foreign, "mypage.db"));
other.exec("CREATE TABLE unrelated(id INTEGER)");
other.close();
for (const dir of [current, target, legacy]) {
    const db = new Database(join(dir, "mypage.db"));
    db.exec(`
        CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO settings VALUES('hotkey','alt-space'),('pinned','1');
        CREATE TABLE items(id INTEGER PRIMARY KEY, kind TEXT, title TEXT, target TEXT, args TEXT, icon TEXT);
    `);
    // 旧版即使从未使用笔记也会创建这四张表。选择目录时只读，启用后才初始化空表。
    db.exec(`CREATE TABLE notebook_nodes(id INTEGER PRIMARY KEY, workspace_id INTEGER);
        CREATE TABLE notebook_content(id INTEGER PRIMARY KEY);
        CREATE TABLE notebook_assets(id TEXT PRIMARY KEY, workspace_id INTEGER);
        CREATE TABLE notebook_asset_refs(content_id INTEGER, file_id TEXT);`);
    if (dir === legacy) db.exec("INSERT INTO notebook_nodes VALUES(1,1)");
    db.prepare("INSERT INTO items(kind,title,target) VALUES('bookmark',?,'https://example.test')").run(dir);
    db.close();
    mkdirSync(join(dir, "notebook-assets"));
    writeFileSync(join(dir, "notebook-assets", "marker"), dir);
}
const original = readFileSync(join(target, "mypage.db"));
const legacyFile = readFileSync(join(legacy, "mypage.db"));
const choices = [null, empty, corrupt, foreign, legacy, current];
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
    const register = ipcMain.handle.bind(ipcMain);
    let blockSave = true;
    ipcMain.handle = (channel, handler) =>
        register(channel, (event, ...args) => {
            if (channel === "notebookSave" && blockSave)
                return { ok: false, error: { kind: "notebook", reason: "storage" } };
            return handler(event, ...args);
        });
    await import("../../out/main/index.js");
    const main = await until(() =>
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() && !w.webContents.isLoading()),
    );
    const run = (code) => main.webContents.executeJavaScript(code, true);
    const invoke = (...args) => run(`window.knock.invoke(...${JSON.stringify(args)})`);
    await until(() => run("!!window.knock && !!document.getElementById('search')"));
    assert.equal(warnings, 4);
    assert.equal((await invoke("getData")).data.items[0].title, current);
    assert.ok(!existsSync(join(root, "mypage.db")) && !existsSync(join(empty, "mypage.db")));
    console.log("通过 首次启动取消重选、拒绝缺失和无效数据库、直接读取已有数据");

    for (const [dir, reason] of [
        [current, "same"],
        [empty, "missing"],
        [blank, "invalid"],
        [corrupt, "invalid"],
        [foreign, "invalid"],
        [legacy, "legacyNotebook"],
    ]) {
        assert.equal((await invoke("changeDataDir", dir, "existing")).error.reason, reason);
    }
    assert.equal((await invoke("changeDataDir", null, "existing")).error.kind, "bad-request");
    assert.equal((await invoke("changeDataDir", target)).error.reason, "occupied");
    assert.deepEqual(readFileSync(join(legacy, "mypage.db")), legacyFile);
    const protectedDb = new Database(join(legacy, "mypage.db"));
    protectedDb.exec("DELETE FROM notebook_nodes");
    for (const table of ["notebook_content", "notebook_assets", "notebook_asset_refs"]) {
        protectedDb.exec("INSERT INTO " + table + " DEFAULT VALUES");
        assert.equal((await invoke("changeDataDir", legacy, "existing")).error.reason, "legacyNotebook");
        assert.equal(protectedDb.prepare("SELECT count(*) AS n FROM " + table).get().n, 1);
        protectedDb.exec("DELETE FROM " + table);
    }
    protectedDb.close();
    console.log("通过 工作区笔记空表允许启用，孤立的正文、附件和引用均受保护");
    const note = (
        await invoke("notebookChange", { action: "create", title: "切换目录保护", kind: "document", parentId: null })
    ).data;
    await run("window.knock.openBook(" + note + ")");
    const notebook = await until(() =>
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("notebook.html") && w.isVisible()),
    );
    const edit = (code) => notebook.webContents.executeJavaScript(code, true);
    await until(() => edit('!!document.querySelector(".ProseMirror")'));
    await edit('document.querySelector(".ProseMirror").focus();document.execCommand("insertText",false,"保护草稿")');
    await until(() => edit('!!document.querySelector("[data-save=dirty],[data-save=error]")'));
    assert.equal((await invoke("changeDataDir", target, "existing")).error.reason, "failed");
    assert.ok(await edit('document.querySelector(".ProseMirror").innerText.includes("保护草稿")'));
    assert.ok(notebook.isVisible());
    blockSave = false;
    main.focus();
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

    const db = new Database(join(current, "mypage.db"));
    db.exec("CREATE TABLE notebook_reset_pending(id TEXT); INSERT INTO notebook_reset_pending VALUES('pending')");
    assert.equal(
        (await invoke("changeDataDir", join(base, "未清理"), "migrate")).error.reason,
        "pendingNotebookCleanup",
    );
    db.exec("DROP TABLE notebook_reset_pending");
    db.close();
    // 初检通过后拔出目标盘，保存成功也不能写入失效指针。
    const offline = join(base, "离线");
    await run("window.knock.setApiPrompt({title:'API', message:'保留草稿', cancel:'返回', discard:'放弃'})");
    dialog.showMessageBoxSync = () => {
        renameSync(target, offline);
        return 1;
    };
    try {
        assert.equal((await invoke("changeDataDir", target, "existing")).error.reason, "missing");
    } finally {
        if (existsSync(offline)) renameSync(offline, target);
    }
    await run("window.knock.setApiPrompt(null)");
    await until(() => edit("!document.body.inert"));
    assert.ok(!restarted);
    assert.deepEqual(JSON.parse(readFileSync(pointer, "utf8")), { dir: current });
    console.log("通过 目标盘离线、附件尚未清理时保留原目录");

    const backup = Database.prototype.backup;
    let paused = false;
    Database.prototype.backup = async () => {
        paused = !notebook.isEnabled() && (await edit("document.body.inert"));
        throw Error("模拟备份失败");
    };
    try {
        assert.equal((await invoke("changeDataDir", join(base, "复制失败"), "migrate")).error.reason, "failed");
    } finally {
        Database.prototype.backup = backup;
    }
    assert.ok(paused && notebook.isEnabled());
    await until(() => edit("!document.body.inert"));
    assert.ok(await edit('document.querySelector(".ProseMirror").innerText.includes("保护草稿")'));
    assert.deepEqual(JSON.parse(readFileSync(pointer, "utf8")), { dir: current });
    console.log("通过 迁移期间暂停输入，失败后继续使用原窗口和草稿");

    main.webContents.send("mp:open-settings");
    const button = `Array.from(document.querySelectorAll('[role=dialog] button')).find(b => /使用已有数据目录|Use existing data directory/.test(b.textContent))`;
    await until(() => run(`!!${button}`));
    await run(`${button}.scrollIntoView({block:'center'})`);
    assert.ok(await run(`${button}.getBoundingClientRect().width > 0`));
    choices.push(null, target);
    await run(`${button}.click()`);
    await until(() => choices.length === 1);
    assert.ok(!restarted);
    // 模拟耗时校验，确认独立渲染进程在此期间的最后输入包含在原库中。
    const pragma = Database.prototype.pragma;
    let checked = false;
    Database.prototype.pragma = function (command, ...args) {
        if (this.name === join(target, "mypage.db") && command.startsWith("quick_check")) {
            checked = true;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
        }
        return pragma.call(this, command, ...args);
    };
    await edit(`setTimeout(() => {
        document.querySelector(".ProseMirror").focus();
        document.execCommand("insertText",false,"目录检查期间输入");
    }, 150);true`);
    try {
        await run(`${button}.click()`);
        await until(() => restarted);
        assert.ok(checked);
    } finally {
        Database.prototype.pragma = pragma;
    }
    assert.deepEqual(JSON.parse(readFileSync(pointer, "utf8")), { dir: target });
    await until(() => notebook.isDestroyed());
    assert.deepEqual(readFileSync(join(target, "mypage.db")), original);
    for (const dir of [current, target]) {
        assert.equal(readFileSync(join(dir, "notebook-assets", "marker"), "utf8"), dir);
        const db = new Database(join(dir, "mypage.db"), { readonly: true });
        assert.equal(db.prepare("SELECT title FROM items").get().title, dir);
        if (dir === current) {
            const row = db.prepare("SELECT plain FROM notebook_content WHERE archived=0 AND node_id=?").get(note);
            assert.ok(row.plain.includes("保护草稿") && row.plain.includes("目录检查期间输入"));
            assert.ok(!db.prepare("SELECT 1 FROM pragma_table_info('notebook_nodes') WHERE name='workspace_id'").get());
        }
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
