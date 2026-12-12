import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Copy, FoldVertical, UnfoldVertical } from "lucide-react";
import { useToastManager } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { StatusBar, StatusBarItem } from "@/components/ui/statusbar";
import { Textarea } from "@/components/ui/textarea";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { ToolIcon } from "@/components/ToolIcon";
import { useI18n } from "@/i18n/useI18n";
import { useToolInput } from "./toolInput";

// JSON 格式化 / 压缩：纯前端实现，无依赖。
// 关闭工具即卸载本组件，输入内容随之丢弃（重开回到初始态）。
// initialInput = 搜索框素材注入（呼出时时限内复制的文本 → 推荐本工具 → 选中注入）。

const AUTO_FORMAT_MS = 300;

/** 报错的位置：行列（从 1 数）、末尾缺内容、或者定不了位 */
type JsonError = { line: number; col: number } | "end" | "unknown";

/** 把 JSON.parse 的英文报错换成位置。V8 的报错里多半有「position N」，行列自己按原文算，不信它括号里的；
 *  只有「末尾缺内容」和定不了位的两种情况没有行列 */
function locateError(input: string, e: unknown): { error: JsonError; pos: number | null } {
    const message = e instanceof Error ? e.message : String(e);
    if (/end of JSON input/i.test(message)) return { error: "end", pos: input.length };
    const m = /position (\d+)/.exec(message);
    if (!m) return { error: "unknown", pos: null };
    const pos = Number(m[1]);
    const before = input.slice(0, pos);
    // 列号 = 到上一个换行的距离；没有换行时 lastIndexOf 是 -1，刚好得到从 1 数的列
    return { error: { line: before.split("\n").length, col: pos - before.lastIndexOf("\n") }, pos };
}

/** @param text JSON.stringify 输出的完整结果。
 * @returns 按键名、字符串和其他值区分颜色，保留原文供选取和复制。
 */
function highlightJson(text: string) {
    // 大结果保留单个文本节点，避免海量标签拖慢输入和滚动。
    if (text.length > 50000) return text;
    const parts = text.split(/("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)/g);
    if (parts.length > 4001) return text;
    return parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const key = parts[i + 1].startsWith(":");
        const color = key ? "text-info" : part.startsWith('"') ? "text-primary" : "text-warning";
        return (
            <span key={i} className={color}>
                {part}
            </span>
        );
    });
}

export default function JsonTool({ initialInput }: { initialInput?: string | null }) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const { text: input, setText: setInput } = useToolInput("json", initialInput);
    const [output, setOutput] = useState("");
    const preview = useMemo(() => highlightJson(output), [output]);
    const [error, setError] = useState<JsonError | null>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const inputId = useId();
    const timer = useRef<number | undefined>(undefined);

    // mode：format / minify 是用户点了按钮；auto 是输入停顿后自动格式化。
    // 出错时光标只在点按钮那种情况下才跳到出错处：自动格式化是边打边触发的，跳了会把正在打的字打断
    const run = useCallback((text: string, mode: "format" | "minify" | "auto") => {
        // 手动压缩后不再让同一段输入的延时格式化覆盖结果。
        window.clearTimeout(timer.current);
        try {
            const v = JSON.parse(text);
            setOutput(JSON.stringify(v, null, mode === "minify" ? 0 : 2));
            setError(null);
        } catch (e) {
            const { error: located, pos } = locateError(text, e);
            setOutput("");
            setError(located);
            const el = inputRef.current;
            if (mode === "auto" || pos === null || !el) return;
            el.focus();
            el.setSelectionRange(pos, Math.min(pos + 1, text.length));
            // Chrome 设了选区也不会滚过去：失焦再聚焦一次，才会把出错的位置滚进视野
            el.blur();
            el.focus();
        }
    }, []);

    // 输入停顿后自动格式化：贴进来就能看到结果，错了只在状态条提示。空输入回到初始态
    useEffect(() => {
        // 立即作废上一次的结果，防止等待自动格式化期间复制到旧文本。
        setOutput("");
        setError(null);
        if (!input.trim()) return;
        timer.current = window.setTimeout(() => run(input, "auto"), AUTO_FORMAT_MS);
        return () => window.clearTimeout(timer.current);
    }, [input, run]);

    async function copy() {
        if (!output) return;
        try {
            await navigator.clipboard.writeText(output);
            toast({ title: t("json.copied"), variant: "success" });
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        }
    }

    const errorText =
        error === null
            ? null
            : error === "unknown"
              ? t("json.errUnknown")
              : error === "end"
                ? t("json.errEnd")
                : t("json.errAt").replace("{line}", String(error.line)).replace("{col}", String(error.col));

    return (
        <div className="@container flex h-full min-h-0 flex-col">
            <Toolbar className="gan-no-drag flex-none gap-3 px-3">
                <ToolbarGroup>
                    <Button variant="primary" size="sm" disabled={!input.trim()} onClick={() => run(input, "format")}>
                        <UnfoldVertical aria-hidden className="size-3.5" />
                        {t("json.format")}
                    </Button>
                    <Button variant="outline" size="sm" disabled={!input.trim()} onClick={() => run(input, "minify")}>
                        <FoldVertical aria-hidden className="size-3.5" />
                        {t("json.minify")}
                    </Button>
                </ToolbarGroup>
                <StatusBar role="status" className="min-w-0 flex-1 border-t-0 bg-transparent px-0">
                    <StatusBarItem
                        status={errorText ? "error" : output ? "online" : undefined}
                        className={errorText ? "text-destructive" : "text-muted-foreground"}
                    >
                        {errorText ?? (output ? t("json.ok") : "")}
                    </StatusBarItem>
                </StatusBar>
            </Toolbar>
            {/* 窄分屏上下排，输入和结果各自滚动。 */}
            <div className="grid min-h-0 flex-1 grid-rows-2 @xl:grid-cols-2 @xl:grid-rows-1">
                <div className="flex min-h-0 min-w-0 flex-col">
                    <div className="flex h-9 flex-none items-center justify-between bg-background px-3">
                        <label htmlFor={inputId} className="text-xs font-medium">
                            {t("json.input")}
                        </label>
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={!input}
                            className="text-muted-foreground"
                            onClick={() => {
                                setInput("");
                                inputRef.current?.focus();
                            }}
                        >
                            {t("json.clear")}
                        </Button>
                    </div>
                    <Textarea
                        id={inputId}
                        autoFocus
                        ref={inputRef}
                        value={input}
                        aria-invalid={!!errorText}
                        onChange={(e) => setInput(e.target.value)}
                        spellCheck={false}
                        placeholder={t("json.placeholder")}
                        className="min-h-0 flex-1 resize-none rounded-none p-3 font-mono text-control leading-5 shadow-none focus-visible:outline-none! dark:shadow-none"
                    />
                </div>
                <div className="flex min-h-0 min-w-0 flex-col border-t border-line bg-well @xl:border-t-0 @xl:border-l">
                    <div className="flex h-9 flex-none items-center justify-between bg-background px-3">
                        <span className="text-xs font-medium">{t("json.output")}</span>
                        <Button variant="ghost" size="sm" disabled={!output} onClick={copy}>
                            <Copy aria-hidden className="size-3.5" />
                            {t("json.copy")}
                        </Button>
                    </div>
                    <div className="flex min-h-0 flex-1 overflow-auto p-3">
                        {output ? (
                            <pre className="select-text font-mono text-control leading-5 whitespace-pre">{preview}</pre>
                        ) : (
                            !errorText && (
                                <div className="m-auto flex flex-col items-center gap-3 text-center text-xs leading-5 text-muted-foreground">
                                    <ToolIcon id="json" className="size-9" />
                                    {t("json.preview")}
                                </div>
                            )
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
