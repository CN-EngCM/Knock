import { useEffect, useState } from "react";
import { ArrowUp, ArrowDown, Trash2, Plus } from "lucide-react";
import { api, type WifiSave, type WifiState } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel, FieldDescription, FieldError } from "@/components/ui/field";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n";
import { wifiErrorKey } from "@/components/WifiControls";
import { FormRow } from "./shared";

/** 单一显式保存入口，切换分节保留草稿，关闭弹窗丢弃草稿。 */
export function WifiSection() {
    const { t } = useI18n();
    const [draft, setDraft] = useState<WifiSave>({ entries: [], retries: 5 });
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [invalid, setInvalid] = useState<{ id: string; reason: MessageKey } | null>(null);
    const [saved, setSaved] = useState(false);
    const [state, setState] = useState<WifiState | null>(null);
    useEffect(() => {
        void api.getWifiConfig().then((r) => {
            if (r.ok) {
                setDraft(r.data);
                setReady(true);
            } else setError(t("wifi.err.system"));
        });
        return window.knock.onWifiState(setState);
    }, []);
    // 修改草稿后，保存结果不再适用于当前值。
    function clearStatus() {
        setError("");
        setInvalid(null);
        setSaved(false);
    }

    /** 提示跟随出错项，多条网络记录时也能看见。
     * @param id 待修正的输入框
     * @param reason 校验失败的提示
     */
    function showFieldError(id: string, reason: MessageKey) {
        setInvalid({ id, reason });
        const input = document.getElementById(id);
        input?.focus();
        input?.scrollIntoView({ block: "center" });
    }

    function addEntry() {
        const id = crypto.randomUUID();
        clearStatus();
        setDraft({ ...draft, entries: [...draft.entries, { id, name: "", ssid: "", password: "" }] });
        requestAnimationFrame(() => document.getElementById(`wifi-${id}-name`)?.focus());
    }

    const patch = (index: number, field: "name" | "ssid" | "password", value: string) =>
        setDraft((old) => ({
            ...old,
            entries: old.entries.map((e, i) => (i === index ? { ...e, [field]: value } : e)),
        }));
    const move = (index: number, step: number) => {
        clearStatus();
        setDraft((old) => {
            const entries = [...old.entries];
            [entries[index], entries[index + step]] = [entries[index + step], entries[index]];
            return { ...old, entries };
        });
    };
    async function save() {
        clearStatus();
        if (!Number.isInteger(draft.retries) || draft.retries < 0 || draft.retries > 20) {
            return showFieldError("wifi-retries", "wifi.err.retries");
        }
        const seen = new Set<string>();
        for (const entry of draft.entries) {
            if (!entry.name.trim()) return showFieldError(`wifi-${entry.id}-name`, "wifi.err.name");
            if (!entry.ssid || entry.ssid.includes("\0") || new TextEncoder().encode(entry.ssid).length > 32) {
                return showFieldError(`wifi-${entry.id}-ssid`, "wifi.err.ssid");
            }
            if (seen.has(entry.ssid)) return showFieldError(`wifi-${entry.id}-ssid`, "wifi.err.duplicate");
            seen.add(entry.ssid);
        }
        setBusy(true);
        try {
            const result = await api.saveWifiConfig(draft);
            if (result.ok) {
                setDraft(result.data);
                setSaved(true);
                window.dispatchEvent(new Event("knock-wifi-config"));
            } else setError(t(result.error.kind === "wifi" ? wifiErrorKey(result.error.code) : "wifi.err.config"));
        } catch {
            setError(t("wifi.err.system"));
        } finally {
            setBusy(false);
        }
    }
    return (
        <div className="grid gap-3" onChange={clearStatus}>
            <div className="grid gap-1">
                <h3 className="text-sm font-semibold">{t("wifi.title")}</h3>
                <FieldDescription>{t("wifi.hint")}</FieldDescription>
            </div>
            <FormRow>
                <FieldLabel htmlFor="wifi-retries">{t("wifi.retries")}</FieldLabel>
                <Input
                    id="wifi-retries"
                    aria-invalid={invalid?.id === "wifi-retries"}
                    type="number"
                    min={0}
                    max={20}
                    disabled={!ready || busy}
                    className="w-20"
                    value={draft.retries}
                    onChange={(e) => setDraft({ ...draft, retries: Number(e.target.value) })}
                />
            </FormRow>
            {invalid?.id === "wifi-retries" && <FieldError className="-mt-1 ps-27">{t(invalid.reason)}</FieldError>}
            <FieldDescription className="-mt-1 ps-27">{t("wifi.retryHint")}</FieldDescription>
            {!draft.entries.length && <p className="py-2 text-xs text-muted-foreground">{t("wifi.empty")}</p>}
            {draft.entries.map((entry, index) => (
                <fieldset
                    key={entry.id}
                    disabled={busy}
                    className="grid min-w-0 gap-3 rounded-lg border border-line bg-background p-3"
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-control font-medium">{entry.name || t("wifi.new")}</span>
                        <div className="flex shrink-0 gap-1">
                            <Button
                                size="icon"
                                variant="ghost"
                                className="size-6"
                                disabled={index === 0}
                                aria-label={t("wifi.up")}
                                onClick={() => move(index, -1)}
                            >
                                <ArrowUp className="size-3.5" />
                            </Button>
                            <Button
                                size="icon"
                                variant="ghost"
                                className="size-6"
                                disabled={index === draft.entries.length - 1}
                                aria-label={t("wifi.down")}
                                onClick={() => move(index, 1)}
                            >
                                <ArrowDown className="size-3.5" />
                            </Button>
                            <Button
                                size="icon"
                                variant="ghost"
                                className="size-6"
                                aria-label={t("wifi.delete")}
                                onClick={() => {
                                    clearStatus();
                                    setDraft({ ...draft, entries: draft.entries.filter((e) => e.id !== entry.id) });
                                }}
                            >
                                <Trash2 className="size-3.5" />
                            </Button>
                        </div>
                    </div>
                    {(["name", "ssid", "password"] as const).map((field) => (
                        <FormRow key={field}>
                            <FieldLabel htmlFor={`wifi-${entry.id}-${field}`}>
                                {t(field === "name" ? "wifi.name" : field === "ssid" ? "wifi.ssid" : "wifi.password")}
                            </FieldLabel>
                            <Input
                                id={`wifi-${entry.id}-${field}`}
                                aria-invalid={invalid?.id === `wifi-${entry.id}-${field}`}
                                type={field === "password" ? "password" : "text"}
                                autoComplete="off"
                                maxLength={field === "name" ? 40 : 64}
                                value={entry[field] ?? ""}
                                placeholder={field === "password" ? t("wifi.passwordHint") : undefined}
                                onChange={(e) => patch(index, field, e.target.value)}
                            />
                            {invalid?.id === `wifi-${entry.id}-${field}` && (
                                <FieldError className="col-start-2 -mt-1">{t(invalid.reason)}</FieldError>
                            )}
                        </FormRow>
                    ))}
                </fieldset>
            ))}
            <div className="flex items-center justify-between">
                <Button variant="outline" disabled={!ready || busy || draft.entries.length >= 4} onClick={addEntry}>
                    <Plus className="size-3.5" />
                    {t("wifi.add")}
                </Button>
                {saved && (
                    <span role="status" className="ms-auto me-3 text-xs">
                        {t("wifi.saved")}
                    </span>
                )}
                <Button variant="primary" disabled={!ready || busy} onClick={() => void save()}>
                    {t("wifi.save")}
                </Button>
            </div>
            {error && (
                <p role="alert" className="text-xs text-destructive">
                    {error}
                </p>
            )}
            <FieldDescription>{t("wifi.storageHint")}</FieldDescription>
            {state?.error && (
                <div role="status" className="grid gap-2 text-small">
                    <p className="text-destructive">
                        {t(wifiErrorKey(state.error))} {state.detail || ""}
                    </p>
                    <Button
                        variant="ghost"
                        size="sm"
                        className="w-fit"
                        onClick={() => void api.openWifiSettings(state.error === "permission")}
                    >
                        {t("wifi.systemSettings")}
                    </Button>
                </div>
            )}
        </div>
    );
}
