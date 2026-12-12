import { useCallback, useEffect, useRef, useState } from "react";
import { ToolIcon } from "@/components/ToolIcon";
import { BarcodeFormat, BrowserMultiFormatReader } from "@zxing/library";
import { useToastManager } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useI18n } from "@/i18n/useI18n";
import { useShortcutText } from "@/lib/shortcut";

// 条形码 / 二维码识别：@zxing/library（纯 JS）随本 chunk 懒加载。
type ScanResult = { text: string; format: string };

export default function ScanTool() {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const pasteShortcut = useShortcutText("mod+v");
    const [results, setResults] = useState<ScanResult[]>([]);
    const [dragOver, setDragOver] = useState(false);
    const [status, setStatus] = useState<"idle" | "loading" | "invalid" | "fail">("idle");
    const panel = useRef<HTMLDivElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    // 解码器可复用，每次挂载只初始化一次。
    const [reader] = useState(() => new BrowserMultiFormatReader());

    const decodeFile = useCallback(
        async (file: File) => {
            if (status === "loading") return;
            if (!file.type.startsWith("image/")) {
                setStatus("invalid");
                return;
            }
            setStatus("loading");
            const url = URL.createObjectURL(file);
            try {
                const r = await reader.decodeFromImageUrl(url);
                // 枚举值反查名字（QR_CODE / CODE_128 / EAN_13 …），没有名字的位组合退回数字
                const num = r.getBarcodeFormat() as number;
                const format = BarcodeFormat[num] ?? String(num);
                setResults((prev) => [{ text: r.getText(), format }, ...prev].slice(0, 8));
                setStatus("idle");
            } catch {
                setStatus("fail");
            } finally {
                URL.revokeObjectURL(url);
            }
        },
        [reader, status],
    );

    // 粘贴截图：paste 事件的 clipboardData 里取第一张图
    useEffect(() => {
        const onPaste = (e: ClipboardEvent) => {
            // 隐藏的工作区不能读取当前面板正在粘贴的图片，分屏时也要避开其他工具的输入区。
            const root = panel.current;
            if (e.defaultPrevented || !root?.checkVisibility({ visibilityProperty: true })) return;
            if (e.target instanceof Element && e.target !== document.body && !root.contains(e.target)) return;
            const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith("image/"));
            const file = item?.getAsFile();
            if (file) void decodeFile(file);
        };
        window.addEventListener("paste", onPaste);
        return () => window.removeEventListener("paste", onPaste);
    }, [decodeFile]);

    async function copyText(text: string) {
        try {
            await navigator.clipboard.writeText(text);
            toast({ title: t("json.copied"), variant: "success" });
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        }
    }

    return (
        <div
            ref={panel}
            className="@container flex h-full flex-col gap-4 overflow-auto p-4"
            onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
            }}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
            }}
            onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const file = e.dataTransfer.files[0];
                if (file) void decodeFile(file);
            }}
        >
            <div
                className={`flex min-h-44 flex-col items-center justify-center gap-4 rounded-xl border border-dashed p-4 text-center @xl:py-8 ${results.length ? "flex-none" : "flex-1"} ${
                    dragOver ? "border-primary bg-(--state-selected)" : "border-border bg-background"
                }`}
            >
                <ToolIcon id="scan" className="size-10" />
                <p className="text-control">{t("scan.drop").replace("{shortcut}", pasteShortcut)}</p>
                <Button
                    autoFocus
                    data-tool-focus
                    variant="primary"
                    disabled={status === "loading"}
                    onClick={() => fileInput.current?.click()}
                >
                    {status === "loading" && <Spinner decorative />}
                    {t(status === "loading" ? "scan.loading" : "scan.pick")}
                </Button>
                {(status === "fail" || status === "invalid") && (
                    <p role="alert" className="text-xs text-destructive">
                        {t(status === "fail" ? "scan.fail" : "scan.invalid")}
                    </p>
                )}
                <input
                    ref={fileInput}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void decodeFile(file);
                        e.target.value = ""; // 允许连续选择同一个文件
                    }}
                />
            </div>

            {results.length > 0 && (
                <section className="min-w-0" aria-live="polite">
                    <h3 className="flex items-center gap-2 pb-2 text-control font-medium">
                        {t("scan.results")}
                        <Badge variant="ghost" className="bg-background text-small tabular-nums">
                            {results.length}
                        </Badge>
                    </h3>
                    {results.map((r, i) => (
                        <div key={i} className="flex flex-wrap items-center gap-2 border-t border-line py-2.5">
                            <Badge
                                variant="ghost"
                                className="bg-well px-1.5 font-mono text-small text-muted-foreground"
                            >
                                {r.format}
                            </Badge>
                            <span className="order-last max-h-32 w-full min-w-0 overflow-auto text-control whitespace-pre-wrap select-text wrap-anywhere @md:order-none @md:flex-1">
                                {r.text}
                            </span>
                            <div className="ms-auto flex flex-wrap gap-1">
                                <Button variant="ghost" size="sm" onClick={() => copyText(r.text)}>
                                    {t("scan.copy")}
                                </Button>
                                {/^https?:\/\//i.test(r.text) && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => window.open(r.text, "_blank", "noreferrer")}
                                    >
                                        {t("scan.open")}
                                    </Button>
                                )}
                            </div>
                        </div>
                    ))}
                </section>
            )}
        </div>
    );
}
