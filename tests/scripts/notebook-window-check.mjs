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
let blockEntry = false;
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
    page.session.webRequest.onBeforeRequest({ urls: ["https://*/*", "http://*/*", "file://*/*"] }, (details, done) => {
        if (blockEntry && details.url.includes("/assets/notebook-") && details.url.endsWith(".js")) {
            blockEntry = false;
            return done({ cancel: true });
        }
        if (details.url.startsWith("file:")) return done({});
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
    rejectMainList = false,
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
        const catalog = channel === "notebookList" && event.sender.getURL().endsWith("notebook.html");
        if (catalog) listCalls++;
        if (
            (catalog && rejectList) ||
            (!catalog && channel === "notebookList" && rejectMainList) ||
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
    let web = main.webContents;
    let notebook;
    const mainRun = (code) => main.webContents.executeJavaScript(code, true);
    if (web.isLoadingMainFrame()) await once(web, "did-finish-load");
    const run = (code) => web.executeJavaScript(code, true);
    const api = (key, ...args) => mainRun("window.knock.invoke(..." + JSON.stringify([key, ...args]) + ")");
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
    const bookWindows = () =>
        BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().endsWith("notebook.html"));
    const openTool = async () => {
        await mainRun(find("button[data-tool=notebook]") + ".click()");
        notebook = await until(
            () => bookWindows().find((w) => w.isVisible() && !w.isMinimized()),
            "未打开独立笔记窗口",
        );
        web = notebook.webContents;
        if (!web.debugger.isAttached()) {
            web.debugger.attach("1.3");
            await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
        }
        await see(".nb-root");
        assert.equal(bookWindows().length, 1);
        assert.equal(await mainRun("!!document.querySelector('.nb-root')"), false);
        assert.equal(await run("typeof window.knock.openBook"), "undefined");
        assert.equal(await run("typeof window.knock.hideWindow"), "undefined");
        assert.equal(await run('window.knock.invoke("getDataDir").then(r=>r.error.kind)'), "unauthorized");
        assert.equal(await run('window.knock.invoke("setFontConfig",{}).then(r=>r.error.kind)'), "unauthorized");
    };
    const key = async (key, modifiers = 0) => {
        const codes = { Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38, F2: 113 };
        for (const type of ["keyDown", "keyUp"])
            await web.debugger.sendCommand("Input.dispatchKeyEvent", {
                type,
                key,
                modifiers,
                windowsVirtualKeyCode: codes[key] ?? key.toUpperCase().charCodeAt(0),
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
    assert.ok((await api("createItem", { kind: "command", title: "普通启动项", target: "echo sample" })).ok);
    await run('localStorage.setItem("mypage-lang","zh");window.knock.setPinned(true)');
    main.setSize(1250, 815);
    main.show();
    main.focus();
    await reload();
    if (!devUrl) {
        blockEntry = true;
        await mainRun(find("button[data-tool=notebook]") + ".click()");
        await until(() => !blockEntry && !bookWindows().length, "入口失败后仍有隐藏窗口");
        await until(() => mainRun('document.body.innerText.includes("笔记窗口加载失败")'), "未收到入口失败提示");
    }
    await openTool();
    notebook.setSize(1180, 780);
    const notebookSize = notebook.getSize();
    assert.equal(await run("document.title"), "敲敲 · 笔记");
    assert.equal(await run("!!document.querySelector('aside [data-tool],.gan-dockview')"), false);
    await screenshot("empty");
    await click('[data-slot="titlebar"] [data-action="minimize"]');
    await until(() => notebook.isMinimized(), "无法最小化");
    const firstWindow = notebook.id;
    await openTool();
    assert.equal(notebook.id, firstWindow);
    await mainRun('localStorage.setItem("mypage-lang","en");window.knock.setTheme("light")');
    await until(
        () => run('document.title==="Knock · Notebook" && !document.documentElement.classList.contains("dark")'),
        "未同步语言或主题",
    );
    await mainRun('localStorage.setItem("mypage-lang","zh");window.knock.setTheme("dark")');
    await until(
        () => run('document.title==="敲敲 · 笔记" && document.documentElement.classList.contains("dark")'),
        "未恢复语言或主题",
    );
    assert.ok(main.isVisible());
    main.focus();
    await until(() => main.isFocused(), "主窗口未激活");
    await mainRun("window.knock.setPinned(false)");
    await openTool();
    await until(() => !main.isVisible(), "未钉住的主窗口没有收起");
    await key("Escape");
    await delay(250);
    assert.ok(notebook.isVisible());
    await mainRun("window.knock.setPinned(true)");
    main.show();
    const mainBounds = main.getBounds();
    await click('[data-slot="titlebar"] [data-action="maximize"]');
    await until(() => notebook.isMaximized(), "无法最大化");
    await click('[data-slot="titlebar"] [data-action="close"]');
    await until(() => notebook.isDestroyed(), "未释放空白笔记窗口");
    assert.ok((await api("setFontConfig", { uiFont: "Arial", monoFont: "Consolas" })).ok);
    await openTool();
    const fontOf = (selector) => run("getComputedStyle(" + find(selector) + ").fontFamily");
    await until(async () => (await fontOf(".nb-nav")).startsWith("Arial"), "开窗未应用界面字体");
    await until(() => notebook.isMaximized(), "最大化状态未恢复");
    await click('[data-slot="titlebar"] [data-action="maximize"]');
    await until(() => !notebook.isMaximized(), "无法还原");
    assert.deepEqual(notebook.getSize(), notebookSize);
    assert.deepEqual(main.getBounds(), mainBounds);
    console.log("通过 单窗唤起、最小化、主窗隐藏、Esc、独立记忆大小及最大化、主题语言同步和接口权限");
    assert.equal(await run('document.querySelectorAll("[data-create]").length'), 5);
    const current = ".nb-page[data-active=true]";
    const save = current + ' button[aria-label="保存"]';
    const read = async (id) => (await api("notebookRead", id)).data;
    const versions = async (id) => (await api("notebookVersions", id)).data;
    const lookup = async (q) => (await api("notebookSearch", q)).data;
    const treeRow = (id) => '.nb-tree [id$="-' + id + '"][role=treeitem]';
    const open = async (id) => {
        await click(treeRow(id));
        await see(current + '[data-page-id="' + id + '"]');
        await see(treeRow(id) + ' [aria-current="page"]');
        assert.equal(
            await run(find(current + " .nb-heading .nb-symbol") + ".getAttribute('class')"),
            await run(find(treeRow(id) + " .nb-symbol") + ".getAttribute('class')"),
            "正文标题与目录的笔记图标不一致",
        );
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
        (await api("notebookChange", { action: "create", parentId: null, kind, title })).data;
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
    await see(treeRow(late));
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
    for (const selector of [".nb-tree [data-book-row]", ".nb-heading", ".bn-editor"]) {
        assert.ok((await fontOf(selector)).startsWith("Arial"), selector + " 未跟随界面字体");
    }
    assert.ok(
        await run(
            'getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim().startsWith("Consolas")',
        ),
    );
    assert.ok((await api("setFontConfig", { uiFont: "", monoFont: "" })).ok);
    await until(async () => (await fontOf(".bn-editor")).startsWith("Outfit"), "正文未即时恢复默认字体");
    assert.ok(
        await run(`(() => {
            const page = document.querySelector(".nb-doc-sheet");
            const editor = page.querySelector(".bn-editor");
            const viewport = document.querySelector(".nb-doc-scroll").getBoundingClientRect();
            return page.querySelector(".nb-doc-title").textContent === document.querySelector(".nb-heading").textContent
                && editor.isContentEditable && !editor.textContent
                && editor.getBoundingClientRect().bottom >= viewport.bottom - 1
                && !document.querySelector(".nb-outline");
        })()`),
        "空白文档应显示笔记名，标题下方可直接编辑，正文中没有额外内容",
    );
    const doc = Number(await run(find(current) + ".dataset.pageId"));
    assert.equal(await run('document.querySelector(".nb-work > [role=toolbar]") === null'), true);
    assert.equal(
        await run(
            'document.querySelector(".nb-nav .nb-bar").getBoundingClientRect().bottom === document.querySelector(".nb-page-bar").getBoundingClientRect().bottom',
        ),
        true,
    );
    await see(current + " .nb-page-title > .nb-heading:first-child");
    const fullWidth = current + ' button[aria-label="全宽"]';
    const pageWidth = () => run(find(current + " .nb-doc-sheet") + ".clientWidth");
    const centeredWidth = await pageWidth();
    await click(fullWidth);
    await see(fullWidth + '[aria-pressed="true"]');
    assert.ok((await pageWidth()) > centeredWidth, "全宽未扩大正文区域");
    await click(fullWidth);
    await see(fullWidth + '[aria-pressed="false"]');
    assert.equal(await pageWidth(), centeredWidth);
    await see(".nb-nav + .nb-divider");
    await see(treeRow(doc) + ' [aria-current="page"]');
    await click(save);
    await delay(100);
    assert.deepEqual(await versions(doc), []);
    await run(find(current + " .ProseMirror") + ".focus()");
    await mainRun('localStorage.setItem("mypage-lang","en")');
    await until(
        () =>
            run(
                `document.querySelector(".bn-has-placeholder")?.style.getPropertyValue("--bn-placeholder").includes("Enter")
                && !!document.querySelector('.nb-doc-bar button[aria-label="Bold"]')`,
            ),
        "已打开文档的占位符或格式工具栏未切换为英文",
    );
    await mainRun('localStorage.setItem("mypage-lang","zh")');
    await until(
        () =>
            run(
                `document.title==="敲敲 · 笔记" && !document.querySelector(".bn-has-placeholder")?.style.getPropertyValue("--bn-placeholder").includes("Enter")
                && !!document.querySelector('.nb-doc-bar button[aria-label="加粗"]')`,
            ),
        "文档语言未还原",
    );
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

    const bookSearch = ".nb-nav input[type=search]";
    const searchMod = process.platform === "darwin" ? 12 : 10;
    const renameField = current + " .nb-title-edit input";
    const editorFocused = () => run('document.activeElement.matches(".nb-page[data-active=true] .ProseMirror")');
    await run(find(current + " .ProseMirror") + ".focus()");
    await key("f", searchMod);
    await input("产线温度");
    await key("Enter");
    await see(".nb-result-list [aria-current=page]");
    await until(editorFocused, "输入后立即回车没有打开正文匹配的笔记");
    await click(current + " .nb-doc-title button");
    await see(renameField);
    await input("原料清单");
    await key("Enter");
    await see(renameField + '[aria-invalid="true"]');
    assert.equal(await run(find(renameField) + ".value"), "原料清单");
    await run(find(renameField) + ".select()");
    await input("交接清单");
    await key("Enter");
    await until(editorFocused, "改名后未回到正文");
    assert.equal(await run(find(bookSearch) + ".value"), "产线温度");
    await until(() => run(find(current + " .nb-heading") + '?.innerText==="交接清单"'), "标题栏未同步");
    await until(
        () => run(find(".nb-result-list [aria-current=page]") + '?.innerText.includes("交接清单")'),
        "搜索结果未同步",
    );
    await key("f", searchMod);
    await input("清单");
    await see(".nb-result-list [role=option]:nth-child(2)");
    const highlighted = () => run(find(bookSearch) + '.getAttribute("aria-activedescendant")');
    const firstHit = await highlighted();
    await key("ArrowDown");
    assert.notEqual(await highlighted(), firstHit);
    assert.equal(await run(find(current) + ".dataset.pageId"), String(doc));
    await key("ArrowUp");
    assert.equal(await highlighted(), firstHit);
    await key("Escape");
    await until(editorFocused, "退出搜索未回到正文");
    await key("F2");
    await see(renameField);
    await input("取消输入");
    await key("Escape");
    await until(editorFocused, "取消改名未回到正文");
    assert.deepEqual(await lookup("交接清单"), [doc]);
    console.log("通过 目录键盘检索、原地改名、重名保留输入、取消和正文焦点");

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
    await mainRun("window.knock.openBook(" + grid + ")");
    await see(current + '[data-side="right"][data-page-id="' + grid + '"]');
    await mainRun("window.knock.openBook(" + pasted + ")");
    await see(current + '[data-side="left"][data-page-id="' + pasted + '"]');
    await see('.nb-page[data-side="right"][data-page-id="' + grid + '"]');
    await open(doc);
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
    /** @param label 当前图元文字。@param text 保持编辑状态的新文字。 */
    async function editShape(label, text) {
        await see(current + " iframe:not([inert])");
        // 从隐藏标签切回来时，等子帧完成布局，避免双击落在旧位置。
        await inside("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(()=>resolve(true))))");
        const point = await until(
            () =>
                inside(`[...document.querySelectorAll(".geDiagramContainer div")]
                .find(e=>!e.children.length && e.innerText===${JSON.stringify(label)} && e.getBoundingClientRect().width)
                ?.getBoundingClientRect().toJSON()`),
            "画板未显示 " + label,
        );
        const frame = await run(find(current + " iframe") + ".getBoundingClientRect().toJSON()");
        await press(frame.x + point.x + point.width / 2, frame.y + point.y + point.height / 2, 2);
        await until(() => inside("document.activeElement.isContentEditable"), "图形未进入编辑 " + label);
        await key("a", 2);
        await input(text);
    }
    await editShape("控制单元", "车间交流柜");
    assert.equal(await inside("typeof window.knock"), "undefined");
    assert.equal(await inside("isLocalStorage"), false);
    assert.equal(await inside("Editor.enableCustomLibraries"), false);
    // 保持图元处于输入状态切换语言，确认重新加载的画板显示的是刚编辑的内容。
    for (const [lang, label, add] of [
        ["en", "File", "Add child"],
        ["zh", "文件", "新增子节点"],
    ]) {
        await mainRun(`localStorage.setItem("mypage-lang","${lang}")`);
        // 等宿主收到新页面的 load 回执，避免在导航中的旧子帧里执行脚本。
        await see(current + ` iframe[src*="lang=${lang}"]:not([inert])`);
        await until(
            () =>
                inside(`document.querySelector(".geMenubar")?.innerText.includes("${label}") &&
            document.querySelector(".geDiagramContainer")?.innerText.includes("车间交流柜")`).catch(() => false),
            "画板语言或最新图元文字丢失 " + lang,
        );
        assert.ok(await run(`document.querySelector(".context-menu")?.textContent.includes("${add}")`));
    }
    assert.ok((await read(drawing)).body.includes("车间交流柜"));
    assert.deepEqual(await versions(drawing), []);
    await click(save);
    console.log("通过 文档、导图和画板跟随语言切换并保留输入");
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
    const rootSelector = ".nb-root";
    const closeWindow = '[data-slot="titlebar"] [data-action="close"]';
    // 等文档写入时，画板图元可能正在输入，主窗口也可能刚出现新的接口草稿。
    delaySave(doc);
    await typeDoc("等待时校验其他编辑器 ");
    let newDraftAsked = false;
    dialog.showMessageBoxSync = () => {
        newDraftAsked = true;
        return 0;
    };
    app.quit();
    await Promise.race([
        waiting.promise,
        delay(3000).then(() => {
            throw Error("没有等待文档保存");
        }),
    ]);
    await open(drawing);
    await editShape("车间交流柜", "慢写期间图元输入");
    await mainRun("window.knock.setApiPrompt({title:'API',message:'新增草稿',cancel:'返回',discard:'放弃'})");
    finishSave();
    await until(() => newDraftAsked, "退出未确认新出现的 API 草稿");
    await mainRun("window.knock.setApiPrompt(null)");
    await until(() => run("!document.body.inert"), "取消退出未能恢复编辑");
    assert.ok((await read(drawing)).body.includes("慢写期间图元输入"));
    console.log("通过 退出等待期间保留画板输入和新增接口草稿");
    await open(doc);

    // 目录里先打开的文档完成保存后，另一篇笔记仍在等磁盘。此时新输入不能被批量关闭丢弃。
    await open(grid);
    delaySave(grid);
    await chooseView("列表");
    await click(closeWindow);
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
    await click(closeWindow);
    await Promise.race([
        waiting.promise,
        delay(3000).then(() => {
            throw Error("未等待原页写入");
        }),
    ]);
    await open(late);
    await see(current + " .ProseMirror");
    await typeDoc("关窗期间新开的文档");
    await see(current + " [data-save=dirty]");
    finishSave();
    await until(async () => (await lookup("关窗期间新开的文档")).includes(late), "新笔记输入丢失");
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
    await failing(() => click(closeWindow), "关闭笔记窗口未等待保存");
    const destination = join(base, "blocked");
    await failing(async () => assert.equal((await api("changeDataDir", destination)).ok, false), "迁移未等待保存");
    assert.equal(existsSync(destination), false);
    await failing(() => app.quit(), "退出未等待保存");
    rejectId = 0;
    await click(current + ' button[aria-label="重试保存"]');
    await until(async () => (await lookup("保留草稿")).includes(doc), "重试失败");
    console.log("通过 写入失败阻止关页、关闭窗口、迁移和退出，恢复后可重试");

    db.exec(`CREATE TRIGGER fail_geometry BEFORE INSERT ON settings WHEN NEW.key='notebook_window_state'
        BEGIN SELECT RAISE(FAIL,'模拟窗口位置写入失败'); END;`);
    await typeDoc("位置异常也要保存 ");
    await click(current + " .nb-heading");
    await see(renameField);
    await input("关窗交接记录");
    await click(closeWindow);
    await until(() => notebook.isDestroyed(), "保存后仍不能关闭窗口");
    db.exec("DROP TRIGGER fail_geometry");
    assert.ok((await read(doc)).body.includes("位置异常也要保存"));
    assert.deepEqual(await lookup("关窗交接记录"), [doc]);
    console.log("通过 窗口位置写入失败时先保存正文和正在编辑的标题");
    await openTool();
    assert.notEqual(notebook.id, firstWindow);
    assert.deepEqual(notebook.getSize(), notebookSize);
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
    assert.deepEqual((await api("notebookRead", pasted, firstVersion.id)).data.assets, [attachment]);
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
    console.log("通过 笔记附件粘贴、登记、重开及缺图时恢复历史");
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

    // 切区与删除工作区不接管独立窗口中的草稿。
    const switchWorkspace = async (name, id) => {
        await mainRun(
            'Array.from(document.querySelectorAll("aside button")).find(b=>b.innerText.startsWith(' +
                JSON.stringify(name) +
                ")).click()",
        );
        await until(async () => (await api("getWorkspaces")).data.activeId === id, "没有切换到" + name);
    };
    // 右键实际勾选同一笔记的三个入口，检查窗口间的双向刷新。
    const sidebarRows = "aside [role=listbox] [role=option]";
    const pinned = (selector, title) =>
        "Array.from(document.querySelectorAll(" +
        JSON.stringify(selector) +
        ")).find(e=>e.innerText.trim()===" +
        JSON.stringify(title) +
        ")";
    const toolbar = "[role=toolbar] button";
    const pinTitle = "等待期间打开";
    await run(
        find(treeRow(late)) +
            '.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:180,clientY:290}))',
    );
    await click("[data-slot=context-menu-sub-trigger]");
    await see("[role=menuitemcheckbox]");
    const targetLabels = await run(
        'Array.from(document.querySelectorAll("[role=menuitemcheckbox]"), e=>e.innerText.trim())',
    );
    assert.deepEqual(targetLabels, ["左侧快捷启动", "工程核对", "删除演练"]);
    for (const label of targetLabels) {
        const target = pinned("[role=menuitemcheckbox]", label);
        await run(target + ".click()");
        await until(() => run(target + '?.getAttribute("aria-checked")==="true"'), "固定失败 " + label);
    }
    await screenshot("pin-menu");
    await key("Escape");
    await key("Escape");
    await until(() => run('!document.querySelector("[role=menu]")'), "多选菜单未关闭");
    const inSidebar = pinned(sidebarRows, pinTitle);
    const inToolbar = pinned(toolbar, pinTitle);
    await until(() => mainRun("!!" + inSidebar + " && !!" + inToolbar), "未同步主窗两处入口");
    main.show();
    main.focus();
    await delay(180);
    writeFileSync(join(base, "shortcuts.png"), (await main.webContents.capturePage()).toPNG());
    await api("notebookChange", { action: "pin", id: sheet, workspaceId: null, value: true });
    const rename = (id, title) => api("notebookChange", { action: "rename", id, title });
    const retryCatalog = 'aside [role=alert] button[aria-label*="笔记目录读取失败"]';
    rejectMainList = true;
    await rename(late, "验证重试");
    await until(() => mainRun("!!" + find(retryCatalog)), "主窗口没有重试入口");
    assert.ok(await mainRun("!!" + inSidebar));
    rejectMainList = false;
    await mainRun(find(retryCatalog) + ".click()");
    await until(() => mainRun("!!" + pinned(sidebarRows, "验证重试")), "重试未恢复主窗目录");
    rejectMainList = true;
    await rename(late, pinTitle);
    await until(() => mainRun("!!" + find(retryCatalog)), "主窗口没有再次提示");
    rejectMainList = false;
    main.hide();
    main.show();
    main.focus();
    await until(() => mainRun("!!" + inSidebar + " && !" + find(retryCatalog)), "唤起主窗口未自动恢复目录");
    console.log("通过 主窗口目录读失败后保留列表，支持手动重试和唤起重试");
    await rename(sheet, "01 原料清单");
    await rename(late, "02 等待期间打开");
    const titles = () =>
        mainRun("Array.from(document.querySelectorAll(" + JSON.stringify(sidebarRows) + "),e=>e.innerText.trim())");
    await until(
        async () => (await titles()).join() === "01 原料清单,02 等待期间打开,普通启动项",
        "侧栏没有按标题排序或固定项覆盖了普通条目",
    );
    await until(() => mainRun("!!" + pinned(toolbar, "02 等待期间打开")), "工作区标题未同步");
    await mainRun('document.querySelector("button[aria-label=收起侧栏]").click()');
    const collapsed = 'aside [role=listbox] [role=option][aria-label="02 等待期间打开"]';
    await until(() => mainRun("!!" + find(collapsed)), "收起后缺少可访问标题");
    const launcherKey = (key) =>
        mainRun(
            'document.querySelector("aside [role=listbox]").dispatchEvent(new KeyboardEvent("keydown",{key:' +
                JSON.stringify(key) +
                ",bubbles:true,cancelable:true}))",
        );
    await mainRun('document.querySelector("aside [role=listbox]").focus()');
    await launcherKey("Home");
    await launcherKey("ArrowDown");
    await until(() => mainRun(find(collapsed) + '.getAttribute("aria-selected")==="true"'), "不能用键盘选中笔记");
    await launcherKey("Enter");
    await see(current + '[data-page-id="' + late + '"]');
    await mainRun('document.querySelector("button[aria-label=展开侧栏]").click()');
    await rename(sheet, "原料清单");
    await rename(late, pinTitle);
    await api("notebookChange", { action: "pin", id: sheet, workspaceId: null, value: false });
    await until(() => mainRun("!!" + inSidebar + " && !!" + inToolbar), "重命名后快捷入口未恢复");
    await open(sheet);
    console.log("通过 左栏笔记按标题置前、改名同步、折叠键盘打开和同编号普通条目共存");
    await mainRun(inSidebar + ".click()");
    await see(current + '[data-page-id="' + late + '"]');
    assert.equal(bookWindows().length, 1);
    await open(doc);
    await treeAction(late, "在右侧打开");
    await see('.nb-page[data-side="right"] .ProseMirror');
    await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: false });
    await run('document.querySelector(".nb-page[data-side=left] .ProseMirror").focus()');
    await see(current + '[data-side="left"]');
    main.focus();
    await until(() => main.isFocused(), "快捷栏未获得焦点");
    const before = await read(doc);
    const rightVersions = (await versions(late)).length;
    await mainRun(inSidebar + ".click()");
    await until(
        () => run(`document.hasFocus() && document.activeElement.closest(".nb-page")?.dataset.pageId==="${late}"`),
        "实际焦点没有进入右栏",
    );
    await input("仅右栏接收 ");
    await key("s", 2);
    await until(async () => (await versions(late)).length === rightVersions + 1, "Ctrl+S 未保存右栏");
    assert.ok((await read(late)).body.includes("仅右栏接收"));
    assert.equal((await read(doc)).body, before.body);
    await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    await click('button[aria-label="合并分栏"]');
    console.log("通过 固定入口选中右栏，键入和 Ctrl+S 仅作用于右栏");
    await switchWorkspace("删除演练", disposable);
    await until(() => mainRun("!!" + inToolbar), "没有在第二个工作区固定");
    await open(doc);
    await mainRun(inToolbar + ".click()");
    await see(current + '[data-page-id="' + late + '"]');
    await mainRun(
        inToolbar +
            '.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:365,clientY:90}))',
    );
    const unpin = pinned("[role=menuitem]", "取消固定");
    await until(() => mainRun("!!" + unpin), "工作区未提供取消固定");
    await mainRun(unpin + ".click()");
    await until(() => mainRun("!" + inToolbar + " && !!" + inSidebar), "取消工作区固定影响其他入口");
    const pins = async () => (await api("notebookList")).data.rows.find((n) => n.id === late).pins;
    assert.deepEqual(new Set(await pins()), new Set([null, ws]));
    await switchWorkspace("临时工作区", scratch);
    await until(() => mainRun("!!" + inSidebar), "临时工作区未显示全局入口");
    await open(sheet);
    main.focus();
    await until(() => mainRun("document.hasFocus() && !document.querySelector('[role=menu]')"), "主窗口未获得焦点");
    await mainRun(`(()=>{const input=document.querySelector("header input[role=combobox]");input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"等待期间");
        input.dispatchEvent(new Event("input",{bubbles:true}))})()`);
    const results = '[data-search-candidate][aria-label*="等待期间打开"]';
    await until(() => mainRun("!!" + find(results)), "临时工作区未查到全局笔记");
    assert.equal(await mainRun("document.querySelectorAll(" + JSON.stringify(results) + ").length"), 1);
    await mainRun(
        "Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations !== Infinity).map(a=>a.finished.catch(()=>{}))).then(()=>true)",
    );
    writeFileSync(join(base, "search.png"), (await main.webContents.capturePage()).toPNG());
    await mainRun(find(results) + ".click()");
    await see(current + '[data-page-id="' + late + '"]');
    await mainRun(
        inSidebar +
            '.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:95,clientY:320}))',
    );
    await until(() => mainRun("!!" + unpin), "左侧未提供取消固定");
    assert.deepEqual(await mainRun('Array.from(document.querySelectorAll("[role=menuitem]"), e=>e.innerText.trim())'), [
        "打开",
        "取消固定",
    ]);
    await mainRun(unpin + ".click()");
    await until(() => mainRun("!" + inSidebar), "仍显示取消固定的左侧入口");
    assert.deepEqual(await pins(), [ws]);
    await switchWorkspace("工程核对", ws);
    await until(() => mainRun("!!" + inToolbar), "取消左侧固定影响工作区入口");
    console.log("通过 多处勾选固定、跨区唯一搜索、两个快捷栏单独取消及打开定位");
    const pinTo = (workspaceId) => api("notebookChange", { id: late, action: "pin", workspaceId, value: true });
    await pinTo(disposable);
    await pinTo(null);
    rejectId = late;
    await typeDoc("删区保留笔记 ");
    await see(current + " [data-save=error]");
    const deleteZone = async () => {
        await mainRun(`Array.from(document.querySelectorAll("aside button")).find(b=>b.innerText.startsWith("删除演练"))
            .dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:80,clientY:180}))`);
        const del = pinned("[role=menuitem]", "删除");
        await until(() => mainRun("!!" + del), "未找到删除工作区");
        await mainRun(del + ".click()");
        await until(() => mainRun("!!" + find("[role=alertdialog]")), "未打开工作区确认框");
        assert.equal(await mainRun(find("[role=alertdialog]") + '.innerText.includes("永久删除 1 篇笔记")'), false);
        await mainRun(find('[data-slot="alert-dialog-action"]') + ".click()");
        await until(() => mainRun("!" + find("[role=alertdialog]")), "工作区确认框未关闭");
    };
    rejectDeletion = true;
    await deleteZone();
    assert.equal((await pins()).length, 3);
    rejectDeletion = false;
    await deleteZone();
    await until(async () => (await pins()).length === 2, "删区没有清理本区固定");
    assert.ok(await run(find(current + " .ProseMirror") + '.innerText.includes("删区保留笔记")'));
    rejectId = 0;
    await click(current + ' button[aria-label="重试保存"]');
    await until(async () => (await lookup("删区保留笔记")).includes(late), "删区后草稿无法保存");
    await treeAction(late, "移到回收站");
    await click('[data-slot="alert-dialog-action"]');
    await until(() => mainRun("!" + inSidebar + " && !" + inToolbar), "移到回收站仍有固定入口");
    assert.deepEqual(await pins(), []);
    assert.equal((await api("notebookChange", { action: "restore", id: late })).ok, true);
    assert.deepEqual(await pins(), []);
    await see(treeRow(late));
    await open(sheet);
    console.log("通过 删除工作区保留未保存草稿，回收站清理所有固定且还原后不重复出现");
    await switchWorkspace("临时工作区", scratch);
    await openTool();
    await see(current + '[data-page-id="' + sheet + '"]');
    await switchWorkspace("工程核对", ws);
    await open(doc);
    delaySave(doc);
    await typeDoc("退出等待 ");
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
    await switchWorkspace("临时工作区", scratch);
    await open(late);
    await typeDoc("等待期间的跨区输入 ");
    await see(current + " [data-save=dirty]");
    finishSave();
    await until(async () => lost || (await read(late)).body.includes("跨区输入"), "跨区退出漏存");
    assert.equal(lost, false);
    app.removeListener("will-quit", preventQuit);
    await switchWorkspace("工程核对", ws);
    console.log("通过 退出等待期间切换工作区、新开笔记保留输入");
    await open(doc);
    await typeDoc("退出保护 ");
    let quitting = false;
    app.once("will-quit", (event) => {
        event.preventDefault();
        quitting = true;
    });
    await mainRun("window.knock.setApiPrompt({title:'API',message:'退出确认',cancel:'返回',discard:'放弃'})");
    let confirmations = 0;
    dialog.showMessageBoxSync = () => {
        confirmations++;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
        return 1;
    };
    await run(`setTimeout(() => {
        document.querySelector(".nb-page[data-active=true] .ProseMirror").focus();
        document.execCommand("insertText",false,"确认期间输入");
    }, 140);true`);
    app.quit();
    app.quit();
    await until(() => quitting, "保存成功后未继续退出");
    const last = db.prepare("SELECT plain FROM notebook_content WHERE node_id=? AND archived=0").get(doc);
    assert.equal(confirmations, 1);
    assert.ok(last.plain.includes("退出保护") && last.plain.includes("确认期间输入"));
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
        const launcher = BrowserWindow.getAllWindows().find(
            (w) => !w.webContents.getURL().endsWith("notebook.html"),
        )?.webContents;
        if (launcher) writeFileSync(join(base, "main-failure.png"), (await launcher.capturePage()).toPNG());
        const contents = BrowserWindow.getAllWindows()[0]?.webContents;
        if (contents && !contents.isDestroyed()) {
            console.error(await contents.executeJavaScript("document.body.innerText.slice(-350)").catch(() => ""));
            writeFileSync(join(base, "failure.png"), (await contents.capturePage()).toPNG());
        }
        app.exit(1);
    });
