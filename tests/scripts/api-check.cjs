// 独立本地功能检查。先运行 node tests/scripts/launch-isolated.cjs api --port=9222，再运行
// 在空白工具首页运行 node tests/scripts/api-check.cjs 9222。只在 test-output 下的隔离库建、删自己的工作区。
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { mkdtemp, rm, rmdir, writeFile } = require("node:fs/promises");
const { DatabaseSync } = require("node:sqlite");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");
const { gzipSync, brotliCompressSync, zstdCompressSync } = require("node:zlib");
const assert = require("node:assert/strict");
const port = process.argv[2] || "9222";

/** @param expression 在隔离窗口中执行的表达式。
 * @returns 序列化后的结果。
 */
async function evaluate(expression) {
    const { stdout } = await promisify(execFile)(process.execPath, [
        path.join(__dirname, "cdp.cjs"),
        port,
        "eval",
        expression,
    ]);
    return JSON.parse(stdout);
}

/** @param req 本机调试工具发来的请求。
 * @param res 仅返回当前检查所需的样本。
 */
async function endpoint(req, res) {
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    if (req.url === "/empty-image") {
        res.writeHead(req.method === "HEAD" ? 200 : 204, { "Content-Type": "image/png" });
        res.end();
    } else if (req.url === "/empty" || req.url === "/chunked-empty") {
        res.writeHead(400, {
            "Content-Encoding": "gzip",
            ...(req.url === "/empty" ? { "Content-Length": "0" } : { "Transfer-Encoding": "chunked" }),
        });
        res.end();
    } else if (req.url === "/zstd-short" || req.url === "/zstd-multiple") {
        const first = zstdCompressSync('{"ok":');
        const second = zstdCompressSync("true}");
        res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "zstd" });
        // 把帧头拆开并拼入第二帧，HTTP 层正常结束时仍需检查压缩流本身。
        res.write(first.subarray(0, 3));
        res.write(Buffer.concat([first.subarray(3), second.subarray(0, 6)]));
        res.end(req.url === "/zstd-short" ? second.subarray(6, -1) : second.subarray(6));
    } else if (req.url.startsWith("/encoding/")) {
        const name = req.url.split("/").pop();
        const raw = Buffer.from('{"ok":true}');
        res.writeHead(200, {
            "Content-Type": "application/json",
            "Content-Encoding": name === "stack" ? "gzip, br" : name,
        });
        res.end(name === "stack" ? brotliCompressSync(gzipSync(raw)) : name === "zstd" ? zstdCompressSync(raw) : raw);
    } else if (req.url === "/error") {
        res.writeHead(500, {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
            "Set-Cookie": ["a=1", "b=2"],
        });
        res.end(gzipSync('{"error":"本机错误样本"}'));
    } else if (req.url === "/move") {
        res.writeHead(302, { Location: "/echo" });
        res.end("redirect");
    } else if (req.url === "/timeout") {
        // 持续发送数据，区分总超时和空闲连接超时。
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.write("start");
        const timer = setInterval(() => res.write("."), 1000);
        res.once("close", () => clearInterval(timer));
    } else if (req.url === "/slow") {
        setTimeout(() => res.end("delayed"), 1200).unref();
    } else if (req.url === "/large") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("x".repeat(3 * 1024 * 1024));
    } else if (req.url === "/binary") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.from([0, 255, 10, 0]));
    } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
            JSON.stringify({
                url: req.url,
                method: req.method,
                headers: req.headers,
                body: Buffer.concat(bytes).toString(),
            }),
        );
    }
}

/** @param base 只监听回环地址的样本服务。
 * @param ws 检查专用工作区的标识。
 * @param file 上传样本路径。
 * @returns 各项通过记录，任意断言失败使检查进程返回非零状态。
 */
async function verify(base, ws, file) {
    const invoke = window.knock.invoke;
    const checks = [];
    /** @param condition 功能检查结果。
     * @param description 失败时可直接定位的行为。
     */
    function check(condition, description) {
        if (!condition) throw new Error(description);
        checks.push(description);
    }
    /** @param key 字段名。
     * @param value 样本内容。
     * @returns 已启用的参数行。
     */
    const field = (key, value) => ({ enabled: true, key, value, description: "" });
    const req = {
        method: "GET",
        url: base + "/echo",
        params: [],
        headers: [],
        auth: { type: "none", name: "", secret: "", location: "header" },
        bodyType: "none",
        body: "",
        encoded: [],
        form: [],
        ignoreTls: false,
    };
    /** @param patch 本项检查需覆盖的请求配置。
     * @returns 主进程响应，返回后释放缓存。
     */
    async function send(patch) {
        const id = crypto.randomUUID();
        try {
            return await invoke("httpSend", id, { ...req, ...patch });
        } finally {
            await invoke("httpRelease", id);
        }
    }
    /** @param patch 发往本机回显服务的配置。
     * @returns 服务实际收到的方法、请求头和正文。
     */
    async function echo(patch) {
        const reply = await send(patch);
        if (!reply.ok) throw new Error(JSON.stringify(reply.error));
        return JSON.parse(reply.data.preview);
    }
    const error = await send({ url: base + "/error" });
    check(error.data?.status === 500 && error.data.preview.includes("本机错误样本"), "错误响应保留状态和压缩正文");
    check(error.data.headers.filter(([k]) => k.toLowerCase() === "set-cookie").length === 2, "保留重复响应头");
    const head = await send({ method: "HEAD", url: base + "/error" });
    check(head.data?.status === 500 && head.data.size === 0, "HEAD 忽略压缩正文");
    for (const method of ["HEAD", "GET"]) {
        const { data } = await send({ method, url: base + "/empty-image" });
        check(
            data?.status === (method === "HEAD" ? 200 : 204) &&
                data.kind === "text" &&
                data.preview === "" &&
                !data.size,
            method + " 图片响应无正文时不产生破图",
        );
    }
    for (const method of ["DELETE", "OPTIONS"]) {
        check((await echo({ method })).method === method, "按选择发送 " + method);
    }
    const upgrade = await Promise.race([
        send({ url: base + "/upgrade", headers: [field("Connection", "Upgrade"), field("Upgrade", "sample")] }),
        new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    check(
        upgrade?.data?.status === 101 &&
            upgrade.data.size === 0 &&
            upgrade.data.headers.some(([key, value]) => key.toLowerCase() === "upgrade" && value === "sample"),
        "101 只读取握手状态和响应头，原请求正常结束",
    );
    for (const endpoint of ["empty", "chunked-empty"]) {
        const empty = await send({ url: base + "/" + endpoint });
        check(empty.data?.status === 400 && empty.data.size === 0, endpoint + " 空压缩响应保留 HTTP 400");
    }
    for (const encoding of ["zstd", "stack"]) {
        const decoded = await send({ url: base + "/encoding/" + encoding });
        check(decoded.data?.preview === '{"ok":true}' && decoded.data.size === 11, encoding + " 解码后的正文和大小");
    }
    check((await send({ url: base + "/zstd-short" })).error?.reason === "decode", "zstd 最后一帧截断时不展示残缺正文");
    check(
        (await send({ url: base + "/zstd-multiple" })).data?.preview === '{"ok":true}',
        "分块传输的多帧 zstd 正常解码",
    );
    const unsupported = await send({ url: base + "/encoding/unknown" });
    check(
        unsupported.data?.rawEncoding === "unknown" &&
            unsupported.data.kind === "binary" &&
            !unsupported.data.preview &&
            unsupported.data.size === 11,
        "未知编码仅提供原始响应下载",
    );
    for (const encoding of ["gzip", "br"]) {
        check(
            (await send({ url: base + "/encoding/" + encoding })).error?.reason === "decode",
            encoding + " 非空无效压缩正文明确提示解码失败",
        );
    }
    const move = await send({ url: base + "/move" });
    check(move.data?.status === 302 && move.data.preview === "redirect", "显示首个重定向响应");
    check(!(await echo({})).headers.cookie, "不自动带入前一个响应的 Cookie");
    const url = "/echo?v=a%20b&v=%2B&flag";
    const manual = await echo({ url: base + url, headers: [field("Cookie", "session=sample")] });
    check(manual.url === url && manual.headers.cookie === "session=sample", "保留原始查询编码、重复参数和手填 Cookie");
    const queryKey = { type: "key", location: "query", name: "access", secret: "a&b" };
    const signed = await echo({ url: base + url + "&x=~", auth: queryKey });
    check(signed.url === url + "&x=~&access=a%26b", "查询型密钥不改变空格、裸参数和特殊字符的原始编码");
    const replaced = await echo({ url: base + url + "&a%63cess=old&x=~&access=other#client", auth: queryKey });
    check(replaced.url === url + "&access=a%26b&x=~", "查询型密钥只替换同名参数，片段不发送");
    check((await send({ headers: [field("Bad Header", "x")] })).error?.reason === "headers", "提示非法请求头");
    const post = await echo({
        method: "POST",
        bodyType: "json",
        body: '{"名称":"示例"}',
        auth: { ...req.auth, type: "bearer", secret: "sample" },
        headers: [
            field("X-Trace", "enabled"),
            { ...field("X-Omit", "ignored"), enabled: false },
            field(" Content-Length ", "1"),
            field("transfer-ENCODING", "chunked"),
        ],
    });
    check(
        post.method === "POST" &&
            post.headers["content-type"] === "application/json" &&
            JSON.parse(post.body).名称 === "示例",
        "JSON 正文与自动类型",
    );
    check(
        post.headers["x-trace"] === "enabled" &&
            !post.headers["x-omit"] &&
            post.headers.authorization === "Bearer sample",
        "请求头开关与令牌",
    );
    check(
        post.headers["content-length"] === String(new TextEncoder().encode(post.body).length) &&
            !post.headers["transfer-encoding"],
        "由实际正文决定长度和传输方式",
    );
    const put = await echo({
        method: "PUT",
        bodyType: "text",
        body: "<user/>",
        headers: [field("Content-Type", "application/xml")],
        auth: { ...req.auth, type: "basic", name: "test", secret: "pass" },
    });
    check(
        put.body === "<user/>" &&
            put.headers["content-type"] === "application/xml" &&
            put.headers.authorization === "Basic " + btoa("test:pass"),
        "自定义正文类型与 Basic 验证",
    );
    const patch = await echo({
        method: "PATCH",
        bodyType: "urlencoded",
        encoded: [field("v", "a b"), field("v", "&")],
        auth: { type: "key", location: "query", name: "access", secret: "a&b" },
    });
    check(patch.body === "v=a+b&v=%26" && patch.url.endsWith("?access=a%26b"), "重复表单行和查询参数密钥");
    const upload = await echo({
        method: "POST",
        bodyType: "multipart",
        form: [field("note", "中文"), { ...field("doc", file), file: true }],
    });
    check(
        upload.headers["content-type"].includes("boundary=") &&
            upload.body.includes("中文") &&
            upload.body.includes("fixture-file-data"),
        "文件和文本混合上传",
    );
    check(
        (
            await send({
                method: "POST",
                bodyType: "multipart",
                form: [{ ...field("f", file + ".missing"), file: true }],
            })
        ).error?.reason === "file",
        "文件不存在时阻止发送",
    );
    const large = await send({ url: base + "/large" });
    check(
        large.data?.truncated && large.data.preview.length === 2 * 1024 * 1024 && large.data.size === 3 * 1024 * 1024,
        "大响应有界预览与完整字节数",
    );
    const binary = await send({ url: base + "/binary" });
    check(binary.data?.kind === "binary" && !binary.data.preview && binary.data.size === 4, "二进制响应不当作文本");
    check((await send({ url: "file:///test.txt" })).error?.reason === "url", "拒绝非 HTTP 地址");
    const runId = crypto.randomUUID();
    const pending = invoke("httpSend", runId, { ...req, url: base + "/slow" });
    await invoke("httpRelease", runId);
    check((await pending).error?.reason === "cancelled", "取消进行中的请求");
    check((await invoke("httpDownload", runId)).error?.kind === "not-found", "已取消的响应不能再另存");

    const started = performance.now();
    const timed = await Promise.race([
        send({ url: base + "/timeout" }),
        new Promise((resolve) => setTimeout(() => resolve(null), 35000)),
    ]);
    check(
        timed?.error?.reason === "timeout" && performance.now() - started >= 29500,
        "正文持续传输时仍在 30 秒总时限结束请求",
    );

    const dir = { id: crypto.randomUUID(), parentId: null, name: "分组", request: null };
    const leaf = {
        id: crypto.randomUUID(),
        parentId: dir.id,
        name: "接口",
        request: {
            ...req,
            url: req.url + "?=explicit",
            params: [field("", "draft"), field("", "explicit")],
            headers: [field("X-Custom", "header-only")],
            auth: { type: "key", location: "header", name: "X-Key", secret: "workspace-only" },
        },
    };
    const saving = invoke("httpSave", ws, [dir, leaf]);
    const reopening = invoke("httpCollection", ws);
    check((await saving).ok, "保存接口树和凭据");
    const loaded = await reopening;
    check(
        !loaded.data?.[1].request.params[0].emptyKey && loaded.data?.[1].request.params[1].emptyKey,
        "读入保存的请求时识别显式空参数名，保留待填行",
    );
    check(loaded.data?.[1].request.headers[0].value === "header-only", "保存后立刻重开可读到最新数据");
    check(
        loaded.data?.[1].request.auth.secret === "workspace-only" && (await invoke("httpCount", ws)).data === 1,
        "读回凭据，计数排除文件夹",
    );
    check((await echo(loaded.data[1].request)).headers["x-key"] === "workspace-only", "密钥按指定请求头发送");
    check(!(await invoke("httpSave", ws, [{ ...dir, parentId: dir.id }])).ok, "拒绝循环目录");
    check(!(await invoke("httpSave", ws, [leaf])).ok, "拒绝没有父级的接口");
    const scratch = (await invoke("getWorkspaces")).data.workspaces.find((item) => item.builtin);
    const other = await invoke("httpCollection", scratch.id);
    check(other.ok && !other.data.some((item) => item.id === leaf.id), "其他工作区没有本组接口");
    return checks;
}

/** @param base 临时回显服务。本次检查在空白工具首页启动，只使用不保存的请求。
 * @returns 真实窗口中完成的界面检查。
 */
async function verifyEditor(base) {
    const checks = [];
    /** @param description 未出现时给出具体失败的操作。
     * @param ready 等待异步加载、原生菜单动画和网络结果。
     */
    async function waitFor(description, ready) {
        const until = Date.now() + 5000;
        while (!ready()) {
            if (Date.now() > until) throw new Error(description);
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        checks.push(description);
    }
    const search = document.getElementById("search");
    if (
        !search ||
        search.value ||
        document.querySelector('.dv-tab,[role="dialog"],[role="alertdialog"]') ||
        !document.querySelector('button[data-tool="api"]')
    )
        throw new Error("请在隔离实例的空白工具首页运行");
    const address = () => document.querySelector(".api-address input[type=text]");
    search.focus();
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "0", code: "Digit0", ctrlKey: true, bubbles: true }));
    await waitFor("Ctrl+0 打开 API 面板", address);
    const editor = document.querySelector(".api-tool");
    const url = base + "/echo?page=1&tag=a&tag=b";
    /** @param input 正式编辑器中的受控输入框。 @param value 本次输入。 */
    function fill(input, value) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    fill(address(), base + "/filtered");
    await waitFor("新请求输入地址后显示草稿", () => editor.querySelector("[data-api-node]"));
    const filter = editor.querySelector(".api-collection input[type=search]");
    filter.focus();
    fill(filter, "not-a-match");
    await waitFor("筛选隐藏当前接口", () => !editor.querySelector("[data-api-node]"));
    filter.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true }));
    fill(filter, "");
    await waitFor("取消筛选恢复接口", () => editor.querySelector("[data-api-node]"));
    fill(address(), "");
    await waitFor(
        "清空未命名请求后撤下草稿和关闭提示",
        () =>
            !editor.querySelector(".api-dirty, [data-api-node]") &&
            editor.querySelector("[aria-keyshortcuts='Control+S']").disabled,
    );
    fill(address(), url);
    await waitFor(
        "地址与参数表同步，未保存显示圆点",
        () =>
            editor.querySelectorAll(".api-field-line[data-disabled]").length === 4 &&
            editor.querySelector(".api-main .api-dirty"),
    );
    address().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true }),
    );
    await waitFor("Ctrl+Enter 发送后可查看格式化响应", () =>
        editor.querySelector(".api-preview")?.textContent.includes("tag=a&tag=b"),
    );
    const preview = editor.querySelector(".api-preview");
    const shortcut = (key, target) => {
        target.focus();
        if (document.activeElement !== target) throw new Error("响应正文无法获得焦点");
        document.activeElement.dispatchEvent(
            new KeyboardEvent("keydown", {
                key,
                code: "Key" + key.toUpperCase(),
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
    };
    shortcut("f", preview);
    await waitFor("响应正文获得焦点后 Ctrl+F 可以查找", () => editor.querySelector(".api-response input[type=search]"));
    for (const [target, label] of [
        [preview, "响应正文"],
        [editor.querySelector(".api-response"), "响应区空白处"],
    ]) {
        shortcut("s", target);
        await waitFor(label + "获得焦点后 Ctrl+S 可以命名保存", () => document.querySelector('[role="dialog"] form'));
        const buttons = document.querySelectorAll('[role="dialog"] form button');
        buttons[buttons.length - 2].click();
        await waitFor(
            label + "取消命名后保留原草稿",
            () => !document.querySelector('[role="dialog"]') && editor.querySelector(".api-main .api-dirty"),
        );
    }
    document.querySelector('button[aria-label="工具集"],button[aria-label="Tools"]').click();
    const menuItem = () => document.querySelector('[role="menuitem"] [data-tool="api"]')?.closest('[role="menuitem"]');
    await waitFor("工具集列出 API 测试", menuItem);
    menuItem().click();
    await waitFor(
        "再次打开回到原面板，保留地址和响应",
        () =>
            !menuItem() &&
            document.querySelectorAll(".api-tool").length === 1 &&
            editor.contains(address()) &&
            address().value === url &&
            editor.querySelector(".api-preview"),
    );
    // 备注不影响树的外观，复制必须读取最后一次输入的草稿。
    const description = (index) =>
        editor.querySelectorAll(".api-field-line[data-disabled]")[index]?.querySelectorAll("input")[2];
    fill(description(1), "first tag");
    await waitFor("参数说明不改变请求地址", () => description(1).value === "first tag" && address().value === url);
    fill(description(2), "draft");
    fill(description(2), "latest draft");
    await waitFor("同名参数连续编辑说明", () => description(2).value === "latest draft");
    editor
        .querySelector("[data-api-node]")
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    const duplicate = () =>
        Array.from(document.querySelectorAll('[role="menuitem"]')).find((item) =>
            /^(复制|Duplicate)$/.test(item.textContent.trim()),
        );
    await waitFor("草稿右键菜单提供复制", duplicate);
    duplicate().click();
    await waitFor(
        "复制草稿使用最新的参数说明",
        () =>
            editor.querySelectorAll("[data-api-node]").length === 2 &&
            !editor.querySelector(".api-preview") &&
            description(1)?.value === "first tag" &&
            description(2)?.value === "latest draft",
    );
    const headers = editor.querySelectorAll(".api-request [data-scope]")[1];
    headers.click();
    await waitFor("打开请求头", () => headers.getAttribute("aria-pressed") === "true");
    const addHeader = (name) => fill(editor.querySelector(".api-field-line:last-child input"), name);
    for (const name of ["Content-Length", " transfer-ENCODING ", "  ", "X-Sample"]) {
        addHeader(name);
        await waitFor(
            "输入请求头 " + name,
            () => editor.querySelector(".api-field-line:nth-last-child(2) input")?.value === name,
        );
    }
    await waitFor(
        "自动处理的请求头有提示、不可启用，计数仅包含有效手填行",
        () =>
            editor.querySelector(".api-fields [role=status]")?.textContent.includes("Content-Length") &&
            editor.querySelectorAll(".api-field-line [role=switch]:disabled").length === 2 &&
            headers.textContent.endsWith("1"),
    );
    const context = () =>
        editor
            .querySelector("[data-api-node]")
            .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    const menuAction = (pattern) =>
        Array.from(document.querySelectorAll('[role="menuitem"]')).find((item) =>
            pattern.test(item.textContent.trim()),
        );
    context();
    await waitFor("草稿支持重命名", () => menuAction(/^(重命名|Rename)$/));
    menuAction(/^(重命名|Rename)$/).click();
    const nameInput = () => editor.querySelector("[role=treeitem] input");
    await waitFor("出现改名输入框", nameInput);
    fill(nameInput(), "demo$&");
    await waitFor("名称包含替换符", () => nameInput()?.value === "demo$&");
    nameInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
    );
    await waitFor("接口名称更新", () => editor.querySelector("[data-api-node]")?.textContent === "demo$&");
    context();
    await waitFor("打开删除菜单", () => menuAction(/^(删除|Delete)$/));
    menuAction(/^(删除|Delete)$/).click();
    await waitFor("删除确认框原样显示 $&", () =>
        document.querySelector('[role="alertdialog"]')?.textContent.includes("demo$&"),
    );
    document.querySelector('[role="alertdialog"] [data-slot="alert-dialog-cancel"]').click();
    // 隐藏窗口的退场动画可能暂停，只判断仍处于打开状态的弹窗。
    await waitFor(
        "取消删除保留草稿",
        () => !document.querySelector('[role="alertdialog"][data-state=open]') && editor.querySelector(".api-dirty"),
    );
    if (document.querySelectorAll(".gan-tab-close").length !== 1) throw new Error("窗口里出现了其他面板");
    document.querySelector(".gan-tab-close").click();
    const discard = () =>
        document.querySelector('[role="alertdialog"][data-state=open] [data-slot="alert-dialog-action"]');
    await waitFor("关闭有草稿的面板需确认", discard);
    discard().click();
    await waitFor("放弃草稿后面板关闭", () => !editor.isConnected);
    return checks;
}

/** @returns 使用正式编辑器的纯函数检查同名行、空键、草稿和 JSON 排版。 */
async function checkModel() {
    const { paramsFromUrl, urlWithParams, formatJson } = await import("../../src/renderer/src/tools/api/model.ts");
    const rows = paramsFromUrl("?tag=a&tag=b", []);
    rows[0].description = "A";
    rows[1].description = "B";
    assert.equal(paramsFromUrl("?tag=b", rows)[0].description, "B");
    assert.deepEqual(
        paramsFromUrl("?tag=c&tag=a", rows).map((r) => r.description),
        ["B", "A"],
    );
    console.log("通过 同名参数删除或改值保留正确备注");
    const blank = { enabled: true, key: "", value: "draft", description: "pending" };
    const disabled = { enabled: false, key: "tag", value: "saved", description: "off" };
    const all = paramsFromUrl("/v2?=demo&x=a", [blank, disabled]);
    assert.deepEqual(all.slice(0, 2), [blank, disabled]);
    all[2].description = "updated";
    assert.equal(urlWithParams("/v2?=demo&x=a", all), "/v2?=demo&x=a");
    assert.deepEqual(
        paramsFromUrl("/v3?x=a", all).map((r) => r.value),
        ["draft", "saved", "a"],
    );
    console.log("通过 修改路径和备注不丢待填行、停用行或网址中的空键");
    const formatted = formatJson("[" + "1,".repeat(279999) + "1]");
    assert.equal(formatted.length, 1400002);
    assert.equal(formatJson(formatted), formatted);
    assert.throws(() => formatJson("[" + "1,".repeat(430000) + "1]"), RangeError);
    assert.equal(formatJson('{"id":9007199254740993,"id":1}'), '{\n  "id": 9007199254740993,\n  "id": 1\n}');
    console.log("通过 JSON 重复排版、输出限额、长整数与重复字段");
}

async function main() {
    await checkModel();
    const root = path.resolve(__dirname, "../../test-output");
    const profile = await evaluate('await window.knock.invoke("getDataDir")');
    const relative = path.relative(root, profile.data.dir);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
        throw new Error("请用 launch-isolated 启动 test-output 下的隔离实例");
    const db = new DatabaseSync(path.join(profile.data.dir, "mypage.db"), { readOnly: true });
    const folder = await mkdtemp(path.join(root, "api-check-"));
    const file = path.join(folder, randomUUID() + ".txt");
    const server = http.createServer(endpoint);
    let filteredSends = 0;
    server.on("request", (request) => {
        if (request.url === "/filtered") filteredSends++;
    });
    server.on("upgrade", (_req, socket) => {
        socket.on("error", () => socket.destroy());
        socket.setTimeout(4000, () => socket.destroy());
        socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: sample\r\n\r\n");
        socket.on("end", () => socket.end());
    });
    try {
        await writeFile(file, "fixture-file-data");
        await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
        const created = await evaluate(
            'await window.knock.invoke("createWorkspace","API 本机检查",' + JSON.stringify(folder) + ")",
        );
        if (!created.ok) throw new Error("建立隔离工作区失败");
        const ws = created.data.id;
        console.log("通过 建立隔离工作区");
        const secrets = db.prepare("SELECT value FROM settings WHERE key = ?");
        const entries = db.prepare("SELECT nodes FROM api_collections WHERE workspace_id = ?");
        const secretKey = "apiCredentials:" + ws;
        try {
            const base = "http://127.0.0.1:" + server.address().port;
            const args = [base, ws, file].map((v) => JSON.stringify(v));
            const results = await evaluate("await (" + verify.toString() + ")(" + args.join(",") + ")");
            for (const result of results) console.log("通过", result);
            const cipher = secrets.get(secretKey)?.value;
            const nodes = entries.get(ws)?.nodes;
            if (!cipher || !nodes || /workspace-only|header-only/.test(nodes + cipher))
                throw new Error("接口凭据存储检查失败");
            console.log("通过 请求头和凭据未明文存储");
            const ui = await evaluate("await (" + verifyEditor.toString() + ")(" + JSON.stringify(base) + ")");
            for (const result of ui) console.log("通过", result);
            assert.equal(filteredSends, 0, "接口树筛选框不能发送右侧请求");
            console.log("通过 筛选框中按 Ctrl+Enter 没有发出 HTTP 请求");
        } finally {
            await evaluate('await window.knock.invoke("deleteWorkspace",' + ws + ")");
        }
        if (entries.get(ws) || secrets.get(secretKey)) throw new Error("删除工作区后仍有接口或凭据残留");
        console.log("通过 删除工作区清理集合和密文");
    } finally {
        db.close();
        server.close();
        server.closeAllConnections();
        await rm(file, { force: true });
        await rmdir(folder);
    }
}
main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
