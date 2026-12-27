import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { contains, intersection } from "../../../shotGeometry";
import type { Point, Rect, ShotStart } from "../../../main/shot/protocol";
import { useI18n } from "@/i18n/useI18n";
import { encode, pngBlob, send } from "./bridge";
import { clamp, compose, decode, outputScale, region, union, type Mark, type Photo } from "./drawing";
import { Lens, edges, inspectPixel, move, resize, useTarget, type Edge, type Overlay } from "./selection";
import { Toolbar, initialBrush, type Action, type Brush } from "./Toolbar";
import { LongShot } from "./LongShot";
import { readableText, recognize } from "./ocr";
import "./editor.css";

interface Scene {
    /** 不同显示器交替标注时使用同一支画笔。 */
    brush: Brush;
    /** 桌面逻辑选区。 */
    box: Rect | null;
    /** 已经确认的标注。 */
    marks: Mark[];
    /** 撤销后可以恢复的标注。 */
    undone: Mark[];
    /** 当前笔划的预览。 */
    draft: Mark | null;
    /** 工具栏只在一个屏幕上出现。 */
    owner: number;
}
interface Drag {
    /** 本次拖动的模式。 */
    kind: "select" | "move" | "draw" | Edge;
    /** 按下时的桌面位置。 */
    start: Point;
    /** 移动、缩放前的选区。 */
    before: Rect | null;
    /** 单击时选中此控件。 */
    target: Rect | null;
    /** 正在绘制的笔划。 */
    mark?: Mark;
}

/** @param start 主进程的定格图或要编辑的长图、贴图。 @returns 解码完成后才显示可交互的内容。 */
export function Editor({ start }: { start: ShotStart }) {
    const { t } = useI18n();
    const { view } = start;
    const [photos, setPhotos] = useState<Photo[]>();
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let images: Photo[] = [];
        const load = async () => {
            if (view.mode === "edit" && view.png) {
                const image = await createImageBitmap(pngBlob(view.png));
                images = [{ image, scale: 1, bounds: { x: 0, y: 0, width: image.width, height: image.height } }];
            } else if ("frames" in view) images = await Promise.all(view.frames.map(decode));
            setPhotos(images);
        };
        void load().catch(() => {
            if (view.mode === "edit") {
                void send({ op: "close" });
                return;
            }
            setFailed(true);
            void send({ op: "ready" });
        });
        return () => images.forEach((p) => p.image.close());
    }, [view]);
    if (failed)
        return (
            <button className="shot-message" onClick={() => void send({ op: "close" })}>
                {t("shot.fileError")}
            </button>
        );
    if (!photos) return null;
    return <Workspace start={start} photos={photos} overlay={"frames" in view ? view : undefined} />;
}

interface WorkspaceProps {
    /** 当前窗口任务。 */
    start: ShotStart;
    /** 屏幕或图片的原始像素。 */
    photos: Photo[];
    /** 独立编辑长图和贴图时没有屏幕遮罩。 */
    overlay?: Overlay;
}

/** @param props 本次窗口的坐标系及图像。 @returns 可跨屏框选的编辑区。 */
function Workspace({ start, photos, overlay }: WorkspaceProps) {
    const { t } = useI18n();
    const index = overlay?.index ?? 0;
    const current = photos[index];
    const desktop = useMemo(() => union(photos), [photos]);
    const [scene, setScene] = useState<Scene>(() => ({
        brush: initialBrush(),
        box: overlay ? null : desktop,
        marks: [],
        undone: [],
        draft: null,
        owner: index,
    }));
    const { box, marks, undone, draft, owner, brush } = scene;
    const [point, setPoint] = useState<Point | null>(null);
    const [typing, setTyping] = useState<Point | null>(null);
    const [dragging, setDragging] = useState(false);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [long, setLong] = useState<Rect | null>(null);
    const [code, setCode] = useState("");
    const area = useRef<HTMLDivElement>(null);
    const background = useRef<HTMLCanvasElement>(null);
    const preview = useRef<HTMLDivElement>(null);
    const channel = useRef<BroadcastChannel | null>(null);
    const drag = useRef<Drag | null>(null);
    const tap = useRef<{ at: number; point: Point; marks: Mark[] } | null>(null);
    const quick = overlay?.mode === "quick";
    const { target, cycle } = useTarget(overlay, box || dragging || busy ? null : point);
    const visible = box ?? target;
    const active = index === owner;
    const pending = useRef<AbortController | null>(null);

    useLayoutEffect(() => {
        if (long) return;
        if (overlay) {
            const canvas = background.current!;
            canvas.width = current.image.width;
            canvas.height = current.image.height;
            canvas.getContext("2d")!.drawImage(current.image, 0, 0);
            if (photos.length > 1) {
                const peer = new BroadcastChannel(overlay.group);
                peer.onmessage = (event) => {
                    if (event.data === "reading") setBusy(true);
                    else setScene(event.data);
                };
                channel.current = peer;
            }
            void send({ op: "cursor" }).then(({ point }) => {
                if (point && contains(current.bounds, point)) setPoint(point);
            });
        }
        void send({ op: "ready" });
        return () => {
            channel.current?.close();
            pending.current?.abort();
        };
    }, [photos, current, overlay, long]);

    /** @param changes 只有发起操作的窗口广播，接收端直接渲染，不转发。 */
    function update(changes: Partial<Scene>) {
        const next = { ...scene, ...changes, owner: index };
        setScene(next);
        channel.current?.postMessage(next);
    }

    useLayoutEffect(() => {
        const holder = preview.current;
        if (!holder || !box) return;
        if (overlay && !marks.length && !draft) {
            holder.replaceChildren();
            return;
        }
        try {
            const previous = holder.querySelector("canvas");
            const canvas = compose(photos, box, draft ? [...marks, draft] : marks, previous);
            if (canvas !== previous) holder.replaceChildren(canvas);
        } catch {
            setMessage(t("shot.limit"));
        }
    }, [box, photos, marks, draft, overlay, t, long]);

    // 拖动过程中不反复解码。扫码与 OCR 都只读取合成后的可见图像。
    useEffect(() => {
        setCode("");
        if (!box || !active || dragging || typing || draft || quick || long || busy) return;
        let live = true;
        const timer = setTimeout(async () => {
            try {
                const { readCode } = await import("./barcode");
                if (live) setCode(readCode(preview.current?.querySelector("canvas") ?? compose(photos, box, marks)));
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
            photos.length > 1 &&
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
            const lines = await recognize(await encode(compose(photos, rect)), controller.signal);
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
        if (action === "undo") {
            if (marks.length) update({ marks: marks.slice(0, -1), undone: [...undone, marks.at(-1)!] });
            return;
        }
        if (action === "redo") {
            if (undone.length) update({ marks: [...marks, undone.at(-1)!], undone: undone.slice(0, -1) });
            return;
        }
        if (action === "long") {
            if (overlay) setLong(box);
            return;
        }
        setBusy(true);
        try {
            const png = new Uint8Array(await (await encode(compose(photos, box, confirmed))).arrayBuffer());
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
        else if (brush.tool) update({ brush: { ...brush, tool: null } });
        else if (marks.length) void run("undo");
        else if (overlay && box) update({ box: null, undone: [] });
        else void run("close");
    }

    useEffect(() => {
        const keydown = async (e: KeyboardEvent) => {
            if (long || busy || dragging || typing || e.isComposing || e.target instanceof HTMLTextAreaElement) return;
            if (e.key === "Escape") return;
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
                const selected = same ? desktop : screenRect;
                update({ box: selected });
                if (quick) void quickRead(selected);
                return;
            }
            if (quick) return;
            if (key === "c" && !mod && point && overlay) {
                const photo = photos.find((p) => contains(p.bounds, point));
                if (photo) {
                    // 标注后的取色只看预览，避免直接读取马赛克下的颜色。
                    const painted = preview.current?.querySelector("canvas");
                    const color =
                        painted && box && contains(box, point)
                            ? inspectPixel({ bounds: box, image: painted }, point)
                            : inspectPixel(photo, point);
                    const result = await send({ op: "text", text: color });
                    if (!result.error) void send({ op: "close", completed: true });
                }
                return;
            }
            if (!box) return;
            if (overlay && !marks.length && key.startsWith("arrow")) {
                e.preventDefault();
                update({
                    box: move(
                        box,
                        {
                            x: Number(key === "arrowright") - Number(key === "arrowleft"),
                            y: Number(key === "arrowdown") - Number(key === "arrowup"),
                        },
                        desktop,
                    ),
                });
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
        window.addEventListener("keydown", keydown);
        return () => window.removeEventListener("keydown", keydown);
    });

    /** @param e 画笔和文字工具会改变点击目标，在第二次按下前结束双击，避免额外序号或笔划。 */
    function doubleTap(e: PointerEvent) {
        if (!box || !brush.tool || e.button !== 0 || busy || quick) return;
        if (e.target instanceof HTMLTextAreaElement && e.target.value) return;
        const p = locate(e);
        const last = tap.current;
        tap.current = null;
        if (!contains(box, p)) return;
        if (last && e.timeStamp - last.at < 400 && Math.hypot(last.point.x - p.x, last.point.y - p.y) <= 4) {
            e.preventDefault();
            e.stopPropagation();
            update({ marks: last.marks, draft: null });
            void run("copy", last.marks);
        } else tap.current = { at: e.timeStamp, point: p, marks };
    }

    /** @param e 按下时先判定手柄、移动或标注，直到抬起不再切换动作。 */
    function down(e: PointerEvent) {
        if (e.button !== 0 || busy || typing || drag.current) return;
        setMessage("");
        const p = locate(e);
        const edge = (e.target as HTMLElement).dataset.edge as Edge | undefined;
        const inside = !!box && contains(box, p);
        if (inside && brush.tool && !edge) {
            // 抑制舞台的默认聚焦，避免刚挂载的文本框在同一次点击里失焦。
            if (brush.tool === "text") {
                e.preventDefault();
                setTyping(p);
                return;
            }
            const mark: Mark = { ...brush, tool: brush.tool, points: [p] };
            if (brush.tool === "number") {
                mark.label = String(marks.filter((m) => m.tool === "number").length + 1);
                update({ marks: [...marks, mark], undone: [] });
                return;
            }
            drag.current = { kind: "draw", start: p, before: box, mark, target: null };
        } else {
            if (!overlay || marks.length) return;
            drag.current = { kind: edge ?? (inside ? "move" : "select"), start: p, before: box, target };
        }
        area.current!.setPointerCapture(e.pointerId);
        setDragging(true);
    }

    /** @param event 拖动起点。 @param p 当前位置。 @returns 按当前操作计算的新选区。 */
    function nextBox(event: Drag, p: Point): Rect {
        if (event.kind === "move" && event.before)
            return move(event.before, { x: p.x - event.start.x, y: p.y - event.start.y }, desktop);
        if (event.before && event.kind !== "select" && event.kind !== "draw" && event.kind !== "move")
            return resize(event.before, p, event.kind);
        return region(event.start, p);
    }

    /** @param e 当前指针。 @param complete 抬起时才将草稿写入撤销栈。 */
    function track(e: PointerEvent, complete = false) {
        const p = locate(e);
        // 指针事件保留亚像素位置，高缩放屏的相邻物理像素不能在这里舍入到同一个逻辑点。
        setPoint(
            overlay && contains(current.bounds, p)
                ? { x: current.bounds.x + e.clientX, y: current.bounds.y + e.clientY }
                : p,
        );
        const event = drag.current;
        if (!event) return;
        if (Math.hypot(event.start.x - p.x, event.start.y - p.y) > 4) tap.current = null;
        if (complete) {
            drag.current = null;
            setDragging(false);
        }
        if (event.mark) {
            const mark = event.mark;
            if (complete && mark.points.length === 1 && p.x === event.start.x && p.y === event.start.y) {
                update({ draft: null });
                return;
            }
            const free = mark.tool === "pen" || mark.tool === "highlight";
            const path = free ? [...mark.points, p] : [event.start, p];
            event.mark = { ...mark, points: path };
            if (complete) update({ marks: [...marks, event.mark], undone: [], draft: null });
            else update({ draft: event.mark });
            return;
        }
        const click = event.kind === "select" && Math.hypot(event.start.x - p.x, event.start.y - p.y) < 3;
        const selected = click ? event.target : nextBox(event, p);
        update({ box: selected, undone: [] });
        if (complete && selected && quick) void quickRead(selected);
    }

    if (long)
        return (
            <LongShot
                rect={long}
                marks={marks}
                photos={photos}
                onCancel={() => {
                    setLong(null);
                    setMessage(t("shot.failed"));
                }}
            />
        );
    const pos = visible && local(visible);
    const style =
        visible && pos ? { left: pos.x, top: pos.y, width: visible.width, height: visible.height } : undefined;
    const scale = visible ? outputScale(visible, photos) : 1;
    const onScreen = visible && intersection(visible, current.bounds);
    return (
        <main
            className={overlay ? "shot-screen" : "shot-editor"}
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
                onPointerEnter={() => {
                    if (overlay && photos.length > 1 && !drag.current) void send({ op: "focus" });
                }}
                onPointerMove={(e) => track(e)}
                onPointerUp={(e) => track(e, true)}
                onPointerCancel={() => {
                    drag.current = null;
                    setDragging(false);
                    update({ draft: null });
                }}
                onPointerLeave={() => {
                    if (!drag.current) setPoint(null);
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
                        {overlay &&
                            box &&
                            !marks.length &&
                            !brush.tool &&
                            edges.map((edge) => <span key={edge} data-edge={edge} />)}
                        {overlay && (
                            <span className="shot-size" style={{ top: (pos?.y ?? 0) < 24 ? 6 : -27 }}>
                                {Math.round(visible.width * scale)} × {Math.round(visible.height * scale)}
                            </span>
                        )}
                    </div>
                )}
                {typing && (
                    <textarea
                        className="shot-text"
                        autoFocus
                        placeholder={t("shot.input")}
                        style={{
                            left: local(typing).x,
                            top: local(typing).y,
                            color: brush.color,
                            fontSize: 12 + brush.size * 3,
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
                        onBlur={(e) => {
                            const label = e.currentTarget.value;
                            if (label.trim())
                                update({
                                    marks: [...marks, { ...brush, tool: "text", label, points: [typing] }],
                                    undone: [],
                                });
                            setTyping(null);
                        }}
                    />
                )}
                {point && overlay && !busy && (!box || (dragging && !draft)) && contains(current.bounds, point) && (
                    <Lens photo={current} point={point} quick={quick} smart={start.config.detect !== "off"} />
                )}
            </div>
            {active && box && !quick && !dragging && !busy && !typing && (
                <Toolbar
                    anchor={overlay ? { ...box, ...local(box) } : undefined}
                    brush={brush}
                    change={(brush) => update({ brush })}
                    undo={!!marks.length}
                    redo={!!undone.length}
                    replace={start.canReplace}
                    code={code}
                    mac={start.mac}
                    run={run}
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
