import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowRight, Check, GripHorizontal, Pause, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n";
import type { Rect } from "../../../main/shot/protocol";
import { send, encode } from "./bridge";
import { compose, decode, type Mark, type Photo } from "./drawing";
import { appendFrame, displacement, signature } from "./stitch";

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
export function LongShot({ rect, marks, photos, onCancel }: Props) {
    const { t } = useI18n();
    const [auto, setAuto] = useState(false);
    const [horizontal, setHorizontal] = useState(false);
    const [hint, setHint] = useState<MessageKey>("shot.rolling");
    const [size, setSize] = useState("");
    const [extended, setExtended] = useState(false);
    const [busy, setBusy] = useState(false);
    const [frozen, setFrozen] = useState(false);
    const preview = useRef<HTMLDivElement>(null);
    const output = useRef<HTMLCanvasElement | null>(null);
    const direction = useRef(false);
    const automatic = useRef(false);
    const done = useRef(false);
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
        try {
            const raw = compose(photos, rect);
            previous.current = signature(raw, false);
            output.current = marks.length ? compose(photos, rect, marks, raw) : raw;
            preview.current?.replaceChildren(output.current);
            setSize(`${raw.width} × ${raw.height}`);
        } catch {
            onCancel();
            return;
        }
        const tick = async () => {
            if (stopped || done.current) return;
            const scroll =
                automatic.current && previous.current ? (direction.current ? "horizontal" : "vertical") : "manual";
            const result = await send({ op: "frame", scroll });
            if (stopped || done.current) return;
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
                const canvas = compose(frames, rect);
                frames.forEach((f) => f.image.close());
                if (stopped || done.current) return;
                const horizontal = direction.current;
                const next = signature(canvas, horizontal);
                if (previous.current && output.current) {
                    const shift = displacement(previous.current, next);
                    if (shift < 0) {
                        toggleAuto(false);
                        setHint("shot.mismatch");
                        return;
                    }
                    if (shift === 0) {
                        if (scroll !== "manual" && ++stalled >= 3) {
                            toggleAuto(false);
                            setHint("shot.stopped");
                            stalled = 0;
                        }
                        return;
                    }
                    output.current = appendFrame(output.current, canvas, shift, horizontal);
                    setExtended(true);
                } else output.current = canvas;
                stalled = 0;
                previous.current = next;
                setHint("shot.rolling");
                setSize(`${output.current.width} × ${output.current.height}`);
                preview.current?.replaceChildren(output.current);
            } catch (error) {
                toggleAuto(false);
                setHint(error instanceof RangeError ? "shot.scrollLimit" : "shot.captureError");
                if (error instanceof RangeError) {
                    stopped = true;
                    setFrozen(true);
                }
            } finally {
                if (!stopped && !done.current) timer = setTimeout(tick, automatic.current ? 110 : 190);
            }
        };
        void send({ op: "long", rect }).then((result) => {
            if (stopped) return;
            if (result.error) onCancel();
            else void tick();
        });
        const key = (e: KeyboardEvent) => {
            if (!stopped && !done.current && e.code === "KeyA" && !e.ctrlKey && !e.metaKey && !e.repeat)
                toggleAuto(!automatic.current);
        };
        window.addEventListener("keydown", key);
        return () => {
            stopped = true;
            clearTimeout(timer);
            window.removeEventListener("keydown", key);
        };
    }, [rect]);

    async function finish() {
        const image = output.current;
        if (!image || busy) return;
        setBusy(true);
        done.current = true;
        setFrozen(true);
        toggleAuto(false);
        try {
            const png = new Uint8Array(await (await encode(image)).arrayBuffer());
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
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("shot.close")}
                    onClick={() => void send({ op: "close" })}
                >
                    <X />
                </Button>
            </header>
            <div className="shot-long-preview" ref={preview} />
            <p role="status">{t(hint)}</p>
            <div className="flex gap-1">
                <Button
                    variant={horizontal ? "outline" : "default"}
                    disabled={extended || busy || frozen}
                    aria-pressed={!horizontal}
                    onClick={() => changeAxis(false)}
                >
                    <ArrowDown />
                    {t("shot.vertical")}
                </Button>
                <Button
                    variant={horizontal ? "default" : "outline"}
                    disabled={extended || busy || frozen}
                    aria-pressed={horizontal}
                    onClick={() => changeAxis(true)}
                >
                    <ArrowRight />
                    {t("shot.horizontal")}
                </Button>
            </div>
            <div className="flex gap-1">
                <Button
                    variant="outline"
                    disabled={!size || busy || frozen}
                    onClick={() => toggleAuto(!auto)}
                    title="A"
                >
                    {auto ? <Pause /> : <Play />}
                    {t(auto ? "shot.pause" : "shot.scrollAuto")}
                </Button>
                <Button disabled={!size || busy} onClick={() => void finish()}>
                    <Check />
                    {t("shot.finish")}
                </Button>
            </div>
        </div>
    );
}
