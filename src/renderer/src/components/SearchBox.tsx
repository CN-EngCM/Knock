import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Clipboard, CornerDownLeft, Search, X } from "lucide-react";
import botIcon from "@/assets/icons/bot.svg";
import fileIcon from "@/assets/icons/file.svg";
import folderOpenIcon from "@/assets/icons/folder-open.svg";
import { SHOT_ACTIONS, TOOLS, type ToolId } from "@/tools/registry";
import { api, type Expert, type Item, type ToolAliases, type Workspace } from "@/api/client";
import { KindIcon } from "@/lib/kindIcon";
import { matchText } from "@/lib/pinyinMatch";
import { ancestors, noteIcons, type BookEntry } from "@/tools/notebook/catalog";
import { useExperts } from "@/lib/experts";
import { ToolIcon } from "./ToolIcon";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import type { MessageKey } from "@/i18n";
import { useI18n } from "@/i18n/useI18n";

// ── 顶栏搜索框（v2.3）：输入即出下拉候选 + 剪贴板素材流 ──
// 下拉按路径、直接打开、带入文字和 AI 专家分组。
//   命中区（我想找什么）= 匹配的条目（全局与工作区条目都按标题；文件夹条目的目标路径也算）
//     + 匹配的全部内置工具（名称/id/别名，描述不参与）。选中只打开、不带入文字，不管工具吃不吃文本。
//     标题、工具名、别名除了字面包含，还能用拼音（全拼或首字母）命中，规则见 lib/pinyinMatch。
//     同名条目排在工具前。完整工具名和命令排在条目的拼音匹配前，避免输入 ai 打开「开发文档」。
//     工作区条目的行尾带所属工作区名；选中后在它所属的工作区里打开并切过去（见 App.openItem）。
//   带入文字和 AI 专家：列出能处理这段文字的工具和勾选了推荐的专家。
//     选中一律注入「chip ?? 手打 query」。同一个工具可能在两块各出现一次，意思不同。
//   路径区：输入像绝对路径且真实存在时的动作行（文件 = 打开文件 + 前往所在目录；文件夹 = 前往）。
// 布局（用户决策）：路径区恒在最上（复制或手打的是存在的本地路径时，Enter 就是打开它）。
//   纯手打：路径区 + 命中区在上、推荐沉底——Enter 落第一个路径/命中行（开条目是主用途），↓ 到底进推荐。
//     没有任何命中时不预选行、Enter 不做事（手打的字不会悄悄带进便签），要带字先按 ↓。
//   素材 chip 在场：路径区、推荐区、命中区依次排列，高亮第一行。不是路径时第一行就是推荐，
//     Enter 即注入，保住「复制 → 呼出 → Enter」的素材流契约。
// 键盘：↑↓ 移动高亮、Enter 打开/注入高亮项、Esc 先清 chip 再清 query，都空了再按收起窗口。

const MAX_CANDIDATES = 9;
const CHIP_MAX_CHARS = 32;
const PATH_PROBE_DEBOUNCE_MS = 200;
/** 推荐区基础顺序里排最前的工具（便签）；不动 TOOLS 数组，工具首页与工具集菜单的顺序另算 */
const REC_FIRST: ToolId = "notes";

type Candidate =
    | { kind: "book"; entry: BookEntry; path: string }
    | { kind: "item"; item: Item }
    /** carry 为真 = 推荐区的行，选中带入文字；否则是命中区的行，只打开 */
    | {
          kind: "tool";
          id: ToolId;
          name: string;
          desc: MessageKey;
          carry?: boolean;
          /** 指定识字或贴图时直接触发该操作。 */
          shot?: (typeof SHOT_ACTIONS)[number]["action"];
      }
    /** 勾了「推荐到搜索栏」的 AI 专家：进推荐区一行 */
    | { kind: "expert"; expert: Expert }
    /** label 是动作名，target 是该动作真正要交给 onOpenPath 的完整路径 */
    | { kind: "path"; label: "open" | "goto"; target: string };

/** @param candidate 候选操作。
 * @returns 可见分组和读屏名称共用的动作标签。
 */
function actionOf(candidate: Candidate): MessageKey {
    if (candidate.kind === "book") return "book.title";
    if (candidate.kind === "path") return "search.pathGroup";
    if (candidate.kind === "expert") return "search.expert";
    if (candidate.kind === "tool" && candidate.carry) return "search.recommended";
    return "search.openGroup";
}

/** 候选行首图标：条目取图标包里的图（同快捷启动列表），工具、专家和路径动作各配一张拟物图 */
function candidateIcon(c: Candidate, dirIds: ReadonlySet<number>, light: boolean): React.ReactNode {
    if (c.kind === "book") {
        const Icon = noteIcons[c.entry.kind];
        return <Icon className="size-[18px] text-primary" />;
    }
    if (c.kind === "item") return <KindIcon item={c.item} isDir={dirIds.has(c.item.id)} light={light} />;
    if (c.kind === "tool") return <ToolIcon id={c.id} className="size-[18px]" />;
    if (c.kind === "expert") return <img src={botIcon} alt="" className="size-[18px]" />;
    return <img src={c.label === "open" ? fileIcon : folderOpenIcon} alt="" className="size-[18px]" />;
}

type Props = {
    /** 只包含当前工作区的目录行。 */
    books: BookEntry[];
    /** 用于区分本地路径写法。 */
    platform: string;
    /** 按显示顺序排列的全部条目，全局条目在工作区条目前。 */
    items: Item[];
    /** 普通工作区：工作区条目的候选行尾要写所属工作区名（选中会切过去，得让人看得出去哪） */
    workspaces: Workspace[];
    /** 目标经运行时确认是本机目录的条目 id：这些条目的候选行显示文件夹图标 */
    dirIds: ReadonlySet<number>;
    /** 浅色主题：图标包里少数图标有专为浅底画的款式 */
    light: boolean;
    /** 工具别名（设置页维护）：别名命中也算工具候选 */
    toolAliases: ToolAliases;
    /** 打开快捷启动项。 */
    onOpenItem: (item: Item) => void;
    /** input 非 null 时 = 带素材打开工具（App 层负责注入通道）；expertId 仅 ai 工具（进入指定专家） */
    onOpenTool: (id: ToolId, input: string | null, expertId?: number) => void;
    /** 下拉路径动作的执行落点：组件只做形状判定与存在性探测，打开与失败反馈归 App 层 */
    onOpenPath: (path: string) => void;
};

/** 极轻内容嗅探：http(s) → qr 置顶（URL 可能也是合法 JSON 串，先判 URL）；JSON.parse 成功 → json 置顶 */
function sniffTop(src: string): ToolId | null {
    if (/^https?:\/\//i.test(src)) return "qr";
    try {
        JSON.parse(src);
        return "json";
    } catch {
        return null;
    }
}

/** 相对路径会落到 Electron 启动目录；文件管理器复制的完整路径可能带成对引号。 */
function asLocalAbsolutePath(src: string, platform: string): string | null {
    const s = /^".*"$/.test(src) ? src.slice(1, -1) : src;
    if (platform === "win32") return /^[A-Za-z]:[\\/]|^\\\\/.test(s) ? s : null;
    return platform && s.startsWith("/") ? s : null;
}

/** 文件输入的「前往文件夹」目标 = 所在目录（保留末尾分隔符）；形状判定已保证分隔符存在 */
function parentDir(p: string, platform: string): string {
    // macOS 文件名可以含反斜杠，只有 Windows 把它当目录分隔符。
    const slash = p.lastIndexOf("/");
    const sep = platform === "win32" ? Math.max(slash, p.lastIndexOf("\\")) : slash;
    return p.slice(0, sep + 1);
}

/** 条目所属工作区的名字；全局条目（或工作区已不在列表里）返回 undefined */
function workspaceNameOf(item: Item, workspaces: Workspace[]): string | undefined {
    return item.workspaceId === null ? undefined : workspaces.find((w) => w.id === item.workspaceId)?.name;
}

/** 工具的别名列表（设置页存成空格/逗号分隔的串） */
function aliasesOf(aliases: ToolAliases, id: ToolId): string[] {
    return (aliases[id] ?? "").split(/[\s,，]+/).filter(Boolean);
}

/** chip 单行展示：空白折叠 + 按码点截断；剪贴板可能是几 MB 的文本，先粗截再处理 */
function chipLabel(text: string): string {
    const flat = text.slice(0, 256).replace(/\s+/g, " ").trim();
    const chars = [...flat];
    return chars.length > CHIP_MAX_CHARS ? chars.slice(0, CHIP_MAX_CHARS).join("") + "…" : flat;
}

export function SearchBox({
    books,
    platform,
    items,
    workspaces,
    dirIds,
    light,
    toolAliases,
    onOpenItem,
    onOpenTool,
    onOpenPath,
}: Props) {
    const { t } = useI18n();
    const [query, setQuery] = useState("");
    const [clip, setClip] = useState<string | null>(null);
    const [focused, setFocused] = useState(false);
    const [hi, setHi] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    // 勾了推荐的专家列表（AiTool 与此处经共享 store 同步，专家增删改即时反映）
    const experts = useExperts();

    // 双击 Ctrl 呼出：清空搜索词、装上剪贴板素材（null = 超时/关闭）、聚焦输入框
    useEffect(() => {
        return window.knock.onFocusSearch((text) => {
            setQuery("");
            setClip(text);
            inputRef.current?.focus();
        });
    }, []);

    // 窗口已在前面时又按呼出热键：只聚焦并全选已有的字，不清空、不重读剪贴板（别把打到一半的字顶掉）。
    // 全选是为了接着打字直接替换；素材 chip 不在输入框里，不受影响
    useEffect(() => {
        return window.knock.onRefocusSearch(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
        });
    }, []);

    // 匹配源：素材 chip 优先（chip 在场时用完整剪贴板文本去匹配条目/工具）
    const q = (clip ?? query).trim().toLowerCase();

    // 命中区：条目在前、工具在后；各自再分「字面命中在前、拼音命中在后」。
    // 工具不论吃不吃文本都在这里，选中只打开
    const hits = useMemo(() => {
        if (!q) return [];
        const itemLiteral: Candidate[] = [];
        const itemPinyin: Candidate[] = [];
        const exactTools: Candidate[] = [];
        const toolLiteral: Candidate[] = [];
        const toolPinyin: Candidate[] = [];

        // 目标只对文件夹条目参与匹配（用路径找文件夹，全局与工作区的一视同仁）；
        // 网址、应用、命令、文件的目标一律不匹配，否则打 "com"、"exe" 之类会命中一大片。
        // 路径也不走拼音：路径一长，首字母串跟着变长，短关键词会乱命中。
        // 目录判定是异步的，回来之前文件夹条目只按标题命中
        for (const item of items) {
            const targetHit = dirIds.has(item.id) && item.target.toLowerCase().includes(q);
            const kind = targetHit ? "literal" : matchText(item.title, q);
            if (kind === "literal") itemLiteral.push({ kind: "item", item });
            else if (kind === "pinyin") itemPinyin.push({ kind: "item", item });
        }

        /** @param candidate 工具或截图动作。 @param names 它可接受的名称及命令。 */
        function matchTool(candidate: Candidate, names: string[]) {
            const kinds = names.map((text) => matchText(text, q));
            if (names.some((text) => text.toLowerCase() === q)) exactTools.push(candidate);
            else if (kinds.includes("literal")) toolLiteral.push(candidate);
            else if (kinds.includes("pinyin")) toolPinyin.push(candidate);
        }

        for (const tool of TOOLS) {
            const name = t(tool.nameKey);
            // 只匹配工具名称、英文命令和别名，避免说明文字带来大量无关候选。
            // qrcode 是二维码工具通用的英文搜索词，工具 id 为 qr。
            const names = [name, tool.id, ...aliasesOf(toolAliases, tool.id)];
            if (tool.id === "qr") names.push("qrcode");
            if (tool.id === "screenshot") names.push("截图", "截屏", "capture");
            const candidate: Candidate = { kind: "tool", id: tool.id, name, desc: "search.openTool" };
            matchTool(candidate, names);
        }

        for (const { action, label, keywords } of SHOT_ACTIONS) {
            const name = t(label),
                names = [name, ...keywords];
            const candidate: Candidate = {
                kind: "tool",
                id: "screenshot",
                shot: action,
                name,
                desc: "search.openTool",
            };
            matchTool(candidate, names);
        }
        // 保持条目字面命中在前，也为完整工具命令留位置，避免同名收藏挤掉工具入口。
        const visibleItems = itemLiteral.slice(0, Math.max(0, MAX_CANDIDATES - exactTools.length));
        return [...visibleItems, ...exactTools, ...itemPinyin, ...toolLiteral, ...toolPinyin].slice(0, MAX_CANDIDATES);
    }, [q, items, dirIds, t, toolAliases]);

    // 默认先列便签。网址优先生成二维码，JSON 文本优先格式化。
    const recommendations = useMemo(() => {
        const rows: Candidate[] = [];
        const top = sniffTop((clip ?? query).trim());
        for (const tool of TOOLS) {
            if (!tool.textActionKey) continue;
            const row: Candidate = {
                kind: "tool",
                id: tool.id,
                name: t(tool.nameKey),
                desc: tool.textActionKey,
                carry: true,
            };
            if (tool.id === REC_FIRST) rows.unshift(row);
            else rows.push(row);
        }
        if (top) {
            const first = rows.findIndex((row) => row.kind === "tool" && row.id === top);
            if (first > 0) {
                const [matched] = rows.splice(first, 1);
                rows.unshift(matched);
            }
        }
        for (const expert of experts) {
            if (expert.recommend) rows.push({ kind: "expert", expert });
        }
        return rows;
    }, [clip, query, experts, t]);

    // 布局：chip 在场推荐置顶（Enter 即注入）；纯手打推荐沉底（Enter 开命中项）
    const recOnTop = clip !== null;

    // ── 本地路径直达：输入像绝对路径才探测；防抖把连续击键压成一次 IPC stat ──
    // 竞态用 alive 标记丢弃晚归结果——快速输入时旧路径的「存在」不能污染新输入
    const [pathHit, setPathHit] = useState<{ path: string; isDir: boolean } | null>(null);
    const localPath = asLocalAbsolutePath((clip ?? query).trim(), platform);
    useEffect(() => {
        if (!localPath) {
            setPathHit(null);
            return;
        }
        let alive = true;
        const timer = setTimeout(() => {
            void api.statPath(localPath).then((r) => {
                if (!alive) return;
                setPathHit(r.ok ? { path: localPath, isDir: r.data.isDir } : null);
            });
        }, PATH_PROBE_DEBOUNCE_MS);
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [localPath]);

    // 路径直达动作行：文件夹只有前往；文件打开放前——纯手打时 Enter 默认就是打开文件
    const pathRows: Candidate[] =
        !pathHit || pathHit.path !== localPath
            ? []
            : pathHit.isDir
              ? [{ kind: "path", label: "goto", target: pathHit.path }]
              : [
                    { kind: "path", label: "open", target: pathHit.path },
                    { kind: "path", label: "goto", target: parentDir(pathHit.path, platform) },
                ];

    const bookRows = useMemo<Candidate[]>(() => {
        if (!q) return [];
        const matches = books.filter((n) => n.kind !== "folder" && !n.trashId && matchText(n.title, q));
        matches.sort((a, b) => Number(!a.title.toLowerCase().includes(q)) - Number(!b.title.toLowerCase().includes(q)));
        return matches.slice(0, 5).map((entry) => ({
            kind: "book",
            entry,
            path: ancestors(books, entry)
                .map((f) => f.title)
                .join(" / "),
        }));
    }, [q, books]);
    const candidates = recOnTop
        ? [...pathRows, ...recommendations, ...hits, ...bookRows]
        : [...pathRows, ...hits, ...bookRows, ...recommendations];

    // 注入源：素材 chip 优先，否则手打 query——从推荐工具进入就注入
    const injectSource = clip ?? (query.trim() || null);

    // 默认高亮第一行：chip 在场时，是路径就落路径区第一行（Enter 直接打开），否则是推荐第一行（Enter 直接注入）；
    // 纯手打 = 第一个路径/命中行。手打且路径区、命中区都空时不预选（-1），
    // 否则 Enter 会把手打的字悄悄带进推荐区第一行
    const defaultHi = recOnTop || pathRows.length + hits.length + bookRows.length > 0 ? 0 : -1;

    // 匹配源 / 素材 / 路径探测结论 / 专家行数变化后高亮回到默认位置
    // （探测结论与推荐专家进出会增删行，旧高亮序号可能指错行，一并重置）
    useEffect(() => {
        setHi(defaultHi);
        listRef.current?.scrollTo(0, 0);
    }, [q, clip, pathHit, experts, defaultHi]);

    const open = q.length > 0 && focused;

    /** @param c 当前候选。@returns 同一行的稳定标识、标题和说明。 */
    function candidateRow(c: Candidate) {
        switch (c.kind) {
            case "book":
                return {
                    key: "book" + c.entry.id,
                    title: c.entry.title,
                    tail: t(`book.kind.${c.entry.kind}`) + " · " + (c.path || t("book.rootName")),
                };
            case "item":
                return {
                    key: "i" + c.item.id,
                    title: c.item.title,
                    tail: [workspaceNameOf(c.item, workspaces), t(`item.kind.${c.item.kind}`)]
                        .filter(Boolean)
                        .join(" · "),
                };
            case "tool":
                return { key: "t" + c.id + (c.shot ?? "") + (c.carry ? "-rec" : ""), title: c.name, tail: t(c.desc) };
            case "expert":
                return {
                    key: "e" + c.expert.id,
                    title: c.expert.name,
                    tail: t(c.expert.multi ? "search.draft" : "search.send"),
                };
            case "path":
                return {
                    key: "p" + c.label + c.target,
                    title: t(c.label === "open" ? "search.openFile" : "search.gotoFolder"),
                    tail: c.target,
                };
        }
    }

    /** 清除本次输入，点击清除按钮后仍能接着打字。 */
    function clearSearch() {
        setClip(null);
        setQuery("");
        inputRef.current?.focus();
    }

    /** @param c 当前选择的打开或带入文字操作。 */
    function select(c: Candidate) {
        if (c.kind === "tool" || c.kind === "expert" || c.kind === "book") inputRef.current?.blur();
        if (c.kind === "book") {
            onOpenTool("notebook", String(c.entry.id));
        } else if (c.kind === "item") {
            onOpenItem(c.item);
        } else if (c.kind === "tool") {
            // 推荐区的行带字，命中区的行只打开
            if (c.shot) void api.startShot(c.shot);
            else onOpenTool(c.id, c.carry ? injectSource : null);
        } else if (c.kind === "expert") {
            // 专家行：素材 chip ?? query 一起交给 ai（没有则 null——只切到该专家正常打开）
            onOpenTool("ai", injectSource, c.expert.id);
        } else {
            onOpenPath(c.target);
        }
        setQuery("");
        setClip(null);
    }

    /** @param e 搜索框按键。输入法选词时，回车和方向键要留给输入法。 */
    function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
            // 一层一层退：先清素材，再清搜索词，两者都空才收起窗口。
            if (clip !== null) setClip(null);
            else if (query !== "") setQuery("");
            else window.knock.hideWindow();
            return;
        }

        if (!open) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            let next = hi;
            if (e.key === "ArrowDown") next = Math.min(hi + 1, candidates.length - 1);
            else if (hi > 0) next = hi - 1;
            setHi(next);
            listRef.current?.querySelector(`[data-search-candidate="${next}"]`)?.scrollIntoView({ block: "nearest" });
        } else if (e.key === "Enter") {
            const c = candidates[hi];
            if (c) {
                e.preventDefault();
                select(c);
            }
        }
    }

    return (
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Search
                className={focused ? "shrink-0 text-primary" : "shrink-0 text-muted-foreground"}
                size={17}
                aria-hidden
            />
            {clip !== null && (
                <span className="flex max-w-[70%] min-w-0 items-center gap-1.5 rounded-md bg-(--state-selected) px-2 py-0.5 text-xs">
                    <Clipboard aria-hidden className="size-3.5 flex-none" />
                    <span className="truncate">{chipLabel(clip)}</span>
                </span>
            )}
            <input
                ref={inputRef}
                id="search"
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={open}
                data-clip={clip !== null || undefined}
                aria-controls={open ? "search-results" : undefined}
                aria-activedescendant={open && candidates[hi] ? `search-option-${hi}` : undefined}
                value={query}
                onChange={(e) => {
                    // 第一个键入字符 = 用户接管输入框，素材让位
                    if (clip !== null) setClip(null);
                    setQuery(e.target.value);
                }}
                onKeyDown={onKeyDown}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                placeholder={clip === null ? t("search.placeholder") : ""}
                aria-label={t("search.placeholder")}
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-1 select-text border-0 bg-transparent p-0 text-ellipsis text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            {query || clip !== null ? (
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t(clip !== null ? "search.removeClip" : "search.clear")}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={clearSearch}
                    className="size-6 text-muted-foreground hover:text-foreground"
                >
                    <X className="size-3.5" />
                </Button>
            ) : (
                <Kbd className="flex-none">/</Kbd>
            )}
            {open && (
                <div
                    ref={listRef}
                    id="search-results"
                    role="listbox"
                    aria-label={t("search.results")}
                    className="drop-anim absolute inset-x-0 top-[calc(100%+8px)] z-50 max-h-[min(30rem,82vh)] min-w-[min(23rem,55vw)] overflow-y-auto rounded-xl border border-(--elevation-overlay-border) bg-popover p-2 text-left text-popover-foreground shadow-overlay"
                >
                    {!recOnTop && hits.length === 0 && bookRows.length === 0 && pathRows.length === 0 && (
                        <div role="status" className="px-2.5 py-1 text-xs text-muted-foreground">
                            {t("search.noHit")}
                        </div>
                    )}
                    {candidates.map((c, i) => {
                        const sel = hi === i;
                        const action = actionOf(c);
                        const groupStart = i === 0 || action !== actionOf(candidates[i - 1]);
                        const { key, title, tail } = candidateRow(c);
                        return (
                            <Fragment key={key}>
                                {groupStart && (
                                    <div
                                        role="presentation"
                                        className={`px-2.5 pt-1.5 pb-1 text-xs font-semibold text-muted-foreground ${i > 0 ? "mt-1 border-t border-border" : ""}`}
                                    >
                                        {t(action)}
                                    </div>
                                )}
                                <Button
                                    type="button"
                                    variant="ghost"
                                    id={`search-option-${i}`}
                                    role="option"
                                    aria-selected={sel}
                                    aria-label={`${t(action)} · ${title} · ${tail}`}
                                    title={`${title} · ${tail}`}
                                    tabIndex={-1}
                                    data-search-candidate={i}
                                    // 阻止 mousedown 默认行为保住输入框焦点，避免点击候选前下拉先因失焦消失
                                    onMouseDown={(e) => e.preventDefault()}
                                    // 列表滚动也会触发鼠标进入另一行，鼠标移过时才切换高亮。
                                    onMouseMove={() => setHi(i)}
                                    onClick={() => select(c)}
                                    className={`h-8 w-full shadow-none justify-start gap-3 rounded-lg px-2.5 text-left text-control ${sel ? "bg-(--state-selected) text-(--state-selected-foreground) enabled:hover:bg-(--state-selected)" : ""}`}
                                >
                                    <span className="grid size-5 flex-none place-items-center">
                                        {candidateIcon(c, dirIds, light)}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">{title}</span>
                                    <span
                                        className={`max-w-[48%] flex-none truncate text-xs ${sel ? "text-foreground" : "text-muted-foreground"}`}
                                    >
                                        {tail}
                                    </span>
                                    <CornerDownLeft
                                        aria-hidden
                                        className={`size-4 text-primary ${sel ? "" : "invisible"}`}
                                    />
                                </Button>
                            </Fragment>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
