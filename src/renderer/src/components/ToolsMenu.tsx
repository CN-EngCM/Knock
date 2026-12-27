import { Check, ChevronDown, LayoutGrid } from "lucide-react";
import { SHOT_ACTIONS, TOOLS, type ToolId } from "@/tools/registry";
import { api } from "@/api/client";
import { MenuTrigger, MenuContent, MenuItem } from "@/components/ui/menu";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/useI18n";

type Props = {
    /** 当前工作区里已经打开的单实例工具。 */
    getOpenTools: () => ToolId[];
    /** 激活工具，或为终端和浏览器创建独立面板。 */
    onOpen: (id: ToolId) => void;
};

export function ToolsMenu({ getOpenTools, onOpen }: Props) {
    const { t } = useI18n();
    const open = getOpenTools();
    return (
        <MenuTrigger align="end">
            <Button
                variant="ghost"
                aria-label={t("tools.menu")}
                className="h-8 gap-1.5 rounded-lg px-2 text-control aria-expanded:bg-(--state-selected) aria-expanded:text-primary"
            >
                <LayoutGrid className="size-4" />
                <span className="hidden @xl:inline">{t("tools.menu")}</span>
                <ChevronDown className="hidden size-3 @xl:block" />
            </Button>
            <MenuContent className="w-80 rounded-xl p-1.5">
                {TOOLS.map((tool) => (
                    <MenuItem key={tool.id} onSelect={() => onOpen(tool.id)} className="h-8 gap-2.5 rounded-lg px-2.5">
                        <tool.Icon aria-hidden data-tool={tool.id} className="tool-symbol size-[18px] flex-none" />
                        <span className="flex-none text-control">{t(tool.nameKey)}</span>
                        {open.includes(tool.id) ? (
                            <span className="ms-auto flex items-center gap-1 text-xs">
                                <Check aria-hidden />
                                {t("tools.opened")}
                            </span>
                        ) : (
                            <span className="ms-auto truncate text-xs text-muted-foreground">{t(tool.descKey)}</span>
                        )}
                    </MenuItem>
                ))}
                {SHOT_ACTIONS.map(({ action, label, Icon }) => (
                    <MenuItem
                        key={action}
                        onSelect={() => void api.startShot(action)}
                        className="h-8 gap-2.5 rounded-lg px-2.5"
                    >
                        <Icon aria-hidden data-tool="screenshot" className="tool-symbol size-[18px] shrink-0" />
                        <span className="text-control">{t(label)}</span>
                    </MenuItem>
                ))}
            </MenuContent>
        </MenuTrigger>
    );
}
