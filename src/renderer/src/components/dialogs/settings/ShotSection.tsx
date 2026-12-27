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
import type { ShotSettings, ShotConfig, ShotHotkey } from "../../../../../main/server/schemas";

/** @param mac 是否显示 macOS 的权限入口。 @returns 截图按键和输出设置。 */
export function ShotSection({ mac }: { mac: boolean }) {
    const { t } = useI18n();
    const [data, setData] = useState<ShotSettings>();
    const [recording, setRecording] = useState<ShotHotkey | null>(null);
    const [problem, setProblem] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        void api.getShotSettings().then((result) => {
            if (result.ok) setData(result.data);
        });
    }, []);
    useEffect(() => {
        if (!recording || !data) return;
        const stop = () => setRecording(null);
        const release = window.knock.recordShotKey((key) => {
            if (data.config[recording] !== key) setProblem(t("shot.conflict"));
            stop();
        });
        window.addEventListener("blur", stop);
        return () => {
            window.removeEventListener("blur", stop);
            release();
        };
    }, [recording, data, t]);
    if (!data) return <Spinner decorative />;
    const { config, conflicts } = data;

    /** @param patch 本次更改的值。 */
    async function save(patch: Partial<ShotConfig>) {
        setBusy(true);
        setRecording(null);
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

    /** @param e 使用物理键位，避免输入法或 Option 改变字符。 @param id 正在录制的动作。 */
    function record(e: KeyboardEvent, id: ShotHotkey) {
        if (recording !== id || e.key === "Tab") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
            setRecording(null);
            return;
        }
        if (e.repeat || ["Control", "Meta", "Alt", "Shift"].includes(e.key)) return;
        if (e.key === "Backspace" || e.key === "Delete") {
            void save({ [id]: "" });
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
        void save({ [id]: [...parts, key].join("+") });
    }

    /** 选目录只更新另存为的起始位置，不会主动写入图片。 */
    async function choose() {
        const result = await api.pickDirectory(config.directory);
        if (result.ok && result.data) await save({ directory: result.data });
    }
    return (
        <>
            <h3 className="text-sm font-semibold">{t("shot.hotkeys")}</h3>
            {(["capture", "quick", "paste"] as const).map((key) => (
                <FormRow key={key}>
                    <FieldLabel htmlFor={`shot-${key}`}>{t(`shot.${key}`)}</FieldLabel>
                    <div className="flex min-w-0 items-center gap-2">
                        <Button
                            variant="outline"
                            disabled={busy}
                            id={`shot-${key}`}
                            className="flex-1 justify-start"
                            aria-pressed={recording === key}
                            aria-invalid={conflicts.includes(key)}
                            onClick={() => {
                                setProblem("");
                                setRecording(key);
                            }}
                            onBlur={() => setRecording(null)}
                            onKeyDown={(e) => record(e, key)}
                        >
                            {recording === key
                                ? t("shot.press")
                                : config[key]
                                  ? formatShortcut(config[key]) || config[key]
                                  : t("shot.unset")}
                        </Button>
                        <TipButton
                            variant="ghost"
                            size="icon"
                            label={t("shot.clear") + " " + t(`shot.${key}`)}
                            aria-label={t("shot.clear") + " " + t(`shot.${key}`)}
                            disabled={busy || !config[key]}
                            onClick={() => void save({ [key]: "" })}
                        >
                            <X />
                        </TipButton>
                    </div>
                </FormRow>
            ))}
            <FieldDescription>{t("shot.hotkeyHint")}</FieldDescription>
            {(problem || conflicts.length > 0) && (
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
