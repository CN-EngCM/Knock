import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { screen } from "electron";
import script from "./controls.ps1?raw";
import type { Point, Rect } from "./protocol";

// UI Automation 可能等待其它应用响应。查询放到独立进程，超时仍可手动选区。
let helper: ChildProcessWithoutNullStreams | undefined;
let receive: ((boxes: Rect[]) => void) | undefined;
// 启动 PowerShell 时鼠标可能已经换了位置。只补查最后停留的点。
let nextQuery: ((run: boolean) => void) | undefined;

/** 截图结束时释放自动化对象，避免应用长时间持有别的窗口。 */
export function stopControls(): void {
    const child = helper;
    helper = undefined;
    nextQuery?.(false);
    nextQuery = undefined;
    receive?.([]);
    child?.kill();
}

/** @returns 仅在智能选区需要时创建的几何查询进程。 */
function startControls(): ChildProcessWithoutNullStreams {
    const exe = join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
    );
    const child = spawn(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
    child.stderr.resume();
    const ended = () => {
        if (helper === child) stopControls();
    };
    child.once("error", ended);
    child.once("exit", ended);
    child.stdin.on("error", ended);
    createInterface({ input: child.stdout }).on("line", (line) => {
        if (helper !== child) return;
        const boxes: Rect[] = [];
        for (const item of line.split("|")) {
            const values = item.split(",").map(Number);
            if (values.length !== 4 || !values.every(Number.isSafeInteger)) continue;
            const [x, y, width, height] = values;
            if (width > 1 && height > 1) boxes.push(screen.screenToDipRect(null, { x, y, width, height }));
        }
        receive?.(boxes);
    });
    return child;
}

/** @param handle 截图前记录的顶层窗口。 @param point 屏幕逻辑位置。 @returns 命中的控件外框。 */
export function winControls(handle: number, point: Point): Promise<Rect[]> {
    if (receive) {
        nextQuery?.(false);
        return new Promise((resolve) => {
            nextQuery = (run) => resolve(run ? winControls(handle, point) : []);
        });
    }
    const child = (helper ??= startControls());
    const { x, y } = screen.dipToScreenPoint(point);
    return new Promise((resolve) => {
        const timer = setTimeout(stopControls, 1800);
        receive = (boxes) => {
            clearTimeout(timer);
            receive = undefined;
            resolve(boxes);
            const next = nextQuery;
            nextQuery = undefined;
            next?.(true);
        };
        child.stdin.write(`${handle} ${x} ${y}\n`);
    });
}
