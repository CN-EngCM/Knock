import { memo, useEffect, useId, useRef, useState, type RefObject } from "react";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { KindIcon } from "@/lib/kindIcon";
import { cn } from "@/lib/utils";
import type { Item, Workspace } from "@/api/client";
import { useI18n } from "@/i18n/useI18n";
import { MoveToWorkspaceMenu } from "./MoveToWorkspaceMenu";
import { PinnedBookMenu } from "./PinnedBookMenu";
import type { PinnedBook } from "@/tools/notebook/catalog";

type LauncherItem = Item | PinnedBook;

/** @param item 鼠标或键盘选中的快捷入口。@param onOpen 普通启动项的打开动作。 */
function openLauncherItem(item: LauncherItem, onOpen: (item: Item) => void) {
    if (item.kind === "notebook") window.knock.openBook(item.id);
    else onOpen(item);
}

type Props = {
    /** 侧栏收成了只有图标的窄条：每行只剩居中的图标，标题和目标放进悬停提示 */
    collapsed: boolean;
    /** 已按显示顺序排列的全局条目。 */
    items: Item[];
    /** 固定在所有工作区都可见的笔记。 */
    books: PinnedBook[];
    /** 目标经运行时确认是本机目录的条目 id：只有这些条目才出现「在此打开终端」一组 */
    dirIds: ReadonlySet<number>;
    /** 浅色主题：图标包里少数图标有专为浅底画的款式 */
    light: boolean;
    /** 可移动到的普通工作区（不含临时工作区） */
    workspaces: Workspace[];
    onOpenInTerminal: (item: Item, command?: "opencode" | "claude") => void;
    /** 网页收藏改用系统浏览器打开（应用内打不开的站用得上） */
    onOpenExternal: (item: Item) => void;
    onOpen: (item: Item) => void;
    onEditItem: (item: Item) => void;
    onDeleteItem: (item: Item) => void;
    onMoveItem: (item: Item, workspaceId: number | null) => void;
};

/** 行的 DOM id：只给 aria-activedescendant 引用，不拿它做选择器，所以冒号之类字符不用转义 */
function rowId(listId: string, item: LauncherItem): string {
    return listId + "-" + item.kind + "-" + item.id;
}

/**
 * 左侧快捷启动列表：role="listbox" 的单层扁平列表。
 * 用 listbox 而不是 tree：这里没有层级、展开与折叠，treeitem 的箭头占位和 aria-level 都是多余的，
 * listbox 的 option 只回答「有哪些可选项、当前是哪一项」，屏幕阅读器也不会期待方向键展开子级。
 * 焦点常驻容器、行不参与 Tab 顺序：行跟着数据刷新重建，焦点落在行上会随卸载丢失；容器常驻，
 * 用 aria-activedescendant 告诉辅助技术当前行，键盘只挪活动索引、不搬焦点。
 * 笔记排在前面，其余按类型和标题排序；单击即启动，500ms 同条目防抖在 App 的 openItem 里。
 */
export function LauncherList({
    collapsed,
    items: shortcuts,
    books,
    dirIds,
    light,
    workspaces,
    onOpenInTerminal,
    onOpenExternal,
    onOpen,
    onEditItem,
    onDeleteItem,
    onMoveItem,
}: Props) {
    const { t } = useI18n();
    const listId = useId();
    const items: LauncherItem[] = [...books, ...shortcuts];
    const activeRow = useRef<HTMLDivElement>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    // 焦点是否在容器上：活动行只在此时铺选中底色，焦点去了搜索框或右键菜单，列表不留高亮
    const [focused, setFocused] = useState(false);

    const lastIndex = Math.max(items.length - 1, 0);
    // 条目增删后旧索引可能越界：渲染时先夹住，首帧的 aria-activedescendant 就不会指向不存在的行
    const boundedIndex = Math.min(activeIndex, lastIndex);
    useEffect(() => {
        if (activeIndex !== boundedIndex) setActiveIndex(boundedIndex);
    }, [activeIndex, boundedIndex]);

    // 活动行变化就滚到可见：键盘移动与点击都只改索引，滚动统一在这里做
    useEffect(() => {
        activeRow.current?.scrollIntoView({ block: "nearest" });
    }, [boundedIndex]);

    function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
        if (items.length === 0) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            // 到边界停住，不绕回另一端
            setActiveIndex(Math.min(boundedIndex + 1, lastIndex));
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex(Math.max(boundedIndex - 1, 0));
        } else if (event.key === "Home") {
            event.preventDefault();
            setActiveIndex(0);
        } else if (event.key === "End") {
            event.preventDefault();
            setActiveIndex(lastIndex);
        } else if (event.key === "Enter") {
            event.preventDefault();
            const item = items[boundedIndex];
            openLauncherItem(item, onOpen);
        }
    }

    return (
        <div
            role="listbox"
            aria-label={t("side.title")}
            aria-activedescendant={items.length > 0 ? rowId(listId, items[boundedIndex]) : undefined}
            tabIndex={0}
            // 图标条只有 52px：隐藏滚动条（10px 会把图标挤偏），滚轮和触摸板照常能滚；左右内边距也收窄
            className={cn("h-full overflow-y-auto pb-1 outline-none", collapsed ? "no-scrollbar px-1.5" : "px-2.5")}
            onKeyDown={handleKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
        >
            {items.map((item, index) => (
                <LauncherRow
                    key={rowId(listId, item)}
                    collapsed={collapsed}
                    id={rowId(listId, item)}
                    item={item}
                    index={index}
                    active={index === boundedIndex}
                    focused={index === boundedIndex && focused}
                    activeRow={activeRow}
                    isDir={item.kind === "file" && dirIds.has(item.id)}
                    light={light}
                    workspaces={workspaces}
                    onActivate={setActiveIndex}
                    onOpen={onOpen}
                    onOpenInTerminal={onOpenInTerminal}
                    onOpenExternal={onOpenExternal}
                    onEdit={onEditItem}
                    onDelete={onDeleteItem}
                    onMove={onMoveItem}
                />
            ))}
        </div>
    );
}

type RowProps = {
    collapsed: boolean;
    /** aria-activedescendant 指向的行 id */
    id: string;
    item: LauncherItem;
    /** 本行在键盘导航中的位置。 */
    index: number;
    /** 活动行：aria-selected 跟着它 */
    active: boolean;
    /** 仅在列表持有焦点时高亮活动行。 */
    focused: boolean;
    /** 仅活动行挂载此引用，供键盘移动后滚动到可见区域。 */
    activeRow: RefObject<HTMLDivElement | null>;
    /** 目标是本机目录：菜单多出「在此打开终端」一组 */
    isDir: boolean;
    light: boolean;
    /** 可移动到的普通工作区（不含临时工作区） */
    workspaces: Workspace[];
    /** @param index 点击或右击的行号。 */
    onActivate: (index: number) => void;
    onOpen: (item: Item) => void;
    onOpenInTerminal: (item: Item, command?: "opencode" | "claude") => void;
    onOpenExternal: (item: Item) => void;
    onEdit: (item: Item) => void;
    onDelete: (item: Item) => void;
    onMove: (item: Item, workspaceId: number | null) => void;
};

/**
 * @param props 条目和行状态。父列表传入稳定的回调，移动高亮时只更新相关行的菜单和提示。
 * @returns 单击启动、右击展开菜单的条目行。
 */
const LauncherRow = memo(function LauncherRow({
    collapsed,
    id,
    item,
    index,
    active,
    focused,
    activeRow,
    isDir,
    light,
    workspaces,
    onActivate,
    onOpen,
    onOpenInTerminal,
    onOpenExternal,
    onEdit,
    onDelete,
    onMove,
}: RowProps) {
    const { t } = useI18n();
    const icon =
        item.kind === "notebook" ? (
            <item.Icon className="size-4 shrink-0 text-primary" />
        ) : (
            <KindIcon item={item} isDir={isDir} light={light} />
        );
    const target = item.kind === "notebook" ? item.target || t("book.rootName") : item.target;
    return (
        <ContextMenu>
            {/* 整行是右键触发器：行元素同时承担 option 语义、点击目标与 Radix 的 trigger child */}
            <ContextMenuTrigger asChild>
                <div
                    id={id}
                    ref={active ? activeRow : null}
                    role="option"
                    aria-selected={active}
                    // 图标条里行内没有文字，读屏需要标题当名字
                    aria-label={collapsed ? item.title : undefined}
                    className={cn(
                        "flex h-[30px] cursor-default items-center rounded-lg",
                        collapsed ? "justify-center" : "gap-2 px-2.5",
                        "text-control text-sidebar-foreground select-none",
                        focused
                            ? "bg-(--state-selected) text-(--state-selected-foreground)"
                            : "hover:bg-(--state-hover)",
                    )}
                    onClick={() => {
                        onActivate(index);
                        openLauncherItem(item, onOpen);
                    }}
                    onContextMenu={() => onActivate(index)}
                >
                    {collapsed ? (
                        // 图标条：提示包住整行宽的图标区，悬停行内任何位置都出提示；
                        // 行里没有标题了，所以提示给「标题 + 目标」两行，且从右侧弹出（左边已是窗口边缘）
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <span className="flex h-full w-full items-center justify-center">{icon}</span>
                            </TooltipTrigger>
                            <TooltipContent side="right" className="max-w-64 flex-col items-start gap-0.5 text-caption">
                                <div>{item.title}</div>
                                <div className="break-all font-mono">{target}</div>
                            </TooltipContent>
                        </Tooltip>
                    ) : (
                        <>
                            {icon}
                            {/* Tooltip 只包标题文本：与 ContextMenuTrigger 各占一层 asChild，互不抢 props */}
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                                </TooltipTrigger>
                                <TooltipContent
                                    side="right"
                                    className="max-w-72 flex-col items-start gap-1 break-all text-xs"
                                >
                                    <span>{item.title}</span>
                                    <span className="font-mono text-small">{target}</span>
                                </TooltipContent>
                            </Tooltip>
                        </>
                    )}
                </div>
            </ContextMenuTrigger>
            {item.kind === "notebook" ? (
                <PinnedBookMenu id={item.id} workspaceId={null} />
            ) : (
                <ContextMenuContent>
                    <ContextMenuItem onClick={() => onOpen(item)}>{t("menu.open")}</ContextMenuItem>
                    {item.kind === "bookmark" && (
                        <ContextMenuItem onClick={() => onOpenExternal(item)}>{t("menu.openExternal")}</ContextMenuItem>
                    )}
                    {isDir && (
                        <>
                            <ContextMenuSeparator />
                            <ContextMenuItem onClick={() => onOpenInTerminal(item)}>
                                {t("menu.terminalHere")}
                            </ContextMenuItem>
                            <ContextMenuItem onClick={() => onOpenInTerminal(item, "opencode")}>
                                {t("menu.opencodeHere")}
                            </ContextMenuItem>
                            <ContextMenuItem onClick={() => onOpenInTerminal(item, "claude")}>
                                {t("menu.claudeHere")}
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                        </>
                    )}
                    <ContextMenuItem onClick={() => onEdit(item)}>{t("menu.edit")}</ContextMenuItem>
                    {/* 左侧条目本来就在左侧，移动目标只列工作区；没有工作区时整项不渲染 */}
                    <MoveToWorkspaceMenu
                        currentWorkspaceId={null}
                        workspaces={workspaces}
                        onMove={(workspaceId) => onMove(item, workspaceId)}
                    />
                    <ContextMenuItem variant="destructive" onClick={() => onDelete(item)}>
                        {t("menu.delete")}
                    </ContextMenuItem>
                </ContextMenuContent>
            )}
        </ContextMenu>
    );
});
