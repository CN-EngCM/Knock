// 构建后运行 pnpm exec electron tests/scripts/notebook-window-check.mjs，开发模式使用 pnpm dev --entry tests/scripts/notebook-window-check.mjs。
// 使用新建的隔离数据目录，模拟系统快捷键、外部打开和保存失败，禁用外部请求。
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, shell } from "electron";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";

const root = resolve(import.meta.dirname, "../..");
const out = resolve(root, process.argv[2] || "out");
const devUrl = process.env.ELECTRON_RENDERER_URL;
const parent = join(root, "test-output");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(join(parent, "notebook-window-"));
process.env.APPDATA = process.env.HOME = process.env.XDG_CONFIG_HOME = base;
const folder =
    process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Knock") : join(base, "Knock");
assert.ok(folder.startsWith(base));
mkdirSync(folder, { recursive: true });
app.setPath("userData", folder);
app.setPath("temp", base);
// 窗口被遮挡时仍要让画布完成布局和焦点切换。
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
writeFileSync(join(folder, "data-location.json"), JSON.stringify({ dir: folder }));
const db = new Database(join(folder, "mypage.db"));
db.exec(
    "CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT INTO settings VALUES('hotkey','alt-space'),('pinned','1'),('clipPasteWindow','0')",
);
globalShortcut.register = () => true;
globalShortcut.unregister = () => {};
clipboard.readText = () => "";
dialog.showErrorBox = (title, message) => {
    throw Error(title + " " + message);
};
const errors = [],
    network = [];
let opened = "";
shell.openPath = async (path) => {
    opened = path;
    return "";
};
shell.openExternal = async (url) => {
    errors.push(url);
};
app.relaunch = () => {
    throw Error("隔离检查不触发真实重启");
};
app.on("web-contents-created", (_event, page) => {
    page.on("console-message", (event) => {
        if (event.level === "error") errors.push(event.message.slice(0, 240));
    });
    page.session.webRequest.onBeforeRequest({ urls: ["https://*/*", "http://*/*"] }, (details, done) => {
        if (devUrl && new URL(details.url).origin === devUrl) return done({});
        network.push(details.url.split("?")[0]);
        done({ cancel: true });
    });
});

// 拒绝指定笔记的写入，保留原处理器以便验证重试。
const register = ipcMain.handle.bind(ipcMain);
let rejectId = 0,
    denied = 0;
let slowId = 0,
    waiting,
    resume;
let listCalls = 0,
    rejectList = false,
    rejectImage = false,
    rejectDeletion = false;
/** @param id 需要模拟慢写的页面。 */
function delaySave(id) {
    slowId = id;
    waiting = Promise.withResolvers();
    resume = Promise.withResolvers();
}
function finishSave() {
    slowId = 0;
    resume.resolve();
}
ipcMain.handle = (channel, handler) =>
    register(channel, (event, ...args) => {
        if (channel === "notebookList") listCalls++;
        if (
            (channel === "notebookList" && rejectList) ||
            (channel === "notebookFile" && rejectImage) ||
            (channel === "deleteWorkspace" && rejectDeletion)
        )
            return { ok: false, error: { kind: "notebook", reason: "storage" } };
        if (channel === "notebookSave" && args[0].id === slowId) {
            waiting.resolve();
            return resume.promise.then(() => handler(event, ...args));
        }
        if (channel === "notebookSave" && args[0].id === rejectId) {
            denied++;
            return { ok: false, error: { kind: "notebook", reason: "storage" } };
        }
        return handler(event, ...args);
    });

/** @param read 可观察到的界面或存储结果。@param label 超时提示。@returns 首次有效值。 */
async function until(read, label) {
    for (let i = 0; i < 220; i++) {
        const result = await read();
        if (result) return result;
        await delay(50);
    }
    throw Error(label);
}
async function check() {
    await import(pathToFileURL(join(out, "main", "index.js")).href);
    const main = await until(
        () =>
            BrowserWindow.getAllWindows().find((w) =>
                devUrl ? w.webContents.getURL() === devUrl + "/" : w.webContents.getURL().endsWith("index.html"),
            ),
        "没有主窗口",
    );
    const web = main.webContents;
    if (web.isLoadingMainFrame()) await once(web, "did-finish-load");
    const run = (code) => web.executeJavaScript(code, true);
    const api = (key, ...args) => run("window.knock.invoke(..." + JSON.stringify([key, ...args]) + ")");
    const find = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
    const see = (selector) => until(() => run("!!" + find(selector)), selector);
    const click = async (selector) => {
        await see(selector);
        await run(find(selector) + ".click()");
    };
    /** @param name 等浏览器提交画面后保存截图。 */
    const screenshot = async (name) => {
        await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(()=>resolve(true))))");
        writeFileSync(join(base, name + ".png"), (await web.capturePage()).toPNG());
    };
    const reload = async () => {
        const done = once(web, "did-finish-load");
        web.reload();
        await done;
        await see("button[data-tool=notebook]");
    };
    const openTool = async () => {
        await click("button[data-tool=notebook]");
        await see(".nb-root");
    };
    const key = async (key, modifiers = 0) => {
        for (const type of ["keyDown", "keyUp"])
            await web.debugger.sendCommand("Input.dispatchKeyEvent", {
                type,
                key,
                modifiers,
                windowsVirtualKeyCode: key === "Enter" ? 13 : key.toUpperCase().charCodeAt(0),
            });
    };
    const input = (text) => web.debugger.sendCommand("Input.insertText", { text });
    const press = async (x, y, count = 1) => {
        for (let i = 1; i <= count; i++) {
            for (const type of ["mousePressed", "mouseReleased"])
                await web.debugger.sendCommand("Input.dispatchMouseEvent", {
                    type,
                    x,
                    y,
                    button: "left",
                    clickCount: i,
                });
        }
    };
    assert.equal((await api("getDataDir")).data.dir, folder);
    const ws = (await api("createWorkspace", "工程核对", folder)).data.id;
    const disposable = (await api("createWorkspace", "删除演练", folder)).data.id;
    const scratch = (await api("getWorkspaces")).data.workspaces.find((w) => w.builtin).id;
    await api("setActiveWorkspace", ws);
    await run('localStorage.setItem("mypage-lang","zh");window.knock.setPinned(true)');
    main.setSize(1250, 815);
    main.show();
    main.focus();
    await reload();
    web.debugger.attach("1.3");
    await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    await openTool();
    assert.equal(await run('document.querySelectorAll("[data-create]").length'), 5);
    const current = ".nb-page[data-active=true]";
    const save = current + ' button[aria-label="保存"]';
    const read = async (id) => (await api("notebookRead", ws, id)).data;
    const versions = async (id) => (await api("notebookVersions", ws, id)).data;
    const lookup = async (q) => (await api("notebookSearch", ws, q)).data;
    const treeRow = (id) => '.nb-tree [id$="-' + id + '"][role=treeitem]';
    const open = async (id) => {
        await click(treeRow(id));
        await see(current + '[data-page-id="' + id + '"]');
        await see(treeRow(id) + ' [aria-current="page"]');
    };
    /** @param id 目录项标识。@param label 要执行的右键操作。 */
    const treeAction = async (id, label) => {
        await run(
            find(treeRow(id)) +
                '.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:380,clientY:220}))',
        );
        const item =
            'Array.from(document.querySelectorAll("[role=menuitem]")).find(el=>el.innerText.trim()===' +
            JSON.stringify(label) +
            ")";
        await until(() => run("!!" + item), label);
        await run(item + ".click()");
        await until(() => run("!" + find("[role=menuitem]")), "目录菜单未关闭");
    };
    const create = async (kind, title) =>
        (await api("notebookChange", { workspaceId: ws, action: "create", parentId: null, kind, title })).data;
    /** @param id 笔记标识。等待保存和卸载都完成。 */
    const closePage = async (id) => {
        await click(treeRow(id) + ' button[aria-label^="关闭笔记 "]');
        await until(() => run("!" + find('.nb-page[data-page-id="' + id + '"]')), "笔记未关闭");
    };
    const sheet = await create("sheet", "原料清单"),
        grid = await create("grid", "任务跟踪"),
        mind = await create("mind", "生产节点"),
        drawing = await create("drawing", "接线图"),
        pasted = await create("document", "附件接收页"),
        late = await create("document", "等待期间打开");
    listCalls = 0;
    rejectList = true;
    await click("[data-create=document]");
    await see(".nb-work [role=alert] button");
    assert.equal(listCalls, 1);
    rejectList = false;
    await click(".nb-work [role=alert] button");
    await see(current + " .ProseMirror");
    assert.equal(listCalls, 2);
    await until(() => run('document.activeElement.matches(".ProseMirror")'), "新建文档未获得焦点");
    const doc = Number(await run(find(current) + ".dataset.pageId"));
    assert.equal(await run('document.querySelector(".nb-work > [role=toolbar]") === null'), true);
    assert.equal(
        await run(
            'document.querySelector(".nb-nav .nb-bar").getBoundingClientRect().bottom === document.querySelector(".nb-page-bar").getBoundingClientRect().bottom',
        ),
        true,
    );
    await click('button[aria-label="收起目录"]');
    await click('button[aria-label="展开目录"]');
    await see(treeRow(doc) + ' [aria-current="page"]');
    await click(save);
    await delay(100);
    assert.deepEqual(await versions(doc), []);
    await run(find(current + " .ProseMirror") + ".focus()");
    await input("产线温度 32 ");
    await input("@");
    await click(".bn-suggestion-menu [role=option]");
    await see(".nb-reference");
    await until(async () => (await read(doc)).inline.includes(sheet), "未保存行内引用");
    assert.equal(listCalls, 2, "保存正文不应重新请求目录");
    assert.deepEqual(await lookup("温"), [doc]);
    assert.deepEqual(await versions(doc), []);
    await run(
        '(()=>{const el=document.querySelector(".nb-doc input[type=file]"),dt=new DataTransfer();dt.items.add(new File(["check"],"规格.txt",{type:"text/plain"}));el.files=dt.files;el.dispatchEvent(new Event("change",{bubbles:true}))})()',
    );
    await see('.nb-doc [data-content-type="file"]');
    await click(save);
    await until(async () => (await versions(doc)).length === 1, "未生成文档历史");
    const attachment = (await read(doc)).assets[0];
    assert.equal(attachment.name, "规格.txt");
    await click('.nb-doc [data-content-type="file"]');
    await click("[data-slot=alert-dialog-action]");
    await until(() => opened, "未打开临时副本");
    assert.ok(!opened.startsWith(folder));
    assert.equal(readFileSync(opened, "utf8"), "check");
    console.log("通过 文档自动保存、行内关联、历史和附件副本");

    // 使用编辑器真实的内部复制格式，不覆盖用户系统剪贴板。
    await run(find(current + " .ProseMirror") + ".focus()");
    await key("a", 2);
    await key("a", 2);
    const clip = await run(`(()=>{
        const dt=new DataTransfer();
        document.activeElement.dispatchEvent(new ClipboardEvent("copy",{clipboardData:dt,bubbles:true,cancelable:true}));
        return dt.getData("blocknote/html");
    })()`);
    assert.ok(clip.includes(attachment.id) && clip.includes("data-note-id"));
    /** @param selector 目标文档容器。 */
    const pasteBlocks = async (selector) => {
        await see(selector + " .ProseMirror");
        await run(find(selector + " .ProseMirror") + ".focus()");
        await run(`(()=>{
            const dt=new DataTransfer();
            dt.setData("blocknote/html",${JSON.stringify(clip)});
            document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));
        })()`);
        await until(() => run(find(selector + " .ProseMirror") + '.innerText.includes("产线温度")'), "文档块未粘贴");
    };
    await click(".nb-reference");
    await see(current + '[data-page-id="' + sheet + '"] .nb-sheet-editor');
    const canvas = current + ' canvas[id^="univer-sheet"]';
    await until(() => run(find(canvas) + "?.getBoundingClientRect().width>120"), "工作簿没有绘制");
    // 画布先出现，首轮工作表布局完成后才接受编辑。每次以当前画布的位置为准。
    await until(() => run(find(current) + '?.innerText.includes("公式")'), "工作簿未就绪");
    await until(async () => {
        const rect = await run(find(canvas) + ".getBoundingClientRect().toJSON()");
        await press(rect.x + 74, rect.y + 32, 2);
        await delay(180);
        return run('document.activeElement.matches("[contenteditable][data-u-comp=editor]")');
    }, "未进入单元格");
    await input("=SUM(10,32)");
    await key("s", 2);
    await until(async () => (await versions(sheet)).length === 1, "编辑单元格时按 Ctrl+S 未保存");
    await until(async () => (await lookup("42")).includes(sheet), "公式未计算");
    assert.ok((await read(sheet)).body.includes("=SUM(10,32)"));
    await click(current + ' button[aria-label="关联笔记"]');
    await until(
        () => run(find(".nb-detail h4:nth-of-type(2) [data-slot=badge]") + '?.innerText==="1"'),
        "缺少反向链接",
    );
    await click(".nb-detail button");
    console.log("通过 单元格编辑中保存、计算结果和反向引用");
    await open(grid);
    await click(current + " .fg-add-button");
    await until(() => run('document.activeElement.matches(".fg-editor")'), "新记录没有焦点");
    await input("设备清单 203");
    await key("s", 2);
    await until(async () => (await lookup("203")).includes(grid), "表格记录未保存");
    /** @param label 要切换到的实际视图名称。 */
    const chooseView = async (label) => {
        await click(current + " .nb-view-choice");
        const list = "[data-slot=combobox-content][data-open] [role=option]";
        await see(list);
        const choices = await run(
            "Array.from(document.querySelectorAll(" + JSON.stringify(list) + "), n=>n.innerText.trim())",
        );
        assert.equal(choices.length, 7);
        assert.ok(choices.includes(label), choices.join(","));
        await run(
            "Array.from(document.querySelectorAll(" +
                JSON.stringify(list) +
                "))[" +
                choices.indexOf(label) +
                "].click()",
        );
        await until(
            () => run(find(current + " .nb-view-choice input") + "?.value===" + JSON.stringify(label)),
            "视图 " + label,
        );
        await until(() => run("!" + find(list)), "视图菜单没有关闭");
    };
    for (const label of ["表格", "列表", "看板", "画廊", "日历", "时间线", "统计图表"]) await chooseView(label);
    await click('button[aria-label="添加数据表"]');
    await see(".nb-table-bar input");
    await input("第二张表");
    await key("s", 2);
    await until(async () => JSON.parse((await read(grid)).body).data.tables.length === 2, "缺少第二张数据表");
    const tables = JSON.parse((await read(grid)).body).data.tables;
    assert.equal(tables[0].current, "chart");
    assert.equal(tables[0].rows[0].title, "设备清单 203");
    assert.equal(tables[1].rows.length, 0);
    assert.equal(tables[1].name, "第二张表");
    await treeAction(grid, "在右侧打开");
    await see('.nb-page[data-side="right"] .fg-toolbar');
    await open(doc);
    assert.equal(await run('document.querySelectorAll(".nb-page:not([data-side=hidden])").length'), 2);
    await screenshot("split");
    await click('button[aria-label="合并分栏"]');
    await see('.nb-root[data-split="false"] .nb-page[data-side="left"][data-page-id="' + grid + '"]');
    console.log("通过 七种视图、两张数据表、左右分栏");
    await open(mind);
    await until(() => run(find(".nb-map") + '?.innerText.includes("生产节点")'), "导图没有初始化");
    await click('button[aria-label="新增子节点"]');
    await until(() => run("document.activeElement.isContentEditable"), "节点没有焦点");
    await input("校验电流 F21");
    await key("s", 2);
    await until(async () => (await lookup("F21")).includes(mind), "思维导图未写入");
    await click(current + ' button[aria-label="撤销"]');
    await until(async () => !(await lookup("F21")).includes(mind), "导图撤销未保存");
    await click(current + ' button[aria-label="重做"]');
    await until(async () => (await lookup("F21")).includes(mind), "导图重做未保存");
    await click(current + ' button[aria-label="节点属性"]');
    await see("[role=dialog] form input");
    await run(find("[role=dialog] form input") + ".select()");
    await input("属性保护 F21");
    await screenshot("properties");
    assert.equal((await api("changeDataDir", join(base, "draft-blocked"))).ok, false);
    assert.equal(await run(find("[role=dialog] form input") + ".value"), "属性保护 F21");
    await click("[role=dialog] button[type=submit]");
    await until(async () => (await lookup("属性保护 F21")).includes(mind), "弹窗编辑没有保存");
    console.log("通过 导图节点编辑和撤销重做");

    // 构造两页可编辑图纸，通过实际输入改变第一页文字，检查可搜索内容与图片附件。
    const uri = await run('document.createElement("canvas").toDataURL().replace(";base64,",",")');
    const page = (name, label, image = "") =>
        '<diagram name="' +
        name +
        '"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="n1" value="' +
        label +
        '" style="rounded=0;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="130" y="120" width="125" height="57" as="geometry"/></mxCell>' +
        image +
        "</root></mxGraphModel></diagram>";
    const picture =
        '<mxCell id="n2" style="shape=image;image=' +
        uri +
        ';" vertex="1" parent="1"><mxGeometry x="120" y="280" width="80" height="40" as="geometry"/></mxCell>';
    const xml = "<mxfile>" + page("电控", "控制单元", picture) + page("网络", "回路JK550") + "</mxfile>";
    assert.ok(
        (
            await api("notebookSave", {
                workspaceId: ws,
                id: drawing,
                body: JSON.stringify({ version: 1, kind: "drawing", data: xml }),
                text: "控制单元",
                links: [],
                inline: [],
                manual: false,
                revision: 0,
            })
        ).ok,
    );
    await open(drawing);
    const inside = async (code, preview = false) => {
        const child = web.mainFrame.frames.find(
            (f) => f.url.startsWith("knockdraw://editor/") && f.url.includes("noSaveBtn=" + (preview ? 1 : 0)),
        );
        return child?.executeJavaScript(code);
    };
    const point = await until(
        () =>
            inside(
                '[...document.querySelectorAll(".geDiagramContainer div")].find(e=>!e.children.length&&e.innerText==="控制单元")?.getBoundingClientRect().toJSON()',
            ),
        "画板未显示",
    );
    assert.equal(await inside("typeof window.knock"), "undefined");
    assert.equal(await inside("isLocalStorage"), false);
    assert.equal(await inside("Editor.enableCustomLibraries"), false);
    const frame = await run(find(current + " iframe") + ".getBoundingClientRect().toJSON()");
    await press(frame.x + point.x + point.width / 2, frame.y + point.y + point.height / 2, 2);
    await until(() => inside("document.activeElement.isContentEditable"), "图形未进入编辑");
    await key("a", 2);
    await input("车间交流柜");
    await key("s", 2);
    await until(async () => (await versions(drawing)).length === 1, "画板未手动保存");
    const saved = await read(drawing);
    assert.equal(saved.assets.length, 1);
    assert.ok(saved.body.includes("mpimg://notebook/") && !saved.body.includes("data:image/"));
    assert.deepEqual(await lookup("JK550"), [drawing]);
    assert.deepEqual(await lookup("交流柜"), [drawing]);
    await closePage(drawing);
    await open(drawing);
    await until(
        () => inside('document.querySelector(".geDiagramContainer")?.innerText.includes("车间交流柜")'),
        "重开画板",
    );
    assert.ok(
        await inside('document.querySelector(".geDiagramContainer image").href.baseVal.startsWith("data:image/png")'),
    );
    await click(current + ' button[aria-label="历史版本"]');
    await click(".nb-detail .nb-result");
    await until(
        () => inside('document.querySelector(".geDiagramContainer")?.innerText.includes("车间交流柜")', true),
        "预览图纸",
    );
    await click('button[aria-label="下一页"]');
    await until(() => inside('document.body.innerText.includes("JK550")', true), "预览第二页");
    assert.equal((await read(drawing)).revision, saved.revision);
    await click('button[aria-label="返回编辑"]');
    await screenshot("drawing");
    console.log("通过 本地画板隔离、图片精简、两页检索和历史翻页");

    await open(doc);
    const typeDoc = async (value) => {
        await run(find(current + " .ProseMirror") + ".focus()");
        await input(value);
    };
    const rootSelector = '.nb-root[data-notebook="' + ws + '"]';
    // 目录里先打开的文档完成保存后，另一篇笔记仍在等磁盘。此时新输入不能被批量关闭丢弃。
    await open(grid);
    delaySave(grid);
    await chooseView("列表");
    await click(".gan-tab-close");
    await Promise.race([
        waiting.promise,
        delay(3000).then(() => {
            throw Error("未等到数据表写入");
        }),
    ]);
    await open(doc);
    await typeDoc("保存期间补充的内容 ");
    await see(current + ' [data-save="dirty"]');
    finishSave();
    await until(async () => (await lookup("保存期间补充的内容")).includes(doc), "等待另一页保存时丢失输入");
    await see(rootSelector);
    console.log("通过 批量关闭等待期间的新输入保留并落库");
    delaySave(doc);
    await typeDoc("原页写入 ");
    await click(".gan-tab-close");
    await Promise.race([
        waiting.promise,
        delay(3000).then(() => {
            throw Error("未等待原页写入");
        }),
    ]);
    await open(late);
    await see(current + " .ProseMirror");
    await typeDoc("关面板期间新开的文档");
    await see(current + " [data-save=dirty]");
    finishSave();
    await until(async () => (await lookup("关面板期间新开的文档")).includes(late), "新笔记输入丢失");
    await see(rootSelector);
    await closePage(late);
    await open(doc);
    console.log("通过 关闭时新开的笔记保留草稿");
    const failing = async (action, label) => {
        const previous = denied;
        await action();
        await until(() => denied > previous, label);
        await see(current + ' [data-save="error"]');
        assert.equal(main.isDestroyed(), false);
        assert.ok(await run(find(current + " .ProseMirror") + '.innerText.includes("保留草稿")'));
        assert.ok(!(await read(doc)).body.includes("保留草稿"));
    };
    rejectId = doc;
    await typeDoc("保留草稿 ");
    await see(treeRow(doc) + ' [aria-label="待保存"]');
    await failing(() => treeAction(doc, "关闭笔记"), "关闭笔记未等待保存");
    await failing(() => click(".gan-tab-close"), "关闭笔记面板未等待保存");
    const destination = join(base, "blocked");
    await failing(async () => assert.equal((await api("changeDataDir", destination)).ok, false), "迁移未等待保存");
    assert.equal(existsSync(destination), false);
    await failing(() => app.quit(), "退出未等待保存");
    rejectId = 0;
    await click(current + ' button[aria-label="重试保存"]');
    await until(async () => (await lookup("保留草稿")).includes(doc), "重试失败");
    console.log("通过 写入失败阻止关页、关闭面板、迁移和退出，恢复后可重试");

    await click(".gan-tab-close");
    await until(() => run("!" + find(rootSelector)), "保存后仍不能关闭面板");
    await openTool();
    assert.equal(await run('document.querySelectorAll(".nb-page").length'), 0);
    await open(doc);
    await until(() => run(find(current + " .ProseMirror") + '?.innerText.includes("保留草稿")'), "文档未重开");
    await click(current + ' button[aria-label="历史版本"]');
    await until(() => run('document.querySelectorAll(".nb-detail .nb-result").length>=2'), "历史缺失");
    await run('Array.from(document.querySelectorAll(".nb-detail .nb-result")).at(-1).click()');
    await see(".nb-preview .ProseMirror");
    assert.equal(await run(find(".nb-preview .ProseMirror") + ".isContentEditable"), false);
    await run(
        'Array.from(document.querySelectorAll(".nb-page-bar button")).find(b=>b.textContent.includes("恢复此版本")).click()',
    );
    await click('[data-slot="alert-dialog-action"]');
    await until(async () => !(await read(doc)).body.includes("保留草稿"), "历史未恢复");
    assert.equal((await read(doc)).assets[0].id, attachment.id);
    await open(pasted);
    await pasteBlocks(current);
    await click(save);
    await until(async () => (await versions(pasted)).length === 1, "未保存粘贴的文档");
    assert.deepEqual((await read(pasted)).inline, [sheet]);
    assert.deepEqual((await read(pasted)).assets, [attachment]);
    const firstVersion = (await versions(pasted))[0];
    assert.deepEqual((await api("notebookRead", ws, pasted, firstVersion.id)).data.assets, [attachment]);
    await closePage(pasted);
    await open(pasted);
    await click(current + ' [data-content-type="file"]');
    await click("[data-slot=alert-dialog-cancel]");
    // 保存另一版含图片的文档，再模拟这一张图片读不到。
    await run(`(async()=>{
        const el=${find(current + " .nb-doc input[type=file]")};
        const dt=new DataTransfer();
        const blob=await new Promise(resolve=>document.createElement("canvas").toBlob(resolve));
        dt.items.add(new File([blob],"图.png",{type:"image/png"}));
        el.files=dt.files;
        el.dispatchEvent(new Event("change",{bubbles:true}));
    })()`);
    await see(current + ' [data-content-type="image"]');
    await click(save);
    await until(async () => (await read(pasted)).assets.length === 2, "图片未保存");
    await closePage(pasted);
    rejectImage = true;
    await open(pasted);
    await see(current + " [role=alert]");
    await screenshot("missing");
    await see(current + " .ProseMirror");
    assert.equal(await run(find(current + " .ProseMirror") + ".isContentEditable"), false);
    assert.ok(await run(find(current + " .ProseMirror") + '.innerText.includes("产线温度")'));
    await click(current + ' button[aria-label="历史版本"]');
    await see(current + " .nb-detail .nb-result");
    await run(
        'Array.from(document.querySelectorAll(".nb-page[data-active=true] .nb-detail .nb-result")).at(-1).click()',
    );
    await see(".nb-preview .ProseMirror");
    await run(
        'Array.from(document.querySelectorAll(".nb-page-bar button")).find(b=>b.textContent.includes("恢复此版本")).click()',
    );
    await click('[data-slot="alert-dialog-action"]');
    await until(async () => (await read(pasted)).assets.length === 1, "图片缺失时无法从历史恢复");
    await until(() => run(find(current + " .ProseMirror") + "?.isContentEditable"), "恢复后不可编辑");
    rejectImage = false;
    await closePage(pasted);
    console.log("通过 同区附件粘贴、登记、重开及缺图时恢复历史");
    await open(grid);
    await until(() => run(find(".nb-table-bar") + '?.innerText.includes("第二张表")'), "数据表未恢复");
    await click(".nb-table-bar button");
    await until(() => run(find(".nb-view-choice input") + '?.value==="统计图表"'), "表格视图未恢复");
    await open(mind);
    await until(() => run(find(".nb-map") + '?.innerText.includes("F21")'), "节点未恢复");
    await open(sheet);
    await see(canvas);
    await delay(500);
    console.log("通过 关闭后不自动打开、历史只读和内容重开");

    // 缩短后台回收的等待时间，检查重建不会生成新版本、改动单元格或丢失用户选区。
    const hiddenCanvas = '.nb-page[data-page-id="' + sheet + '"] canvas[id^="univer-sheet"]';
    const savedSheet = await read(sheet);
    await run(`window.originalTimer = window.setTimeout;
        window.setTimeout = (fn,ms,...args) => window.originalTimer(fn,ms===15000?400:ms,...args); true`);
    await open(mind);
    await until(() => run("!" + find(hiddenCanvas)), "未操作的后台表格没有释放");
    await open(sheet);
    await until(() => run(find(canvas) + "?.clientWidth > 120"), "表格没有恢复");
    await delay(500);
    const cell = await run(find(canvas) + ".getBoundingClientRect().toJSON()");
    await press(cell.x + 74, cell.y + 32);
    await run(find(canvas) + ".dataset.checked = 'selected'");
    await open(mind);
    await delay(800);
    await open(sheet);
    assert.equal(await run(find(canvas) + "?.dataset.checked"), "selected");
    await run("window.setTimeout = window.originalTimer; delete window.originalTimer");
    assert.equal((await read(sheet)).revision, savedSheet.revision);
    assert.equal((await read(sheet)).body, savedSheet.body);
    console.log("通过 空闲表格重建、已操作的表格保留实例");

    const switchWorkspace = async (name) => {
        await run(
            'Array.from(document.querySelectorAll("aside button")).find(b=>b.innerText.startsWith(' +
                JSON.stringify(name) +
                ")).click()",
        );
        await delay(200);
    };
    await switchWorkspace("删除演练");
    await openTool();
    const drop = '.nb-root[data-notebook="' + disposable + '"]';
    await click(drop + " [data-create=document]");
    await pasteBlocks(drop);
    const copyId = Number(await run(find(drop + " .nb-page") + ".dataset.pageId"));
    await click(drop + ' button[aria-label="保存"]');
    const readCopy = async () => (await api("notebookRead", disposable, copyId)).data;
    await until(async () => (await readCopy()).revision > 0, "外区引用阻止保存");
    const copied = await readCopy();
    assert.deepEqual(copied.inline, []);
    assert.deepEqual(copied.assets, []);
    assert.ok(copied.body.includes("@原料清单") && copied.body.includes("规格.txt"));
    await run(find(drop + " .ProseMirror") + ".focus()");
    rejectId = copyId;
    await input("删除失败也保留草稿");
    await see(drop + " [data-save=error]");
    const deleteZone = async () => {
        await run(`Array.from(document.querySelectorAll("aside button")).find(b=>b.innerText.startsWith("删除演练"))
            .dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:80,clientY:180}))`);
        await see("[role=menuitem]");
        await run(
            'Array.from(document.querySelectorAll("[role=menuitem]")).find(e=>e.innerText.trim()==="删除").click()',
        );
        await see("[role=alertdialog]");
        assert.ok(await run(find("[role=alertdialog]") + '.innerText.includes("永久删除 1 篇笔记")'));
        await click('[data-slot="alert-dialog-action"]');
        await until(() => run("!" + find("[role=alertdialog]")), "工作区确认框未关闭");
    };
    rejectDeletion = true;
    await deleteZone();
    assert.ok(await run(find(drop + " .ProseMirror") + '.innerText.includes("删除失败也保留草稿")'));
    rejectDeletion = false;
    await deleteZone();
    await until(() => run("!" + find(drop)), "无法确认删除含不可写草稿的工作区");
    rejectId = 0;
    console.log("通过 跨区粘贴引用降级和永久删除前的失败保护");
    await switchWorkspace("临时工作区");
    await openTool();
    const temp = '.nb-root[data-notebook="' + scratch + '"]';
    await click(temp + " [data-create=document]");
    await see(temp + " .ProseMirror");
    assert.equal(await run(find(temp) + " .innerText.includes('原料清单')"), false);
    const tempId = Number(await run(find(temp + " .nb-page") + ".dataset.pageId"));
    await switchWorkspace("工程核对");
    await open(doc);
    delaySave(doc);
    await typeDoc("跨区退出等待 ");
    let lost = false;
    const preventQuit = (event) => {
        event.preventDefault();
        lost = true;
    };
    app.on("will-quit", preventQuit);
    app.quit();
    await Promise.race([
        waiting.promise,
        delay(3000).then(() => {
            throw Error("未等到退出时的写入");
        }),
    ]);
    await switchWorkspace("临时工作区");
    await run(find(temp + " .ProseMirror") + ".focus()");
    await input("等待期间的跨区输入 ");
    await see(temp + " [data-save=dirty]");
    finishSave();
    await until(
        async () => lost || (await api("notebookRead", scratch, tempId)).data.body.includes("跨区输入"),
        "跨区退出漏存",
    );
    assert.equal(lost, false);
    app.removeListener("will-quit", preventQuit);
    await switchWorkspace("工程核对");
    await open(sheet);
    await switchWorkspace("临时工作区");
    console.log("通过 退出等待时复查其他工作区新增的输入");
    await run(find(temp + " .ProseMirror") + ".focus()");
    await input("仅在临时区中");
    // 只缩短临时工作区倒计时，正文的一秒自动保存间隔不变。
    await run(
        "(()=>{const timer=window.setTimeout.bind(window);window.setTimeout=(fn,ms,...args)=>timer(fn,ms>=300000?230:ms,...args)})()",
    );
    rejectId = Number(await run(find(temp + " .nb-page") + ".dataset.pageId"));
    const before = denied;
    await switchWorkspace("工程核对");
    await until(() => denied > before, "临时区未触发保存");
    await see(temp + ' [data-save="error"]');
    assert.ok(await run(find(temp + " .ProseMirror") + '.textContent.includes("仅在临时区中")'));
    rejectId = 0;
    await switchWorkspace("临时工作区");
    await click(temp + ' button[aria-label="重试保存"]');
    await until(async () => (await api("notebookSearch", scratch, "仅在临时区中")).data.length === 1, "临时区未保存");
    await switchWorkspace("工程核对");
    await until(() => run("!" + find(temp)), "重试后临时区面板未自动关闭");
    assert.deepEqual(await lookup("仅在临时区中"), []);
    assert.equal(await run(find(rootSelector + " " + current) + ".dataset.pageId"), String(sheet));
    assert.equal(await run("document.querySelectorAll(" + JSON.stringify(rootSelector + " .nb-page") + ").length"), 4);
    await see(rootSelector + " " + treeRow(sheet) + ' [aria-current="page"]');
    console.log("通过 工作区切换保留已打开的笔记、临时区自动关闭失败保护和重试");
    await open(doc);
    await typeDoc("退出保护 ");
    let quitting = false;
    app.once("will-quit", (event) => {
        event.preventDefault();
        quitting = true;
    });
    app.quit();
    app.quit();
    await until(() => quitting, "保存成功后未继续退出");
    const last = db.prepare("SELECT plain FROM notebook_content WHERE node_id=? AND archived=0").get(doc);
    assert.ok(last.plain.includes("退出保护"));
    db.close();
    console.log("通过 退出时保护尚未自动保存的输入");
    console.log("隔离检查结果", base);
    assert.deepEqual(network, []);
    assert.deepEqual(errors, []);
}
check()
    .then(() => app.exit(0))
    .catch(async (error) => {
        console.error(error, errors, network, base);
        const contents = BrowserWindow.getAllWindows()[0]?.webContents;
        if (contents && !contents.isDestroyed()) {
            console.error(await contents.executeJavaScript("document.body.innerText.slice(-350)").catch(() => ""));
            writeFileSync(join(base, "failure.png"), (await contents.capturePage()).toPNG());
        }
        app.exit(1);
    });
