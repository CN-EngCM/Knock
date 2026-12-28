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
                  pointer: item.cursor,
                  png: source.frames[source.index].png,
                  bitmap: source.frames[source.index].bitmap,
                  frames: source.frames.map(({ bounds, scale }) => ({ bounds, scale })),
              }
            : source;
        return { start: { view, mac: false, config: { merge: false, detect: item.detect } } };
    }
    if (command.op === "controls") {
        item.controlQueries++;
        return { controls: [] };
    }
    if (command.op === "screen") {
        item.requests.push(command.index);
        const { png, bitmap } = item.view.frames[command.index];
        return { png, bitmap };
    }
    if (command.op === "moveCursor") {
        // 只移动模拟指针，不改系统鼠标位置。
        item.cursor[command.axis] += command.step / item.view.frames[item.view.index].scale;
        return { point: item.cursor };
    }
    if (command.op === "frame") return { frames: [await item.sample(command.scroll)] };
    if (command.op === "pass") return command.value ? { point: { x: 300, y: 4 } } : {};
    if (command.op === "finish" || command.op === "pinOutput") actions.push(command);
    if (command.op === "ready") item.ready = true;
    if (command.op === "close") item.closed = true;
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

/** @param view 模拟的桌面、图片或贴图。 @param detect 智能选区模式。 @returns 在隐藏窗口中执行界面操作的函数。 */
async function open(view, detect = view.targets?.length ? "window" : "off") {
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
    const item = { view, detect, controlQueries: 0, ready: false, requests: [], cursor: { x: 3, y: 4 } };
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
                clickCount: type === "mouseMoved" ? 0 : 1,
            });
            await delay(22);
        }
    };
}

/** @param run 生成样图的窗口。 @returns 验证单按 Shift 和组合键分别处理，复制内容与标记一致。 */
async function checkColorCopy(run) {
    const png = await fixture(run, 800, 560, 'g.fillStyle="#228844";g.fillRect(80,60,320,180)');
    const page = await open({
        mode: "capture",
        index: 0,
        group: "color-copy",
        frames: [frame(png)],
        targets: [{ x: 80, y: 60, width: 320, height: 180, handle: 1 }],
    });
    const click = mouse(page);
    const key = (type, key, modifiers = 0, autoRepeat = false) =>
        page.win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", { type, key, modifiers, autoRepeat });
    const shift = async () => {
        await key("rawKeyDown", "Shift", 8);
        await key("keyUp", "Shift");
    };
    const rgb = () => page.run("!!document.querySelector('.shot-lens-rgb kbd')");
    assert.ok(await page.run("!!document.querySelector('.shot-lens p kbd')"), "默认复制 HEX");
    await key("rawKeyDown", "Shift", 8);
    await key("rawKeyDown", "Shift", 8, true);
    await key("keyUp", "Shift");
    assert.ok(await rgb(), "框选前按 Shift 应切到 RGB，长按只切换一次");
    assert.ok(
        await page.run(`(()=>{
        const row=document.querySelector(".shot-lens-rgb");
        return row.textContent.includes("RGB(255, 255, 255)") && row.scrollWidth <= row.clientWidth;
    })()`),
        "最长的 RGB 值与复制标记应完整显示",
    );
    await click(110, 90);
    assert.ok(await rgb(), "框选后沿用本次截图的取色格式");
    await key("rawKeyDown", "Shift", 8);
    await key("rawKeyDown", "ArrowLeft", 8);
    await key("keyUp", "ArrowLeft", 8);
    await key("keyUp", "Shift");
    assert.equal(await page.run("document.querySelector('.shot-selection').style.width"), "319px");
    assert.ok(await rgb(), "Shift 加方向键只收缩选区");
    await shift();
    assert.ok(await page.run("!!document.querySelector('.shot-lens p kbd')"), "单按 Shift 切回 HEX");
    await shift();
    await key("rawKeyDown", "c");
    const copy = await until(() => actions.shift(), "C 未复制色值");
    assert.equal(copy.text, "RGB(34, 136, 68)");
    await until(() => page.item.closed, "取色后应完成截图");
    page.win.destroy();
    console.log("通过：Shift 切换 HEX 和 RGB，组合键保留格式，C 复制当前颜色");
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
    const controls = await open(screen, "control");
    await until(() => controls.item.controlQueries, "控件模式没有查询子控件");
    assert.equal(page.item.controlQueries, 0, "窗口模式无需查询子控件");
    controls.win.destroy();
    console.log("通过：只有窗口和控件模式请求子控件");
    assert.ok(
        await page.run("!!document.querySelector('.shot-selection') && !!document.querySelector('.shot-lens')"),
        "首帧应同时显示智能选区和放大镜",
    );
    assert.equal(await page.run("document.querySelector('.shot-lens-rgb')?.textContent"), "RGB(34, 136, 68)");
    const click = mouse(page);
    await click(110, 90);
    const lens = () =>
        page.run(`(()=>{
        const el=document.querySelector('.shot-lens');
        if(!el) return null;
        const r=el.getBoundingClientRect();
        return [r.x,r.y,r.right,r.bottom,el.querySelector("p").textContent.slice(0,7),el.querySelector(".shot-lens-rgb").textContent];
    })()`);
    const selected = await lens();
    assert.ok(selected && selected[0] > 110 && selected[1] > 90, "选中窗口后放大镜应保留在鼠标右下方");
    assert.deepEqual(selected.slice(4), ["#228844", "RGB(34, 136, 68)"]);
    await page.win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 790, y: 550 });
    await until(async () => (await lens())?.[0] > 500, "选区外仍应跟随鼠标");
    const edge = await lens();
    assert.ok(edge[2] < 790 && edge[3] < 550, "靠近屏幕右下角时应向左上避让");
    assert.deepEqual(edge.slice(4), ["#228844", "RGB(34, 136, 68)"], "选区外取原图颜色，不取遮罩颜色");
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
    const original = await until(() => actions.shift(), "错位屏未交付选区");
    assert.deepEqual(nativeImage.createFromBuffer(Buffer.from(original.png)).getSize(), { width: 640, height: 330 });
    await staggered.run(`window.changes=[];
        window.peer=new BroadcastChannel("edges");
        window.peer.onmessage=({data})=>window.changes.push(data);void 0`);
    // 副屏在左下方，横向手柄能到达副屏，但保持原高度的选框不能进入两屏之间的空隙。
    const input = staggered.win.webContents.debugger;
    for (const [edge, x] of [
        ["w", -240],
        ["e", -110],
    ]) {
        const start = await staggered.run(
            `document.querySelector('.shot-selection > [data-edge="${edge}"]').getBoundingClientRect().left+5`,
        );
        await input.sendCommand("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: Math.max(1, start),
            y: 165,
            button: "left",
            buttons: 1,
            clickCount: 1,
        });
        for (const type of ["pointermove", "pointerup"]) {
            await staggered.run(`document.querySelector('.shot-stage').dispatchEvent(new PointerEvent('${type}',
                {bubbles:true, pointerId:1, button:0, clientX:${x},clientY:450,screenX:${x},screenY:450}))`);
        }
        await input.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: Math.max(1, start),
            y: 165,
            button: "left",
            clickCount: 1,
        });
        assert.ok(await staggered.run("!!document.querySelector('.shot-selection')"), "拖动后选区必须有可见像素");
    }
    await until(() => staggered.run("changes.some(p=>p.box)"), "没有同步选区");
    assert.ok(
        await staggered.run("changes.every(p=>!('edits' in p || 'undone' in p || 'marks' in p))"),
        "拖动不传历史",
    );
    await key(staggered, "Enter");
    const clipped = await until(() => actions.shift(), "错位屏未交付选区");
    const visible = nativeImage.createFromBuffer(Buffer.from(clipped.png));
    assert.ok(clipped.bounds.x >= 0 && visible.toBitmap()[3] === 255, "不能导出全透明图片");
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
    for (const [scale, x] of [
        [1.25, 102],
        [1.5, 101],
    ]) {
        const sample = await open({
            ...screen,
            frames: [bitmapFrame(stripes, scale)],
            targets: [{ x, y: 60, width: 480, height: 320, handle: 1 }],
        });
        const click = mouse(sample);
        const color = () => sample.run("document.querySelector('.shot-lens p')?.textContent.slice(0,7)");
        await click(200, 100);
        assert.equal(await color(), "#EEEEEE");
        await until(() => sample.run("!!document.querySelector('[data-pen=number]')"), "选区工具栏未就绪");
        await sample.run("document.querySelector('[data-pen=number]').click()");
        await click(400, 220);
        await until(() => sample.run("!!document.querySelector('.shot-preview canvas')"), "没有标注预览");
        sample.item.cursor = { x: 200 - 1 / scale, y: 100 };
        await key(sample, "d");
        await until(async () => (await color()) === "#EEEEEE", "远处标注改变了原图取色");
        await key(sample, "d");
        await until(async () => (await color()) === "#111111", "微移未命中相邻列");
        await key(sample, "a");
        await until(async () => (await color()) === "#EEEEEE", "微移返回时颜色变化");
        await key(sample, "c");
        assert.equal((await until(() => actions.shift(), "没有复制色值")).text, "#EEEEEE");
        sample.win.destroy();
        console.log("通过：" + scale * 100 + "% 缩放时标注前后取色一致，逐像素微移和复制正确");
    }
}

/** @param run 合成底图的窗口。 @returns 用真实鼠标事件检查选区和各类标注的编辑、撤销与导出。 */
async function checkEditing(run) {
    // 分数缩放下无边框窗口的实际内容区可能向外取整，用它生成一比一的底图。
    const [width, height] = await run("[innerWidth,innerHeight]");
    const png = await fixture(run, width, height, 'g.fillStyle="#000";g.fillRect(480,200,1,1)');
    const page = await open({ mode: "capture", index: 0, group: "editing", frames: [frame(png)], targets: [] });
    const click = mouse(page);
    const send = page.win.webContents.debugger;
    const tool = (name) => page.run("document.querySelector('[data-pen=" + name + "]').click()");
    const key = (key, options = {}) =>
        page.run(
            "window.dispatchEvent(new KeyboardEvent('keydown'," +
                JSON.stringify({ key, bubbles: true, cancelable: true, ...options }) +
                "))",
        );
    const ctrl = { ctrlKey: true },
        shift = { shiftKey: true };
    const undo = () => key("z", ctrl);
    const redo = () => key("y", ctrl);
    const rect = (selector) =>
        page.run(
            "(()=>{const r=document.querySelector('" +
                selector +
                "')?.getBoundingClientRect();return r?[r.x,r.y,r.width,r.height].map(Math.round):null})()",
        );
    const mark = () => rect(".shot-mark");
    const box = () => rect(".shot-selection");
    const drag = async (x, y, toX, toY) => {
        for (const [type, px, py] of [
            ["mousePressed", x, y],
            ["mouseMoved", (x + toX) / 2, (y + toY) / 2],
            ["mouseMoved", toX, toY],
            ["mouseReleased", toX, toY],
        ]) {
            await send.sendCommand("Input.dispatchMouseEvent", {
                type,
                x: px,
                y: py,
                button: "left",
                buttons: type === "mouseReleased" ? 0 : 1,
                clickCount: 1,
            });
        }
        await delay(30);
    };
    const original = [80, 60, 600, 380];
    const alt = async () => {
        await key("Alt", { altKey: true });
        await page.run("window.dispatchEvent(new KeyboardEvent('keyup',{key:'Alt'}))");
    };
    const guides = () =>
        page.run(`(() => {
            const lines = Array.from(document.querySelectorAll('.shot-guides line'), line => line.getBoundingClientRect());
            const xs = lines.filter(r => r.height).map(r => r.x);
            const ys = lines.filter(r => r.width).map(r => r.y);
            return [[...new Set(xs)].sort((a,b) => a-b), [...new Set(ys)].sort((a,b) => a-b)];
        })()`);
    await alt();
    await key("w");
    assert.deepEqual(page.item.cursor, { x: 3, y: 4 }, "框选前 WASD 不移动鼠标");
    await drag(80, 60, 680, 440);
    assert.deepEqual(await box(), original);
    assert.equal(await rect(".shot-guides"), null, "框选前按 Alt 不应提前打开辅助线");
    await alt();
    assert.deepEqual(await rect(".shot-guides"), [0, 0, width, height], "松开 Alt 后辅助线仍覆盖整屏");
    await key("Alt", { altKey: true, repeat: true });
    assert.deepEqual(
        await guides(),
        [
            [80, 380, 680],
            [60, 250, 440],
        ],
        "长按不重复切换",
    );
    const crossAt = (x, y) =>
        page.run(`(() => {
            const cross = document.querySelector('.shot-guides path');
            return cross?.getPointAtLength(0).x === ${x} && cross.getPointAtLength(cross.getTotalLength()).y === ${y};
        })()`);
    await send.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 480, y: 200 });
    await until(() => crossAt(480, 200), "十字线应跟随鼠标");
    assert.equal(await page.run("document.querySelector('.shot-lens p').textContent.slice(0,7)"), "#000000");
    page.item.cursor = { x: 480, y: 200 };
    for (const [letter, x, y] of [
        ["w", 480, 199],
        ["a", 479, 199],
        ["s", 479, 200],
        ["d", 480, 200],
    ]) {
        await key(letter);
        await until(() => crossAt(x, y), letter + " 未同步十字线");
        assert.deepEqual(page.item.cursor, { x, y });
    }
    await key("d", { repeat: true });
    await until(() => crossAt(481, 200), "长按 D 应连续微移");
    await key("a", shift);
    await key("w", { altKey: true });
    assert.deepEqual(page.item.cursor, { x: 481, y: 200 }, "长按可连续移动，组合键不移动");
    assert.deepEqual(await box(), original, "WASD 不改变选区");
    await drag(680, 440, 660, 420);
    assert.deepEqual(
        await guides(),
        [
            [80, 370, 660],
            [60, 240, 420],
        ],
        "辅助线不挡手柄，并随选区调整",
    );
    await drag(660, 420, 680, 440);
    await alt();
    assert.equal(await rect(".shot-guides"), null, "再次按 Alt 关闭辅助线");
    console.log("通过：Alt 单按切换、选区边线与中线、WASD 微移鼠标、十字线及取色");
    for (const [arrow, shrunk] of [
        ["ArrowLeft", [81, 60, 599, 380]],
        ["ArrowRight", [80, 60, 599, 380]],
        ["ArrowUp", [80, 61, 600, 379]],
        ["ArrowDown", [80, 60, 600, 379]],
    ]) {
        await key(arrow, shift);
        assert.deepEqual(await box(), shrunk, arrow);
        await key(arrow, ctrl);
        assert.deepEqual(await box(), original);
    }
    await key("ArrowLeft", { ...ctrl, ...shift });
    assert.deepEqual(await box(), original);
    await tool("rect");
    // 工具偏好会在不同运行间保留，明确第一笔的样式以验证后续的两次修改。
    await page.run("document.querySelector('.shot-palette button').click()");
    await page.run("document.querySelectorAll('.shot-palette button')[8].click()");
    await drag(180, 140, 380, 260);
    const color = () => page.run("document.querySelector('.shot-lens p')?.textContent.slice(0,7)");
    await send.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 180, y: 200 });
    await until(async () => (await color()) === "#FF4A48", "光标处应显示矩形边框的红色");
    assert.equal(await page.run("document.querySelector('.shot-lens-rgb').textContent"), "RGB(255, 74, 72)");
    assert.deepEqual(await mark(), [180, 140, 200, 120]);
    assert.equal(await page.run("document.querySelectorAll('.shot-selection > [data-edge]').length"), 8);
    assert.equal(await page.run("document.querySelectorAll('[data-grip]').length"), 8);
    await key("ArrowLeft", ctrl);
    await key("ArrowLeft", { ...ctrl, repeat: true });
    await key("ArrowLeft", { ...ctrl, repeat: true });
    assert.deepEqual(await mark(), [177, 140, 203, 120]);
    assert.equal(await color(), "#FFFFFF", "光标未移动时也应更新标注下的颜色");
    assert.ok(
        await page.run(`(()=>{
            const rgb=document.querySelector(".shot-lens-rgb");
            return rgb.textContent==="RGB(255, 255, 255)" && rgb.scrollWidth <= rgb.clientWidth;
        })()`),
        "三个通道都是三位数时，RGB 应完整显示在一行内",
    );
    assert.deepEqual(await box(), original);
    await undo();
    assert.equal(await color(), "#FF4A48", "撤销后放大镜也应恢复边框颜色");
    assert.deepEqual(await mark(), [180, 140, 200, 120], "长按只撤销一次");
    await redo();
    await drag(380, 260, 405, 275);
    assert.deepEqual(await mark(), [177, 140, 228, 135]);
    await undo();
    assert.deepEqual(await mark(), [177, 140, 203, 120], "拖动只撤销一次");
    await key("Escape");
    assert.equal(await mark(), null);
    assert.ok(!page.item.closed);
    await drag(80, 250, 120, 250);
    assert.deepEqual(await box(), [120, 60, 560, 380]);
    await key("ArrowRight");
    await redo();
    assert.deepEqual(await mark(), [177, 140, 228, 135], "移动选区不移动标注也不清空重做");
    await tool("ellipse");
    await click(177, 186);
    assert.equal(await mark(), null, "椭圆工具不能选中矩形");
    await tool("rect");
    await click(177, 186);
    await drag(245, 185, 250, 195);
    assert.deepEqual(await mark(), [182, 150, 228, 135]);
    await key("Escape");
    await drag(210, 180, 310, 220);
    assert.deepEqual(await mark(), [210, 180, 100, 40], "大框内部可绘制小框");
    await page.run("document.querySelectorAll('.shot-palette button')[4].click()");
    await page.run("document.querySelector('.shot-palette button:last-child').click()");
    await key("Enter");
    const copied = await until(() => actions.shift(), "编辑后复制");
    const image = nativeImage.createFromBuffer(Buffer.from(copied.png));
    const pixel = (x, y) => Array.from(image.crop({ x: x - 121, y: y - 60, width: 1, height: 1 }).toBitmap());
    assert.deepEqual(pixel(210, 180), [255, 156, 51, 255], "控制点不能进入截图");
    assert.deepEqual(pixel(248, 183), [255, 156, 51, 255], "选中后可改色和线宽");
    await key("Delete");
    assert.equal(await mark(), null);
    await undo();
    assert.deepEqual(await mark(), [210, 180, 100, 40]);
    await undo();
    await undo();
    await key("Escape");
    await drag(121, 250, 450, 250);
    assert.deepEqual(await box(), [450, 60, 231, 380]);
    await drag(450, 250, 121, 250);
    await click(210, 198);
    assert.deepEqual(await mark(), [210, 180, 100, 40], "扩大选区恢复框外标注");
    await drag(280, 122, 388, 247);
    await key("Escape");
    await click(280, 180);
    assert.deepEqual(await mark(), [280, 122, 108, 125], "在相交边上优先选中后画的矩形");
    console.log("通过：四边微调、标注优先、鼠标手柄、同类重选、样式、导出和撤销重做");

    for (const name of ["ellipse", "line", "arrow", "pen", "highlight", "mosaic"]) {
        await tool(name);
        await drag(400, 160, 540, 240);
        if (name === "mosaic") {
            await send.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 480, y: 200 });
            await until(async () => {
                const lens = await rect(".shot-lens");
                return lens && lens[0] > 480 && lens[0] < 540;
            }, "马赛克上未跟随鼠标");
            const pixel = await page.run(`(()=>{
                const ctx=document.querySelector('.shot-preview canvas').getContext('2d');
                const box=document.querySelector('.shot-selection').getBoundingClientRect();
                return '#'+Array.from(ctx.getImageData(480-box.x,200-box.y,1,1).data.slice(0,3),
                    v=>v.toString(16).padStart(2,'0')).join('').toUpperCase();
            })()`);
            assert.notEqual(pixel, "#000000");
            assert.equal(await color(), pixel, "放大镜不得显示马赛克下的原始像素");
        }
        const line = name === "line" || name === "arrow";
        assert.equal(await page.run("document.querySelectorAll('[data-grip]').length"), line ? 2 : 8, name);
        await drag(540, 240, 570, 255);
        assert.deepEqual(await mark(), [400, 160, 170, 95], name);
        await key("ArrowUp", shift);
        await key("ArrowRight");
        assert.deepEqual(await mark(), [401, 161, 170, 94], name);
        await key("Delete");
    }
    await tool("highlight");
    await drag(410, 320, 570, 320);
    const north = await rect('[data-grip="n"]');
    const south = await rect('[data-grip="s"]');
    assert.ok(south[1] - north[1] >= 10, "水平笔迹的上下手柄应能分别点到");
    await key("ArrowUp", shift);
    assert.deepEqual(await mark(), [410, 320, 160, 0], "水平笔迹向内收缩时不反向展开");
    await key("ArrowUp", ctrl);
    assert.deepEqual(await mark(), [410, 319, 160, 1]);
    await tool("number");
    await click(500, 190);
    const size = (await mark())[2];
    await key("ArrowRight", ctrl);
    assert.deepEqual((await mark()).slice(2), [size + 1, size + 1]);
    await tool("text");
    await click(345, 310);
    const input = "document.querySelector('.shot-text')";
    const beforeTyping = { ...page.item.cursor };
    await key("s");
    assert.deepEqual(page.item.cursor, beforeTyping, "文字输入时 WASD 不移动鼠标");
    await page.run(input + ".value='Hello';" + input + ".blur()");
    await until(mark, "文字输入后自动选中");
    const now = Date.now() / 1000 + 1;
    await click(355, 320, now);
    await click(355, 320, now + 0.15);
    assert.equal(await page.run(input + "?.value"), "Hello");
    await page.run(input + ".value='Hello world';" + input + ".blur()");
    const wide = await mark();
    await undo();
    assert.ok((await mark())[2] < wide[2], "双击修改文字可以撤销");
    const textRect = await mark();
    await key("ArrowDown", ctrl);
    assert.equal((await mark())[3], textRect[3] + 1, "文字按选定边等比缩放");
    await key("Escape");
    await drag(121, 60, 695, 468);
    assert.deepEqual(await box(), [680, 439, 1, 1]);
    await key("ArrowUp", shift);
    assert.deepEqual(await box(), [680, 439, 1, 1], "收缩不翻转");
    await key("ArrowUp", { metaKey: true });
    assert.deepEqual(await box(), [680, 438, 1, 2], "兼容 macOS Command");
    await key("a", ctrl);
    await key("ArrowLeft", ctrl);
    assert.deepEqual(await box(), [0, 0, width, height], "桌面边界不外扩");
    await key("Escape");
    await until(() => page.item.closed, "再次 Esc 应退出截图");
    page.win.destroy();
    console.log("通过：椭圆、直线、箭头、自由笔迹、荧光笔、马赛克、序号和文字编辑");
}

/** @param run 生成样图的窗口。 @param key 模拟窗口内按键。 @returns 实际点击工具栏后仍能从原光标位置继续输入。 */
async function checkTextPalette(run, key) {
    const png = await fixture(run, 800, 560, 'g.fillStyle="#223447";g.fillRect(0,0,800,560)');
    await run("localStorage.setItem('mypage-screenshot-brush', '{}')");
    const page = await open({ mode: "capture", index: 0, group: "text-palette", frames: [frame(png)], targets: [] });
    const click = mouse(page);
    const input = page.win.webContents.debugger;
    const field = "document.querySelector('.shot-text')";
    const sizeInput = "document.querySelector('.shot-font-size input')";
    const palette = async (control) => {
        const target =
            typeof control === "number" ? `document.querySelectorAll('.shot-palette button')[${control}]` : control;
        const point = await page.run(`(()=>{
            const b=${target};
            if(!b) return null;
            const r=b.getBoundingClientRect();
            return [r.left+r.width/2,r.top+r.height/2];
        })()`);
        assert.ok(point, "输入时工具栏应始终可见");
        await click(...point);
    };
    /** @param size 要输入的字号。 @returns 确认字号并返回文字框。 */
    const setFontSize = async (size) => {
        await palette(sizeInput);
        await input.sendCommand("Input.insertText", { text: String(size) });
        await page.run(`${sizeInput}.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))`);
    };
    const style = () =>
        page.run(`(()=>{
        const el=${field};
        if (!el) return null;
        const css=getComputedStyle(el);
        return [el===document.activeElement,el.value,el.selectionStart,el.selectionEnd,css.color,css.fontSize];
    })()`);
    const enter = () => page.run(`${field}.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))`);
    const outline = "document.querySelector('.shot-outline-toggle')";
    const stroke = () => page.run(`parseFloat(getComputedStyle(${field}).webkitTextStrokeWidth)`);
    const hasWhite = () =>
        page.run(`(()=>{
        const ctx=document.querySelector('.shot-preview canvas').getContext('2d');
        const pixels=ctx.getImageData(90,100,300,90).data;
        return pixels.some((v,i)=>i%4===0 && v===255 && pixels[i+1]===255 && pixels[i+2]===255);
    })()`);
    await key(page, "a", true);
    await until(() => page.run("!!document.querySelector('[data-pen=text]')"), "文字工具未就绪");
    await palette("document.querySelector('[data-pen=text]')");
    await until(
        () =>
            page.run(`(()=>{
            const lens=document.querySelector('.shot-lens')?.getBoundingClientRect();
            const bar=document.querySelector('.shot-bar')?.getBoundingClientRect();
            if (!lens || !bar || bar.bottom > innerHeight || lens.bottom <= bar.top) return false;
            const hit = document.elementFromPoint(lens.left + lens.width / 2, (bar.top + lens.bottom) / 2);
            return !!hit?.closest(".shot-bar");
        })()`),
        "展开画笔选项后放大镜可覆盖工具栏，重叠处仍能点击工具栏",
    );
    assert.ok(
        await page.run(
            "Array.from(document.querySelectorAll('.shot-palette button')).every(b=>!/^\\d+$/.test(b.textContent.trim()))",
        ),
        "文字工具栏不显示预设字号按钮",
    );
    await click(100, 110);
    await input.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Shift", modifiers: 8 });
    await input.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift" });
    await input.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "c" });
    assert.ok(!page.item.closed && !actions.length, "输入文字时应保留 Shift 和 C 给输入框");
    await input.sendCommand("Input.insertText", { text: "A中文B" });
    await page.run(field + ".setSelectionRange(1,3)");
    await palette(4);
    assert.ok(
        await page.run("document.querySelector('.shot-lens p')?.textContent.includes('#223447')"),
        "输入文字时移到工具栏仍应显示放大镜和底图颜色",
    );
    assert.deepEqual(await style(), [true, "A中文B", 1, 3, "rgb(51, 156, 255)", "18px"]);
    assert.ok((await stroke()) > 0, "文字应默认显示描边");
    await setFontSize(43);
    assert.deepEqual(await style(), [true, "A中文B", 1, 3, "rgb(51, 156, 255)", "43px"]);
    await palette("document.querySelector('.shot-font-size button:last-child')");
    assert.equal((await style())[5], "44px");
    await palette("document.querySelector('.shot-font-size button:first-child')");
    await palette(outline);
    assert.equal(await stroke(), 0, "可在输入中关闭描边");
    await palette(outline);
    assert.deepEqual(await style(), [true, "A中文B", 1, 3, "rgb(51, 156, 255)", "43px"]);
    await input.sendCommand("Input.insertText", { text: "文字" });
    await enter();
    assert.ok(await page.run("!!document.querySelector('.shot-lens p kbd')"), "输入文字时不能切换取色格式");
    const prior = await page.run("document.querySelector('.shot-preview canvas').toDataURL()");
    assert.ok(await hasWhite(), "确认文字后应保留白色描边");
    await palette(outline);
    assert.ok(!(await hasWhite()), "可关闭选中文字的白色描边");
    await key(page, "z", true);
    assert.ok(await hasWhite(), "撤销应恢复白色描边");
    const edit = async () => {
        const at = Date.now() / 1000 + 1;
        await click(120, 120, at);
        await click(120, 120, at + 0.12);
        await until(() => page.run("!!" + field), "双击文字后没有进入编辑");
    };
    await edit();
    await page.run(field + ".setSelectionRange(2,2)");
    await palette(0);
    await setFontSize(23);
    assert.deepEqual(await style(), [true, "A文字B", 2, 2, "rgb(255, 74, 72)", "23px"]);
    await enter();
    const canvas = () => page.run("document.querySelector('.shot-preview canvas')?.toDataURL()");
    assert.notEqual(await canvas(), prior, "只改样式也应提交");
    await key(page, "z", true);
    assert.equal(await canvas(), prior, "一次撤销恢复本次编辑前的样式");
    await edit();
    await palette(2);
    await setFontSize(37);
    await page.run(`${field}.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`);
    assert.equal(await canvas(), prior, "取消编辑保留原标注");
    assert.ok(!page.item.closed);
    await click(330, 422);
    await input.sendCommand("Input.insertText", { text: "继续输入" });
    await until(
        () =>
            page.run(`(()=>{
        const field=${field}?.getBoundingClientRect();
        const bar=document.querySelector(".shot-bar")?.getBoundingClientRect();
        return field && bar && bar.bottom <= field.top;
    })()`),
        "工具栏应避开屏幕底部的文字框",
    );
    await palette(4);
    const [x, y] = await page.run(`(()=>{
        const r=document.querySelector('[data-action=copy]').getBoundingClientRect();
        return [r.x+r.width/2,r.y+r.height/2];
    })()`);
    await click(x, y);
    const copy = await until(() => actions.shift(), "输入中直接点击复制未响应");
    const pixels = nativeImage
        .createFromBuffer(Buffer.from(copy.png))
        .crop({ x: 330, y: 422, width: 165, height: 60 })
        .toBitmap();
    assert.ok(
        pixels.some((value, i) => i % 4 === 2 && value === 51 && pixels[i - 2] === 255),
        "直接复制应包含刚输入的蓝色文字",
    );
    assert.ok(
        pixels.some((value, i) => i % 4 === 2 && value === 255 && pixels[i - 1] === 255 && pixels[i - 2] === 255),
        "复制的图片应包含文字白色描边",
    );
    page.win.destroy();
    console.log("通过：文字输入中改颜色、自定义字号和白色描边保留选区，支持继续输入、确认、撤销、取消和复制");
}

/** @param run 生成样图的窗口。 @param key 模拟窗口内按键。 @returns 双击交付的图片必须包含刚才输入的每一行。 */
async function checkText(run, key) {
    const png = await fixture(run, 800, 560, "");
    // 双击位置和换行范围按默认字号计算。
    await run("localStorage.setItem('mypage-screenshot-brush', '{}')");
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
    const deferred = await first.run(
        "performance.getEntriesByType('resource').some(r => /\\/(Toolbar|LongShot|ImageReader|PinView)-/.test(r.name))",
    );
    assert.equal(deferred, false, "框选前不加载标注、长截图、识字或贴图模块");
    await key(first, "a", true);
    await until(() => first.run("!!document.querySelector('.shot-selection')"), "选中当前屏幕");
    await until(() => first.run("!!document.querySelector('.shot-bar')"), "全选后工具栏未就绪");
    await key(first, "Alt");
    await until(
        () => second.run("!!document.querySelector('.shot-guides path') && !document.querySelector('.shot-selection')"),
        "指针移到选区外的另一屏时没有十字线",
    );
    await key(first, "Alt");
    await until(() => second.run("!document.querySelector('.shot-guides')"), "另一块屏的辅助线未关闭");
    console.log("通过：选框不跨屏时另一屏的鼠标仍有十字线");
    await key(first, "a", true);
    await until(() => second.run("document.querySelector('.shot-selection')?.style.width==='640px'"), "跨屏选区未同步");
    await first.run('window.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",shiftKey:true}))');
    await until(() => second.run("document.querySelector('.shot-selection')?.style.width==='639px'"), "跨屏缩小未同步");
    await key(first, "ArrowLeft", true);
    await until(() => second.run("document.querySelector('.shot-selection')?.style.width==='640px'"), "跨屏扩大未同步");
    await key(second, "Alt");
    await until(() => first.run("!!document.querySelector('.shot-guides')"), "另一块屏幕没有同步显示辅助线");
    assert.equal(await second.run("document.querySelector('.shot-guides > g > line').x1.baseVal.value"), 80);
    assert.ok(await first.run("!!document.querySelector('.shot-bar')"), "切换辅助线不能移走工具栏");
    first.item.cursor = { x: -1, y: 100 };
    await key(first, "d");
    await until(
        () => second.run("document.querySelector('.shot-guides path')?.getPointAtLength(0).x === 0"),
        "WASD 跨屏未同步十字线",
    );
    assert.equal(await first.run("!!document.querySelector('.shot-lens')"), false, "跨屏后只保留一个放大镜");
    await key(first, "Enter");
    const result = await until(() => actions.shift(), "没有复制跨屏图片");
    const image = nativeImage.createFromBuffer(Buffer.from(result.png));
    assert.deepEqual(image.getSize(), { width: 960, height: 360 });
    assert.deepEqual(first.item.requests, [1], "跨屏只补取相交的另一块屏");
    assert.deepEqual(second.item.requests, []);
    const pixel = (x) => Array.from(image.crop({ x, y: 100, width: 1, height: 1 }).toBitmap());
    assert.deepEqual(pixel(359), [0, 0, 255, 255]);
    assert.deepEqual(pixel(360), [255, 0, 0, 255]);
    assert.deepEqual(pixel(480), [255, 0, 0, 255], "辅助线不能进入截图");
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
    precise.item.cursor = { x: 100.5, y: 100.5 };
    await key(precise, "a", true);
    assert.deepEqual(precise.item.cursor, { x: 100.5, y: 100.5 }, "Ctrl+A 不移动鼠标");
    await key(precise, "a");
    await until(
        () => precise.run("document.querySelector('.shot-lens')?.textContent.includes('#FFFFFF')"),
        "A 未移到左侧像素",
    );
    await key(precise, "d");
    await until(
        () => precise.run("document.querySelector('.shot-lens')?.textContent.includes('#007663')"),
        "D 未移回原像素",
    );
    await key(precise, "s", true);
    assert.equal((await until(() => actions.shift(), "Ctrl+S 未另存图片")).action, "save");
    assert.deepEqual(precise.item.cursor, { x: 100.5, y: 100.5 }, "Ctrl+S 不移动鼠标");
    await until(() => precise.run("!!document.querySelector('.shot-lens')"), "保存后应恢复放大镜");
    assert.ok(await precise.run("document.querySelector('.shot-lens')?.textContent.includes('#007663')"));
    assert.equal(await precise.run("document.querySelector('.shot-lens-rgb')?.textContent"), "RGB(0, 118, 99)");
    await key(precise, "c");
    assert.equal((await until(() => actions.shift(), "没有复制颜色")).text, "#007663");
    await until(() => precise.item.closed, "复制颜色后应结束截图");
    precise.win.destroy();
    console.log("通过：200% 缩放时放大镜与取色能命中第 201 个物理坐标");

    await checkColorCopy(source.run);
    await checkBounds(source.run, key);
    await checkEditing(source.run);
    await checkTextPalette(source.run, key);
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
    await reader.run("document.querySelector('.reader-result footer > button:last-child').click()");
    assert.deepEqual(await until(() => actions.shift(), "识字结果未复制"), { op: "text", text });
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
    const edges = await pin.run(`(() => {
        const pin = document.querySelector(".shot-pin");
        const box = pin.querySelector("img").getBoundingClientRect();
        return {
            margins: [box.left, box.top, innerWidth - box.right, innerHeight - box.bottom],
            shadow: getComputedStyle(pin).boxShadow
        };
    })()`);
    assert.ok(Math.min(...edges.margins) > 0, "贴图四边需要留出透明区域");
    assert.ok(Math.max(...edges.margins) - Math.min(...edges.margins) < 1, "贴图四边留白应相等");
    assert.notEqual(edges.shadow, "none", "贴图应显示阴影和外发光");
    const ratio = (await pin.run("devicePixelRatio")) === 1.5 ? 2 : 1.5;
    // 隐藏窗口不切换真实屏幕，只替换本页读到的屏幕比例。
    const logicalWidth = await pin.run(`(()=>{
        Object.defineProperty(window,"devicePixelRatio",{value:${ratio},configurable:true});
        return document.querySelector(".shot-pin img").clientWidth;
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

    const dark = await fixture(source.run, 200, 50, "g.fillStyle='black';g.fillRect(0,0,200,50);");
    const blank = await open({ mode: "image", png: dark });
    await until(
        () => blank.run("document.querySelector('textarea')?.placeholder.match(/未识别|No text/)?.[0]"),
        "空图未提示",
    );
    assert.equal(actions.length, 0);
    blank.win.destroy();
    console.log("通过：离线混排识字、空图保留原剪贴板");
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
