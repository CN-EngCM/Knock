// ── 内置工具注册表（v2.2）──
// 单个标签的工具组件使用 React.lazy，终端宿主由 App 懒加载；
// 面板关闭即卸载组件（dock 不再渲染它），重库随引用释放——
// 这是「工具多了也不卡」的两个前提：懒加载 + 关闭即卸载。
// 新增工具 = 这里加一行 + i18n 补 nameKey/descKey + tools/ 下实现组件。
import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import {
    Braces,
    QrCode,
    ScanLine,
    FileSearch,
    Languages,
    Sparkles,
    SquareTerminal,
    StickyNote,
    NotebookTabs,
    Globe,
    Cable,
    Scan,
    ScanText,
    Image,
    Pin,
    type LucideIcon,
} from "lucide-react";
import type { MessageKey } from "@/i18n/zh";
// ToolId 的事实来源在 server/schemas.TOOL_IDS（别名存库需要前后端共享 id 词汇）；
// 此处仅 type import（编译期擦除），不会把 server 代码带进渲染进程
import type { ToolId } from "../../../main/server/schemas";

export type { ToolId };

export type ToolMeta = {
    /** 稳定的工具命令和面板标识。 */
    id: ToolId;
    /** 首页、菜单、搜索和标签共用的名称。 */
    nameKey: MessageKey;
    /** 首页和菜单显示的用途。 */
    descKey: MessageKey;
    /** 在工具入口、设置和停靠标签使用同一个图标。 */
    Icon: LucideIcon;
    /** 在搜索框「带入文字」下显示的动作。没有此项的工具只提供直接打开入口。 */
    textActionKey?: MessageKey;
    /** 终端与浏览器可多开，由 App 每次新建独立面板；其余工具按标签挂载组件 */
    Component: LazyExoticComponent<ComponentType<{ initialInput?: string | null; openSettings?: () => void }>> | null;
};

export const TOOLS: readonly ToolMeta[] = [
    {
        id: "json",
        nameKey: "tool.json.name",
        descKey: "tool.json.desc",
        Icon: Braces,
        textActionKey: "search.use.json",
        Component: lazy(() => import("./JsonTool")),
    },
    {
        id: "qr",
        nameKey: "tool.qr.name",
        descKey: "tool.qr.desc",
        Icon: QrCode,
        textActionKey: "search.use.qr",
        Component: lazy(() => import("./QrTool")),
    },
    {
        id: "scan",
        nameKey: "tool.scan.name",
        descKey: "tool.scan.desc",
        Icon: ScanLine,
        Component: lazy(() => import("./ScanTool")),
    },
    {
        id: "files",
        nameKey: "tool.files.name",
        descKey: "tool.files.desc",
        Icon: FileSearch,
        textActionKey: "search.use.files",
        Component: lazy(() => import("./FileSearchTool")),
    },
    {
        id: "translate",
        nameKey: "tool.translate.name",
        descKey: "tool.translate.desc",
        Icon: Languages,
        textActionKey: "search.use.translate",
        Component: lazy(() => import("./TranslateTool")),
    },
    {
        id: "ai",
        nameKey: "tool.ai.name",
        descKey: "tool.ai.desc",
        Icon: Sparkles,
        // 带入文字时必须指定 AI 专家，工具本身只提供直接打开入口。
        Component: lazy(() => import("./AiTool")),
    },
    {
        id: "terminal",
        nameKey: "tool.terminal.name",
        descKey: "tool.terminal.desc",
        Icon: SquareTerminal,
        Component: null,
    },
    {
        id: "notes",
        nameKey: "tool.notes.name",
        descKey: "tool.notes.desc",
        Icon: StickyNote,
        // 便签在首页对应数字 8，搜索推荐顺序由 SearchBox 单独计算。
        textActionKey: "search.use.notes",
        Component: lazy(() => import("./NotesTool")),
    },
    {
        id: "browser",
        nameKey: "tool.browser.name",
        descKey: "tool.browser.desc",
        Icon: Globe,
        // 和终端一样没有 Component：可多开，由 App 每次新开一块空白网页面板（见 components/WebPanel.tsx）
        Component: null,
    },
    {
        id: "api",
        nameKey: "tool.api.name",
        descKey: "tool.api.desc",
        Icon: Cable,
        Component: lazy(() => import("./ApiTool")),
    },
    {
        id: "notebook",
        nameKey: "tool.notebook.name",
        descKey: "tool.notebook.desc",
        Icon: NotebookTabs,
        Component: lazy(() => import("./NotebookTool")),
    },
    {
        id: "screenshot",
        nameKey: "tool.screenshot.name",
        descKey: "tool.screenshot.desc",
        Icon: Scan,
        Component: null,
    },
];

/** 搜索和工具集提供直接动作，首页只显示一张截图卡片。 */
export const SHOT_ACTIONS = [
    { action: "quick", label: "shot.quick", Icon: ScanText, keywords: ["ocr", "快速识字", "截图识字"] },
    { action: "image", label: "shot.image", Icon: Image, keywords: ["图片OCR", "图转文字", "识别文字", "image ocr"] },
    { action: "paste", label: "shot.paste", Icon: Pin, keywords: ["贴图", "pin"] },
] as const;

export function toolMeta(id: ToolId): ToolMeta {
    const meta = TOOLS.find((t) => t.id === id);
    if (!meta) throw new Error(`unknown tool: ${id}`);
    return meta;
}
