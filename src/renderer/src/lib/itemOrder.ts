import type { Item, Kind } from "@/api/client";

// 类型顺序：网页收藏 → 应用 → 文件/文件夹 → 终端命令。
// 侧栏与搜索候选共用这一份，新加条目也要按它归位，而不是追加到末尾。
const KIND_ORDER: Record<Kind, number> = { bookmark: 0, app: 1, file: 2, command: 3 };

/** 条目与文件树共用中文排序规则，避免每次比较都重新解析语言和选项。 */
export const nameCollator = new Intl.Collator("zh-Hans-CN", { sensitivity: "base" });

/**
 * @param items 全部快捷启动条目。
 * @returns 全局条目在前、工作区条目在后的新数组。各组按类型、标题、编号排序。
 */
export function sortItems(items: Item[]): Item[] {
    return [...items].sort(
        (a, b) =>
            Number(a.workspaceId !== null) - Number(b.workspaceId !== null) ||
            KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
            nameCollator.compare(a.title, b.title) ||
            a.id - b.id,
    );
}
