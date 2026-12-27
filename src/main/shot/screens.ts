import { desktopCapturer, screen, systemPreferences } from "electron";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { intersection, contains } from "../../shotGeometry";
import type { Frame, Point, Rect, Target } from "./protocol";
import { winControls } from "./controls";

const mac = process.platform === "darwin";

/** @returns 本次截图可供点击的顶层窗口，平台不提供几何信息时仍允许拖选。 */
export async function windowTargets(): Promise<Target[]> {
    try {
        if (process.platform === "win32") return (await import("./windows")).windows();
        if (mac) return (await import("./mac")).windows();
    } catch {
        /* 不可访问的窗口不参与智能选区。 */
    }
    return [];
}

/** @param target 定格前的顶层窗口。 @param point 屏幕坐标。 @returns 从最小控件到最外层容器的边界。 */
export async function controlTargets(target: Target, point: Point): Promise<Rect[]> {
    if (!target || !contains(target, point)) return [];
    let boxes: Rect[] = [];
    if (process.platform === "win32") boxes = await winControls(target.handle, point);
    if (mac && systemPreferences.isTrustedAccessibilityClient(false)) {
        boxes = (await import("./mac")).controls(target.handle, point);
    }
    const area = (box: Rect) => box.width * box.height;
    return boxes
        .filter((box) => contains(box, point) && (box.width < target.width - 2 || box.height < target.height - 2))
        .map((box) => intersection(box, target)!)
        .sort((a, b) => area(a) - area(b))
        .reduce<Rect[]>((result, box) => {
            const child = result.at(-1);
            if (
                !child ||
                (box.x <= child.x &&
                    box.y <= child.y &&
                    box.x + box.width >= child.x + child.width &&
                    box.y + box.height >= child.y + child.height &&
                    area(box) > area(child))
            )
                result.push(box);
            return result;
        }, []);
}

/** @param horizontal 是否向右滚动。 @returns 缺少控制其他应用的权限时保留手动滚动。 */
export async function scrollScreen(horizontal: boolean): Promise<boolean> {
    if (mac) {
        if (!systemPreferences.isTrustedAccessibilityClient(false)) return false;
        (await import("./mac")).scroll(horizontal);
    } else if (process.platform === "win32") (await import("./windows")).scroll(horizontal);
    else return false;
    return true;
}

/** @param rect 光标所在屏幕。 @returns 系统自带光标的 PNG。 */
async function captureMacCursor(rect: Rect): Promise<Buffer> {
    // 阻止写到剪贴板。screencapture 需要文件名，私有临时目录在读取后立即清理。
    const folder = await mkdtemp(join(tmpdir(), "knock-pointer-"));
    const file = join(folder, "screen.png");
    try {
        await promisify(execFile)(
            "/usr/sbin/screencapture",
            ["-x", "-C", "-R", [rect.x, rect.y, rect.width, rect.height].join(","), file],
            { timeout: 10000 },
        );
        return await readFile(file);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
}

/** @param cursor 是否包含鼠标。 @param region 长图只需要匹配框中的像素。 @returns 与每个相交显示器对应的原始帧。 */
export async function captureScreens(cursor: boolean, region?: Rect): Promise<Frame[]> {
    const displays = screen.getAllDisplays();
    const parts = displays.flatMap((display, index) => {
        const bounds = region ? intersection(display.bounds, region) : display.bounds;
        return bounds ? [{ display, index, bounds, scale: display.scaleFactor }] : [];
    });
    if (!parts.length) throw new Error("display");
    if (process.platform === "win32") {
        try {
            const { capture } = await import("./windows");
            return parts.map(({ bounds, scale }) => ({ bounds, scale, png: capture(bounds, cursor) }));
        } catch (error) {
            console.warn("[shot] GDI", error);
        }
    }
    const point = screen.getCursorScreenPoint();
    const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: {
            width: Math.max(...displays.map((d) => Math.round(d.bounds.width * d.scaleFactor))),
            height: Math.max(...displays.map((d) => Math.round(d.bounds.height * d.scaleFactor))),
        },
    });
    if (mac && systemPreferences.getMediaAccessStatus("screen") !== "granted") throw new Error("permission");
    return Promise.all(
        parts.map(async ({ display, index, bounds, scale }) => {
            if (mac && cursor && contains(bounds, point)) return { bounds, scale, png: await captureMacCursor(bounds) };
            const source =
                sources.find((s) => s.display_id === String(display.id)) ??
                sources.find((s) => !s.display_id && s.id === `screen:${index}:0`) ??
                (sources.length === displays.length ? sources[index] : undefined);
            if (!source || source.thumbnail.isEmpty()) throw new Error("screen");
            const image = source.thumbnail;
            if (!region) return { bounds, scale, png: image.toPNG() };
            const { width, height } = image.getSize(),
                d = display.bounds;
            const x = Math.round(((bounds.x - d.x) * width) / d.width),
                y = Math.round(((bounds.y - d.y) * height) / d.height);
            return {
                bounds,
                scale,
                png: image
                    .crop({
                        x,
                        y,
                        width: Math.min(width - x, Math.round((bounds.width * width) / d.width)),
                        height: Math.min(height - y, Math.round((bounds.height * height) / d.height)),
                    })
                    .toPNG(),
            };
        }),
    );
}
