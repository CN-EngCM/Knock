// node tests/scripts/notebook-check.cjs。只在新建的 test-output 子目录中操作，并且不启动主窗口。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");

/** 为数据库模块指定临时路径，使用与应用相同的 Electron ABI。 */
async function run() {
    const base = path.join(root, "test-output");
    fs.mkdirSync(base, { recursive: true });
    const dir = fs.mkdtempSync(path.join(base, "notebook-"));
    const grid = path.join(dir, "grid.cjs");
    await require("esbuild").build({
        stdin: {
            contents:
                'export * from "./src/renderer/src/tools/notebook/gridData"; export {PropertyKind} from "@react-fancy-grid/core/grid"',
            resolveDir: root,
        },
        outfile: grid,
        bundle: true,
        platform: "node",
        format: "cjs",
        external: ["react", "react-dom"],
    });
    verifyGrid(require(grid));
    const editor = path.join(dir, "editor.cjs");
    await require("esbuild").build({
        entryPoints: [path.join(root, "src/renderer/src/tools/notebook/editor.ts")],
        outfile: editor,
        bundle: true,
        platform: "node",
        format: "cjs",
    });
    await verifyPreview(editor);
    const file = path.join(dir, "fixture.cjs");
    await require("esbuild").build({
        stdin: {
            contents: `export * from "./notebook";export * from "./notebookFiles";export * from "./workspaces";export * from "./notebookSchemas";export * from "./util/dataLocation";export {default as db} from "./db"`,
            resolveDir: path.join(root, "src/main/server"),
        },
        outfile: file,
        bundle: true,
        platform: "node",
        format: "cjs",
        packages: "external",
        plugins: [
            {
                name: "isolated",
                setup(builder) {
                    builder.onLoad({ filter: /[\\/]dataDir\.ts$/ }, () => ({
                        contents: "export const dataDir=()=>__dirname",
                    }));
                },
            },
        ],
    });
    const child = spawnSync(require("electron"), [__filename, file], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", APPDATA: dir, HOME: dir, XDG_CONFIG_HOME: dir },
        windowsHide: true,
        stdio: "inherit",
    });
    process.exitCode = child.status ?? 1;
}

/** @param editor 使用内存中的附件响应，检查并发粘贴的地址在关页时全部失效。 */
async function verifyPreview(editor) {
    let reads = 0;
    const file = { id: "photo", name: "图片.png", mime: "image/png" };
    global.window = {
        knock: {
            async invoke(method) {
                assert.equal(method, "notebookFile");
                reads++;
                return { ok: true, data: { file, bytes: new Uint8Array([1]) } };
            },
        },
    };
    const { createFiles, assetPrefix } = require(editor);
    delete global.window;
    const files = createFiles([]);
    const ref = assetPrefix + file.id;
    assert.deepEqual(await Promise.all([files.include(ref), files.include(ref)]), [true, true]);
    assert.equal(reads, 1);
    const url = files.resolve(ref);
    const { resolveObjectURL } = require("node:buffer");
    assert.ok(resolveObjectURL(url));
    files.dispose();
    assert.equal(resolveObjectURL(url), undefined);
    console.log("通过 并发粘贴共用一次图片读取，关闭后释放预览");
}

/** @param grid 与编辑器相同的整列转换函数。 */
function verifyGrid(grid) {
    const { PropertyKind: P, newTable, newField, convertField, repairViews } = grid;
    const table = newTable("记录", (key) => key);
    const status = () => table.fields.find((f) => f.key === "status");
    const original = structuredClone(status());
    assert.ok(convertField(table, "status", P.MultiSelect));
    repairViews(table, "status");
    assert.deepEqual(status(), { ...original, kind: P.MultiSelect });
    assert.equal(table.views.find((v) => v.id === "board").groupBy.key, "status");
    table.rows = [{ id: "A", status: ["pending", "done"] }];
    assert.equal(convertField(table, "status", P.Select), false);
    table.rows[0].status = ["done"];
    assert.ok(convertField(table, "status", P.Select));
    assert.equal(table.rows[0].status, "done");
    assert.deepEqual(status(), original);
    table.fields.push(newField("code", "编号", P.Text));
    for (const invalid of ["9007199254740993", "9007199254740992", "0123", "1.00000000000000001"]) {
        table.rows = [
            { id: "A", code: "32" },
            { id: "B", code: invalid },
        ];
        assert.equal(convertField(table, "code", P.Number), false);
        assert.deepEqual(
            table.rows.map((r) => r.code),
            ["32", invalid],
        );
    }
    table.rows = [{ id: "A", code: "2026-02-30" }];
    assert.equal(convertField(table, "code", P.Date), false);
    table.rows[0].code = "2026-03-02";
    assert.ok(convertField(table, "code", P.Date));
    assert.equal(table.rows[0].code, "2026-03-02");
    assert.ok(convertField(table, "code", P.Text));
    table.rows[0].code = "12.5";
    assert.ok(convertField(table, "code", P.Number));
    assert.equal(table.rows[0].code, 12.5);
    console.log("通过 多维表格无损转换、选项和视图设置保留");
}

/** @param file 隔离目录内刚构建的主进程模块。 */
async function verify(file) {
    const n = require(file),
        db = n.db;
    const dir = path.dirname(file);
    assert.equal(path.dirname(db.name), dir);
    const get = (r) => {
        assert.equal(r.ok, true, JSON.stringify(r.error));
        return r.data;
    };
    n.ensureSeeded();
    const w = get(n.createWorkspace("产线甲", dir)).id,
        b = get(n.createWorkspace("产线乙", dir)).id;
    const change = (action, id, fields = {}) => n.changeEntry(n.bookAction.parse({ action, id, ...fields }));
    const create = (title, kind = "document", parentId = null) => get(change("create", 0, { kind, title, parentId }));
    const read = (id) => get(n.readEntry(id));
    const entries = () => get(n.listEntries()).rows;
    const pin = (id, workspaceId, value = true) => get(change("pin", id, { workspaceId, value }));
    const entry = (id) => entries().find((r) => r.id === id);
    const folder = create("设备", "folder"),
        nested = create("分组", "folder", folder);
    const doc = create("点表", "document", nested),
        other = create("点表"),
        chart = create("控制系统", "drawing");
    get(n.setActiveWorkspace(b));
    assert.equal(read(doc).revision, 0);
    assert.deepEqual(
        get(n.listEntries()).targets.map((row) => row.id),
        [w, b],
    );
    assert.equal(change("move", doc, { parentId: other, beforeId: null }).ok, false);
    assert.equal(change("move", folder, { parentId: nested, beforeId: null }).ok, false);
    const collision = create("点表", "sheet", nested);
    assert.equal(entry(collision).title, "点表 2");
    assert.equal(change("rename", collision, { title: "点表" }).error.reason, "duplicate");
    get(change("move", collision, { parentId: nested, beforeId: doc }));
    assert.ok(entry(collision).position < entry(doc).position);
    get(change("favorite", doc, { value: true }));
    pin(doc, null);
    pin(doc, w);
    pin(doc, b);
    pin(doc, null);
    assert.deepEqual(new Set(entry(doc).pins), new Set([null, w, b]));
    assert.equal(entry(doc).pins.length, 3);
    pin(doc, w, false);
    assert.deepEqual(new Set(entry(doc).pins), new Set([null, b]));
    assert.equal(change("pin", folder, { workspaceId: null, value: true }).ok, false);
    const temp = db.prepare("SELECT id FROM workspaces WHERE builtin=1").get().id;
    get(n.setActiveWorkspace(temp));
    const tmp = create("共享文档");
    assert.equal(entry(doc).favorite, true);
    assert.equal(change("pin", tmp, { workspaceId: temp, value: true }).ok, false);
    const bytes = Buffer.from("photo");
    const photo = get(await n.uploadBookFile({ name: "温度.png", mime: "image/png", bytes }));
    assert.equal((await n.readBookFile(photo.id)).ok, true);
    const original = path.join(dir, n.BOOK_ASSETS_NAME, photo.id);
    const write = (text, manual, options = {}) =>
        n.saveEntry(
            n.bookWrite.parse({
                id: doc,
                revision: read(options.id ?? doc).revision,
                text,
                manual,
                links: [chart],
                inline: [chart],
                body: JSON.stringify({
                    kind: "document",
                    version: 1,
                    data: [
                        { type: "paragraph", content: [{ type: "text", text }] },
                        { type: "image", props: { url: "mpimg://notebook/" + photo.id } },
                    ],
                }),
                ...options,
            }),
        );
    get(write("附件共用", false, { id: other, links: [doc], inline: [] }));
    assert.deepEqual(read(other).links, [doc]);
    assert.deepEqual(read(other).assets, [photo]);
    get(change("trash", other));
    assert.equal(
        write("附件失效", false, {
            body: JSON.stringify({
                version: 1,
                kind: "document",
                data: [{ type: "file", props: { url: "mpimg://notebook/invalid" } }],
            }),
        }).error.reason,
        "attachment",
    );
    const url = "mpimg://notebook/" + photo.id;
    const refs = (kind, data) => n.bookAttachments(kind, JSON.stringify({ kind, version: 1, data }));
    assert.deepEqual(refs("document", [{ type: "paragraph", content: [{ type: "text", text: url }] }]), []);
    assert.deepEqual(refs("mind", { nodeData: { id: "N1", topic: "节点", children: [{ image: { url } }] } }), [
        photo.id,
    ]);
    assert.deepEqual(
        refs("sheet", {
            sheetOrder: ["s"],
            sheets: { s: {} },
            resources: [
                { name: "SHEET_DRAWING_PLUGIN", data: JSON.stringify({ s: { data: { pic: { source: url } } } }) },
            ],
        }),
        [photo.id],
    );
    assert.deepEqual(
        refs("grid", {
            active: "t",
            tables: [
                {
                    id: "t",
                    name: "清单",
                    fields: [{ key: "f", kind: "file" }],
                    current: "v",
                    views: [{ id: "v" }],
                    rows: [{ id: "a", f: [{ id: url, name: "图" }] }],
                },
            ],
        }),
        [photo.id],
    );
    for (const body of [
        "null",
        "{",
        JSON.stringify({ kind: "document", version: 1, data: {} }),
        JSON.stringify({ kind: "mind", version: 1, data: {} }),
    ]) {
        assert.equal(write("损坏的快照", true, { body }).ok, false);
    }
    get(change("archive", doc, { revision: 0 }));
    assert.equal(get(n.versions(doc)).length, 0);
    const saved = get(write("温度 PLC_1", false, { links: [chart, chart], inline: [chart, doc] }));
    assert.deepEqual(saved.assets, [photo]);
    assert.deepEqual(saved.links, [chart]);
    assert.deepEqual(saved.inline, [chart]);
    assert.equal(write("旧稿", true, { revision: 0 }).error.reason, "revision");
    assert.deepEqual(get(n.searchEntries("温")), [doc]);
    assert.deepEqual(get(n.searchEntries("plc_1")), [doc]);
    get(n.setActiveWorkspace(w));
    assert.deepEqual(get(n.searchEntries("PLC")), [doc]);
    assert.deepEqual(entry(doc).links, [chart]);
    const history = () => get(n.versions(doc));
    assert.equal(history().length, 0);
    const initialNow = Date.now;
    let time = initialNow();
    Date.now = () => time;
    time += 15 * 60000;
    n.maintainNotebook();
    assert.equal(history().length, 1);
    const old = history()[0].id;
    n.maintainNotebook(true);
    assert.deepEqual(read(doc).assets, [photo]);
    assert.deepEqual(get(n.readEntry(doc, old)).assets, [photo]);
    get(write("温度 PLC_1", true));
    assert.equal(history().length, 1);
    const duplicate = get(change("copy", doc, { title: "点表副本" }));
    assert.equal(read(duplicate).assets[0].id, photo.id);
    assert.ok(!entry(duplicate).pins.length && !entry(duplicate).favorite);
    assert.equal(get(n.versions(duplicate)).length, 0);
    get(
        write("第二版", false, {
            body: JSON.stringify({
                kind: "document",
                version: 1,
                data: [{ type: "paragraph", content: [{ type: "text", text: "第二版" }] }],
            }),
        }),
    );
    get(change("recover", doc, { versionId: old, revision: read(doc).revision }));
    assert.ok(read(doc).body.includes("PLC_1"));
    assert.ok(get(n.readEntry(doc, history()[0].id)).body.includes("第二版"));
    for (let i = 0; i < 52; i++) {
        time++;
        get(write("数据" + i, true));
    }
    assert.equal(history().length, 50);
    get(change("trash", folder));
    assert.ok(entry(doc).trashId === folder && entry(duplicate).trashId === folder);
    assert.deepEqual(entry(doc).pins, []);
    assert.equal(n.readEntry(doc).ok, false);
    assert.deepEqual(get(n.searchEntries("数据")), []);
    create("设备", "folder");
    get(change("restore", folder));
    assert.equal(entry(folder).title, "设备 2");
    assert.deepEqual(entry(doc).pins, []);
    assert.equal(entry(doc).parentId, nested);
    get(change("trash", doc));
    get(change("trash", folder));
    get(change("restore", doc));
    assert.equal(entry(doc).parentId, null);
    time += 29 * 86400000;
    n.maintainNotebook();
    assert.ok(entry(folder));
    time += 86400000;
    n.maintainNotebook();
    assert.equal(entry(folder), undefined);
    assert.ok(fs.existsSync(original));
    assert.deepEqual(Array.from(get(await n.readBookFile(photo.id)).bytes), Array.from(bytes));
    const archive = path.join(dir, "copy");
    const oldDir = path.join(dir, "migration-input");
    fs.mkdirSync(oldDir);
    await db.backup(path.join(oldDir, n.DB_NAME));
    fs.cpSync(path.join(dir, n.BOOK_ASSETS_NAME), path.join(oldDir, n.BOOK_ASSETS_NAME), { recursive: true });
    n.migrateDataFiles(oldDir, archive);
    assert.equal(fs.existsSync(path.join(oldDir, n.BOOK_ASSETS_NAME)), false);
    assert.ok(fs.existsSync(path.join(archive, n.BOOK_ASSETS_NAME, photo.id)));
    get(change("trash", doc));
    time += 30 * 86400000;
    n.maintainNotebook();
    // 运行时其他页面的撤销栈仍可能使用该文件。启动时没有存活的编辑器。
    assert.ok((await n.readBookFile(photo.id)).ok);
    n.maintainNotebook(true);
    assert.ok(!(await n.readBookFile(photo.id)).ok);
    const newFile = get(await n.uploadBookFile({ name: "记录.txt", mime: "text/plain", bytes }));
    get(
        write("保留附件", true, {
            id: tmp,
            revision: 0,
            inline: [],
            links: [chart],
            body: JSON.stringify({
                version: 1,
                kind: "document",
                data: [{ type: "file", props: { url: "mpimg://notebook/" + newFile.id } }],
            }),
        }),
    );
    pin(tmp, w);
    pin(tmp, b);
    pin(tmp, null);
    get(n.deleteWorkspace(w));
    assert.deepEqual(new Set(entry(tmp).pins), new Set([b, null]));
    assert.deepEqual(read(tmp).assets, [newFile]);
    assert.deepEqual(read(tmp).links, [chart]);
    assert.equal(get(n.versions(tmp)).length, 1);
    assert.equal(change("pin", tmp, { workspaceId: w, value: true }).ok, false);
    assert.deepEqual(
        get(n.listEntries()).targets.map((row) => row.id),
        [b],
    );
    n.maintainNotebook(true);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    assert.equal(db.pragma("quick_check")[0].quick_check, "ok");
    await new Promise((done) => setTimeout(done, 170));
    assert.equal(fs.existsSync(original), false);
    assert.equal(fs.existsSync(path.join(dir, n.BOOK_ASSETS_NAME, newFile.id)), true);
    db.close();
    for (const result of [
        await n.readBookFile(photo.id),
        await n.openBookFile(photo.id),
        await n.uploadBookFile({ name: "空", mime: "", bytes }),
    ]) {
        assert.equal(result.ok, false);
        assert.equal(result.error.kind, "notebook");
    }
    console.log("全局笔记、多处固定、删区保留、检索、版本、回收站和附件检查通过");
}
if (process.versions.electron) void verify(process.argv[2]);
else void run();
