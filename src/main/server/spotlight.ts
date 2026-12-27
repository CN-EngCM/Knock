import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import type { FileHit, FileSearchOptions } from "./everything";

// ── Spotlight 文件搜索（工具 files 的 macOS 后端，对应 Windows 的 Everything）──
// mdfind 走系统 Spotlight 索引，无网络端口，与本应用「无 TCP/HTTP」约束一致。
// 与 es.exe 的差异（决定实现形态）：
// - 只做文件名匹配（-name 子串），没有 Everything 的查询语法——
//   only/exts 过滤与 name/size/dm 排序都在拿到路径后由 JS 复刻；
// - Spotlight 索引有延迟，刚落盘的文件可能搜不到（Everything 是实时监听）。

/** stdout 累积上限（约一万条路径）：防极端海量结果撑内存，截断后排序仍够用 */
const OUT_CAP = 512 * 1024;
const TIMEOUT_MS = 5000;
/** 限制同时等待的文件查询，避免一次把全部索引结果塞进文件系统队列。 */
const STAT_BATCH = 32;

/**
 * @param query 交给 Spotlight 的文件名关键词。
 * @param opts 类型、后缀、排序方向与结果上限。
 * @returns 文件属性读取成功、符合筛选条件且按指定顺序排列的命中项。
 */
export async function searchSpotlight(
    query: string,
    opts: FileSearchOptions,
): Promise<{ ok: true; hits: FileHit[] } | { ok: false; error: "failed" }> {
    const paths = await runMdfind(query);
    if (paths === null) return { ok: false, error: "failed" };

    const extensions = new Set(opts.exts.map((ext) => ext.toLowerCase()));
    const candidates = paths
        .map((path) => ({ path, name: path.slice(path.lastIndexOf("/") + 1) }))
        .filter(({ name }) => !extensions.size || matchExt(name, extensions));
    const direction = opts.ascending ? 1 : -1;
    if (opts.sort === "name") {
        // 名称已在索引里，先排好序，读够有效结果就不再访问后面的路径。
        const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
        candidates.sort((a, b) => direction * names.compare(a.name, b.name));
    }

    const hits: FileHit[] = [];
    for (let i = 0; i < candidates.length; i += STAT_BATCH) {
        const batch = candidates.slice(i, i + STAT_BATCH);
        // Promise.all 按输入顺序返回，排序键相同的文件不会因为磁盘响应先后而乱序。
        const stats = await Promise.all(batch.map(({ path }) => stat(path).catch(() => null)));
        for (const [index, st] of stats.entries()) {
            if (!st) continue; // 索引可能包含已删除或没有权限的路径。
            const isDir = st.isDirectory();
            if (opts.only === "file" && isDir) continue;
            if (opts.only === "folder" && !isDir) continue;
            hits.push({ ...batch[index], isDir, size: isDir ? 0 : st.size, mtime: isoLocal(st.mtime) });
            if (opts.sort === "name" && hits.length === opts.limit) return { ok: true, hits };
        }
    }

    // 大小和修改时间都要等所有候选的属性到齐再截取。定长本地时间串可直接按字典序比较。
    if (opts.sort === "size") hits.sort((a, b) => direction * (a.size - b.size));
    if (opts.sort === "dm") hits.sort((a, b) => direction * (a.mtime < b.mtime ? -1 : a.mtime > b.mtime ? 1 : 0));
    return { ok: true, hits: hits.slice(0, opts.limit) };
}

/** @param name 文件名。 @param exts 小写后缀集合。 @returns 最后一个点后的完整后缀是否匹配。 */
function matchExt(name: string, exts: ReadonlySet<string>): boolean {
    const i = name.lastIndexOf(".");
    if (i <= 0) return false; // 无后缀或隐藏文件（.gitignore）不参与
    return exts.has(name.slice(i + 1).toLowerCase());
}

/** Date → es 同款本地 ISO 串（2026-08-26T17:50:37）：前端按原串展示，不做时区换算 */
function isoLocal(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return (
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
        `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    );
}

/** 跑一次 mdfind -name：失败/超时返回 null；截断（超量 kill）时仍算成功 */
function runMdfind(query: string): Promise<string[] | null> {
    return new Promise((resolve) => {
        // stderr 是 Spotlight 的 locale 加载日志，直接丢弃（不读的 pipe 可能塞满阻塞子进程）
        const child = spawn("mdfind", ["-name", query], { stdio: ["ignore", "pipe", "ignore"] });
        let out = "";
        let killed = false;
        const timer = setTimeout(() => {
            killed = true;
            child.kill();
        }, TIMEOUT_MS);
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (d: string) => {
            out += d;
            if (out.length > OUT_CAP && !killed) {
                killed = true;
                child.kill();
            }
        });
        child.on("error", () => {
            clearTimeout(timer);
            resolve(null);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            // mdfind 成功与无命中都是 0；被我们主动 kill 的截断场景也照常解析已有输出
            if (code !== 0 && !killed) return resolve(null);
            resolve(
                out
                    .split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean),
            );
        });
    });
}
