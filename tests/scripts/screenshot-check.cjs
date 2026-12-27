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
ipcMain.handle("mp:shot", async (event, command) => {
    const item = windows.get(event.sender.id);
    if (command.op === "init") {
        const source = item.view;
        const view = source.frames
            ? {
                  ...source,
                  png: source.frames[source.index].png,
                  bitmap: source.frames[source.index].bitmap,
                  frames: source.frames.map(({ bounds, scale }) => ({ bounds, scale })),
              }
            : source;
        return { start: { view, mac: false, config: { merge: false, detect: "off" } } };
    }
    if (command.op === "screen") {
        item.requests.push(command.index);
        const { png, bitmap } = item.view.frames[command.index];
        return { png, bitmap };
    }
    if (command.op === "frame") return { frames: [await item.sample(command.scroll)] };
    if (command.op === "pass") return command.value ? { point: { x: 300, y: 4 } } : {};
    if (command.op === "finish" || command.op === "pinOutput") actions.push(command);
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
    const item = { view, ready: false, requests: [] };
    const id = wc.id;
    windows.set(id, item);
    win.once("closed", () => windows.delete(id));
    await win.loadFile(join(out, "renderer/shot.html"));
    await until(() => item.ready, "截图窗口未就绪");
    assert.equal(await wc.executeJavaScript("typeof window.knock.invoke"), "undefined");
    return { win, item, run: (code) => wc.executeJavaScript(code, true) };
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

/** @param png 不透明的合成图。 @param scale 屏幕缩放。 @returns 与 Windows 原生截图通路一致的位图帧。 */
function bitmapFrame(png, scale = 1) {
    const image = nativeImage.createFromBuffer(png);
    const { width, height } = image.getSize();
    return {
        bounds: { x: 0, y: 0, width: width / scale, height: height / scale },
        scale,
        bitmap: { width, height, bgra: image.toBitmap() },
    };
}

/** @param page 隐藏的测试窗口。 @returns 单击指定的窗口内坐标，不移动系统鼠标。 */
function mouse(page) {
    const input = page.win.webContents.debugger;
    input.attach("1.3");
    return async (x, y, timestamp = Date.now() / 1000) => {
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
            await input.sendCommand("Input.dispatchMouseEvent", {
                type,
                x,
                y,
                timestamp,
                button: "left",
                buttons: type === "mousePressed" ? 1 : 0,
            });
            await delay(22);
        }
    };
}

/** @param run 生成样图的窗口。 @param key 模拟键盘事件。 @returns 核对模拟窗口和物理像素边界。 */
async function checkBounds(run, key) {
    const png = await fixture(run, 800, 560, 'g.fillStyle="#228844";g.fillRect(0,0,800,560)');
    const screen = {
        mode: "capture",
        index: 0,
        group: "edges",
        frames: [frame(png)],
        targets: [{ x: -100, y: 0, width: 740, height: 330, handle: 1 }],
    };
    const page = await open(screen);
    const click = mouse(page);
    await until(() => page.run("!!document.querySelector('.shot-selection')"), "未命中窗口");
    await click(110, 90);
    await key(page, "ArrowLeft");
    await key(page, "Enter");
    const result = await until(() => actions.shift(), "没有导出裁剪画面");
    const image = nativeImage.createFromBuffer(Buffer.from(result.png));
    assert.deepEqual(image.getSize(), { width: 640, height: 330 });
    assert.equal(image.toBitmap()[3], 255);
    page.win.destroy();
    console.log("通过：移出屏幕的窗口裁到可见范围，左移不跳动");

    const staggered = await open({
        ...screen,
        frames: [frame(png), { ...frame(png), bounds: { x: -800, y: 360, width: 800, height: 560 } }],
    });
    await until(() => staggered.run("!!document.querySelector('.shot-selection')"), "未命中错位屏窗口");
    await mouse(staggered)(110, 90);
    await key(staggered, "ArrowLeft");
    await key(staggered, "Enter");
    const clipped = await until(() => actions.shift(), "错位屏未交付选区");
    assert.deepEqual(nativeImage.createFromBuffer(Buffer.from(clipped.png)).getSize(), { width: 640, height: 330 });
    assert.deepEqual(staggered.item.requests, []);
    staggered.win.destroy();
    console.log("通过：错位双屏之间的空隙不计入选区");

    const stripes = await fixture(
        run,
        1366,
        768,
        'for(let x=0;x<1366;x++){g.fillStyle=x%2?"#111111":"#eeeeee";g.fillRect(x,0,1,768)}',
    );
    const scaled = await open({
        ...screen,
        frames: [{ png: stripes, bounds: { x: 0, y: 0, width: 1093, height: 614 }, scale: 1.25 }],
        targets: [{ x: 102, y: 102, width: 600, height: 400, handle: 1 }],
    });
    await mouse(scaled)(350, 255);
    await until(() => scaled.run("!!document.querySelector('.shot-selection[data-chosen=true]')"), "分数缩放未选中");
    await key(scaled, "Enter");
    const crop = nativeImage.createFromBuffer(
        Buffer.from((await until(() => actions.shift(), "没有导出分数缩放画面")).png),
    );
    assert.deepEqual(crop.getSize(), { width: 750, height: 500 });
    assert.equal(crop.toBitmap()[0], 238, "首列应与区域采样一样从物理坐标 128 开始");
    scaled.win.destroy();
    console.log("通过：125% 缩放时首帧起点与滚动采样一致");
}

/** @param run 生成样图的窗口。 @param key 模拟窗口内按键。 @returns 双击交付的图片必须包含刚才输入的每一行。 */
async function checkText(run, key) {
    const png = await fixture(run, 800, 560, "");
    const page = await open({ mode: "capture", index: 0, group: "type", frames: [frame(png)], targets: [] });
    const click = mouse(page);
    await key(page, "a", true);
    await until(() => page.run("!!document.querySelector('[data-pen=text]')"), "文字工具未就绪");
    await page.run("document.querySelector('[data-pen=text]').click()");
    await click(100, 60);
    await until(() => page.run("!!document.querySelector('.shot-text')"), "未开始输入文字");
    await page.run(
        `document.querySelector('.shot-text').value="ABCDEFGHI JKLMNOPQR STUVWXYZ 0123456789 ".repeat(2)+"\\nNOTE"`,
    );
    // 隐藏窗口调度可能被系统降速，显式传入双击事件的发生时间。
    const at = Date.now() / 1000 + 0.5;
    await click(345, 250, at);
    await click(345, 250, at + 0.15);
    const copy = await until(() => actions.shift(), "双击后未复制");
    assert.equal(copy.action, "copy");
    const data = nativeImage.createFromBuffer(Buffer.from(copy.png)).toBitmap();
    const painted = (top, bottom) => data.subarray(800 * top * 4, 800 * bottom * 4).some((byte) => byte !== 255);
    assert.ok(painted(60, 82) && painted(83, 105) && painted(106, 128), "导出应保留自动换行和手动换行");
    page.win.destroy();
    console.log("通过：直接双击导出保留文字、自动换行和手动换行");
}

/** @param run 合成列表样图的窗口。 @param key 模拟按键。 @param horizontal 横向滚动时将列表转置。 @returns 正文每次滚动五行，最后一帧延迟到点击完成后返回。 */
async function checkLong(run, key, horizontal) {
    const paint = (offset) =>
        fixture(
            run,
            horizontal ? 1200 : 620,
            horizontal ? 620 : 1200,
            `
        if(${horizontal})g.transform(0,1,1,0,0,0);
        g.fillStyle="#181818";g.font="13px monospace";
        for(let y=0;y<1200;y+=20){const i=y/20+${offset};g.fillText("No."+i+" sample "+(i*71723)+" product code: "+(i*4951)+"  "+(i*1276)+" ms",25,y+15)}`,
        );
    const [first, second, last] = await Promise.all([paint(0), paint(5), paint(10)]);
    const makeFrame = horizontal ? bitmapFrame : frame;
    const page = await open({ mode: "capture", index: 0, group: "list", targets: [], frames: [makeFrame(first)] });
    let ready = !horizontal,
        step = 0,
        release;
    page.item.sample = async (scroll) => {
        assert.equal(scroll, "manual");
        if (!ready) return makeFrame(first);
        step++;
        if (step === 1) return makeFrame(second);
        if (step === 2)
            await new Promise((resolve) => {
                release = resolve;
            });
        return makeFrame(last);
    };
    await key(page, "a", true);
    await until(() => page.run("!!document.querySelector('.shot-selection')"), "等待选区");
    await key(page, "l");
    await until(() => page.run("!!document.querySelector('.shot-long-preview canvas')"), "无法进入长截图");
    if (horizontal) {
        await page.run("document.querySelectorAll('.shot-long [aria-pressed]')[1].click()");
        await until(
            () => page.run("document.querySelectorAll('.shot-long [aria-pressed]')[1]?.ariaPressed==='true'"),
            "横向按钮未选中",
        );
        ready = true;
    }
    await until(() => release, "没有开始读取延迟帧");
    const axis = horizontal ? "width" : "height";
    const preview = await page.run(`(() => {
        const canvas = document.querySelector('.shot-long-preview canvas');
        window.firstCanvas = canvas;
        return { size: document.querySelector('.shot-long header span').textContent,
            capacity: canvas.${axis}, crop: getComputedStyle(canvas).getPropertyValue('object-view-box') };
    })()`);
    assert.equal(preview.size, horizontal ? "1300 × 620" : "620 × 1300", "行间空白不能判为静止");
    assert.ok(preview.capacity >= 1400);
    const spare = preview.capacity - 1300;
    assert.equal(preview.crop, horizontal ? `inset(0px ${spare}px 0px 0px)` : `inset(0px 0px ${spare}px)`);
    await page.run("document.querySelector('.shot-long>div:last-child button:last-child').click()");
    release();
    const finished = await until(() => actions.shift(), "未等到拼接结果");
    assert.equal(finished.op, "finish");
    assert.ok(
        await page.run("window.firstCanvas === document.querySelector('.shot-long-preview canvas')"),
        "空间足够时应复用画布",
    );
    assert.ok(step >= 3, "完成前应在延迟帧之后再补采静止帧");
    const output = nativeImage.createFromBuffer(Buffer.from(finished.png));
    assert.equal(output.getSize()[axis], 1400);
    const tail = horizontal ? { width: 100, height: 620 } : { width: 620, height: 100 };
    const crop = (image, offset) =>
        image.crop({ ...tail, x: horizontal ? offset : 0, y: horizontal ? 0 : offset }).toBitmap();
    assert.deepEqual(
        crop(output, 1300),
        crop(nativeImage.createFromBuffer(last), 1100),
        "最后五行内容必须与末帧完全相同",
    );
    page.win.destroy();
    console.log("通过：", horizontal ? "横向" : "纵向", "等行高列表、延迟回帧、最后五行像素与静止帧去重");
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
        frames: [frame(left, 1, -240), bitmapFrame(right, 1.5)],
    };
    const first = await open(screen),
        second = await open({ ...screen, index: 1 });
    const key = (page, key, ctrlKey = false) =>
        page.run(
            `window.dispatchEvent(new KeyboardEvent("keydown",{key:"${key}",ctrlKey:${ctrlKey},bubbles:true,cancelable:true}))`,
        );
    assert.deepEqual(first.item.requests, []);
    assert.deepEqual(second.item.requests, []);
    await key(first, "a", true);
    await until(() => first.run("!!document.querySelector('.shot-selection')"), "选中当前屏幕");
    await key(first, "a", true);
    await until(() => second.run("document.querySelector('.shot-selection')?.style.width==='640px'"), "跨屏选区未同步");
    await key(first, "Enter");
    const result = await until(() => actions.shift(), "没有复制跨屏图片");
    const image = nativeImage.createFromBuffer(Buffer.from(result.png));
    assert.deepEqual(image.getSize(), { width: 960, height: 360 });
    assert.deepEqual(first.item.requests, [1], "跨屏只补取相交的另一块屏");
    assert.deepEqual(second.item.requests, []);
    const pixel = (x) => Array.from(image.crop({ x, y: 100, width: 1, height: 1 }).toBitmap());
    assert.deepEqual(pixel(359), [0, 0, 255, 255]);
    assert.deepEqual(pixel(360), [255, 0, 0, 255]);
    first.win.destroy();
    second.win.destroy();
    console.log("通过：负坐标、100% 与 150% 混合缩放、跨窗同步、相邻像素无缝");
    const precise = await open({ ...screen, frames: [bitmapFrame(pixels, 2)] });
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

    await checkBounds(source.run, key);
    await checkText(source.run, key);
    await checkLong(source.run, key, false);
    await checkLong(source.run, key, true);
    // 空白恰好落在采样点时，既不能误判静止，也不能把相邻像素看成同一个偏移。
    for (const [height, line, start, end, rows] of [
        [600, 21, 10, 18, 5],
        [1180, 20, 5, 14, 5],
        [860, 25, 7, 17, 4],
    ]) {
        const stripes = (offset) =>
            fixture(
                source.run,
                56,
                height,
                `
            for(let y=0;y<${height};y++){
                if(y%${line}<${start}||y%${line}>${end})continue;
                for(let x=3;x<=46;x++){
                    const v=((Math.floor((y+${line - start})/${line})+${offset})*501+x*17)%207;
                    g.fillStyle="rgb("+v+","+v+","+v+")";g.fillRect(x,y,1,1);
                }
            }`,
            );
        const list = await open({ ...screen, frames: [frame(await stripes(0))] });
        const next = frame(await stripes(rows));
        list.item.sample = () => next;
        await key(list, "a", true);
        await until(() => list.run("!!document.querySelector('.shot-selection')"), "未建立等高列表选区");
        await key(list, "l");
        await until(
            () =>
                list.run(
                    `document.querySelector('.shot-long header span')?.textContent === '56 × ${height + line * rows}'`,
                ),
            `行高 ${line} 的列表拼接尺寸错误`,
        );
        list.win.destroy();
        console.log(`通过：行高 ${line} 的列表精确拼入 ${line * rows} 像素`);
    }

    const chart = (offset) =>
        fixture(
            source.run,
            240,
            240,
            `
        for(let y=0;y<240;y++){
            const i=y+${offset};
            g.fillStyle="rgb("+(i*73%251)+","+(i*19%229)+",130)";g.fillRect(0,y,240,1);
        }`,
        );
    const initialChart = await chart(0),
        shifted = await chart(48);
    const mismatched = await open({ ...screen, frames: [frame(initialChart)] });
    let samples = 0,
        release;
    const unrelated = await fixture(source.run, 240, 240, 'g.fillStyle="black";g.fillRect(0,0,240,240);');
    mismatched.item.sample = async () => {
        samples++;
        if (samples === 1) return frame(initialChart);
        if (samples === 2) return frame(unrelated);
        await new Promise((resolve) => {
            release = resolve;
        });
        return frame(shifted);
    };
    await key(mismatched, "a", true);
    await until(() => mismatched.run("!!document.querySelector('.shot-selection')"), "等待长图选区");
    await key(mismatched, "l");
    await until(() => samples > 0, "未开始采集");
    const complete = ".shot-long>div:last-child button:last-child";
    await mismatched.run(`document.querySelector("${complete}").click()`);
    await until(
        () => mismatched.run(`/预览|preview/i.test(document.querySelector("${complete}").textContent)`),
        "末帧未对齐时没有明确提示",
    );
    assert.equal(actions.length, 0);
    await until(() => release, "未开始下一帧采集");
    await mismatched.run(`document.querySelector("${complete}").click()`);
    release();
    const partial = await until(() => actions.shift(), "未导出已匹配的部分");
    assert.deepEqual(
        nativeImage.createFromBuffer(Buffer.from(partial.png)).toBitmap(),
        nativeImage.createFromBuffer(initialChart).toBitmap(),
    );
    mismatched.win.destroy();
    console.log("通过：末帧无法对齐时先提示，仅完成预览忽略途中的新帧");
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
    pin.win.webContents.send("mp:shot-menu", "save");
    assert.deepEqual(
        await until(() => actions.shift(), "贴图另存没有响应"),
        { op: "pinOutput", action: "save" },
        "贴图另存无需再次传回 PNG",
    );
    pin.win.webContents.send("mp:shot-menu", "pass");
    await until(() => pin.run("!!document.querySelector('.exit-pass')"), "无法开启穿透");
    pin.win.webContents.send("mp:shot-menu", "restore");
    await until(() => pin.run("!document.querySelector('.exit-pass')"), "未解除穿透");
    pin.win.destroy();
    console.log("通过：切换模拟屏幕比例后贴图放大 12%，恢复后按原图像素计算");
    const tall = await open({ mode: "pin", png: await fixture(source.run, 64, 20000, "") });
    tall.win.webContents.send("mp:shot-menu", "reset");
    assert.equal((await until(() => actions.shift(), "超长贴图未响应恢复")).factor, 0.8);
    await until(
        () => tall.run("document.querySelector('.shot-pin small')?.textContent.includes('80%')"),
        "未提示恢复上限",
    );
    tall.win.destroy();
    console.log("通过：超长贴图提示实际恢复倍率");

    const quick = await open({ ...screen, mode: "quick", frames: [frame(line)] });
    await until(() => quick.run("!!document.querySelector('.shot-lens')"), "快速识字无放大镜");
    assert.equal(await quick.run("!!document.querySelector('.shot-lens kbd')"), false);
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
