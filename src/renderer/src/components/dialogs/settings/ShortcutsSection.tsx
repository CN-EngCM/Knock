import { FieldDescription } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { formatShortcut } from "@/lib/shortcut";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n";

// 快捷键分节：只读说明，不能改键。键名是键盘上印的字，不翻译；说明走 i18n。
// 键盘上印的是 Ctrl，macOS 上写 Cmd 的几个键（保存、粘贴）在说明里单独注明。

type Row = {
    /** 要显示成键帽的按键；呼出热键因为可以在基础设置里换，没有固定键，改用 label 写字 */
    keys?: string[];
    label?: MessageKey;
    desc: MessageKey;
};

const GROUPS: { title: MessageKey; rows: Row[] }[] = [
    {
        title: "shortcut.group.summon",
        rows: [{ label: "settings.hotkey", desc: "shortcut.summon" }],
    },
    {
        title: "shortcut.group.window",
        rows: [
            { keys: ["/"], desc: "shortcut.slash" },
            { keys: ["↑", "↓", "Enter"], desc: "shortcut.pick" },
            { keys: ["Esc"], desc: "shortcut.esc" },
            { keys: ["Ctrl+`", "Ctrl+Shift+`"], desc: "shortcut.workspace" },
            { keys: ["Ctrl+Tab", "Ctrl+Shift+Tab"], desc: "shortcut.panel" },
        ],
    },
    {
        title: "shortcut.group.tools",
        rows: [
            { keys: ["Esc"], desc: "shortcut.browser" },
            { keys: ["Ctrl+Enter"], desc: "shortcut.notes" },
            { keys: ["Ctrl+Enter"], desc: "shortcut.translate" },
            { keys: ["Ctrl+Enter"], desc: "shortcut.files" },
            { keys: ["Ctrl+S"], desc: "shortcut.apiSave" },
            { keys: ["Ctrl+S"], desc: "book.shortcut.save" },
            { keys: [formatShortcut("mod+shift+f")], desc: "book.shortcut.search" },
            { keys: ["F2"], desc: "book.shortcut.rename" },
            { keys: ["Ctrl+Enter"], desc: "shortcut.apiSend" },
            { keys: ["F2"], desc: "shortcut.apiRename" },
            { keys: ["Ctrl+F"], desc: "shortcut.apiFind" },
            { keys: ["Shift+Enter"], desc: "shortcut.termNewline" },
            { keys: ["Ctrl+V"], desc: "shortcut.termPaste" },
        ],
    },
    {
        title: "shot.shortcuts",
        rows: [
            { label: "shot.settings", desc: "shot.hotkeys" },
            { keys: ["Enter", "Ctrl+C"], desc: "shot.copyExit" },
            { keys: ["Ctrl+S"], desc: "shot.save" },
            { keys: ["Ctrl+T"], desc: "shot.pin" },
            { keys: ["Ctrl+A"], desc: "shot.all" },
            { keys: ["O"], desc: "shot.ocr" },
            { keys: ["L"], desc: "shot.scroll" },
            { keys: ["A"], desc: "shot.autoKey" },
            { keys: ["Shift+Enter"], desc: "shot.newline" },
            { keys: ["Ctrl+A"], desc: "shot.selectPin" },
            { keys: ["Shift"], desc: "shot.colorFormat" },
            { keys: ["C"], desc: "shot.pickColor" },
            { keys: ["Alt", "⌥"], desc: "shot.guides" },
            { keys: ["W", "A", "S", "D"], desc: "shot.moveCursor" },
            { keys: ["↑", "↓", "←", "→"], desc: "shot.adjust" },
            { keys: ["Ctrl+↑", "Ctrl+↓", "Ctrl+←", "Ctrl+→"], desc: "shot.expand" },
            { keys: ["Shift+↑", "Shift+↓", "Shift+←", "Shift+→"], desc: "shot.shrink" },
            { keys: ["Delete"], desc: "shot.deleteMark" },
            { keys: ["Ctrl+Z"], desc: "shot.undo" },
            { keys: ["Ctrl+Shift+Z", "Ctrl+Y"], desc: "shot.redo" },
            { keys: ["Space"], desc: "shot.drag" },
            { keys: ["Esc"], desc: "shot.escape" },
        ],
    },
];

/** 快捷键分节：按「呼出 / 窗口内 / 工具内」三段列出全部快捷键 */
export function ShortcutsSection() {
    const { t } = useI18n();
    return (
        <>
            {GROUPS.map((group) => (
                <section key={group.title} className="grid gap-3 border-b border-line pb-4">
                    <h3 className="text-sm font-semibold">{t(group.title)}</h3>
                    {group.rows.map((row) => (
                        <div key={row.desc} className="grid grid-cols-[11rem_minmax(0,1fr)] items-start gap-4">
                            <span className="flex flex-wrap items-center gap-1">
                                {row.label && <span className="text-xs text-foreground">{t(row.label)}</span>}
                                {row.keys?.map((k) => (
                                    <Kbd key={k}>{k}</Kbd>
                                ))}
                            </span>
                            <span className="text-xs leading-5 text-muted-foreground">{t(row.desc)}</span>
                        </div>
                    ))}
                </section>
            ))}
            <FieldDescription>{t("shortcut.note")}</FieldDescription>
        </>
    );
}
