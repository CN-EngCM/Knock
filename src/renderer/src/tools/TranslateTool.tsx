import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeftRight, Copy } from "lucide-react";
import { useToastManager } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { ToolIcon } from "@/components/ToolIcon";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Spinner } from "@/components/ui/spinner";
import { StatusBar, StatusBarItem } from "@/components/ui/statusbar";
import { Textarea } from "@/components/ui/textarea";
import { Toolbar } from "@/components/ui/toolbar";
import { api, type ApiResult, type TranslateResult, type YoudaoLangId } from "@/api/client";
import { useShortcutText } from "@/lib/shortcut";
import { useI18n } from "@/i18n/useI18n";
import { TipButton } from "./TipButton";
import { useToolInput } from "./toolInput";
import { youdaoErrKey } from "./youdaoErr";

// 有道翻译：请求经主进程（渲染进程直连被 CORS 拦，密钥也不进渲染包）。
// 输入防抖自动翻译，序号丢弃晚归结果（与 files 工具同款竞态约定）；
// 语言方向是个人偏好，存 localStorage（不属「运行时状态勿还原」范围）。
// 密钥未配置时行内引导直达设置页（openSettings 由 App 经 DockZone 传入）。

const DEBOUNCE_MS = 600;
const LS_FROM = "mypage-translate-from";
const LS_TO = "mypage-translate-to";

// 语言词汇表：须与 server/schemas.YOUDAO_LANG_IDS 手工对齐（渲染进程禁止运行时
// import server/ 的值，zod 在主进程仍会兜底校验）
const LANGS: readonly YoudaoLangId[] = [
    "zh-CHS",
    "zh-CHT",
    "en",
    "ja",
    "ko",
    "fr",
    "de",
    "ru",
    "es",
    "pt",
    "it",
    "ar",
    "th",
    "vi",
];
type FromId = "auto" | YoudaoLangId;

function loadLang(key: string, fallback: string, allowAuto: boolean): string {
    try {
        const v = localStorage.getItem(key);
        if ((allowAuto && v === "auto") || (LANGS as readonly string[]).includes(v ?? "")) return v as string;
    } catch {
        /* localStorage 不可用时用默认方向 */
    }
    return fallback;
}

export default function TranslateTool({
    initialInput,
    openSettings,
}: {
    initialInput?: string | null;
    openSettings?: () => void;
}) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const { text, setText } = useToolInput("translate", initialInput);
    const [from, setFrom] = useState<FromId>(() => loadLang(LS_FROM, "auto", true) as FromId);
    const [to, setTo] = useState<YoudaoLangId>(() => loadLang(LS_TO, "en", false) as YoudaoLangId);
    const [result, setResult] = useState<TranslateResult | null>(null);
    // idle=无输入；loading；done；error=有道/网络错误；noConfig=密钥未配置（引导去设置）
    const [status, setStatus] = useState<"idle" | "loading" | "done" | "error" | "noConfig">("idle");
    const [errCode, setErrCode] = useState("");
    const seq = useRef(0);
    const inputId = useId();
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const shortcut = useShortcutText("mod+enter");

    // 语言选择落盘（换 origin 会重置，与主题/布局同款已知限制）
    function pickFrom(v: FromId) {
        setFrom(v);
        try {
            localStorage.setItem(LS_FROM, v);
        } catch {
            /* 忽略存储失败 */
        }
    }
    function pickTo(v: YoudaoLangId) {
        setTo(v);
        try {
            localStorage.setItem(LS_TO, v);
        } catch {
            /* 忽略存储失败 */
        }
    }

    /** 请求结果落地：序号对不上 = 晚归旧包，直接丢弃 */
    function applyResult(my: number, r: ApiResult<TranslateResult>) {
        if (my !== seq.current) return;
        if (r.ok) {
            setResult(r.data);
            setStatus("done");
        } else if (r.error.kind === "not-configured") {
            setStatus("noConfig");
        } else {
            // bad-request 理论上到不了（输入已被本组件约束），也并进错误码展示兜底
            setErrCode(r.error.kind === "youdao" ? r.error.code : "bad-request");
            setStatus("error");
        }
    }

    // 翻译主链路：空输入回初始态；非空防抖后请求
    useEffect(() => {
        // 切换文本或语种时立即作废旧结果，防止防抖期间收到上一条译文。
        const my = ++seq.current;
        const q = text.trim();
        setResult(null);
        if (q === "") {
            setStatus("idle");
            return;
        }
        setStatus("loading");
        const timer = setTimeout(() => {
            if (my !== seq.current) return;
            void api.translate({ text: q, from, to }).then((r) => applyResult(my, r));
        }, DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [text, from, to]);

    function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
        if (e.nativeEvent.isComposing || e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const q = text.trim();
        if (q === "") return;
        // 手动提交使待发定时器与已发请求同时失效。
        const my = ++seq.current;
        setResult(null);
        setStatus("loading");
        void api.translate({ text: q, from, to }).then((r) => applyResult(my, r));
    }

    // ⇄ 交换方向：to 必然是新 from；from=auto 交换不出确定目标——
    // 已检测过用检测语言，否则退回简体中文（界面语言默认）
    function swap() {
        const nextFrom: FromId = to;
        const d = result?.detected ?? "";
        const nextTo: YoudaoLangId =
            from === "auto" ? ((LANGS as readonly string[]).includes(d) ? (d as YoudaoLangId) : "zh-CHS") : from;
        pickFrom(nextFrom);
        pickTo(nextTo);
    }

    async function copyResult() {
        if (status !== "done" || !result?.text) return;
        try {
            await navigator.clipboard.writeText(result.text);
            toast({ title: t("json.copied"), variant: "success" });
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        }
    }

    return (
        <div className="@container flex h-full min-h-0 flex-col">
            <Toolbar className="gan-no-drag flex-none justify-center gap-2 px-3">
                <OptionCombobox
                    className="min-w-0 flex-1 @xl:max-w-52"
                    aria-label={t("translate.from")}
                    value={from}
                    onValueChange={pickFrom}
                    options={[
                        { value: "auto", label: t("translate.lang.auto") },
                        ...LANGS.map((id) => ({ value: id, label: t(`translate.lang.${id}`) })),
                    ]}
                />
                <TipButton
                    label={t("translate.swap")}
                    aria-label={t("translate.swap")}
                    variant="ghost"
                    size="icon"
                    className="size-7 flex-none text-muted-foreground enabled:hover:text-foreground"
                    onClick={swap}
                >
                    <ArrowLeftRight />
                </TipButton>
                <OptionCombobox
                    className="min-w-0 flex-1 @xl:max-w-52"
                    aria-label={t("translate.to")}
                    value={to}
                    onValueChange={pickTo}
                    options={LANGS.map((id) => ({ value: id, label: t(`translate.lang.${id}`) }))}
                />
            </Toolbar>
            <div className="grid min-h-0 flex-1 grid-rows-2 @xl:grid-cols-2 @xl:grid-rows-1">
                <div className="flex min-h-0 min-w-0 flex-col">
                    <div className="flex h-9 flex-none items-center justify-between bg-background px-3">
                        <label htmlFor={inputId} className="text-xs font-medium">
                            {t("translate.source")}
                        </label>
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={!text}
                            className="text-muted-foreground"
                            onClick={() => {
                                setText("");
                                inputRef.current?.focus();
                            }}
                        >
                            {t("translate.clear")}
                        </Button>
                    </div>
                    <Textarea
                        autoFocus
                        ref={inputRef}
                        id={inputId}
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={onKeyDown}
                        spellCheck={false}
                        placeholder={t("translate.placeholder").replace("{shortcut}", shortcut)}
                        className="min-h-0 flex-1 resize-none rounded-none p-3 text-sm leading-relaxed shadow-none focus-visible:outline-none! dark:shadow-none"
                    />
                </div>
                <div className="flex min-h-0 min-w-0 flex-col border-t border-line bg-well @xl:border-t-0 @xl:border-l">
                    <div className="flex h-9 flex-none items-center justify-between bg-background px-3">
                        <span className="text-xs font-medium">{t("translate.output")}</span>
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={status !== "done" || !result?.text}
                            onClick={copyResult}
                        >
                            <Copy aria-hidden className="size-3.5" />
                            {t("translate.copy")}
                        </Button>
                    </div>
                    <div className="min-h-0 flex-1 overflow-auto p-3" role="status">
                        {status === "idle" && (
                            <p className="text-xs leading-5 text-muted-foreground">{t("translate.hint")}</p>
                        )}

                        {status === "loading" && (
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                <Spinner decorative />
                                {t("translate.loading")}
                            </div>
                        )}

                        {status === "noConfig" && (
                            <Empty className="px-1 py-4">
                                <ToolIcon id="translate" className="size-9" />
                                <EmptyHeader>
                                    <EmptyTitle>{t("translate.noConfig")}</EmptyTitle>
                                </EmptyHeader>
                                <EmptyContent>
                                    <Button
                                        appearance="standard"
                                        variant="primary"
                                        size="sm"
                                        className="px-4"
                                        onClick={() => openSettings?.()}
                                    >
                                        {t("translate.openSettings")}
                                    </Button>
                                </EmptyContent>
                            </Empty>
                        )}

                        {status === "error" && (
                            <Empty className="px-1 py-6">
                                <EmptyDescription className="text-destructive">
                                    {(() => {
                                        const k = youdaoErrKey(errCode);
                                        return k ? t(k) : `${t("translate.errFallback")}: ${errCode}`;
                                    })()}
                                </EmptyDescription>
                            </Empty>
                        )}

                        {status === "done" && result && (
                            <div className="flex flex-col gap-2 select-text">
                                <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                                    {result.text}
                                </div>
                                {result.dictUrl && (
                                    <a
                                        href={result.dictUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="w-fit text-xs text-muted-foreground underline hover:text-foreground"
                                    >
                                        {t("translate.dict")}
                                    </a>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>
            {status === "done" && result?.detected && (
                <StatusBar className="px-3">
                    <StatusBarItem className="text-muted-foreground">
                        {`${t("translate.detected")}: ${
                            (LANGS as readonly string[]).includes(result.detected)
                                ? t(`translate.lang.${result.detected as YoudaoLangId}`)
                                : result.detected
                        }`}
                    </StatusBarItem>
                </StatusBar>
            )}
        </div>
    );
}
