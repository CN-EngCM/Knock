// 先 pnpm build，再 pnpm exec electron tests/scripts/screenshot-check.cjs。
// 使用合成画面和独立会话验证真实构建产物。不抓取桌面、不注册全局键、不访问系统剪贴板。
const { app, BrowserWindow, ipcMain, nativeImage, session } = require("electron");
const { strict: assert } = require("node:assert");
const { join, resolve } = require("node:path");
const { mkdirSync } = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const qrcode = require("qrcode");
const root = resolve(__dirname, "../..");
const out = resolve(root, process.argv[2] || "out");
const storage = join(root, "test-output", "screenshot-check");
mkdirSync(storage, { recursive: true });
app.setPath("userData", storage);
app.on("window-all-closed", () => {});
const windows = new Map();
const urls = [];
const actions = [];
ipcMain.on("mp:get-theme-sync", (event) => {
    event.returnValue = "dark";
});
ipcMain.handle("mp:shot", (event, command) => {
    const item = windows.get(event.sender.id);
    if (command.op === "init")
        return { start: { view: item.view, mac: false, config: { merge: false, detect: "off" } } };
    if (command.op === "ready") item.ready = true;
    if (command.op === "cursor") return { point: { x: 3, y: 4 } };
    if (["output", "text", "url", "zoom"].includes(command.op)) actions.push(command);
    return {};
});

/** @param read 返回可用结果或假值的检查。 @param label 失败时显示的动作。 @returns 第一个有效结果。 */
async function until(read, label) {
    for (let i = 0; i < 200; i++) {
        const result = await read();
        if (result) return result;
        await delay(50);
    }
    throw new Error(label);
}

/** @param view 模拟的桌面、图片或贴图。 @returns 在隐藏窗口中执行界面操作的函数。 */
async function open(view) {
    const win = new BrowserWindow({
        show: false,
        frame: false,
        width: 800,
        height: 560,
        webPreferences: {
            preload: join(out, "preload/index.cjs"),
            additionalArguments: ["--knock-shot"],
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
        },
    });
    const wc = win.webContents;
    const item = { view, ready: false };
    windows.set(wc.id, item);
    await win.loadFile(join(out, "renderer/shot.html"));
    await until(() => item.ready, "截图窗口未就绪");
    assert.equal(await wc.executeJavaScript("typeof window.knock.invoke"), "undefined");
    return { win, run: (code) => wc.executeJavaScript(code, true) };
}

/** @param run 图片窗口的执行方法。 @param width 物理宽度。 @param height 物理高度。 @param paint 受控的绘图语句。 @returns 合成的 PNG 字节。 */
async function fixture(run, width, height, paint) {
    const url = await run(`(async()=>{
        const c=document.createElement('canvas');c.width=${width};c.height=${height};
        const g=c.getContext("2d");g.fillStyle="white";g.fillRect(0,0,c.width,c.height);
        ${paint}
        return c.toDataURL()
    })()`);
    return Buffer.from(url.split(",")[1], "base64");
}

/** @param png 测试图。 @param scale 屏幕缩放。 @param x 屏幕左边。 @returns 带虚拟桌面坐标的帧。 */
function frame(png, scale = 1, x = 0) {
    const { width, height } = nativeImage.createFromBuffer(png).getSize();
    return { bounds: { x, y: 0, width: width / scale, height: height / scale }, png, scale };
}

/** 在 Electron 内加载正式的预加载脚本和网页，网络请求一律拒绝并留作断言。 */
async function check() {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
        urls.push(details.url);
        callback({ cancel: true });
    });
    const source = await open({ mode: "image" });
    const line = await fixture(
        source.run,
        660,
        144,
        `g.fillStyle="#121922";g.font="34px system-ui";g.fillText("订单 AB12345 已完成",35,86);`,
    );
    const left = await fixture(source.run, 240, 240, `g.fillStyle="#ff0000";g.fillRect(0,0,240,240);`);
    const pixels = await fixture(source.run, 1600, 1120, 'g.fillStyle="#007663";g.fillRect(201,201,1,1);');
    const right = await fixture(source.run, 600, 360, `g.fillStyle="#0000ff";g.fillRect(0,0,600,360);`);
    const screen = {
        mode: "capture",
        index: 0,
        targets: [],
        group: "check",
        frames: [frame(left, 1, -240), frame(right, 1.5)],
    };
    const first = await open(screen),
        second = await open({ ...screen, index: 1 });
    const key = (page, key, ctrlKey = false) =>
        page.run(
            `window.dispatchEvent(new KeyboardEvent("keydown",{key:"${key}",ctrlKey:${ctrlKey},bubbles:true,cancelable:true}))`,
        );
    await key(first, "a", true);
    await until(() => first.run("!!document.querySelector('.shot-selection')"), "选中当前屏幕");
    await key(first, "a", true);
    await until(() => second.run("document.querySelector('.shot-selection')?.style.width==='640px'"), "跨屏选区未同步");
    await key(first, "Enter");
    const result = await until(() => actions.shift(), "没有复制跨屏图片");
    const image = nativeImage.createFromBuffer(Buffer.from(result.png));
    assert.deepEqual(image.getSize(), { width: 960, height: 360 });
    const pixel = (x) => Array.from(image.crop({ x, y: 100, width: 1, height: 1 }).toBitmap());
    assert.deepEqual(pixel(359), [0, 0, 255, 255]);
    assert.deepEqual(pixel(360), [255, 0, 0, 255]);
    first.win.destroy();
    second.win.destroy();
    console.log("通过：负坐标、100% 与 150% 混合缩放、跨窗同步、相邻像素无缝");
    const precise = await open({ ...screen, frames: [frame(pixels, 2)] });
    await precise.run(
        "document.querySelector('.shot-stage').dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:100.5,clientY:100.5}))",
    );
    await until(
        () => precise.run("document.querySelector('.shot-lens')?.textContent.includes('#007663')"),
        "放大镜丢失了奇数位置像素",
    );
    await key(precise, "c");
    assert.equal((await until(() => actions.shift(), "没有复制颜色")).text, "#007663");
    precise.win.destroy();
    console.log("通过：200% 缩放时放大镜与取色能命中第 201 个物理坐标");

    const alpha = await fixture(
        source.run,
        320,
        150,
        `
        g.clearRect(0,0,320,150);g.fillStyle="black";
        for(let x=0;x<320;x+=5)g.fillRect(x,0,1,150);`,
    );
    const edit = await open({ mode: "edit", png: alpha });
    const input = edit.win.webContents.debugger;
    input.attach("1.3");
    const pos = await edit.run("document.querySelector('.shot-stage').getBoundingClientRect().toJSON()");
    const pointer = (type, x, y) =>
        input.sendCommand("Input.dispatchMouseEvent", {
            type,
            x: x + pos.x,
            y: y + pos.y,
            button: "left",
            buttons: type === "mouseReleased" ? 0 : 1,
        });
    await edit.run("document.querySelector('[data-pen=mosaic]').click()");
    await pointer("mousePressed", 10, 10);
    await pointer("mouseMoved", 220, 115);
    await pointer("mouseReleased", 220, 115);
    const alphaValues = await edit.run(
        `Array.from(document.querySelector('.shot-preview canvas').getContext('2d').getImageData(40,50,60,1).data).filter((_,i)=>i%4===3)`,
    );
    assert.ok(Math.max(...alphaValues) - Math.min(...alphaValues) < 64, "马赛克中仍能看到透明图上的原始条纹");
    const original = await edit.run("document.querySelector('.shot-preview canvas').toDataURL()");
    await edit.run("document.querySelector('[data-pen=number]').click()");
    for (let i = 0; i < 2; i++) {
        await pointer("mousePressed", 260, 58);
        await pointer("mouseReleased", 260, 58);
    }
    const doubleClick = await until(() => actions.shift(), "选中序号工具时双击未复制");
    assert.equal(doubleClick.action, "copy");
    assert.deepEqual(
        nativeImage.createFromBuffer(Buffer.from(doubleClick.png)).toBitmap(),
        nativeImage.createFromDataURL(original).toBitmap(),
    );
    edit.win.destroy();
    console.log("通过：透明图打码覆盖原像素，双击完成不增加额外标注");
    const reader = await open({ mode: "image", png: line });
    const text = await until(() => reader.run("document.querySelector('textarea')?.value"), "离线 OCR 无结果");
    assert.match(text, /AB12345/);
    assert.match(text, /订单/);
    assert.match(text, /已完成/);
    reader.win.destroy();
    const serial = "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
    const wide = await fixture(
        source.run,
        2560,
        280,
        `g.fillStyle="black";g.font="34px Arial";g.fillText("${serial}",1200,70);g.fillText("${serial}",60,185);`,
    );
    const spread = await open({ mode: "image", png: wide });
    const codes = await until(() => spread.run("document.querySelector('textarea')?.value"), "跨分片文字未识别");
    assert.deepEqual(codes.split("\n"), [serial, serial]);
    spread.win.destroy();
    console.log("通过：同一编号横跨分片边界时没有重复字符");
    const pin = await open({ mode: "pin", png: line });
    const firstDigit = text.indexOf("123");
    const positions = await until(
        () =>
            pin.run(`(()=>{
        const boxes=document.querySelectorAll("[data-glyph]");
        if(boxes.length<${firstDigit + 3})return null;
        return [${firstDigit},${firstDigit + 2}].map(i=>{
            const box=boxes[i].getBoundingClientRect();
            return {x:box.left+box.width/2,y:box.top+box.height/2};
        });
    })()`),
        "贴图文字坐标缺失",
    );
    // 只在隐藏的隔离窗口中模拟鼠标，系统光标保持原位。
    const debug = pin.win.webContents.debugger;
    debug.attach("1.3");
    await debug.sendCommand("Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        buttons: 1,
        ...positions[0],
    });
    await debug.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        button: "left",
        buttons: 1,
        ...positions[1],
    });
    await debug.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        button: "left",
        buttons: 0,
        ...positions[1],
    });
    await until(() => pin.run("document.querySelectorAll('[data-selected=true]').length===3"), "贴图逐字划选失败");
    await pin.run("window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyC',ctrlKey:true}))");
    assert.equal((await until(() => actions.shift(), "贴图未复制")).text, "123");
    console.log("通过：贴图从 AB12345 中只划选并复制 123");
    const ratio = (await pin.run("devicePixelRatio")) === 1.5 ? 2 : 1.5;
    // 隐藏窗口不切换真实屏幕，只替换本页读到的屏幕比例。
    const logicalWidth = await pin.run(`(()=>{
        Object.defineProperty(window,"devicePixelRatio",{value:${ratio},configurable:true});
        return innerWidth;
    })()`);
    await pin.run(
        `document.querySelector(".shot-pin").dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:-120}))`,
    );
    const enlarged = await until(() => actions.shift(), "贴图跨屏后无法缩放");
    assert.equal(enlarged.op, "zoom");
    assert.equal(Math.round((660 * enlarged.factor) / ratio), Math.round(logicalWidth * 1.12));
    pin.win.webContents.send("mp:shot-menu", "reset");
    assert.equal((await until(() => actions.shift(), "贴图不能恢复原始大小")).factor, 1);
    pin.win.destroy();
    console.log("通过：切换模拟屏幕比例后贴图放大 12%，恢复后按原图像素计算");
    const quick = await open({ ...screen, mode: "quick", frames: [frame(line)] });
    await key(quick, "a", true);
    const copied = await until(() => actions.shift(), "快捷识字没有复制");
    assert.equal(copied.text, text);
    quick.win.destroy();
    const dark = await fixture(source.run, 200, 50, "g.fillStyle='black';g.fillRect(0,0,200,50);");
    const blank = await open({ ...screen, mode: "quick", frames: [frame(dark)] });
    await key(blank, "a", true);
    await until(
        () => blank.run("document.querySelector('[role=status]')?.textContent.match(/未识别|No text/)?.[0]"),
        "空图未提示",
    );
    assert.equal(actions.length, 0);
    blank.win.destroy();
    console.log("通过：离线混排识字、快捷复制、空图保留原剪贴板");
    const code = await qrcode.toBuffer("https://example.org/knock", { width: 300 });
    const scan = await open({ ...screen, frames: [frame(code)] });
    await key(scan, "a", true);
    await until(() => scan.run("!!document.querySelector('[data-action=code]')"), "二维码未识别");
    await scan.run("document.querySelector('[data-action=code]').click()");
    assert.equal(await scan.run("document.querySelector('.shot-code')?.textContent"), "https://example.org/knock");
    assert.equal(actions.length, 0);
    scan.win.destroy();
    // EAN-13 测试值 4006381333931，每个模块绘制为 3 像素的竖条。
    const bars = await fixture(
        source.run,
        360,
        155,
        `
        const bits="10100011010100111010111101111010001001011001101010100001010000101000010111010010000101100110101";
        g.fillStyle="black";
        for(let i=0;i<bits.length;i++)if(bits[i]==="1")g.fillRect(36+i*3,15,3,125);
    `,
    );
    const barcode = await open({ ...screen, frames: [frame(bars)] });
    await key(barcode, "a", true);
    await until(() => barcode.run("!!document.querySelector('[data-action=code]')"), "EAN-13 未识别");
    await barcode.run("document.querySelector('[data-action=code]').click()");
    await until(
        () => barcode.run("document.querySelector('.shot-code')?.textContent==='4006381333931'"),
        "条码内容错误",
    );
    assert.deepEqual(urls, []);
    console.log("通过：二维码与条形码显示结果，不自动打开网址，整个检查没有外网请求");
}

app.whenReady()
    .then(check)
    .then(() => app.exit(0))
    .catch((error) => {
        console.error(error);
        app.exit(1);
    });
