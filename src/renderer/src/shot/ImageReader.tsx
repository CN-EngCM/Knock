import { TipButton } from "@/tools/TipButton";
import { Textarea } from "@/components/ui/textarea";
import { useEffect, useRef, useState } from "react";
import { Check, ClipboardPaste, Copy, FolderOpen, ImagePlus, RefreshCw, ScanText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useI18n } from "@/i18n/useI18n";
import { pngBlob, send } from "./bridge";
import { recognize, readableText, type TextLine } from "./ocr";
import type { ShotStart } from "../../../main/shot/protocol";

/** @param start 本次识字的初始图片和换行偏好。 @returns 原图、可校对文字及复制操作。 */
export function ImageReader({ start }: { start: ShotStart }) {
    const { t } = useI18n();
    const [file, setFile] = useState<Blob | null>(() =>
        start.view.mode === "image" && start.view.png ? pngBlob(start.view.png) : null,
    );
    const [url, setUrl] = useState("");
    const [lines, setLines] = useState<TextLine[]>([]);
    const [merge, setMerge] = useState(start.config.merge);
    // 两种排版分别保留校对内容，切换回来时不丢失用户改过的字和换行。
    const [changes, setChanges] = useState<{
        /** 保留原换行时的校对稿。 */
        keep?: string;
        /** 合并段落时的校对稿。 */
        merge?: string;
    }>({});
    const [status, setStatus] = useState<"empty" | "busy" | "error" | "ready" | "fileError">("empty");
    const [copied, setCopied] = useState(false);
    const [drag, setDrag] = useState(false);
    const [problem, setProblem] = useState("");
    const picker = useRef<HTMLInputElement>(null);
    const layout = merge ? "merge" : "keep";
    const text =
        changes[layout] ??
        (merge && changes.keep !== undefined
            ? changes.keep.replace(/([^\n])\n(?=[^\n])/g, "$1 ")
            : readableText(lines, merge));

    const waitingForSource = useRef(Boolean(file));
    useEffect(() => {
        if (!waitingForSource.current) void send({ op: "ready" });
    }, []);
    useEffect(() => {
        if (!file) return;
        const src = URL.createObjectURL(file);
        setUrl(src);
        setLines([]);
        setChanges({});
        setStatus("busy");
        setCopied(false);
        setProblem("");
        const controller = new AbortController();
        void recognize(file, controller.signal)
            .then((result) => {
                if (controller.signal.aborted) return;
                setLines(result);
                setStatus("ready");
            })
            .catch(() => {
                if (!controller.signal.aborted) setStatus("error");
            });
        return () => {
            controller.abort();
            URL.revokeObjectURL(src);
        };
    }, [file]);

    useEffect(() => {
        const paste = (event: ClipboardEvent) => {
            const first = event.clipboardData?.files[0];
            if (first?.type.startsWith("image/")) {
                event.preventDefault();
                setFile(first);
            }
        };
        window.addEventListener("paste", paste);
        return () => window.removeEventListener("paste", paste);
    }, []);

    /** 用户主动点击时读取一次剪贴板图片。 */
    async function pasteImage() {
        const { png } = await send({ op: "readClipboard" });
        if (png) setFile(pngBlob(png));
        else setProblem(t("shot.empty"));
    }
    /** 只复制校对后的文字，错误和空结果保留原剪贴板。 */
    async function copy() {
        if (!text) return;
        const result = await send({ op: "text", text });
        if (result.error) {
            setProblem(t("shot.failed"));
            return;
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
    }
    const message =
        status === "fileError"
            ? t("shot.fileError")
            : status === "error"
              ? t("shot.ocrError")
              : status === "ready"
                ? t("shot.noText")
                : t("shot.noImage");
    return (
        <main
            className="reader"
            data-drag={drag || undefined}
            onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
            }}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false);
            }}
            onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                const file = e.dataTransfer.files[0];
                if (file?.type.startsWith("image/")) setFile(file);
                else setProblem(t("shot.fileError"));
            }}
        >
            <input
                type="file"
                accept="image/*"
                ref={picker}
                hidden
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) setFile(file);
                    e.target.value = "";
                }}
            />
            <header className="reader-head">
                <ScanText size={19} className="text-primary" />
                <h1>{t("shot.image")}</h1>
                <span>{t("shot.offline")}</span>
                <Button size="sm" appearance="standard" variant="outline" onClick={() => picker.current?.click()}>
                    <FolderOpen />
                    {t("shot.browse")}
                </Button>
                <Button size="sm" appearance="standard" variant="outline" onClick={() => void pasteImage()}>
                    <ClipboardPaste />
                    {t("shot.pasteImage")}
                </Button>
            </header>
            <section className="reader-source" aria-label={t("shot.source")}>
                {url && status !== "fileError" ? (
                    <img
                        key={url}
                        src={url}
                        alt={t("shot.source")}
                        onLoad={() => {
                            if (waitingForSource.current) {
                                waitingForSource.current = false;
                                void send({ op: "ready" });
                            }
                        }}
                        onError={() => {
                            if (waitingForSource.current) void send({ op: "close" });
                            else setStatus("fileError");
                        }}
                    />
                ) : (
                    <button onClick={() => picker.current?.click()}>
                        <ImagePlus size={42} strokeWidth={1.4} />
                        {t("shot.drop")}
                    </button>
                )}
            </section>
            <section className="reader-result">
                <div className="flex items-center gap-2">
                    <h2 className="flex-1">{t("shot.result")}</h2>
                    <TipButton
                        variant="ghost"
                        size="icon"
                        disabled={!file || status === "busy"}
                        label={t("shot.retry")}
                        aria-label={t("shot.retry")}
                        onClick={() => file && setFile(file.slice(0, file.size, file.type))}
                    >
                        <RefreshCw />
                    </TipButton>
                </div>
                {status === "busy" ? (
                    <div className="reader-wait" role="status">
                        <Spinner decorative />
                        {t("shot.recognizing")}
                    </div>
                ) : (
                    <Textarea
                        className="rounded-none bg-transparent shadow-none dark:shadow-none"
                        spellCheck={false}
                        aria-label={t("shot.result")}
                        value={text}
                        placeholder={message}
                        onChange={(e) => {
                            setCopied(false);
                            setChanges({ ...changes, [layout]: e.target.value });
                        }}
                    />
                )}
                <footer className="flex flex-wrap items-center gap-2">
                    <div className="reader-lines">
                        {(["keep", "merge"] as const).map((item) => (
                            <Button
                                variant="ghost"
                                size="sm"
                                key={item}
                                active={merge === (item === "merge")}
                                onClick={() => {
                                    setMerge(item === "merge");
                                    setCopied(false);
                                }}
                            >
                                {t(`shot.${item}`)}
                            </Button>
                        ))}
                    </div>
                    <Button
                        size="sm"
                        appearance="standard"
                        variant="primary"
                        className="ms-auto"
                        disabled={!text.trim() || status === "busy"}
                        onClick={() => void copy()}
                    >
                        {copied ? <Check /> : <Copy />}
                        {t(copied ? "shot.copied" : "shot.copyAll")}
                    </Button>
                </footer>
            </section>
            {problem && (
                <button className="shot-message" role="alert" onClick={() => setProblem("")}>
                    {problem}
                </button>
            )}
        </main>
    );
}
