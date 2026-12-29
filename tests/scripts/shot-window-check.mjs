// pnpm exec electron tests/scripts/shot-window-check.mjs，短暂显示测试窗口。只使用独立数据目录和合成图。
import { app, BrowserWindow, clipboard, globalShortcut, nativeImage, screen, Tray, Menu } from "electron";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";

const root = resolve(import.meta.dirname, "../..");
const parent = join(root, "test-output");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(join(parent, "shot-windows-"));
const out = resolve(root, process.argv[2] || "out");
process.env.APPDATA = process.env.XDG_CONFIG_HOME = process.env.HOME = base;
const folder =
    process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Knock") : join(base, "Knock");
assert.ok(folder.startsWith(base));
mkdirSync(folder, { recursive: true });
app.setPath("userData", folder);
writeFileSync(join(folder, "data-location.json"), JSON.stringify({ dir: folder }));
const db = new Database(join(folder, "mypage.db"));
db.exec(
    "CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT OR REPLACE INTO settings VALUES('hotkey','alt-space'),('pinned','0'),('clipPasteWindow','5'),('menuLang','en')",
);
const config = { capture: "Control+Shift+X", detect: "window", cursor: false, directory: "", merge: true };
db.prepare("INSERT OR REPLACE INTO settings VALUES('shotConfig', ?)").run(
    JSON.stringify({ ...config, quick: "Control+Shift+O", paste: "Control+Shift+P" }),
);
db.close();

// 不接入系统快捷键和剪贴板。检查的是主进程接到贴图指令后的真实窗口行为。
const registered = new Set();
globalShortcut.register = (key) => {
    if (key === "Control+Shift+Z" || registered.has(key)) return false;
    registered.add(key);
    return true;
};
globalShortcut.unregister = (key) => registered.delete(key);
clipboard.readText = () => "";
let copied;
clipboard.writeImage = (image) => {
    copied = image.getSize();
};
clipboard.readImage = () => nativeImage.createFromBitmap(Buffer.alloc(640 * 360 * 4, 240), { width: 640, height: 360 });
let menu;
const setMenu = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function (value) {
    menu = value;
    return setMenu.call(this, value);
};

/** @param read 只查询本次启动创建的窗口。 @param label 失败时显示的条件。 @returns 观察到的第一个有效结果。 */
async function until(read, label) {
    for (let i = 0; i < 200; i++) {
        const result = await read();
        if (result) return result;
        await delay(50);
    }
    throw new Error(label);
}

/** @returns 所有隔离窗口检查完成后结束，断言失败时抛出错误。 */
async function check() {
    process.argv.push("--hidden");
    await import(pathToFileURL(join(out, "main", "index.js")).href);
    const main = await until(() => BrowserWindow.getAllWindows()[0], "主窗口未创建");
    assert.ok(!main.isVisible() && registered.has(config.capture));
    assert.equal(main.webContents.getURL(), "");
    const item = (name) => menu.items.find((entry) => entry.label === name);
    item("Text from image").click();
    const reader = await until(
        () => BrowserWindow.getAllWindows().find((w) => w !== main && w.isVisible()),
        "首次呼出前无法打开识字窗口",
    );
    reader.destroy();
    assert.equal(main.webContents.getURL(), "");
    clipboard.readText = () => "cold start";
    item("Settings").click();
    app.emit("second-instance");
    await until(
        () => main.webContents.getURL().endsWith("index.html") && !main.webContents.isLoadingMainFrame(),
        "主窗口未加载",
    );
    await until(
        () =>
            main.webContents.executeJavaScript(
                '!!document.querySelector("#search[data-clip]") && !!document.querySelector("[role=dialog]")',
            ),
        "首次呼出丢失设置或剪贴板素材",
    );
    console.log("通过 隐藏自启、独立识字、首次托盘设置和连续唤起");
    const invoke = (name, arg) =>
        main.webContents.executeJavaScript(`window.knock.invoke(${JSON.stringify(name)},${JSON.stringify(arg)})`);
    assert.equal((await invoke("getDataDir")).data.dir, folder);
    assert.equal((await invoke("setShotSettings", {})).error.kind, "bad-request");
    assert.equal((await invoke("shotPermission", "other")).error.kind, "bad-request");
    for (const action of ["quick", "paste"])
        assert.equal((await invoke("startShot", action)).error.kind, "bad-request");
    assert.deepEqual((await invoke("getShotSettings")).data, { config, conflict: false });
    assert.ok(registered.has(config.capture));
    assert.ok(!registered.has("Control+Shift+O") && !registered.has("Control+Shift+P"));
    assert.equal((await invoke("setShotSettings", { ...config, capture: "Control+Shift+Z" })).error.kind, "conflict");
    assert.ok(registered.has(config.capture));
    assert.ok((await invoke("setShotSettings", { ...config, capture: "" })).ok);
    assert.ok(!registered.has(config.capture));
    assert.ok((await invoke("setShotSettings", config)).ok && registered.has(config.capture));
    console.log("通过 仅注册截图快捷键，保留截图偏好，冲突、清除和重新设置正常");

    /** @returns 从图片识字窗口通过截图输出协议创建的合成贴图。 */
    async function createPin() {
        assert.ok((await invoke("startShot", "image")).ok);
        const image = BrowserWindow.getAllWindows().find((w) => w !== main);
        const result = await image.webContents.executeJavaScript(`(async () => {
            const {png} = await window.shot.invoke({op:"readClipboard"});
            return window.shot.invoke({op:"output", action:"pin", png});
        })()`);
        assert.ok(!result.error && !result.cancelled);
        image.destroy();
        return BrowserWindow.getAllWindows().find((w) => w !== main);
    }
    const pin = await createPin();
    assert.ok(pin.isVisible() && pin.isAlwaysOnTop());
    const act = (action) =>
        pin.webContents.executeJavaScript(`window.shot.invoke({op:"pinOutput",action:"${action}"})`);
    await act("copy");
    assert.deepEqual(copied, { width: 640, height: 360 });
    console.log("通过 贴图复制由主进程复用原图，设置入口拒绝无效值");
    for (const action of ["edit", "image"]) {
        const results = await Promise.all([act(action), act(action)]);
        assert.equal(results.filter((result) => result.cancelled).length, 1);
        assert.ok(results.every((result) => !result.error));
        assert.equal(BrowserWindow.getAllWindows().length, 3, "连续操作只打开一个目标窗口");
        const child = BrowserWindow.getAllWindows().find((w) => w !== main && w !== pin);
        assert.ok(child.isVisible() && !pin.isVisible());
        if (action === "edit") {
            const unsupported = await child.webContents.executeJavaScript(`(async()=>{
                const {start} = await window.shot.invoke({op:"init"});
                return window.shot.invoke({op:"output",action:"edit",png:start.view.png});
            })()`);
            assert.equal(unsupported.error, "failed", "普通输出不能发起贴图专用的重新标注");
            const invalid = await child.webContents.executeJavaScript(
                `window.shot.invoke({op:"output",action:"replace",png:new Uint8Array([137,80,78,71,...Array(30).fill(0)])})`,
            );
            assert.equal(invalid.error, "failed");
            assert.ok(!pin.isDestroyed() && child.isVisible(), "无效图片不能替换原贴图");
        }
        child.destroy();
        await until(() => pin.isVisible(), "子窗关闭后来源贴图未恢复");
    }
    console.log("通过 重新标注和识字暂时隐藏置顶来源，取消后恢复");
    pin.webContents.send("mp:shot-menu", "pass");
    const pass = () => pin.webContents.executeJavaScript("!!document.querySelector('.exit-pass')");
    await until(pass, "无法开启贴图穿透");
    screen.emit("display-metrics-changed", {}, screen.getPrimaryDisplay(), ["bounds"]);
    await until(async () => !(await pass()), "显示器边界变化后未恢复鼠标操作");
    console.log("通过 模拟显示器变化后解除穿透");
    main.showInactive();
    pin.show();
    pin.focus();
    await until(() => !main.isFocused(), "主窗没有失焦");
    menu.emit("menu-will-show");
    main.emit("blur");
    await delay(300);
    assert.ok(main.isVisible());
    menu.emit("menu-will-close");
    await until(() => !main.isVisible(), "托盘结束后未补做失焦隐藏");
    console.log("通过 托盘占用期间保留主窗，菜单关闭后补做失焦检查");
    pin.destroy();
    clipboard.readImage = () =>
        nativeImage.createFromBitmap(Buffer.alloc(64 * 20000 * 4, 240), { width: 64, height: 20000 });
    const tall = await createPin();
    let labels;
    // 检查真实菜单内容，不在系统指针下弹出菜单。
    Menu.prototype.popup = function () {
        labels = this.items.map((item) => item.label);
    };
    await tall.webContents.executeJavaScript('window.shot.invoke({op:"menu"})');
    assert.ok(
        labels.some((text) => text.includes("80%")),
        "应在菜单中提前显示可恢复的最大比例",
    );
    console.log("通过 长贴图恢复倍率在右键菜单内可见");
}

check()
    .then(() => app.exit(0))
    .catch((error) => {
        console.error(error);
        app.exit(1);
    });
