// 独立本地功能检查。先运行 node tests/scripts/launch-isolated.cjs api --port=9222，再运行
// 在空白工具首页运行 node tests/scripts/api-check.cjs 9222。只在 test-output 下的隔离库建、删自己的工作区。
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { mkdtemp, rm, rmdir, writeFile } = require("node:fs/promises");
const { DatabaseSync } = require("node:sqlite");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");
const { gzipSync } = require("node:zlib");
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
    if (req.url === "/error") {
        res.writeHead(500, {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
            "Set-Cookie": ["a=1", "b=2"],
        });
        res.end(gzipSync('{"error":"本机错误样本"}'));
    } else if (req.url === "/move") {
        res.writeHead(302, { Location: "/echo" });
        res.end("redirect");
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
    for (const method of ["DELETE", "OPTIONS"]) {
        check((await echo({ method })).method === method, "按选择发送 " + method);
    }
    const move = await send({ url: base + "/move" });
    check(move.data?.status === 302 && move.data.preview === "redirect", "显示首个重定向响应");
    check(!(await echo({})).headers.cookie, "不自动带入前一个响应的 Cookie");
    const url = "/echo?v=a%20b&v=%2B&flag";
    const manual = await echo({ url: base + url, headers: [field("Cookie", "session=sample")] });
    check(manual.url === url && manual.headers.cookie === "session=sample", "保留原始查询编码、重复参数和手填 Cookie");
    check((await send({ headers: [field("Bad Header", "x")] })).error?.reason === "headers", "提示非法请求头");
    const post = await echo({
        method: "POST",
        bodyType: "json",
        body: '{"名称":"示例"}',
        auth: { ...req.auth, type: "bearer", secret: "sample" },
        headers: [field("X-Trace", "enabled"), { ...field("X-Omit", "ignored"), enabled: false }],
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

    const dir = { id: crypto.randomUUID(), parentId: null, name: "分组", request: null };
    const leaf = {
        id: crypto.randomUUID(),
        parentId: dir.id,
        name: "接口",
        request: {
            ...req,
            headers: [field("X-Custom", "header-only")],
            auth: { type: "key", location: "header", name: "X-Key", secret: "workspace-only" },
        },
    };
    const saving = invoke("httpSave", ws, [dir, leaf]);
    const reopening = invoke("httpCollection", ws);
    check((await saving).ok, "保存接口树和凭据");
    const loaded = await reopening;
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
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(address(), url);
    address().dispatchEvent(new Event("input", { bubbles: true }));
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
    if (document.querySelectorAll(".gan-tab-close").length !== 1) throw new Error("窗口里出现了其他面板");
    document.querySelector(".gan-tab-close").click();
    const discard = () => document.querySelector('[role="alertdialog"] [data-slot="alert-dialog-action"]');
    await waitFor("关闭有草稿的面板需确认", discard);
    discard().click();
    await waitFor("放弃草稿后面板关闭", () => !editor.isConnected);
    return checks;
}

async function main() {
    const root = path.resolve(__dirname, "../../test-output");
    const profile = await evaluate('await window.knock.invoke("getDataDir")');
    const relative = path.relative(root, profile.data.dir);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
        throw new Error("请用 launch-isolated 启动 test-output 下的隔离实例");
    const db = new DatabaseSync(path.join(profile.data.dir, "mypage.db"), { readOnly: true });
    const folder = await mkdtemp(path.join(root, "api-check-"));
    const file = path.join(folder, randomUUID() + ".txt");
    const server = http.createServer(endpoint);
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
