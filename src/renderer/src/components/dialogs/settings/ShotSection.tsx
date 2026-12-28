import { useEffect, useState, type KeyboardEvent } from "react";
import { FolderOpen, X, RotateCcw } from "lucide-react";
import { api } from "@/api/client";
import { TipButton } from "@/tools/TipButton";
import { useI18n } from "@/i18n/useI18n";
import { formatShortcut } from "@/lib/shortcut";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { OptionCombobox } from "@/components/OptionCombobox";
import { FormRow } from "./shared";
import type { ShotSettings, ShotConfig } from "../../../../../main/server/schemas";

/** @param mac 是否显示 macOS 的权限入口。 @returns 截图按键和输出设置。 */
export function ShotSection({ mac }: { mac: boolean }) {
    const { t } = useI18n();
    const [data, setData] = useState<ShotSettings>();
    const [recording, setRecording] = useState(false);
    const [problem, setProblem] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        void api.getShotSettings().then((result) => {
            if (result.ok) setData(result.data);
        });
    }, []);
    useEffect(() => {
        if (!recording) return;
        const stop = () => setRecording(false);
        const release = window.knock.recordShotKey(stop);
        window.addEventListener("blur", stop);
        return () => {
            window.removeEventListener("blur", stop);
            release();
        };
    }, [recording]);
    if (!data) return <Spinner decorative />;
    const { config, conflict } = data;

    /** @param patch 本次更改的值。 */
    async function save(patch: Partial<ShotConfig>) {
        setBusy(true);
        setRecording(false);
        try {
            const result = await api.setShotSettings({ ...config, ...patch });
            if (result.ok) {
                setProblem("");
                setData(result.data);
                window.dispatchEvent(new Event("shot-settings"));
            } else setProblem(t(result.error.kind === "conflict" ? "shot.conflict" : "shot.failed"));
        } catch {
            setProblem(t("shot.failed"));
        } finally {
            setBusy(false);
        }
    }

    /** @param e 使用物理键位，避免输入法或 Option 改变字符。 */
    function record(e: KeyboardEvent) {
        if (!recording || e.key === "Tab") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
            setRecording(false);
            return;
        }
        if (e.repeat || ["Control", "Meta", "Alt", "Shift"].includes(e.key)) return;
        if (e.key === "Backspace" || e.key === "Delete") {
            void save({ capture: "" });
            return;
        }
        const parts = [];
        if (mac && e.metaKey) parts.push("Command");
        if (e.ctrlKey) parts.push("Control");
        if (e.altKey) parts.push("Alt");
        if (e.shiftKey) parts.push("Shift");
        const key = e.code.replace(/^(Key|Digit)/, "");
        if (
            ((!parts.length || parts[0] === "Shift") && !/^(F\d{1,2}|PrintScreen)$/.test(key)) ||
            !/^([A-Z0-9]|Space|F\d{1,2}|PrintScreen)$/.test(key)
        ) {
            setProblem(t("shot.invalidKey"));
            return;
        }
        void save({ capture: [...parts, key].join("+") });
    }

    /** 选目录只更新另存为的起始位置，不会主动写入图片。 */
    async function choose() {
        const result = await api.pickDirectory(config.directory);
        if (result.ok && result.data) await save({ directory: result.data });
    }
    return (
        <>
            <h3 className="text-sm font-semibold">{t("shot.hotkeys")}</h3>
            <FormRow>
                <FieldLabel htmlFor="shot-capture">{t("shot.capture")}</FieldLabel>
                <div className="flex min-w-0 items-center gap-2">
                    <Button
                        variant="outline"
                        disabled={busy}
                        id="shot-capture"
                        className="flex-1 justify-start"
                        aria-pressed={recording}
                        aria-invalid={conflict}
                        onClick={() => {
                            setProblem("");
                            setRecording(true);
                        }}
                        onBlur={() => setRecording(false)}
                        onKeyDown={record}
                    >
                        {recording
                            ? t("shot.press")
                            : config.capture
                              ? formatShortcut(config.capture) || config.capture
                              : t("shot.unset")}
                    </Button>
                    <TipButton
                        variant="ghost"
                        size="icon"
                        label={t("shot.clear")}
                        aria-label={t("shot.clear")}
                        disabled={busy || !config.capture}
                        onClick={() => void save({ capture: "" })}
                    >
                        <X />
                    </TipButton>
                </div>
            </FormRow>
            <FieldDescription>{t("shot.hotkeyHint")}</FieldDescription>
            {(problem || conflict) && (
                <p role="alert" className="text-xs text-destructive">
                    {problem || t("shot.conflict")}
                </p>
            )}
            <h3 className="mt-1 border-t border-line pt-4 text-sm font-semibold">{t("shot.behavior")}</h3>
            <FormRow>
                <FieldLabel htmlFor="shot-smart">{t("shot.smart")}</FieldLabel>
                <OptionCombobox
                    id="shot-smart"
                    aria-label={t("shot.smart")}
                    options={(["off", "window", "control"] as const).map((value) => ({
                        value,
                        label: t(`shot.${value}`),
                    }))}
                    value={config.detect}
                    onValueChange={(detect) => void save({ detect })}
                />
            </FormRow>
            <FormRow>
                <FieldLabel htmlFor="shot-cursor">{t("shot.cursor")}</FieldLabel>
                <Switch
                    id="shot-cursor"
                    disabled={busy}
                    checked={config.cursor}
                    onCheckedChange={(cursor) => void save({ cursor })}
                />
            </FormRow>
            <FormRow>
                <FieldLabel htmlFor="shot-folder">{t("shot.folder")}</FieldLabel>
                <div className="flex min-w-0 items-center gap-2">
                    <TipButton
                        variant="outline"
                        id="shot-folder"
                        aria-label={t("shot.choose")}
                        label={config.directory || t("shot.pictures")}
                        disabled={busy}
                        className="min-w-0 flex-1 justify-start"
                        onClick={() => void choose()}
                    >
                        <FolderOpen />
                        <span className="truncate">{config.directory || t("shot.pictures")}</span>
                    </TipButton>
                    <TipButton
                        size="icon"
                        variant="ghost"
                        label={t("shot.resetFolder")}
                        aria-label={t("shot.resetFolder")}
                        disabled={busy || !config.directory}
                        onClick={() => void save({ directory: "" })}
                    >
                        <RotateCcw />
                    </TipButton>
                </div>
            </FormRow>
            <FormRow>
                <FieldLabel htmlFor="shot-lines">{t("shot.lines")}</FieldLabel>
                <OptionCombobox
                    id="shot-lines"
                    aria-label={t("shot.lines")}
                    value={config.merge ? "merge" : "keep"}
                    options={
                        [
                            { value: "keep", label: t("shot.keep") },
                            { value: "merge", label: t("shot.merge") },
                        ] as const
                    }
                    onValueChange={(value) => void save({ merge: value === "merge" })}
                />
            </FormRow>
            {mac && (
                <>
                    <FieldDescription>{t("shot.macHelp")}</FieldDescription>
                    <div className="flex gap-2">
                        <Button variant="outline" onClick={() => void api.shotPermission("screen")}>
                            {t("shot.screenAccess")}
                        </Button>
                        <Button variant="outline" onClick={() => void api.shotPermission("accessibility")}>
                            {t("shot.accessibility")}
                        </Button>
                    </div>
                </>
            )}
        </>
    );
}
