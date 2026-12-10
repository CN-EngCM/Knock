import { useEffect, useState } from "react";
import { useToastManager } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./dialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { api, type Shortcut } from "@/api/client";
import { useI18n } from "@/i18n/useI18n";

type Props = {
    open: boolean;
    onClose: () => void;
    /** 选中一条快捷方式：回填 target（.lnk 路径）与标题 */
    onPick: (shortcut: Shortcut) => void;
};

// 应用选择器：Windows 列开始菜单/桌面 .lnk，mac 列已安装 .app（列表来自 GET /api/shortcuts）
export function ShortcutPickerDialog({ open, onClose, onPick }: Props) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const [shortcuts, setShortcuts] = useState<Shortcut[] | null>(null);
    const [query, setQuery] = useState("");

    // 打开时拉取一次（服务端有进程内缓存，重复打开不重扫）
    useEffect(() => {
        if (!open) return;
        setShortcuts(null);
        setQuery("");
        api.listShortcuts(false)
            .then((r) => setShortcuts(r.ok ? r.data.shortcuts : []))
            .catch(() => {
                toast({ title: t("toast.error"), variant: "error" });
                setShortcuts([]);
            });
    }, [open, t, toast]);

    const q = query.trim().toLowerCase();
    const visible = (shortcuts ?? []).filter(
        (s) => !q || s.name.toLowerCase().includes(q) || s.target.toLowerCase().includes(q),
    );

    return (
        <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
            <DialogContent className="sm:max-w-[560px]">
                <DialogHeader>
                    <DialogTitle>{t("picker.title")}</DialogTitle>
                </DialogHeader>

                <Input
                    placeholder={t("picker.placeholder")}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    autoFocus
                />

                <div className="max-h-[50vh] overflow-y-auto border border-line">
                    {shortcuts === null && (
                        <div className="flex items-center justify-center gap-2 px-3 py-6 text-[13px] text-dim-foreground">
                            <Spinner decorative className="size-4 text-dim-foreground" />
                            {t("picker.loading")}
                        </div>
                    )}
                    {shortcuts !== null && visible.length === 0 && (
                        <Empty className="px-3 py-6">
                            <EmptyDescription>{t("picker.empty")}</EmptyDescription>
                        </Empty>
                    )}
                    {visible.map((s) => (
                        <Button
                            key={s.lnk}
                            type="button"
                            variant="ghost"
                            onClick={() => {
                                onPick(s);
                                onClose();
                            }}
                            className="h-auto w-full flex-col items-start justify-start gap-0.5 rounded-none border-b border-line px-3 py-2 text-left last:border-b-0 hover:bg-(--state-hover)"
                        >
                            <span className="truncate text-[13.5px] text-foreground">{s.name}</span>
                            {s.target && <span className="truncate text-[11.5px] text-dim-foreground">{s.target}</span>}
                        </Button>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}
