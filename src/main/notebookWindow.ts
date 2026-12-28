import { app, ipcMain, protocol, type WebContents } from "electron";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";

/** 画板脚本与宿主使用不同来源，只提供随包静态文件。 */
export function registerDrawing() {
    // 单独启动构建入口时 getAppPath 指向 out/main，开发环境从项目目录读取静态资源。
    const root = join(app.isPackaged ? app.getAppPath() : process.cwd(), "assets", "drawio");
    const types: Record<string, string> = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
        ".txt": "text/plain; charset=utf-8",
        ".css": "text/css; charset=utf-8",
    };
    protocol.handle("knockdraw", async (request) => {
        const url = new URL(request.url);
        const name = url.pathname.slice(1);
        const mime = types[extname(name)];
        if (
            request.method !== "GET" ||
            url.host !== "editor" ||
            !mime ||
            !/^([a-zA-Z0-9_-]+\/)*[\w.-]+\.\w+$/.test(name)
        )
            return new Response(null, { status: 404 });
        try {
            const bytes = await readFile(join(root, name));
            const headers = new Headers({ "content-type": mime, "x-content-type-options": "nosniff" });
            headers.set(
                "content-security-policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'",
            );
            return new Response(new Uint8Array(bytes), { headers });
        } catch {
            return new Response(null, { status: 404 });
        }
    });
}

let reader: WebContents | null = null;
let next = 0;
let pending: Promise<boolean> | undefined;

/** @param page 主窗口。仅在有笔记面板时才需要向渲染端收集编辑框里的最后一次输入。 */
export function registerBookWindow(page: WebContents) {
    page.ipc.on("mp:book-active", (event, active: unknown) => {
        if (event.senderFrame === page.mainFrame) reader = active === true ? page : null;
    });
    page.on("did-navigate", () => {
        if (reader === page) reader = null;
    });
}

/** @returns 主窗口是否有需要在退出前询问的笔记面板。 */
export function hasBookWindow() {
    return !!reader && !reader.isDestroyed();
}

/** @returns 退出或迁移前等待各编辑器的保存回执。超时和失败一律保留当前窗口。 */
export function flushBookWindow(): Promise<boolean> {
    if (pending) return pending;
    const page = reader;
    if (!page || page.isDestroyed()) return Promise.resolve(true);
    const token = ++next;
    pending = new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => {
            clearTimeout(timer);
            ipcMain.removeListener("mp:book-flushed", reply);
            resolve(ok);
        };
        const reply = (ev: Electron.IpcMainEvent, id: unknown, ok: unknown) => {
            if (!page.isDestroyed() && ev.senderFrame === page.mainFrame && id === token) done(ok === true);
        };
        const timer = setTimeout(() => done(false), 20000);
        ipcMain.on("mp:book-flushed", reply);
        page.send("mp:book-flush", token);
    }).finally(() => {
        pending = undefined;
    });
    return pending;
}
