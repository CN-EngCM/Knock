import { toolMeta, type ToolId } from "@/tools/registry";
import { cn } from "@/lib/utils";

type Props = {
    /** 决定图形和颜色的工具标识。 */
    id: ToolId;
    /** 图标大小与布局。 */
    className?: string;
    /** 浅色主题的活动停靠标签使用深色底。 */
    dark?: boolean;
};

/** @returns 旁边有工具名或文字说明的装饰图标。 */
export function ToolIcon({ id, className, dark }: Props) {
    const { Icon } = toolMeta(id);
    return (
        <Icon
            aria-hidden
            data-tool={id}
            data-dark={dark || undefined}
            className={cn("tool-symbol shrink-0", className)}
        />
    );
}
