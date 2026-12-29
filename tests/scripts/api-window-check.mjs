// pnpm exec electron tests/scripts/api-window-check.mjs。仅在隔离实例模拟删除失败和加密等待。
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, safeStorage } from "electron";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";

const root = resolve(import.meta.dirname, "../..");
const out = resolve(root, process.argv[2] || "out");
const parent = join(root, "test-output");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(join(parent, "api-windows-"));
process.env.APPDATA = process.env.XDG_CONFIG_HOME = process.env.HOME = base;
const folder =
    process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Knock") : join(base, "Knock");
assert.ok(folder.startsWith(base));
mkdirSync(folder, { recursive: true });
app.setPath("userData", folder);
writeFileSync(join(folder, "data-location.json"), JSON.stringify({ dir: folder }));
const db = new Database(join(folder, "mypage.db"));
db.exec(
    "CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT OR REPLACE INTO settings VALUES('hotkey','alt-space'),('pinned','1')",
);
globalShortcut.register = () => true;
globalShortcut.unregister = () => {};
clipboard.readText = () => "";

/** @param read 隔离窗口中的可观察条件。 @param label 超时提示。 @returns 首个有效结果。 */
async function until(read, label) {
    for (let i = 0; i < 200; i++) {
        const result = await read();
        if (result) return result;
        await delay(50);
    }
    throw new Error(label);
}

/** @returns 检查草稿是否保留，以及退出时最后一次树操作是否已提交。 */
async function check() {
    const holding = Promise.withResolvers();
    let savingNote = false;
    const register = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, handler) =>
        register(channel, (event, ...args) => {
            if (channel === "notebookSave") {
                savingNote = true;
                return holding.promise.then(() => handler(event, ...args));
            }
            return handler(event, ...args);
        });
    await import(pathToFileURL(join(out, "main", "index.js")).href);
    const main = await until(
        () => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith("index.html")),
        "主窗口未加载",
    );
    const run = (code) => main.webContents.executeJavaScript(code, true);
    const invoke = (name, ...args) => run(`window.knock.invoke(...${JSON.stringify([name, ...args])})`);
    assert.equal((await invoke("getDataDir")).data.dir, folder);
    const existing = (await invoke("getWorkspaces")).data.workspaces.find((w) => w.name === "ApiSample");
    const ws = existing?.id ?? (await invoke("createWorkspace", "ApiSample", folder)).data.id;
    assert.ok((await invoke("setActiveWorkspace", ws)).ok);
    const { newRequest } = await import("../../src/renderer/src/tools/api/model.ts");
    const node = newRequest(null);
    node.name = "sample";
    node.request.headers.push({ enabled: true, key: "X-Sample", value: "demo", description: "" });
    assert.ok((await invoke("httpSave", ws, [node])).ok);
    const loaded = once(main.webContents, "did-finish-load");
    main.webContents.reload();
    await loaded;
    const workspace =
        'Array.from(document.querySelectorAll("aside button[aria-current=true]")).find(b=>b.textContent.includes("ApiSample"))';
    await until(() => run(`!!(${workspace}) && !!document.querySelector("button[data-tool=api]")`), "工作区未打开");
    await run('document.querySelector("button[data-tool=api]").click()');
    await until(() => run('!!document.querySelector("[data-api-node]")'), "接口树未加载");
    const address = 'document.querySelector(".api-address input[type=text]")';
    const fill = (value) =>
        run(`(()=>{const el=${address};
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,${JSON.stringify(value)});
        el.dispatchEvent(new Event("input",{bubbles:true}))})()`);
    const context = async (target, label) => {
        await run(`${target}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2}))`);
        const item = `Array.from(document.querySelectorAll('[role=menuitem]')).find(i=>${label}.test(i.textContent.trim()))`;
        await until(() => run(`!!(${item})`), "右键菜单未出现");
        await run(`${item}.click()`);
    };
    let attempted = false;
    ipcMain.removeHandler("deleteWorkspace");
    ipcMain.handle("deleteWorkspace", () => {
        attempted = true;
        return { ok: false, error: { kind: "http", reason: "storage" } };
    });
    const draft = "http://127.0.0.1/unsaved";
    await fill(draft);
    await until(() => run('!!document.querySelector(".api-main .api-dirty")'), "没有草稿");
    await context(workspace, /^(删除|Delete)$/);
    const confirm = 'document.querySelector("[data-slot=alert-dialog-action]")';
    await until(() => run(`!!${confirm}`), "未确认删除");
    await run(`${confirm}.click()`);
    await until(() => attempted && run('!document.querySelector("[role=alertdialog][data-state=open]")'), "未结束删除");
    assert.equal(await run(`${address}?.value`), draft);
    console.log("通过 删除工作区失败后保留 API 面板和草稿");

    const note = (
        await invoke("notebookChange", { action: "create", title: "等待写入", kind: "document", parentId: null })
    ).data;
    await run(`window.knock.openBook(${note})`);
    const book = await until(
        () =>
            BrowserWindow.getAllWindows().find(
                (w) => w.webContents.getURL().endsWith("notebook.html") && w.isVisible(),
            ),
        "未打开独立笔记",
    );
    const edit = (code) => book.webContents.executeJavaScript(code, true);
    await until(() => edit('!!document.querySelector(".ProseMirror")'), "文档未加载");
    await edit('document.querySelector(".ProseMirror").focus();document.execCommand("insertText", false, "笔记写入")');
    let choices = 0;
    dialog.showMessageBoxSync = () => (++choices === 1 ? 1 : 0);
    const noExit = (event) => event.preventDefault();
    app.on("will-quit", noExit);
    app.quit();
    await until(() => savingNote, "没有等待笔记写入");
    assert.equal(choices, 1);
    const changedDraft = draft + "-new";
    await fill(changedDraft);
    await until(() => run(`${address}?.value===${JSON.stringify(changedDraft)}`), "同一草稿未收到输入");
    holding.resolve();
    await until(() => choices === 2, "同一草稿有新增输入时未重新确认");
    await until(() => edit("!document.body.inert"), "取消退出后笔记仍不可编辑");
    assert.equal(await run(`${address}?.value`), changedDraft);
    app.removeListener("will-quit", noExit);
    book.close();
    await until(() => book.isDestroyed(), "笔记窗口未正常关闭");
    console.log("通过 等待笔记保存期间继续修改同一接口，重新确认并保留新输入");
    await fill("");
    await until(() => run('!document.querySelector(".api-dirty")'), "未清除空草稿");
    const encrypt = safeStorage.encryptStringAsync.bind(safeStorage);
    const pending = Promise.withResolvers();
    let started = false;
    safeStorage.encryptStringAsync = async (text) => {
        started = true;
        await pending.promise;
        return encrypt(text);
    };
    let prompted = false;
    dialog.showMessageBoxSync = () => {
        prompted = true;
        return 0;
    };
    await context('document.querySelector("[data-api-node]")', /^(复制|Duplicate)$/);
    await until(() => started, "没有进入异步加密");
    // 暂停最终退出以便读取同一数据库，连续两次退出都应等待同一笔写入。
    let quitting = false;
    app.once("will-quit", (event) => {
        event.preventDefault();
        quitting = true;
    });
    app.quit();
    app.quit();
    assert.ok(!quitting && !main.isDestroyed());
    pending.resolve();
    await until(() => quitting, "保存完成后未继续退出");
    assert.equal(prompted, false);
    assert.equal(db.prepare("SELECT request_count FROM api_collections WHERE workspace_id=?").get(ws).request_count, 2);
    console.log("通过 退出等待接口副本写入完成，不重复询问");
}

check()
    .then(() => app.exit(0))
    .catch((error) => {
        console.error(error);
        app.exit(1);
    });
