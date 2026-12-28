import { useEffect, useEffectEvent, useMemo, useRef, useState, type PointerEvent } from "react";
import { MousePointer2 } from "lucide-react";
import { TipButton } from "@/tools/TipButton";
import { useI18n } from "@/i18n/useI18n";
import { maxPinZoom, PIN_MARGIN } from "../../../shotGeometry";
import { send, pngBlob } from "./bridge";
import { clamp } from "./drawing";
import { recognize, type TextLine } from "./ocr";
import type { Point, PinCommand } from "../../../main/shot/protocol";
import "./pin.css";

/** @param lines 带位置的文字行。 @returns 每个字按相邻预测位置的中点划分命中范围。 */
function glyphs(lines: TextLine[]) {
    return lines.flatMap((line, row) =>
        line.glyphs.map(({ x, text }, i) => {
            const left = i ? (line.glyphs[i - 1].x + x) / 2 : line.x;
            const right = i + 1 < line.glyphs.length ? (x + line.glyphs[i + 1].x) / 2 : line.x + line.width;
            return { x: left, y: line.y, width: right - left, height: line.height, row, text };
        }),
    );
}

/** @param view 图片显示区域。 @param width 原图宽度。 @param height 原图高度。 @returns 不含外发光的实际显示倍率。 */
function displayedZoom(view: HTMLElement, width: number, height: number): number {
    return (Math.max(view.clientWidth, view.clientHeight) * devicePixelRatio) / Math.max(width, height);
}

/** @param png 合成标注后的原始像素。 @returns 可移动、缩放并逐字复制的置顶贴图。 */
export function PinView({ png }: { png: Uint8Array }) {
    const { t } = useI18n();
    const [url, setUrl] = useState("");
    const [lines, setLines] = useState<TextLine[]>([]);
    const [message, setMessage] = useState("");
    const [pass, setPass] = useState<Point>();
    const [space, setSpace] = useState(false);
    const [selection, setSelection] = useState<[number, number] | null>(null);
    const [size, setSize] = useState({ width: 1, height: 1 });
    const moving = useRef<Point | null>(null);
    const anchor = useRef<number | null>(null);
    const zoom = useRef(1);
    const scale = useRef(devicePixelRatio);
    const opacity = useRef(1);
    const infoTimer = useRef<number | null>(null);
    const boxes = useMemo(() => glyphs(lines), [lines]);
    const from = selection ? Math.min(...selection) : -1;
    const to = selection ? Math.max(...selection) : -1;
    useEffect(() => {
        const file = pngBlob(png),
            source = URL.createObjectURL(file);
        setUrl(source);
        const controller = new AbortController();
        void recognize(file, controller.signal)
            .then(setLines)
            .catch(() => {
                if (!controller.signal.aborted) info(t("shot.ocrError"));
            });
        return () => {
            URL.revokeObjectURL(source);
            controller.abort();
            if (infoTimer.current) clearTimeout(infoTimer.current);
        };
    }, [png]);

    /** @param text 贴图上的短暂反馈，不改变原始图片。 */
    function info(text: string) {
        setMessage(text);
        if (infoTimer.current) clearTimeout(infoTimer.current);
        infoTimer.current = window.setTimeout(() => setMessage(""), 950);
    }
    /** @param command 菜单或快捷键提交的操作。 @returns 相应命令完成后的界面反馈。 */
    async function execute(command: PinCommand) {
        if (command === "close") {
            void send({ op: "close" });
            return;
        }
        if (command === "restore") {
            // 托盘或屏幕变化已由主进程解除穿透。
            setPass(undefined);
            return;
        }
        if (command === "pass") {
            const result = await send({ op: "pass", value: true });
            if (result.error) info(t("shot.failed"));
            else setPass(result.point);
            return;
        }
        if (command === "reset") {
            scale.current = devicePixelRatio;
            zoom.current = Math.min(1, maxPinZoom(size));
            const result = await send({ op: "zoom", factor: zoom.current });
            if (result.error) info(t("shot.failed"));
            else if (zoom.current < 1)
                info(t("shot.zoomLimit").replace("{percent}", String(Math.floor(zoom.current * 100))));
            return;
        }
        if (command === "copy" && selection) {
            let text = "";
            for (let i = from; i <= to; i++) {
                if (i > from && boxes[i].row !== boxes[i - 1].row) text += "\n";
                text += boxes[i].text;
            }
            const result = await send({ op: "text", text });
            info(t(result.error ? "shot.failed" : "shot.copied"));
            return;
        }
        const result = await send({ op: "pinOutput", action: command });
        if (result.error) info(t(command === "save" ? "shot.dirError" : "shot.failed"));
        else if (command === "copy") info(t("shot.copiedImage"));
    }
    const onCommand = useEffectEvent(execute);
    const selectAll = useEffectEvent(() => {
        if (boxes.length) setSelection([0, boxes.length - 1]);
    });
    useEffect(() => {
        const unsubscribe = window.shot.onMenu((command) => void onCommand(command));
        const down = (e: KeyboardEvent) => {
            if (e.code === "Space") {
                setSpace(true);
                e.preventDefault();
            }
            if ((e.ctrlKey || e.metaKey) && e.code === "KeyC") {
                e.preventDefault();
                void onCommand("copy");
            }
            if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") {
                e.preventDefault();
                void onCommand("save");
            }
            if ((e.ctrlKey || e.metaKey) && e.code === "KeyA") {
                e.preventDefault();
                selectAll();
            }
            if (e.code === "KeyO" && !e.ctrlKey && !e.metaKey && !e.repeat) void onCommand("image");
        };
        const up = (e: KeyboardEvent) => {
            if (e.code === "Space") setSpace(false);
        };
        const blur = () => {
            setSpace(false);
            release();
        };
        window.addEventListener("keydown", down);
        window.addEventListener("keyup", up);
        window.addEventListener("blur", blur);
        return () => {
            unsubscribe();
            window.removeEventListener("keydown", down);
            window.removeEventListener("keyup", up);
            window.removeEventListener("blur", blur);
        };
    }, []);
    /** @param event 指针事件。 @returns 当前坐标命中的字，移动经过空白时保留原选择。 */
    function hit(event: PointerEvent): number | null {
        const index = (document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null)?.dataset.glyph;
        return index === undefined ? null : Number(index);
    }
    /** @param e 在字上起拖选字，空格或空白起拖移动整张图。 */
    function down(e: PointerEvent) {
        if (e.button !== 0 || pass) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const start = space ? null : hit(e);
        const offset = { x: e.clientX - PIN_MARGIN, y: e.clientY - PIN_MARGIN };
        if (start !== null) {
            anchor.current = start;
            setSelection([start, start]);
            // 空格可能在别的应用仍有焦点时按下。抬起后不再接受迟到的查询结果。
            void send({ op: "pinDrag" }).then((result) => {
                if (!result.space || anchor.current !== start) return;
                anchor.current = null;
                setSelection(null);
                moving.current = offset;
            });
        } else {
            setSelection(null);
            moving.current = offset;
        }
    }
    /** @param e 贴图移动使用桌面坐标，选字使用窗口内坐标。 */
    function move(e: PointerEvent) {
        if (moving.current) {
            void send({
                op: "move",
                point: { x: Math.round(e.screenX - moving.current.x), y: Math.round(e.screenY - moving.current.y) },
            });
        } else if (anchor.current !== null) {
            const end = hit(e);
            if (end !== null && end !== selection?.[1]) setSelection([anchor.current, end]);
        }
    }
    function release() {
        moving.current = null;
        anchor.current = null;
    }

    return (
        <main
            className="shot-pin"
            style={{ inset: PIN_MARGIN }}
            data-space={space}
            data-pass={!!pass}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={(e) => {
                if (anchor.current !== null) move(e);
                release();
            }}
            onPointerCancel={release}
            onContextMenu={(e) => {
                e.preventDefault();
                if (!pass) void send({ op: "menu" });
            }}
            onDoubleClick={() => {
                if (!pass) void execute("close");
            }}
            onWheel={(e) => {
                if (pass) return;
                const step = Math.sign(e.deltaY);
                if (e.ctrlKey || e.metaKey) {
                    opacity.current = clamp(opacity.current - step * 0.05, 0.1, 1);
                    void send({ op: "opacity", value: opacity.current });
                    info(Math.round(opacity.current * 100) + "%");
                } else {
                    // 拖到另一缩放比例的屏幕后，按照当前实际像素换算一次，保持滚轮方向一致。
                    if (scale.current !== devicePixelRatio) {
                        scale.current = devicePixelRatio;
                        zoom.current = displayedZoom(e.currentTarget, size.width, size.height);
                    }
                    zoom.current = clamp(zoom.current * Math.pow(1.12, -step), 0.01, maxPinZoom(size));
                    void send({ op: "zoom", factor: zoom.current });
                    info(Math.round(zoom.current * 100) + "%");
                }
            }}
        >
            {url && (
                <img
                    src={url}
                    alt={t("shot.pin")}
                    draggable={false}
                    onError={() => void send({ op: "close" })}
                    onLoad={(e) => {
                        const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                        setSize({ width, height });
                        // 长图初次显示时已适应屏幕，第一次滚轮从当前实际比例继续缩放。
                        zoom.current = Math.min(1, displayedZoom(e.currentTarget, width, height));
                        void send({ op: "ready" });
                    }}
                />
            )}
            {boxes.map((box, i) => (
                <span
                    key={i}
                    data-glyph={i}
                    data-selected={i >= from && i <= to}
                    style={{
                        left: (box.x / size.width) * 100 + "%",
                        top: (box.y / size.height) * 100 + "%",
                        width: (box.width / size.width) * 100 + "%",
                        height: (box.height / size.height) * 100 + "%",
                    }}
                />
            ))}
            {pass && (
                <TipButton
                    variant="ghost"
                    size="icon"
                    className="exit-pass"
                    style={{ left: pass.x, top: pass.y + 4 }}
                    aria-label={t("shot.restore")}
                    label={t("shot.restore")}
                    onClick={async () => {
                        const result = await send({ op: "pass", value: false });
                        if (result.error) info(t("shot.failed"));
                        else setPass(undefined);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                >
                    <MousePointer2 size={17} />
                </TipButton>
            )}
            {message && <small>{message}</small>}
        </main>
    );
}
