import { useEffect, useRef, useState } from "react";
import { useToastManager } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { StatusBar, StatusBarItem } from "@/components/ui/statusbar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ToolbarSearch } from "@/components/ui/toolbar";
import { api, type FileHit } from "@/api/client";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n/zh";
import { useToolInput } from "./toolInput";

// 文件搜索：查询经主进程交给平台后端——Windows 为 Everything（es.exe），
// macOS 为 Spotlight（mdfind，按名匹配，过滤/排序在后端 JS 完成）。
// 竞态约定：每次请求带序号，晚归的旧结果直接丢弃，快速输入不闪结果。
// 查询词与过滤状态都是运行时状态：关闭工具即丢弃，下次从空开始（用户决策，勿加还原）。

const LIMIT = 200;
const DEBOUNCE_MS = 300;

// 常用后缀快捷过滤（多选 → ext:a;b）：集合固定，分组只为了让 chips 可扫读
const EXT_GROUPS: { key: MessageKey; exts: string[] }[] = [
    { key: "files.extGroup.doc", exts: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md"] },
    { key: "files.extGroup.img", exts: ["png", "jpg", "jpeg", "gif", "webp", "svg", "ico"] },
    { key: "files.extGroup.av", exts: ["mp4", "mkv", "mov", "mp3", "wav", "flac"] },
    { key: "files.extGroup.zip", exts: ["zip", "7z", "rar", "tar", "gz"] },
    { key: "files.extGroup.code", exts: ["ts", "js", "py", "go", "rs", "java", "c", "cpp", "html", "css", "json"] },
];

type Only = "all" | "file" | "folder";
type SortKey = "name" | "size" | "dm";

function fmtSize(n: number): string {
    if (n <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** ISO 原串 2026-08-26T17:50:37 → 展示 2026-08-26 17:50（去秒即可，不涉及时区换算） */
function fmtMtime(s: string): string {
    return s ? s.slice(0, 16).replace("T", " ") : "";
}

/** 行内灰色小字显示的目录部分（去掉名字本身；保留末级分隔符） */
function dirOf(h: FileHit): string {
    // 文件夹的 path 以 \ 结尾而 name 不含它，先去掉尾随 \ 再按 name 截，否则会多留一个字母
    const p = h.isDir && h.path.endsWith("\\") ? h.path.slice(0, -1) : h.path;
    return p.slice(0, p.length - h.name.length);
}

export default function FileSearchTool({ initialInput }: { initialInput?: string | null }) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const { text: query, setText: setQuery } = useToolInput("files", initialInput);
    const [only, setOnly] = useState<Only>("all");
    const [exts, setExts] = useState<string[]>([]);
    const [sortKey, setSortKey] = useState<SortKey>("dm");
    const [ascending, setAscending] = useState(false);
    const [hits, setHits] = useState<FileHit[]>([]);
    // idle=还没搜过；loading；done；error=Everything 不可用；winOnly=平台不符
    const [status, setStatus] = useState<"idle" | "loading" | "done" | "error" | "winOnly">("idle");
    const [selected, setSelected] = useState(0);
    const [retryTick, setRetryTick] = useState(0);
    const seq = useRef(0);
    const listRef = useRef<HTMLDivElement>(null);
    // 平台（win32 走 Everything 语法，darwin 走 Spotlight 名匹配）：提示文案据此切换
    const [platform, setPlatform] = useState("");

    // 平台守卫：Windows/macOS 之外直接展示提示页（不再发查询）
    useEffect(() => {
        void api.session().then((r) => {
            if (!r.ok) return;
            setPlatform(r.data.platform);
            if (r.data.platform !== "win32" && r.data.platform !== "darwin") setStatus("winOnly");
        });
    }, []);

    // 搜索主链路：空词回空态；非空防抖后查询，序号对不上的晚归结果丢弃
    useEffect(() => {
        const q = query.trim();
        if (q === "") {
            seq.current++;
            setHits([]);
            setStatus("idle");
            return;
        }
        setStatus("loading");
        const timer = setTimeout(() => {
            const my = ++seq.current;
            void api
                .fileSearch({
                    query: q,
                    only,
                    // ext: 只对文件有意义；仅文件夹时不下发后缀
                    exts: only === "folder" ? [] : exts,
                    sort: sortKey,
                    ascending,
                    limit: LIMIT,
                })
                .then((r) => {
                    if (my !== seq.current) return;
                    if (r.ok) {
                        setHits(r.data.hits);
                        setSelected(0);
                        setStatus("done");
                    } else if (r.error.kind === "everything") {
                        setStatus("error");
                    } else {
                        setHits([]);
                        setStatus("done");
                        toast({ title: t("toast.error"), variant: "error" });
                    }
                });
        }, DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [query, only, exts, sortKey, ascending, retryTick, t, toast]);

    // 键盘选中行滚进可视区（block:nearest 只在出界时滚动）
    useEffect(() => {
        listRef.current?.querySelector(`[data-idx="${selected}"]`)?.scrollIntoView({ block: "nearest" });
    }, [selected]);

    function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (hits.length === 0) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const delta = e.key === "ArrowDown" ? 1 : -1;
            setSelected((s) => (s + delta + hits.length) % hits.length);
        } else if (e.key === "Enter") {
            const hit = hits[Math.min(selected, hits.length - 1)];
            // Ctrl+Enter（macOS 为 Cmd+Enter）= 在文件夹里显示，和行尾的「定位」按钮同一个动作
            void (e.ctrlKey || e.metaKey ? revealHit(hit) : openHit(hit));
        }
    }

    function errToast(kind: string) {
        toast({ title: kind === "missing" ? t("launch.missing") : t("toast.error"), variant: "error" });
    }

    async function openHit(h: FileHit) {
        const r = await api.openPath(h.path);
        if (!r.ok) errToast(r.error.kind);
    }

    async function revealHit(h: FileHit) {
        const r = await api.revealPath(h.path);
        if (!r.ok) errToast(r.error.kind);
    }

    async function copyPath(h: FileHit) {
        try {
            await navigator.clipboard.writeText(h.path);
            toast({ title: t("json.copied"), variant: "success" });
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        }
    }

    // 排序状态机（缺口 G1）：Radix 的 single ToggleGroup 在「再次点击当前项」时
    // 不提供独立回调，只把 onValueChange 回调成空串 —— 空串即「同一项再点」，
    // 此时只切升降序、保持 sortKey 不变（受控 value 会把它重新按回选中）。
    function onSortChange(v: string) {
        if (v === "") {
            setAscending((a) => !a);
            return;
        }
        setSortKey(v as SortKey);
        setAscending(v === "name"); // 名称默认升序，其余默认新的/大的在前
    }
    const arrow = (key: SortKey) => (sortKey === key ? (ascending ? " ↑" : " ↓") : "");

    return (
        <div className="flex h-full flex-col gap-2 p-3">
            <ToolbarSearch
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                spellCheck={false}
                placeholder={t(platform === "darwin" ? "files.placeholderMac" : "files.placeholder")}
                aria-label={t(platform === "darwin" ? "files.placeholderMac" : "files.placeholder")}
                className="w-full flex-none"
            />

            <div className="flex flex-none flex-wrap items-center gap-1.5">
                <ToggleGroup
                    type="single"
                    size="sm"
                    variant="outline"
                    value={only}
                    onValueChange={(v) => {
                        // 空串 = 重复点击当前项；类型过滤必须始终有一项选中，忽略即可
                        if (v) setOnly(v as Only);
                    }}
                >
                    {(["all", "file", "folder"] as const).map((o) => (
                        <ToggleGroupItem key={o} value={o}>
                            {t(`files.filter.${o}`)}
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
                <Separator orientation="vertical" className="mx-1 h-4" />
                <ToggleGroup type="single" size="sm" variant="outline" value={sortKey} onValueChange={onSortChange}>
                    {(["name", "size", "dm"] as const).map((k) => (
                        <ToggleGroupItem key={k} value={k}>
                            {t(`files.sort.${k}`)}
                            {arrow(k)}
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
            </div>

            <ToggleGroup
                type="multiple"
                size="sm"
                variant="outline"
                spacing={1}
                value={exts}
                onValueChange={setExts}
                className={`flex flex-none flex-wrap items-center gap-x-3 gap-y-1 ${
                    only === "folder" ? "pointer-events-none opacity-40" : ""
                }`}
            >
                {EXT_GROUPS.map((g) => (
                    <span key={g.key} className="flex items-center gap-1">
                        <span className="text-[11px] text-dim-foreground">{t(g.key)}</span>
                        {g.exts.map((e) => (
                            <ToggleGroupItem key={e} value={e} className="h-(--size-control-xs) px-(--space-sm)">
                                {e}
                            </ToggleGroupItem>
                        ))}
                    </span>
                ))}
            </ToggleGroup>

            <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
                {status === "winOnly" && (
                    <Empty className="py-10">
                        <EmptyDescription className="text-[12.5px]">{t("files.winOnly")}</EmptyDescription>
                    </Empty>
                )}

                {status === "error" && (
                    <Empty className="px-6 py-10">
                        <EmptyHeader>
                            <EmptyTitle className="text-[13px]">{t("files.everything.title")}</EmptyTitle>
                            <EmptyDescription className="max-w-md text-[12px] leading-relaxed">
                                {t("files.everything.hint")}
                            </EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                            <div className="flex items-center gap-2">
                                <Button
                                    appearance="standard"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => window.open("https://www.voidtools.com/", "_blank", "noreferrer")}
                                >
                                    {t("files.everything.site")}
                                </Button>
                                <Button
                                    appearance="standard"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setRetryTick((v) => v + 1)}
                                >
                                    {t("files.everything.retry")}
                                </Button>
                            </div>
                        </EmptyContent>
                    </Empty>
                )}

                {status === "idle" && (
                    <Empty className="px-6 py-10">
                        <EmptyHeader>
                            <EmptyDescription className="text-[12.5px]">
                                {t(platform === "darwin" ? "files.hintMac" : "files.hint")}
                            </EmptyDescription>
                            {platform !== "darwin" && (
                                <EmptyDescription className="text-[11.5px] text-dim-foreground">
                                    {t("files.hintEx")}
                                </EmptyDescription>
                            )}
                        </EmptyHeader>
                    </Empty>
                )}

                {status === "loading" && (
                    <div className="flex items-center justify-center gap-2 py-10 text-[12.5px] text-muted-foreground">
                        <Spinner decorative />
                        {t("files.searching")}
                    </div>
                )}

                {status === "done" && hits.length === 0 && (
                    <Empty className="py-10">
                        <EmptyDescription className="text-[12.5px]">{t("files.none")}</EmptyDescription>
                    </Empty>
                )}

                {status === "done" &&
                    hits.map((h, i) => (
                        <div
                            key={`${i}-${h.path}`}
                            data-idx={i}
                            onClick={() => setSelected(i)}
                            onDoubleClick={() => void openHit(h)}
                            title={h.path}
                            className={`flex flex-none cursor-default items-center gap-2.5 rounded-md border px-2.5 py-1.5 ${
                                selected === i ? "border-border bg-(--state-selected)" : "border-line bg-background"
                            }`}
                        >
                            {h.isDir && (
                                <Badge
                                    variant="ghost"
                                    className="flex-none bg-well px-1.5 font-mono text-[9.5px] text-muted-foreground"
                                >
                                    DIR
                                </Badge>
                            )}
                            <span className="min-w-0 max-w-[45%] flex-none truncate text-[12.5px] text-foreground">
                                {h.name}
                            </span>
                            {/* 目录从头截断（rtl + plaintext 让省略号落在左侧）：保住最末几级
                                父目录——找文件时「在哪个文件夹」比盘符开头有价值 */}
                            <span className="min-w-0 flex-1 truncate text-left text-[11px] text-muted-foreground [direction:rtl] [unicode-bidi:plaintext]">
                                {dirOf(h)}
                            </span>
                            <span className="flex-none text-[11px] tabular-nums text-dim-foreground">
                                {fmtSize(h.size)}
                            </span>
                            <span className="flex-none text-[11px] tabular-nums text-dim-foreground">
                                {fmtMtime(h.mtime)}
                            </span>
                            <Button
                                type="button"
                                appearance="standard"
                                variant="ghost"
                                size="xs"
                                className="h-auto px-0 text-[11px] text-muted-foreground enabled:hover:text-foreground"
                                onClick={() => void openHit(h)}
                            >
                                {t("files.open")}
                            </Button>
                            <Button
                                type="button"
                                appearance="standard"
                                variant="ghost"
                                size="xs"
                                className="h-auto px-0 text-[11px] text-muted-foreground enabled:hover:text-foreground"
                                onClick={() => void revealHit(h)}
                            >
                                {t("files.reveal")}
                            </Button>
                            <Button
                                type="button"
                                appearance="standard"
                                variant="ghost"
                                size="xs"
                                className="h-auto px-0 text-[11px] text-muted-foreground enabled:hover:text-foreground"
                                onClick={() => copyPath(h)}
                            >
                                {t("files.copy")}
                            </Button>
                        </div>
                    ))}
            </div>

            {status === "done" && hits.length > 0 && (
                <StatusBar className="flex-none border-t-0 bg-transparent px-0">
                    <StatusBarItem className="text-[11px] text-dim-foreground">
                        {hits.length} {t("files.count")}
                        {hits.length === LIMIT ? ` · ${t("files.truncated")}` : ""}
                    </StatusBarItem>
                </StatusBar>
            )}
        </div>
    );
}
