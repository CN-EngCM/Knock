import { useEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { TOOLS, type ToolId } from "@/tools/registry";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { isTextEntry, overlayOpen } from "@/lib/appShortcuts";
import { useI18n } from "@/i18n/useI18n";
import { ShortcutKeys } from "./ShortcutKeys";
import "./ToolHome.css";

type Props = {
    /** 打开工具，终端和浏览器始终新建面板。 */
    onOpen: (id: ToolId) => void;
};

export function ToolHome({ onOpen }: Props) {
    const { t } = useI18n();
    const gridRef = useRef<HTMLDivElement>(null);
    const [preview, setPreview] = useState(1);

    useEffect(() => {
        /** @param event 只在工具首页可见时处理，不占用终端、网页、搜索和弹窗的按键。 */
        function navigate(event: KeyboardEvent) {
            const grid = gridRef.current;
            if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.shiftKey) return;
            const digit = event.ctrlKey && /^Digit[1-9]$/.test(event.code);
            if (!digit && (event.ctrlKey || !event.key.startsWith("Arrow"))) return;
            if (!grid?.checkVisibility({ visibilityProperty: true }) || overlayOpen()) return;

            const search = document.getElementById("search") as HTMLInputElement | null;
            if (isTextEntry(event.target) && event.target !== search) return;
            if (search?.value || search?.hasAttribute("data-clip")) return;
            const buttons = Array.from(grid.querySelectorAll("button"));
            if (digit) {
                event.preventDefault();
                if (!event.repeat) buttons[Number(event.code.slice(-1)) - 1]?.click();
                return;
            }
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (index < 0) {
                if (event.key !== "ArrowDown" || (event.target !== search && event.target !== document.body)) return;
                event.preventDefault();
                buttons[0]?.focus();
                return;
            }
            event.preventDefault();
            // 按实际列数移动，侧栏拖动和窗口缩放后无需维护第二份断点。
            const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
            if (event.key === "ArrowUp" && index < columns) {
                search?.focus();
                return;
            }
            const steps: Record<string, number> = {
                ArrowDown: columns,
                ArrowUp: -columns,
                ArrowLeft: -1,
                ArrowRight: 1,
            };
            buttons[index + steps[event.key]]?.focus();
        }
        window.addEventListener("keydown", navigate);
        return () => window.removeEventListener("keydown", navigate);
    }, []);

    return (
        <section className="tool-home" aria-label={t("tools.home")}>
            <div className="tool-home-body">
                <div className="tool-heading">
                    <div>
                        <h2 className="text-display font-semibold tracking-tight">{t("home.title")}</h2>
                        <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Kbd>Ctrl</Kbd> + <Kbd>1–9</Kbd>
                            <span className="ms-1">{t("home.quickKeys")}</span>
                        </div>
                    </div>
                    <ShortcutKeys number={preview} />
                </div>
                <div className="tool-grid" ref={gridRef}>
                    {TOOLS.map((tool, index) => (
                        <button
                            key={tool.id}
                            type="button"
                            data-tool={tool.id}
                            className="tool-key"
                            aria-keyshortcuts={`Control+${index + 1}`}
                            onPointerEnter={() => setPreview(index + 1)}
                            onFocus={() => setPreview(index + 1)}
                            onClick={() => onOpen(tool.id)}
                        >
                            <span className="tool-glyph">
                                <tool.Icon aria-hidden strokeWidth={1.85} />
                            </span>
                            <span className="tool-label">
                                <strong>{t(tool.nameKey)}</strong>
                                <span className="text-xs leading-4 text-muted-foreground">{t(tool.descKey)}</span>
                            </span>
                            <span className="tool-index" aria-hidden>
                                <Kbd>{index + 1}</Kbd>
                                <ArrowUpRight className="size-4" />
                            </span>
                        </button>
                    ))}
                </div>
                <div className="tool-hints flex items-center justify-center gap-6 text-xs text-muted-foreground">
                    <span className="flex items-center gap-2">
                        <Kbd>/</Kbd>
                        {t("home.kbd.search")}
                    </span>
                    <span className="flex items-center gap-2">
                        <KbdGroup>
                            <Kbd>↑</Kbd>
                            <Kbd>↓</Kbd>
                            <Kbd>←</Kbd>
                            <Kbd>→</Kbd>
                        </KbdGroup>
                        {t("home.kbd.select")}
                    </span>
                    <span className="flex items-center gap-2">
                        <Kbd>Enter</Kbd>
                        {t("home.kbd.open")}
                    </span>
                </div>
            </div>
        </section>
    );
}
