import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, CircleAlert, Copy, Download, File, Radio, Search, X } from "lucide-react";
import { api, type HttpResponse } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Scope, Scopebar, Toolbar, ToolbarGroup, ToolbarSearch } from "@/components/ui/toolbar";
import { useToastManager } from "@/components/ui/toast";
import { useI18n } from "@/i18n/useI18n";
import { TipButton } from "../TipButton";
import { highlightJson } from "../jsonView";
import { errorKey, formatJson, type RequestRun } from "./model";

type Props = {
    /** 已选请求最近一次的运行状态，空白接口没有响应。 */
    run?: RequestRun;
};

/** @param size 界面显示的正文大小，单位为字节。
 * @returns 便于比较的大小和单位。
 */
function sizeText(size: number): string {
    if (size < 1024) return size + " B";
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KiB";
    return (size / 1024 / 1024).toFixed(2) + " MiB";
}

/** @param response 最近一次返回的预览。
 * @returns 服务端即使未指定 JSON 类型也可自动识别，截断文本始终保持原样。
 */
function prettyBody(response?: HttpResponse): string | null {
    if (!response || response.kind !== "text" || response.truncated || !response.preview.trim()) return null;
    try {
        return formatJson(response.preview);
    } catch {
        return null;
    }
}

/** @param props 当前请求的响应。
 * @returns 状态信息、原文、预览和保存操作。
 */
export function ResponseView({ run }: Props) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const [headers, setHeaders] = useState(false);
    const [raw, setRaw] = useState(false);
    const [finding, setFinding] = useState(false);
    const [query, setQuery] = useState("");
    const [match, setMatch] = useState(0);
    const hit = useRef<HTMLElement>(null);
    const response = run?.status === "done" ? run.response : undefined;
    const rawEncoding = response?.rawEncoding;
    const pretty = useMemo(() => prettyBody(response), [response]);
    const text = headers
        ? (response?.headers.map(([key, value]) => key + ": " + value).join("\n") ?? "")
        : response?.kind === "text"
          ? !raw && pretty !== null
              ? pretty
              : response.preview
          : "";
    // 只保留总数和当前命中位置，搜索空格等高频字符也不创建海量下标。
    const { count, index } = useMemo(() => {
        if (!finding || !query) return { count: 0, index: -1 };
        const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        let count = 0;
        let index = -1;
        while (pattern.test(text)) {
            if (count === match) index = pattern.lastIndex - query.length;
            count++;
        }
        return { count, index };
    }, [finding, query, text, match]);
    const preview = useMemo(() => {
        // 即使单字命中数万次，界面也只需为当前位置创建一处标记。
        if (index >= 0)
            return (
                <>
                    {text.slice(0, index)}
                    <mark ref={hit}>{text.slice(index, index + query.length)}</mark>
                    {text.slice(index + query.length)}
                </>
            );
        return !headers && !raw && pretty !== null ? highlightJson(text) : text;
    }, [text, headers, raw, pretty, query, index]);
    useEffect(() => {
        hit.current?.scrollIntoView({ block: "nearest" });
    }, [query, index, text]);

    /** @param delta 正负分别代表下一个和上一个匹配。 */
    function move(delta: number) {
        if (count) setMatch((current) => (current + delta + count) % count);
    }

    /** @returns 将当前视图的文本写入剪贴板并提示结果。 */
    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            toast({ title: t("json.copied"), variant: "success" });
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        }
    }

    /** @returns 让主进程保存完整正文，取消选择时不弹出成功提示。 */
    async function download() {
        if (!run) return;
        const result = await api.httpDownload(run.id);
        if (!result.ok) toast({ title: t(errorKey(result.error)), variant: "error" });
        else if (result.data) toast({ title: t("toast.saved"), variant: "success" });
    }

    function resetSearch() {
        setMatch(0);
        setFinding(false);
        setQuery("");
    }

    return (
        <section
            tabIndex={-1}
            className="api-response flex min-h-0 flex-1 flex-col bg-well"
            aria-label={t("api.response")}
        >
            <Toolbar className="api-toolbar">
                <ToolbarGroup>
                    <strong className="text-xs font-semibold">{t("api.response")}</strong>
                    {response && (
                        <div className="api-metrics">
                            <span
                                className={
                                    response.status >= 400
                                        ? "text-destructive"
                                        : response.status >= 300
                                          ? "text-warning"
                                          : "text-success"
                                }
                            >
                                {response.status} {response.statusText}
                            </span>
                            <span>{response.elapsed} ms</span>
                            <span>
                                {rawEncoding && t("api.rawSize") + " "}
                                {sizeText(response.size)}
                            </span>
                        </div>
                    )}
                </ToolbarGroup>
                {response && (
                    <ToolbarGroup className="ms-auto gap-0">
                        <TipButton
                            data-api-find
                            size="icon"
                            variant="ghost"
                            label={t("api.find")}
                            aria-label={t("api.find")}
                            disabled={!text}
                            active={finding}
                            onClick={() => (finding ? resetSearch() : setFinding(true))}
                        >
                            <Search />
                        </TipButton>
                        <TipButton
                            size="icon"
                            variant="ghost"
                            label={t("api.copyResponse")}
                            aria-label={t("api.copyResponse")}
                            disabled={!text}
                            onClick={copy}
                        >
                            <Copy />
                        </TipButton>
                        <TipButton
                            size="icon"
                            variant="ghost"
                            label={t("api.saveResponse")}
                            aria-label={t("api.saveResponse")}
                            onClick={download}
                        >
                            <Download />
                        </TipButton>
                    </ToolbarGroup>
                )}
            </Toolbar>
            {!response ? (
                <Empty className="min-h-0 flex-1 gap-1 overflow-auto rounded-none py-3">
                    <EmptyHeader>
                        <EmptyMedia className="mb-1 text-dim-foreground">
                            {!run ? (
                                <Radio />
                            ) : run.status === "error" ? (
                                <CircleAlert className={run.error === "api.err.cancelled" ? "" : "text-warning"} />
                            ) : (
                                <Spinner decorative />
                            )}
                        </EmptyMedia>
                        <EmptyDescription role="status">
                            {t(!run ? "api.emptyResponse" : run.status === "error" ? run.error : "api.sending")}
                        </EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : (
                <>
                    <Scopebar className="api-scopes flex-none">
                        <Scope
                            active={!headers}
                            onClick={() => {
                                setHeaders(false);
                                resetSearch();
                            }}
                        >
                            {t("api.responseBody")}
                        </Scope>
                        <Scope
                            active={headers}
                            onClick={() => {
                                setHeaders(true);
                                resetSearch();
                            }}
                        >
                            {t("api.responseHeaders")}{" "}
                            <Badge variant="ghost" className="px-0 font-mono">
                                {response.headers.length}
                            </Badge>
                        </Scope>
                        {!headers && pretty !== null && (
                            <>
                                <Scope
                                    className="ms-auto"
                                    active={!raw}
                                    onClick={() => {
                                        setRaw(false);
                                        setMatch(0);
                                    }}
                                >
                                    {t("api.pretty")}
                                </Scope>
                                <Scope
                                    active={raw}
                                    onClick={() => {
                                        setRaw(true);
                                        setMatch(0);
                                    }}
                                >
                                    {t("api.raw")}
                                </Scope>
                            </>
                        )}
                    </Scopebar>
                    {finding && (
                        <div className="flex flex-none items-center gap-1 border-b border-line bg-panel px-2 py-1">
                            <ToolbarSearch
                                autoFocus
                                maxLength={4096}
                                className="min-w-10 flex-1"
                                aria-label={t("api.find")}
                                placeholder={t("api.find")}
                                value={query}
                                onChange={(e) => {
                                    setQuery(e.target.value);
                                    setMatch(0);
                                }}
                                onKeyDown={(event) => {
                                    if (event.nativeEvent.isComposing) return;
                                    if (event.key === "Enter" && !event.ctrlKey) {
                                        event.preventDefault();
                                        move(event.shiftKey ? -1 : 1);
                                    }
                                    if (event.key === "Escape") {
                                        event.preventDefault();
                                        resetSearch();
                                    }
                                }}
                            />
                            <Badge variant="secondary" className="font-mono text-xs">
                                {count ? match + 1 : 0}/{count}
                            </Badge>
                            <TipButton
                                label={t("api.previous")}
                                aria-label={t("api.previous")}
                                size="icon"
                                variant="ghost"
                                disabled={!count}
                                onClick={() => move(-1)}
                            >
                                <ChevronUp />
                            </TipButton>
                            <TipButton
                                label={t("api.next")}
                                aria-label={t("api.next")}
                                size="icon"
                                variant="ghost"
                                disabled={!count}
                                onClick={() => move(1)}
                            >
                                <ChevronDown />
                            </TipButton>
                            <TipButton
                                label={t("common.close")}
                                aria-label={t("common.close")}
                                size="icon"
                                variant="ghost"
                                onClick={resetSearch}
                            >
                                <X />
                            </TipButton>
                        </div>
                    )}
                    {!headers && rawEncoding && (
                        <div role="status" className="border-b border-line px-3 py-1 text-xs text-warning">
                            {t("api.rawEncoding").replace("{encoding}", () => rawEncoding)}
                        </div>
                    )}
                    {!headers && !rawEncoding && response.truncated && (
                        <div className="border-b border-line px-3 py-1 text-xs text-warning">
                            {t(response.kind === "text" ? "api.truncated" : "api.tooLarge")}
                        </div>
                    )}
                    {headers || response.kind === "text" ? (
                        text ? (
                            <pre className="api-preview" tabIndex={0}>
                                {preview}
                            </pre>
                        ) : (
                            <Empty>
                                <EmptyDescription>{t("api.emptyBody")}</EmptyDescription>
                            </Empty>
                        )
                    ) : response.kind === "image" ? (
                        <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-3">
                            <img
                                className="max-h-full max-w-full object-contain"
                                src={response.preview}
                                alt={t("api.image")}
                            />
                        </div>
                    ) : (
                        <Empty className="min-h-0 flex-1 overflow-auto py-2">
                            <EmptyHeader>
                                <EmptyMedia>
                                    <File />
                                </EmptyMedia>
                                <EmptyTitle>{response.mime || t("api.binary")}</EmptyTitle>
                                <EmptyDescription>{sizeText(response.size)}</EmptyDescription>
                            </EmptyHeader>
                            <Button size="sm" variant="outline" onClick={download}>
                                <Download />
                                {t("api.saveResponse")}
                            </Button>
                        </Empty>
                    )}
                </>
            )}
        </section>
    );
}
