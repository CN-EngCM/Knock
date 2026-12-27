import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { contains } from "../../../shotGeometry";
import type { Point, Rect, ShotInit } from "../../../main/shot/protocol";
import { useI18n } from "@/i18n/useI18n";
import { clamp, region, type Photo } from "./drawing";
import { send } from "./bridge";

export type Overlay = Extract<ShotInit, { mode: "capture" | "quick" }>;

/** @param view 屏幕遮罩。 @param point 指针位置，拖选时暂停自动查找。 @returns 当前选中层级和切换操作。 */
export function useTarget(view: Overlay | undefined, point: Point | null) {
    const [children, setChildren] = useState<Rect[]>([]);
    const [level, setLevel] = useState(0);
    const index = view && point ? view.targets.findIndex((box) => contains(box, point)) : -1;
    const parent = view?.targets[index];
    useEffect(() => {
        setChildren([]);
        setLevel(0);
        if (!parent || !point) return;
        let live = true;
        const timer = setTimeout(async () => {
            const result = await send({
                op: "controls",
                point: { x: Math.round(point.x), y: Math.round(point.y) },
                index,
            });
            if (live && result.controls) setChildren(result.controls);
        }, 95);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [index, point, parent]);
    const choices = parent ? [...children, parent] : [];
    return {
        target: choices[Math.min(level, choices.length - 1)] ?? null,
        cycle: (delta: number) => setLevel((old) => clamp(old + Math.sign(delta), 0, Math.max(0, choices.length - 1))),
    };
}

/** @param photo 当前屏幕的原始像素。 @param point 桌面逻辑坐标。 @param target 显示像素的放大镜。 @returns 光标中心的 HEX 颜色。 */
export function inspectPixel(
    photo: { bounds: Rect; image: ImageBitmap | HTMLCanvasElement },
    point: Point,
    target?: HTMLCanvasElement,
): string {
    const canvas = target ?? document.createElement("canvas");
    const { image, bounds } = photo;
    const mid = target ? 7 : 0;
    canvas.width = canvas.height = mid * 2 + 1;
    const x = clamp(Math.round(((point.x - bounds.x) * image.width) / bounds.width), 0, image.width - 1);
    const y = clamp(Math.round(((point.y - bounds.y) * image.height) / bounds.height), 0, image.height - 1);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(image, mid - x, mid - y);
    const [r, g, b] = ctx.getImageData(mid, mid, 1, 1).data;
    return (
        "#" +
        [r, g, b]
            .map((n) => n.toString(16).padStart(2, "0"))
            .join("")
            .toUpperCase()
    );
}

/** @param photo 当前屏幕。 @param point 指针所在位置。 @param quick 是否为快捷识字。 @param smart 是否可选窗口。 @returns 避开鼠标的像素读数。 */
export function Lens({ photo, point, quick, smart }: { photo: Photo; point: Point; quick: boolean; smart: boolean }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [color, setColor] = useState("");
    const { t } = useI18n();
    const x = point.x - photo.bounds.x,
        y = point.y - photo.bounds.y;
    useLayoutEffect(() => {
        setColor(inspectPixel(photo, point, canvas.current!));
    }, [photo, point]);
    return (
        <aside
            className="shot-lens"
            style={{ left: x + 184 < innerWidth ? x + 22 : x - 170, top: y + 208 < innerHeight ? y + 22 : y - 192 }}
        >
            <div>
                <canvas ref={canvas} />
            </div>
            <p>
                <i style={{ background: color }} />
                {color}
                {!quick && <kbd>C</kbd>}
            </p>
            <small>{t(quick ? "shot.quick" : smart ? "shot.select" : "shot.manual")}</small>
        </aside>
    );
}

export type Edge = "nw" | "n" | "ne" | "w" | "e" | "sw" | "s" | "se";
export const edges: Edge[] = ["nw", "n", "ne", "w", "e", "sw", "s", "se"];

/** @param rect 按下手柄时的区域。 @param point 当前光标。 @param edge 当前手柄。 @returns 越过对边时自动反向的选区。 */
export function resize(rect: Rect, point: Point, edge: Edge): Rect {
    return region(
        { x: edge.includes("w") ? point.x : rect.x, y: edge.includes("n") ? point.y : rect.y },
        {
            x: edge.includes("e") ? point.x : rect.x + rect.width,
            y: edge.includes("s") ? point.y : rect.y + rect.height,
        },
    );
}

/** @param rect 原区域。 @param delta 移动的逻辑像素。 @param desktop 桌面边界。 @returns 保留原尺寸的选区。 */
export function move(rect: Rect, delta: Point, desktop: Rect): Rect {
    return {
        ...rect,
        x: clamp(rect.x + delta.x, desktop.x, desktop.x + desktop.width - rect.width),
        y: clamp(rect.y + delta.y, desktop.y, desktop.y + desktop.height - rect.height),
    };
}
