import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { contains, intersection } from "../../../shotGeometry";
import type { Point, Rect, ShotStart } from "../../../main/shot/protocol";
import { useI18n } from "@/i18n/useI18n";
import { encode, send } from "./bridge";
import {
    clamp,
    compose,
    readBitmap,
    outputScale,
    region,
    textStroke,
    union,
    visibleRect,
    type Mark,
    type Photo,
} from "./drawing";
import {
    Guides,
    Lens,
    adjust,
    arrowStep,
    edges,
    useTarget,
    type Edge,
    type LensHandle,
    type Overlay,
} from "./selection";
import { hitMark, insideShape, MarkHandles, transformMark, type Grip } from "./markEditing";
import { record, restore, type MarkHistory } from "./markHistory";
import { Toolbar, initialBrush, type Action, type Brush } from "./Toolbar";
import { LongShot } from "./LongShot";
import { readableText, recognize } from "./ocr";
import "./editor.css";

interface Scene extends MarkHistory {
    /** 不同显示器交替标注时使用同一支画笔。 */
    brush: Brush;
    /** 桌面逻辑选区。 */
    box: Rect | null;
    /** 当前画笔选中的标注下标，-1 时键盘调整截图选区。 */
    selected: number;
    /** 拖动时只替换预览，松手后再记入历史。 */
    draft: Mark | null;
    /** 工具栏只在一个屏幕上出现。 */
    owner: number;
}
type Drag = {
    /** 按下时的桌面位置。 */
    start: Point;
} & (
    | {
          /** 从空白处开始框选。 */
          kind: "select";
          /** 单击时命中的窗口或控件。 */
          target: Rect | null;
      }
    | {
          /** 调整截图范围。 */
          kind: "box";
          /** 选区手柄。 */
          handle: Edge | "move";
          /** 按下时的选区。 */
          before: Rect;
      }
    | {
          /** 添加新标注。 */
          kind: "draw";
          /** 当前笔迹。 */
          mark: Mark;
      }
    | {
          /** 在原位置修改已有标注。 */
          kind: "edit";
          /** 拖动的手柄或标注主体。 */
          handle: Grip;
          /** 被修改的标注下标。 */
          index: number;
          /** 开始拖动前的标注。 */
          before: Mark;
          /** 单击内部空白处取消选中，拖动则移动图形。 */
          interior?: boolean;
      }
);

/** @param start 主进程的定格图或要编辑的长图、贴图。 @returns 解码完成后才显示可交互的内容。 */
export function Editor({ start }: { start: ShotStart }) {
    const { t } = useI18n();
    const { view } = start;
    const [photo, setPhoto] = useState<Photo>();
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let image: ImageBitmap | undefined;
        const load = async () => {
            image = await readBitmap(view);
            const screen =
                "frames" in view
                    ? view.frames[view.index]
                    : { scale: 1, bounds: { x: 0, y: 0, width: image.width, height: image.height } };
            setPhoto({ ...screen, image });
        };
        void load().catch(() => {
            if (view.mode === "edit") {
                void send({ op: "close" });
                return;
            }
            setFailed(true);
            void send({ op: "ready" });
        });
        return () => image?.close();
    }, [view]);
    if (failed)
        return (
            <button
                className="shot-message"
                autoFocus
                onKeyDown={(e) => {
                    if (e.key === "Escape") void send({ op: "close" });
                }}
                onClick={() => void send({ op: "close" })}
            >
                {t("shot.fileError")}
            </button>
        );
    if (!photo) return null;
    return <Workspace start={start} current={photo} overlay={"frames" in view ? view : undefined} />;
}

interface WorkspaceProps {
    /** 当前窗口任务。 */
    start: ShotStart;
    /** 首帧只解码当前窗口对应的屏幕或图片。 */
    current: Photo;
    /** 独立编辑长图和贴图时没有屏幕遮罩。 */
    overlay?: Overlay;
}

/** @param props 本次窗口的坐标系及图像。 @returns 可跨屏框选的编辑区。 */
function Workspace({ start, current, overlay }: WorkspaceProps) {
    const { t } = useI18n();
    const index = overlay?.index ?? 0;
    const photos = useMemo(() => [current], [current]);
    const screens = overlay?.frames ?? photos;
    const bounds = useMemo(() => screens.map((screen) => screen.bounds), [screens]);
    const desktop = useMemo(() => union(bounds), [bounds]);
    const others = useRef(new Map<number, Promise<Photo>>());
    useEffect(() => {
        const loaded = others.current;
        return () => {
            for (const photo of loaded.values())
                void photo.then(
                    (p) => p.image.close(),
                    () => {},
                );
            loaded.clear();
        };
    }, []);

    /** @param rect 已确认的桌面选区。
     * @returns 仅补取相交屏的定格图。扫码和导出同时请求时共用一次解码。
     */
    async function photosFor(rect: Rect): Promise<Photo[]> {
        if (!overlay || screens.length === 1) return photos;
        const parts: (Photo | Promise<Photo>)[] = [];
        for (const [i, screen] of screens.entries()) {
            if (!intersection(screen.bounds, rect)) continue;
            if (i === index) {
                parts.push(current);
                continue;
            }
            let photo = others.current.get(i);
            if (!photo) {
                photo = send({ op: "screen", index: i }).then(async (result) => ({
                    ...screen,
                    image: await readBitmap(result),
                }));
                others.current.set(i, photo);
                void photo.catch(() => others.current.delete(i));
            }
            parts.push(photo);
        }
        return Promise.all(parts);
    }
    const [scene, setScene] = useState<Scene>(() => ({
        brush: initialBrush(),
        box: overlay ? null : desktop,
        selected: -1,
        marks: [],
        edits: [],
        undone: [],
        draft: null,
        owner: index,
    }));
    const { box, marks, edits, undone, draft, owner, brush, selected } = scene;
    const chosen = marks[selected];
    const [point, setPoint] = useState<Point | null>(() =>
        overlay && contains(current.bounds, overlay.pointer) ? overlay.pointer : null,
    );
    const [guides, setGuides] = useState(false);
    const [copyRgb, setCopyRgb] = useState(false);
    const shiftOnly = useRef(false);
    // 输入框保留正在输入的文字和光标，样式跟随这次编辑，确认后只记一次撤销。
    const [typing, setTyping] = useState<Mark | null>(null);
    const painting = useMemo(() => {
        if (typing && chosen) return marks.filter((_, i) => i !== selected);
        if (!draft) return marks;
        return chosen ? marks.map((mark, i) => (i === selected ? draft : mark)) : [...marks, draft];
    }, [marks, chosen, draft, selected, typing]);
    const [dragging, setDragging] = useState(false);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [long, setLong] = useState<{
        /** 开始滚动前的选区。 */
        rect: Rect;
        /** 仅包含与选区相交的原屏。 */
        photos: Photo[];
    } | null>(null);
    const [code, setCode] = useState("");
    const area = useRef<HTMLDivElement>(null);
    const textInput = useRef<HTMLTextAreaElement>(null);
    const background = useRef<HTMLCanvasElement>(null);
    const preview = useRef<HTMLDivElement>(null);
    const lens = useRef<LensHandle>(null);
    const channel = useRef<BroadcastChannel | null>(null);
    const drag = useRef<Drag | null>(null);
    const heldArrow = useRef<Mark | null>(null);
    const tap = useRef<{
        /** 首次按下的时间。 */
        at: number;
        /** 首次按下的桌面坐标。 */
        point: Point;
        /** 只撤回这次手势产生的笔划，保留输入框失焦时提交的文字。 */
        mark?: Mark;
    } | null>(null);
    const quick = overlay?.mode === "quick";
    const { target: candidate, cycle } = useTarget(
        overlay,
        box || dragging || busy ? null : point,
        start.config.detect === "control",
    );
    const target = candidate && visibleRect(candidate, bounds);
    const visible = box ?? target;
    const anchor = useMemo(
        () => (overlay && box ? { ...box, x: box.x - current.bounds.x, y: box.y - current.bounds.y } : undefined),
        [overlay, box, current],
    );
    const active = index === owner;
    const pending = useRef<AbortController | null>(null);

    useLayoutEffect(() => {
        if (long) return;
        let frame = 0;
        if (overlay) {
            const canvas = background.current!;
            canvas.width = current.image.width;
            canvas.height = current.image.height;
            canvas.getContext("2d")!.drawImage(current.image, 0, 0);
            if (screens.length > 1) {
                const peer = new BroadcastChannel(overlay.group);
                peer.onmessage = (event) => {
                    if (event.data === "reading") setBusy(true);
                    else if ("copyRgb" in event.data) setCopyRgb(event.data.copyRgb);
                    else if ("guides" in event.data) setGuides(event.data.guides);
                    else if ("pointer" in event.data) {
                        const { pointer } = event.data;
                        setPoint(pointer && contains(current.bounds, pointer) ? pointer : null);
                    } else setScene((previous) => ({ ...previous, ...event.data }));
                };
                channel.current = peer;
            }
            // 布局阶段的画布尚未绘制，跨过一次绘制再通知主进程，避免露出页面底色。
            frame = requestAnimationFrame(() => {
                frame = requestAnimationFrame(() => void send({ op: "ready" }));
            });
        } else void send({ op: "ready" });
        return () => {
            cancelAnimationFrame(frame);
            channel.current?.close();
            pending.current?.abort();
        };
    }, [photos, current, overlay, long]);

    /** @param changes 拖动只同步选框或预览笔迹，提交标注时才传递撤销记录。 */
    function update(changes: Partial<Scene>) {
        const patch = { ...changes, owner: index };
        setScene((previous) => ({ ...previous, ...patch }));
        channel.current?.postMessage(patch);
    }

    /** @param before 调整前的选框。 @param handle 手柄或整体移动。 @param delta 鼠标或键盘位移。 */
    function adjustBox(before: Rect, handle: Edge | "move", delta: Point) {
        // 移入错位屏幕的空隙时保留上一次有效范围，避免移动时意外裁小图片。
        const next = adjust(before, handle, delta, desktop);
        const clipped = visibleRect(next, bounds);
        if (clipped?.width === next.width && clipped.height === next.height) update({ box: next, selected: -1 });
    }

    /** @param at 新增或修改的位置。 @param mark 松手或确认后的标注，删除时为空。 @param repeat 是否合并同一次长按。 */
    function commit(at: number, mark: Mark | null, repeat = false) {
        update({ ...record(scene, at, mark, repeat), selected: mark ? at : -1, draft: null });
    }

    /** @param next 工具栏选项。 @param merge 是否合并连续输入的字号。切换工具时立即释放旧标注。 */
    function changeBrush(next: Brush, merge = false) {
        tap.current = null;
        const style =
            next.tool === "text"
                ? { color: next.color, size: next.fontSize, textOutline: next.textOutline }
                : { color: next.color, size: next.size };
        if (next.tool !== brush.tool) {
            update({ brush: next, selected: -1 });
        } else if (typing) {
            setTyping({ ...typing, ...style });
            update({ brush: next });
        } else if (
            chosen &&
            (chosen.color !== style.color || chosen.size !== style.size || chosen.textOutline !== style.textOutline)
        ) {
            update({ ...record(scene, selected, { ...chosen, ...style }, merge), brush: next });
        } else update({ brush: next });
    }

    /** 文字和工具栏字号框共用一次编辑，焦点离开两者时才按实际换行提交。 */
    function finishText() {
        const form = textInput.current?.form;
        if (!typing || !form) return;
        const label = new FormData(form).get("label") as string;
        const changed =
            !chosen ||
            label !== chosen.label ||
            typing.color !== chosen.color ||
            typing.size !== chosen.size ||
            typing.textOutline !== chosen.textOutline;
        if (label.trim() && changed) commit(chosen ? selected : marks.length, { ...typing, label });
        setTyping(null);
    }

    useLayoutEffect(() => {
        const holder = preview.current;
        if (!holder || !box) return;
        if (overlay && !painting.length) {
            holder.replaceChildren();
            return;
        }
        try {
            const previous = holder.querySelector("canvas");
            // 遮罩只绘制本屏可见的部分，跨屏的完整图像在需要输出时合成。
            const canvas = compose(photos, box, painting, previous);
            if (canvas !== previous) holder.replaceChildren(canvas);
        } catch {
            setMessage(t("shot.limit"));
        }
    }, [box, photos, painting, overlay, t, long]);

    // 在本次标注绘制完成后取色，鼠标不动时改颜色、撤销也会刷新放大镜。
    useLayoutEffect(() => {
        lens.current?.refresh(preview.current?.querySelector("canvas"));
    }, [current, point, box, painting, busy, long]);

    // 拖动过程中不反复解码。扫码与 OCR 都只读取合成后的可见图像。
    useEffect(() => {
        setCode("");
        if (!box || !active || dragging || typing || draft || quick || long || busy) return;
        let live = true;
        const timer = setTimeout(async () => {
            try {
                const { readCode } = await import("./barcode");
                if (!live) return;
                const painted = screens.length === 1 ? preview.current?.querySelector("canvas") : null;
                const images = painted ? photos : await photosFor(box);
                if (live) setCode(readCode(painted ?? compose(images, box, marks)));
            } catch {
                /* 大图仍可手动调整选区。 */
            }
        }, 360);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [photos, box, marks, dragging, active, typing, draft, quick, long, busy]);

    /** @param p 桌面坐标。 @returns 当前画布中的位置。 */
    function local(p: Point) {
        return { x: p.x - current.bounds.x, y: p.y - current.bounds.y };
    }
    /** @param e 指针事件。 @returns 桌面坐标，编辑长图时返回图片坐标。 */
    function locate(e: Pick<PointerEvent, "clientX" | "clientY" | "screenX" | "screenY">): Point {
        const bounds = area.current!.getBoundingClientRect();
        const x = Math.round(((e.clientX - bounds.left) * current.bounds.width) / bounds.width) + current.bounds.x;
        const y = Math.round(((e.clientY - bounds.top) * current.bounds.height) / bounds.height) + current.bounds.y;
        const outside =
            overlay &&
            screens.length > 1 &&
            (e.clientX < 0 || e.clientX >= innerWidth || e.clientY < 0 || e.clientY >= innerHeight);
        return {
            x: clamp(outside ? Math.round(e.screenX) : x, desktop.x, desktop.x + desktop.width),
            y: clamp(outside ? Math.round(e.screenY) : y, desktop.y, desktop.y + desktop.height),
        };
    }

    /** @param rect 确认的选区。直接提取只写入非空结果。 */
    async function quickRead(rect: Rect) {
        if (pending.current) return;
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        const claim = await send({ op: "quickRead" });
        if (claim.cancelled || claim.error) return;
        channel.current?.postMessage("reading");
        setMessage(t("shot.recognizing"));
        try {
            const lines = await recognize(await encode(compose(await photosFor(rect), rect)), controller.signal);
            const text = readableText(lines, start.config.merge);
            if (text.trim()) {
                const result = await send({ op: "text", text });
                if (result.error) throw new Error("clipboard");
                setMessage(t("shot.copied"));
            } else setMessage(t("shot.noText"));
        } catch {
            setMessage(t("shot.ocrError"));
        }
        setTimeout(() => void send({ op: "close", completed: true }), 900);
    }

    /** @param action 当前窗口工具栏或键盘发出的操作。 @param confirmed 双击时只导出双击前已确认的标注。 */
    async function run(action: Action, confirmed = marks) {
        if (action === "close") {
            void send({ op: "close" });
            return;
        }
        if (!box || busy || long) return;
        setMessage("");
        if (action === "undo" || action === "redo") {
            const next = restore(scene, action === "redo");
            if (next) {
                if (next.marks[next.selected]?.tool !== brush.tool) next.selected = -1;
                update(next);
            }
            return;
        }
        setBusy(true);
        try {
            const images = await photosFor(box);
            if (action === "long") {
                if (overlay) setLong({ rect: box, photos: images });
                return;
            }
            const png = new Uint8Array(await (await encode(compose(images, box, confirmed))).arrayBuffer());
            const result = await send({ op: "output", action, png, bounds: overlay ? box : undefined });
            if (result.error) setMessage(t(action === "save" ? "shot.dirError" : "shot.failed"));
        } catch {
            setMessage(t("shot.limit"));
        } finally {
            setBusy(false);
        }
    }

    function back() {
        if (busy) return;
        if (typing) setTyping(null);
        else if (brush.tool) changeBrush({ ...brush, tool: null });
        else if (edits.length) void run("undo");
        else if (overlay && box) update({ box: null });
        else void run("close");
    }

    useLayoutEffect(() => {
        const keydown = async (e: KeyboardEvent) => {
            // 等 Shift 松开再切换格式，期间按过其他键就按组合键处理。
            if (e.key === "Shift" && e.repeat) return;
            shiftOnly.current = false;
            if (
                typing ||
                e.isComposing ||
                e.target instanceof HTMLTextAreaElement ||
                e.target instanceof HTMLInputElement
            )
                return;
            if (e.key === "Escape") {
                e.preventDefault();
                if (e.repeat) return;
                if (chosen && !long && !busy && !dragging) update({ selected: -1 });
                else void run("close");
                return;
            }
            if (long || busy || dragging) return;
            const mod = e.ctrlKey || e.metaKey;
            const key = e.key.toLowerCase();
            if (mod && key === "a" && overlay) {
                e.preventDefault();
                const screenRect = current.bounds;
                const same =
                    box &&
                    box.x === screenRect.x &&
                    box.y === screenRect.y &&
                    box.width === screenRect.width &&
                    box.height === screenRect.height;
                const next = same ? desktop : screenRect;
                update({ box: next, selected: -1 });
                if (quick) void quickRead(next);
                return;
            }
            if (quick) return;
            if (key === "shift") {
                shiftOnly.current = !mod && !e.altKey && !!lens.current;
                return;
            }
            if (key === "c" && !mod && !e.altKey && !e.shiftKey && lens.current?.color) {
                e.preventDefault();
                if (e.repeat) return;
                const result = await send({ op: "text", text: lens.current.color });
                if (!result.error) void send({ op: "close", completed: true });
                return;
            }
            if (!box) return;
            if (overlay && !mod && !e.altKey && !e.shiftKey && ["w", "a", "s", "d"].includes(key)) {
                e.preventDefault();
                const result = await send({
                    op: "moveCursor",
                    axis: key === "a" || key === "d" ? "x" : "y",
                    step: key === "w" || key === "a" ? -1 : 1,
                });
                if (result.error) setMessage(t("shot.failed"));
                if (result.point) {
                    const here = contains(current.bounds, result.point);
                    setPoint(here ? result.point : null);
                    channel.current?.postMessage({ pointer: here ? null : result.point });
                }
                return;
            }
            if (key === "alt" && overlay && !mod && !e.shiftKey) {
                e.preventDefault();
                if (e.repeat) return;
                // 只同步显示状态，避免切换辅助线时把工具栏移到另一块屏幕。
                setGuides(!guides);
                channel.current?.postMessage({ guides: !guides });
                return;
            }
            if (chosen && key === "delete") {
                e.preventDefault();
                commit(selected, null);
                return;
            }
            if ((overlay || chosen) && key.startsWith("arrow")) {
                e.preventDefault();
                e.stopPropagation();
                const step = arrowStep(e.key, mod, e.shiftKey);
                if (!step || e.altKey) return;
                if (chosen) {
                    const changed = transformMark(chosen, step.handle, step.delta, desktop);
                    if (!e.repeat) heldArrow.current = null;
                    if (changed !== chosen) {
                        commit(selected, changed, e.repeat && heldArrow.current === chosen);
                        heldArrow.current = changed;
                    }
                } else adjustBox(box, step.handle, step.delta);
                return;
            }
            if (window.getSelection()?.toString()) return;
            const actions: Record<string, Action> = mod
                ? { s: "save", t: "pin", c: "copy", z: e.shiftKey ? "redo" : "undo", y: "redo" }
                : { o: "image", l: "long", enter: "copy" };
            const action = actions[key];
            if (action) {
                e.preventDefault();
                void run(action);
            }
        };
        const keyup = (e: KeyboardEvent) => {
            if (e.key !== "Shift" || !shiftOnly.current) return;
            shiftOnly.current = false;
            if (!lens.current || typing || e.isComposing) return;
            setCopyRgb(!copyRgb);
            channel.current?.postMessage({ copyRgb: !copyRgb });
        };
        const cancelShift = () => {
            shiftOnly.current = false;
        };
        window.addEventListener("keydown", keydown, true);
        window.addEventListener("keyup", keyup, true);
        window.addEventListener("blur", cancelShift);
        window.addEventListener("pointerdown", cancelShift, true);
        return () => {
            window.removeEventListener("keydown", keydown, true);
            window.removeEventListener("keyup", keyup, true);
            window.removeEventListener("blur", cancelShift);
            window.removeEventListener("pointerdown", cancelShift, true);
        };
    });

    /** @param e 画笔和文字工具会改变点击目标，在第二次按下前结束双击，避免额外序号或笔划。 */
    function doubleTap(e: PointerEvent) {
        if (!box || !brush.tool || e.button !== 0 || busy || quick) return;
        if ((e.target as HTMLElement).matches("[data-edge],[data-grip]")) {
            tap.current = null;
            return;
        }
        if (e.target instanceof HTMLTextAreaElement && e.target.value) return;
        const p = locate(e);
        const last = tap.current;
        tap.current = null;
        if (!contains(box, p)) return;
        if (last && e.timeStamp - last.at < 400 && Math.hypot(last.point.x - p.x, last.point.y - p.y) <= 4) {
            e.preventDefault();
            e.stopPropagation();
            const hit = hitMark(marks, brush.tool, p);
            if (hit >= 0 && marks[hit] !== last.mark) {
                if (brush.tool === "text") {
                    update({ selected: hit });
                    setTyping(marks[hit]);
                }
                return;
            }
            const confirmed = last.mark && marks.at(-1) === last.mark ? marks.slice(0, -1) : marks;
            if (confirmed !== marks) update({ marks: confirmed, edits: edits.slice(0, -1), selected: -1 });
            void run("copy", confirmed);
        } else tap.current = { at: e.timeStamp, point: p };
    }

    /** @param e 按下时先判定手柄、移动或标注，直到抬起不再切换动作。 */
    function down(e: PointerEvent) {
        if (e.button !== 0 || busy || typing || drag.current) return;
        setMessage("");
        const p = locate(e);
        const { edge, grip } = (e.target as HTMLElement).dataset as { edge?: Edge; grip?: Grip };
        const inside = !!box && contains(box, p);
        if (grip && chosen) {
            drag.current = { kind: "edit", start: p, handle: grip, index: selected, before: chosen };
        } else if (inside && brush.tool && !edge) {
            const hit = hitMark(marks, brush.tool, p);
            const interior = hit < 0 && chosen && insideShape(chosen, p);
            if (hit >= 0 || interior) {
                const at = interior ? selected : hit;
                update({ selected: at });
                drag.current = { kind: "edit", start: p, handle: "move", index: at, before: marks[at], interior };
            } else if (brush.tool === "text") {
                e.preventDefault();
                update({ selected: -1 });
                setTyping({
                    tool: "text",
                    points: [p],
                    color: brush.color,
                    size: brush.fontSize,
                    textOutline: brush.textOutline,
                });
                return;
            } else {
                const mark: Mark = { color: brush.color, size: brush.size, tool: brush.tool, points: [p] };
                if (brush.tool === "number") {
                    const last = marks.reduce((n, m) => (m.tool === "number" ? Math.max(n, Number(m.label)) : n), 0);
                    mark.label = String(last + 1);
                    if (tap.current) tap.current.mark = mark;
                    commit(marks.length, mark);
                    return;
                }
                update({ selected: -1 });
                drag.current = { kind: "draw", start: p, mark };
            }
        } else {
            if (!overlay) return;
            update({ selected: -1 });
            drag.current =
                box && (edge || inside)
                    ? { kind: "box", start: p, before: box, handle: edge ?? "move" }
                    : { kind: "select", start: p, target };
        }
        area.current!.setPointerCapture(e.pointerId);
        setDragging(true);
    }

    /** @param e 整个截图窗口内的指针事件，包括工具栏和文字框。 */
    function followPointer(e: PointerEvent) {
        if (!overlay) return;
        // 指针事件保留亚像素位置，高缩放屏的相邻物理像素不能在这里舍入到同一个逻辑点。
        const p = { x: current.bounds.x + e.clientX, y: current.bounds.y + e.clientY };
        const here = contains(current.bounds, p);
        setPoint(here ? p : null);
        // 拖动时指针由起始窗口捕获，其他屏幕收不到移动事件。
        if (drag.current && channel.current) {
            channel.current.postMessage({ pointer: here ? null : { x: e.screenX, y: e.screenY } });
        }
    }

    /** @param e 当前指针。 @param complete 抬起时才将草稿写入撤销栈。 */
    function track(e: PointerEvent<HTMLDivElement>, complete = false) {
        const p = locate(e);
        const event = drag.current;
        if (!event) {
            const hit =
                box &&
                brush.tool &&
                contains(box, p) &&
                (hitMark(marks, brush.tool, p) >= 0 || (chosen && insideShape(chosen, p)));
            e.currentTarget.style.cursor = hit ? "move" : "";
            return;
        }
        if (Math.hypot(event.start.x - p.x, event.start.y - p.y) > 4) tap.current = null;
        if (complete) {
            drag.current = null;
            setDragging(false);
        }
        const delta = { x: p.x - event.start.x, y: p.y - event.start.y };
        if (event.kind === "edit") {
            const changed =
                delta.x || delta.y ? transformMark(event.before, event.handle, delta, desktop) : event.before;
            if (!complete) update({ draft: changed });
            else if (changed === event.before) update({ draft: null, selected: event.interior ? -1 : event.index });
            else commit(event.index, changed);
            return;
        }
        if (event.kind === "draw") {
            const mark = event.mark;
            const free = mark.tool === "pen" || mark.tool === "highlight";
            if (complete && !delta.x && !delta.y && (!free || mark.points.length === 1)) {
                update({ draft: null });
                return;
            }
            const path = free ? [...mark.points, p] : [event.start, p];
            event.mark = { ...mark, points: path };
            if (complete) {
                if (tap.current) tap.current.mark = event.mark;
                commit(marks.length, event.mark);
            } else update({ draft: event.mark });
            return;
        }
        if (event.kind === "box") {
            adjustBox(event.before, event.handle, delta);
            return;
        }
        const next = Math.hypot(delta.x, delta.y) < 3 ? event.target : region(event.start, p);
        const clipped = next && visibleRect(next, bounds);
        update({ box: clipped, selected: -1 });
        if (complete && clipped && quick) void quickRead(clipped);
    }

    if (long)
        return (
            <LongShot
                rect={long.rect}
                marks={marks}
                photos={long.photos}
                onCancel={() => {
                    setLong(null);
                    setMessage(t("shot.failed"));
                }}
            />
        );
    const pos = visible && local(visible);
    const style =
        visible && pos ? { left: pos.x, top: pos.y, width: visible.width, height: visible.height } : undefined;
    const scale = visible ? outputScale(visible, screens) : 1;
    const onScreen = visible && intersection(visible, current.bounds);
    const textPoint = typing?.points[0];
    const showToolbar = active && !!box && !quick && !dragging && !busy;
    const styled = typing ?? chosen;
    const toolbarBrush: Brush = { ...brush };
    if (styled) {
        toolbarBrush.color = styled.color;
        if (styled.tool === "text") {
            toolbarBrush.fontSize = styled.size;
            toolbarBrush.textOutline = !!styled.textOutline;
        } else toolbarBrush.size = styled.size;
    }
    return (
        <main
            className={overlay ? "shot-screen" : "shot-editor"}
            onPointerEnter={(e) => {
                followPointer(e);
                if (overlay && screens.length > 1 && !drag.current) void send({ op: "focus" });
            }}
            onPointerMoveCapture={followPointer}
            onPointerDownCapture={followPointer}
            onPointerUpCapture={followPointer}
            onPointerLeave={() => {
                if (!drag.current) setPoint(null);
            }}
            onBlur={(e) => {
                if (!typing || e.relatedTarget === textInput.current || e.relatedTarget instanceof HTMLInputElement)
                    return;
                finishText();
            }}
            onContextMenu={(e) => {
                e.preventDefault();
                back();
            }}
        >
            <div
                className="shot-stage"
                ref={area}
                style={overlay ? undefined : { width: desktop.width, height: desktop.height }}
                data-draw={!!brush.tool}
                onPointerDownCapture={doubleTap}
                onPointerDown={down}
                onPointerMove={(e) => track(e)}
                onPointerUp={(e) => track(e, true)}
                onPointerCancel={() => {
                    drag.current = null;
                    setDragging(false);
                    update({ draft: null });
                }}
                onWheel={(e) => {
                    if (overlay && !box) cycle(e.deltaY);
                }}
                onDoubleClick={(e) => {
                    if (!brush.tool && !typing && box && contains(box, locate(e))) void run("copy");
                }}
            >
                {overlay && <canvas className="shot-base" ref={background} />}
                {overlay && !onScreen && <div className="shot-dim" />}
                {visible && onScreen && (
                    <div className="shot-selection" data-chosen={!!box} style={style}>
                        <div className="shot-preview" ref={preview} />
                        {box && chosen && !typing && <MarkHandles mark={draft ?? chosen} box={box} />}
                        {overlay && box && !quick && edges.map((edge) => <span key={edge} data-edge={edge} />)}
                        {overlay && (
                            <span className="shot-size" style={{ top: (pos?.y ?? 0) < 24 ? 6 : -27 }}>
                                {Math.round(visible.width * scale)} × {Math.round(visible.height * scale)}
                            </span>
                        )}
                    </div>
                )}
                {guides && anchor && !busy && !typing && <Guides box={anchor} point={point && local(point)} />}
                {typing && textPoint && box && (
                    <form className="contents" onSubmit={(event) => event.preventDefault()}>
                        <textarea
                            ref={textInput}
                            className="shot-text"
                            name="label"
                            wrap="hard"
                            autoFocus
                            defaultValue={typing.label}
                            placeholder={t("shot.input")}
                            style={{
                                left: local(textPoint).x,
                                top: local(textPoint).y,
                                minWidth: Math.min(120, box.x + box.width - textPoint.x),
                                maxWidth: `min(70vw, 780px, ${box.x + box.width - textPoint.x}px)`,
                                color: typing.color,
                                fontSize: typing.size,
                                WebkitTextStroke: `${textStroke(typing)}px white`,
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === "Escape") {
                                    e.currentTarget.value = "";
                                    e.currentTarget.blur();
                                } else if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    e.currentTarget.blur();
                                }
                            }}
                        />
                    </form>
                )}
            </div>
            {showToolbar && (
                <Toolbar
                    anchor={anchor}
                    brush={toolbarBrush}
                    textInput={typing ? textInput : undefined}
                    change={changeBrush}
                    undo={!!edits.length}
                    redo={!!undone.length}
                    replace={start.canReplace}
                    code={code}
                    mac={start.mac}
                    run={run}
                />
            )}
            {point && overlay && !busy && (
                <Lens
                    ref={lens}
                    photo={current}
                    point={point}
                    box={box}
                    copyRgb={copyRgb}
                    typing={!!typing}
                    quick={quick}
                    smart={start.config.detect !== "off"}
                />
            )}
            {message && (
                <button className="shot-message" role="status" onClick={() => setMessage("")}>
                    {message}
                </button>
            )}
        </main>
    );
}
