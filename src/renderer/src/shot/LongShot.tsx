import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowRight, Check, GripHorizontal, Pause, Play, X } from "lucide-react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TipButton } from "@/tools/TipButton";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n";
import type { Rect } from "../../../main/shot/protocol";
import { send, encode } from "./bridge";
import { compose, decode, type Mark, type Photo } from "./drawing";
import { appendFrame, cropLongImage, displacement, signature, type LongImage } from "./stitch";

type Props = {
    /** 只采集用户明确框出的区域。 */
    rect: Rect;
    /** 冻结桌面用于首帧及拼接定位，不从正在滚动的窗口重取首帧。 */
    photos: Photo[];
    /** 进入长截图前已画在第一帧的标注。 */
    marks: Mark[];
    /** 控制窗创建失败时返回原选区。 */
    onCancel: () => void;
};

/** @param props 原选区及标注。 @returns 可拖到正文外的实时拼接预览。 */
export default function LongShot(props: Props) {
    return (
        <TooltipProvider>
            <Controls {...props} />
        </TooltipProvider>
    );
}

/** @param props 当前工具状态与操作。 @returns 支持悬停提示的操作区。 */
function Controls({ rect, marks, photos, onCancel }: Props) {
    const { t } = useI18n();
    const [auto, setAuto] = useState(false);
    const [horizontal, setHorizontal] = useState(false);
    const [hint, setHint] = useState<MessageKey>("shot.rolling");
    const [size, setSize] = useState("");
    const [extended, setExtended] = useState(false);
    const [busy, setBusy] = useState(false);
    const [frozen, setFrozen] = useState(false);
    const preview = useRef<HTMLDivElement>(null);
    const output = useRef<LongImage | null>(null);
    const direction = useRef(false);
    const automatic = useRef(false);
    const finishMode = useRef<"sample" | "preview" | null>(null);
    const [partial, setPartial] = useState(false);
    const previous = useRef<Uint8Array | null>(null);

    /** @param value 请求自动滚动，采样前还会检查指针是否位于选区。 */
    function toggleAuto(value: boolean) {
        automatic.current = value;
        setAuto(value);
        setHint(value ? "shot.hoverScroll" : "shot.rolling");
    }
    /** @param value 是否沿横向拼接。 */
    function changeAxis(value: boolean) {
        if (extended || busy || frozen) return;
        toggleAuto(false);
        previous.current = signature(compose(photos, rect), value);
        direction.current = value;
        setHorizontal(value);
    }
    useEffect(() => {
        let stopped = false;
        let timer: ReturnType<typeof setTimeout>;
        let stalled = 0;
        // 采样逐帧串行执行，配准和拼接完成后就能复用同一张选区画布。
        let sample: HTMLCanvasElement | null = null;
        try {
            const raw = compose(photos, rect);
            previous.current = signature(raw, false);
            const canvas = marks.length ? compose(photos, rect, marks, raw) : raw;
            output.current = { canvas, width: canvas.width, height: canvas.height };
            preview.current?.replaceChildren(canvas);
        } catch {
            onCancel();
            return;
        }
        // 仅保存预览时立即冻结点击时的画布，忽略仍在采集或解码的帧。
        const finished = () => stopped || finishMode.current === "preview";
        const tick = async () => {
            if (finished()) return;
            // 完成请求在下一次采样开始时生效，上一帧必须先拼完，再补取一次不滚动的画面。
            const last = finishMode.current === "sample";
            const scroll = !last && automatic.current ? (direction.current ? "horizontal" : "vertical") : "manual";
            const result = await send({ op: "frame", scroll });
            if (finished()) return;
            let matched = false;
            try {
                if (result.cancelled) return;
                if (result.error === "outside") {
                    setHint("shot.hoverScroll");
                    return;
                }
                if (result.error === "permission") {
                    toggleAuto(false);
                    setHint("shot.access");
                    return;
                }
                if (!result.frames) throw new Error("frame");
                const frames = await Promise.all(result.frames.map(decode));
                try {
                    if (finished()) return;
                    sample = compose(frames, rect, [], sample);
                } finally {
                    for (const frame of frames) frame.image.close();
                }
                const horizontal = direction.current;
                const next = signature(sample, horizontal);
                const shift = displacement(previous.current!, next);
                if (shift < 0) {
                    toggleAuto(false);
                    setHint("shot.mismatch");
                    setPartial(true);
                    return;
                }
                if (shift === 0) {
                    matched = true;
                    setPartial(false);
                    setHint((old) => (old === "shot.mismatch" || old === "shot.captureError" ? "shot.rolling" : old));
                    if (scroll !== "manual" && ++stalled >= 3) {
                        toggleAuto(false);
                        setHint("shot.stopped");
                        stalled = 0;
                    }
                    return;
                }
                output.current = appendFrame(output.current!, sample, shift, horizontal);
                matched = true;
                setPartial(false);
                setExtended(true);
                stalled = 0;
                previous.current = next;
                setHint("shot.rolling");
                setSize(`${output.current.width} × ${output.current.height}`);
                if (preview.current?.firstChild !== output.current.canvas)
                    preview.current?.replaceChildren(output.current.canvas);
            } catch (error) {
                toggleAuto(false);
                setHint(error instanceof RangeError ? "shot.scrollLimit" : "shot.captureError");
                setPartial(true);
                if (error instanceof RangeError) {
                    stopped = true;
                    setFrozen(true);
                }
            } finally {
                if (last && matched && !stopped) {
                    stopped = true;
                    await exportPreview();
                } else {
                    if (last || stopped) {
                        finishMode.current = null;
                        setBusy(false);
                    }
                    if (!finished()) timer = setTimeout(tick, finishMode.current ? 0 : automatic.current ? 110 : 190);
                }
            }
        };
        void send({ op: "long", rect }).then((result) => {
            if (stopped) return;
            if (result.error) onCancel();
            else {
                setSize(`${output.current!.width} × ${output.current!.height}`);
                void tick();
            }
        });
        const key = (e: KeyboardEvent) => {
            if (!stopped && !finishMode.current && e.code === "KeyA" && !e.ctrlKey && !e.metaKey && !e.repeat)
                toggleAuto(!automatic.current);
        };
        window.addEventListener("keydown", key);
        return () => {
            stopped = true;
            clearTimeout(timer);
            window.removeEventListener("keydown", key);
        };
    }, [rect]);

    /** 停止发起新滚动，最后一次取样无法对齐时允许用户保留已拼接的画面。 */
    function finish() {
        if (busy || !output.current) return;
        setBusy(true);
        toggleAuto(false);
        if (frozen || partial) {
            finishMode.current = "preview";
            void exportPreview();
        } else finishMode.current = "sample";
    }

    /** @returns 把已确认的画面交给编辑器。打开失败时允许再次提交。 */
    async function exportPreview() {
        setFrozen(true);
        try {
            const canvas = cropLongImage(output.current!);
            const png = new Uint8Array(await (await encode(canvas)).arrayBuffer());
            if ((await send({ op: "finish", png })).error) setHint("shot.failed");
        } catch {
            setHint("shot.scrollLimit");
        } finally {
            setBusy(false);
        }
    }
    return (
        <div className="shot-long">
            <header>
                <GripHorizontal size={16} />
                {t("shot.scroll")}
                <span>{size}</span>
                <TipButton
                    label={t("shot.close")}
                    variant="ghost"
                    size="icon"
                    aria-label={t("shot.close")}
                    onClick={() => void send({ op: "close" })}
                >
                    <X />
                </TipButton>
            </header>
            <div className="shot-long-preview" ref={preview} />
            <p role="status">{t(hint)}</p>
            <div className="flex gap-1">
                <Button
                    size="sm"
                    variant="outline"
                    active={!horizontal}
                    disabled={extended || busy || frozen}
                    onClick={() => changeAxis(false)}
                >
                    <ArrowDown />
                    {t("shot.vertical")}
                </Button>
                <Button
                    size="sm"
                    variant="outline"
                    active={horizontal}
                    disabled={extended || busy || frozen}
                    onClick={() => changeAxis(true)}
                >
                    <ArrowRight />
                    {t("shot.horizontal")}
                </Button>
            </div>
            <div className="flex gap-1">
                <TipButton
                    variant="outline"
                    size="sm"
                    appearance="standard"
                    disabled={!size || busy || frozen}
                    onClick={() => toggleAuto(!auto)}
                    label={t("shot.autoKey") + " (A)"}
                >
                    {auto ? <Pause /> : <Play />}
                    {t(auto ? "shot.pause" : "shot.scrollAuto")}
                </TipButton>
                <Button size="sm" appearance="standard" variant="primary" disabled={!size || busy} onClick={finish}>
                    <Check />
                    {t(partial ? "shot.finishPartial" : "shot.finish")}
                </Button>
            </div>
        </div>
    );
}
