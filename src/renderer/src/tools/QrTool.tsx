import { useEffect, useId, useRef, useState } from "react";
import { Copy, Download } from "lucide-react";
import QRCode from "qrcode";
import { useToastManager } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { OptionCombobox } from "@/components/OptionCombobox";
import { ToolIcon } from "@/components/ToolIcon";
import { useI18n } from "@/i18n/useI18n";
import { useToolInput } from "./toolInput";

// 二维码生成：qrcode 库（纯 JS）在本 chunk 内静态引入——chunk 本身
// 就是被 dock 面板懒加载的，关闭面板即整体卸载。
// 模块颜色固定黑白：扫码器对深底浅码的识别远差于白底黑码，不随主题翻转。
// initialInput = 搜索框素材注入（如呼出时限内复制的 URL）。
export default function QrTool({ initialInput }: { initialInput?: string | null }) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const { text, setText } = useToolInput("qr", initialInput);
    const id = useId();
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const [size, setSize] = useState(216);
    const [ec, setEc] = useState<"L" | "M" | "Q" | "H">("M");
    const [url, setUrl] = useState("");
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let alive = true;
        setFailed(false);
        setUrl("");
        if (!text.trim()) return;
        QRCode.toDataURL(text, { width: size, margin: 2, errorCorrectionLevel: ec })
            .then((u) => {
                if (alive) setUrl(u);
            })
            .catch(() => {
                if (alive) setFailed(true);
            });
        return () => {
            alive = false;
        };
    }, [text, size, ec]);

    async function copyImage() {
        if (!url) return;
        try {
            const blob = await (await fetch(url)).blob();
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
            toast({ title: t("qr.copied"), variant: "success" });
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        }
    }

    function save() {
        if (!url) return;
        const a = document.createElement("a");
        a.href = url;
        a.download = "qrcode.png";
        a.click();
        toast({ title: t("qr.saved"), variant: "success" });
    }

    return (
        <div className="@container flex h-full flex-col overflow-auto">
            <div className="m-auto grid w-full max-w-4xl gap-4 p-3 @xl:grid-cols-[minmax(0,1fr)_42%] @xl:gap-6 @xl:p-5 @2xl:gap-9 @2xl:p-7">
                <div className="flex min-w-0 flex-col gap-3 @xl:gap-4">
                    <Field>
                        <div className="flex items-center justify-between">
                            <FieldLabel htmlFor={id}>{t("qr.content")}</FieldLabel>
                            <Button
                                size="sm"
                                variant="ghost"
                                className="text-muted-foreground"
                                disabled={!text}
                                onClick={() => {
                                    setText("");
                                    inputRef.current?.focus();
                                }}
                            >
                                {t("qr.clear")}
                            </Button>
                        </div>
                        <Textarea
                            id={id}
                            ref={inputRef}
                            autoFocus
                            spellCheck={false}
                            value={text}
                            aria-invalid={failed}
                            placeholder={t("qr.placeholder")}
                            onChange={(e) => setText(e.target.value)}
                            className="h-16 resize-y p-3 text-sm leading-6 @xl:h-40 @2xl:h-52"
                        />
                    </Field>
                    <div className="flex flex-wrap items-end gap-3">
                        <Field className="min-w-24 flex-1">
                            <FieldLabel htmlFor={`${id}-size`}>{t("qr.size")}</FieldLabel>
                            <OptionCombobox
                                id={`${id}-size`}
                                aria-label={t("qr.size")}
                                value={String(size)}
                                onValueChange={(value) => setSize(Number(value))}
                                options={[128, 216, 512].map((pixels) => ({
                                    value: String(pixels),
                                    label: `${pixels} px`,
                                }))}
                            />
                        </Field>
                        <Field className="min-w-24 flex-1">
                            <FieldLabel htmlFor={`${id}-ec`}>{t("qr.ec")}</FieldLabel>
                            <OptionCombobox
                                id={`${id}-ec`}
                                aria-label={t("qr.ec")}
                                value={ec}
                                onValueChange={setEc}
                                options={(["L", "M", "Q", "H"] as const).map((level) => ({
                                    value: level,
                                    label: level,
                                }))}
                            />
                        </Field>
                    </div>
                    <div className="flex flex-wrap gap-2 @xl:mt-auto">
                        <Button variant="primary" className="h-8" onClick={copyImage} disabled={!url}>
                            <Copy className="size-3.5" aria-hidden />
                            {t("qr.copy")}
                        </Button>
                        <Button variant="outline" className="h-8" onClick={save} disabled={!url}>
                            <Download className="size-3.5" aria-hidden />
                            {t("qr.save")}
                        </Button>
                    </div>
                </div>
                {/* 预览跟随面板缩放，复制和保存始终使用所选尺寸的原图。 */}
                <div
                    className="grid min-h-40 min-w-0 place-items-center rounded-xl border border-line bg-well bg-[radial-gradient(var(--line)_1px,transparent_1px)] bg-size-[12px_12px] p-3 @xl:p-5"
                    role="status"
                >
                    {url ? (
                        <img
                            src={url}
                            alt={t("qr.preview")}
                            className="h-auto max-h-48 max-w-full rounded-md object-contain @xl:max-h-none"
                        />
                    ) : (
                        <Empty className="px-1 py-2">
                            <ToolIcon id="qr" className="size-12" />
                            <EmptyDescription className={failed ? "text-destructive" : undefined}>
                                {t(failed ? "qr.failed" : "qr.empty")}
                            </EmptyDescription>
                        </Empty>
                    )}
                </div>
            </div>
        </div>
    );
}
