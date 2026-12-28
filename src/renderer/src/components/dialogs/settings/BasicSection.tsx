import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { useToastManager } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
    api,
    type ApiError,
    type FontConfig,
    type FontPatch,
    type HotkeyId,
    type ShellId,
    type TermConfig,
    type TermPatch,
    type ThemeId,
} from "@/api/client";
import { useI18n } from "@/i18n/useI18n";
import type { Lang, MessageKey } from "@/i18n";
import { waitForApiSaves } from "@/tools/api/dirty";
import { CommitInput, FormRow } from "./shared";
import { FontPicker } from "./FontPicker";

type AutostartStatus = { supported: boolean; enabled: boolean };

// 热键预设 id → i18n key 的映射（id 集合来自后端 schemas.HOTKEY_IDS）
const HOTKEY_LABEL: Record<HotkeyId, MessageKey> = {
    "double-ctrl": "settings.hotkey.double-ctrl",
    "double-cmd": "settings.hotkey.double-cmd",
    "double-alt": "settings.hotkey.double-alt",
    "double-shift": "settings.hotkey.double-shift",
    "alt-space": "settings.hotkey.alt-space",
    "ctrl-alt-space": "settings.hotkey.ctrl-alt-space",
};

const THEME_OPTIONS: ReadonlyArray<{ id: ThemeId; labelKey: "theme.dark" | "theme.light" }> = [
    { id: "dark", labelKey: "theme.dark" },
    { id: "light", labelKey: "theme.light" },
];

type Props = {
    /** 切换数据目录期间，设置弹窗保持打开。 */
    migrating: boolean;
    /** 通知弹窗暂时停止接收新的编辑和关闭动作。 */
    onMigrating: (pending: boolean) => void;
    lang: Lang;
    onChangeLang: (lang: Lang) => void;
    platform: string;
    /** 界面主题（App 状态）：提交走 onTheme（App 负责落库、切换 <html> 类与窗口外观） */
    theme: ThemeId;
    onTheme: (theme: ThemeId) => void;
    /** 终端设置：shell 候选与当前值；提交走 onTermPatch（App 负责落库与回填） */
    termCfg: TermConfig | null;
    onTermPatch: (patch: TermPatch) => Promise<boolean>;
    /** 字体设置（界面/等宽）：提交走 onFontPatch（App 落库回填并写 CSS 变量即全局生效） */
    fontCfg: FontConfig | null;
    onFontPatch: (patch: FontPatch) => Promise<boolean>;
    /** 临时工作区小工具自动关闭时长（分钟，0 = 关，null = 尚未读到）：提交走 onScratchMinutes（App 落库并重新计时） */
    scratchMinutes: number | null;
    onScratchMinutes: (minutes: number) => Promise<boolean>;
};

// 自动关闭的可选时长（分钟，0 = 关闭）：只给几档，免得为一个不精确的功能让人去填数字
const SCRATCH_MINUTES_OPTIONS = [0, 5, 10, 30, 60] as const;

/** 基础设置分节：语言 / 主题 / 热键 / 剪贴板时限 / 临时工作区自动关闭 / 自启 / 字体 / 终端 / 运行环境 */
export function BasicSection({
    migrating,
    onMigrating,
    lang,
    onChangeLang,
    platform,
    theme,
    onTheme,
    termCfg,
    onTermPatch,
    fontCfg,
    onFontPatch,
    scratchMinutes,
    onScratchMinutes,
}: Props) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    // Radix Dialog 关闭即卸载分节内容，挂载时拉一次即可，每次打开都会重新拉取
    const [autostart, setAutostart] = useState<AutostartStatus | null>(null);
    const [hotkey, setHotkey] = useState<HotkeyId | null>(null);
    // 呼出热键的屏蔽名单（一行一个程序文件名）：blockSaved 是已落库的整理结果（null = 尚未读到），
    // blockText 是文本框编辑态，失焦才提交
    const [blockSaved, setBlockSaved] = useState<string[] | null>(null);
    const [blockText, setBlockText] = useState("");
    const [busy, setBusy] = useState(false);
    // 终端设置的本地编辑态：shell 即选即存；字号失焦（或回车）才提交
    const [shell, setShell] = useState<ShellId | null>(null);
    const [fontSize, setFontSize] = useState("13");
    // 剪贴板素材时限（秒，0 = 关闭）：主进程呼出时直接读库，只有这里读写，不放进 App。
    // clipSec 是已落库的值（null = 尚未读到），clipSecEdit 是输入框编辑态
    const [clipSec, setClipSec] = useState<number | null>(null);
    const [clipSecEdit, setClipSecEdit] = useState("5");
    // 切换目录需要重启，等待期间禁止重复触发。
    const [dataDirInfo, setDataDirInfo] = useState<{ dir: string; isDefault: boolean } | null>(null);

    useEffect(() => {
        api.getAutostart().then((r) => setAutostart(r.ok ? r.data : { supported: false, enabled: false }));
        api.getHotkey().then((r) => {
            if (r.ok) setHotkey(r.data.hotkey);
        });
        api.getHotkeyBlock().then((r) => {
            if (!r.ok) return;
            setBlockSaved(r.data.apps);
            setBlockText(r.data.apps.join("\n"));
        });
        api.getDataDir().then((r) => {
            if (r.ok) setDataDirInfo(r.data);
        });
        api.getClipPaste().then((r) => {
            if (r.ok) setClipSec(r.data.seconds);
        });
    }, []);

    // termCfg 变化（含保存回填）时同步终端本地编辑态
    useEffect(() => {
        if (!termCfg) return;
        setShell(termCfg.shell);
        setFontSize(String(termCfg.fontSize));
    }, [termCfg]);

    useEffect(() => {
        if (clipSec !== null) setClipSecEdit(String(clipSec));
    }, [clipSec]);

    async function toggleAutostart() {
        if (!autostart) return;
        setBusy(true);
        try {
            const r = await api.setAutostart(!autostart.enabled);
            if (r.ok) {
                setAutostart({ supported: true, enabled: r.data.enabled });
                toast({
                    title: r.data.enabled ? t("settings.autostart.enabled") : t("settings.autostart.disabled"),
                    variant: "success",
                });
            } else {
                toast({ title: t("toast.error"), variant: "error" });
            }
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        } finally {
            setBusy(false);
        }
    }

    /** 换呼出热键：conflict = 组合键被占用，服务端保持旧热键不变 */
    async function changeHotkey(next: HotkeyId) {
        const prev = hotkey;
        setHotkey(next); // 先行更新下拉，失败再回滚
        try {
            const r = await api.setHotkey(next);
            if (r.ok) {
                toast({ title: t("settings.hotkey.saved"), variant: "success" });
                setHotkey(r.data.hotkey);
            } else {
                if (prev) setHotkey(prev);
                toast({
                    title: r.error.kind === "conflict" ? t("settings.hotkey.conflict") : t("toast.error"),
                    variant: "error",
                });
            }
        } catch {
            if (prev) setHotkey(prev);
            toast({ title: t("toast.error"), variant: "error" });
        }
    }

    /** 屏蔽名单提交：没改动不请求；服务端会整理格式（小写、补 .exe、去重），用返回值刷新文本框 */
    async function commitBlock() {
        if (blockSaved === null) return;
        const lines = blockText.split("\n");
        if (lines.join("\n") === blockSaved.join("\n")) return;
        try {
            const r = await api.setHotkeyBlock(lines);
            if (!r.ok) throw new Error(r.error.kind);
            setBlockSaved(r.data.apps);
            setBlockText(r.data.apps.join("\n"));
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
            setBlockText(blockSaved.join("\n"));
        }
    }

    /** 换终端程序：即选即存；失败回滚（只影响之后新建的会话） */
    async function changeShell(next: ShellId) {
        const prev = shell;
        setShell(next);
        const ok = await onTermPatch({ shell: next });
        if (!ok && prev) setShell(prev);
    }

    /** 字体提交（界面/等宽共用）：没改动不请求；失败时 fontCfg 不回填，控件随 props 还原 */
    async function commitFont(patch: FontPatch) {
        if (!fontCfg) return;
        if (patch.uiFont !== undefined && patch.uiFont === fontCfg.uiFont) return;
        if (patch.monoFont !== undefined && patch.monoFont === fontCfg.monoFont) return;
        await onFontPatch(patch);
    }

    /** 字号提交：非法输入与越界一律夹回 8–32；没改动不请求 */
    async function commitFontSize() {
        const n = Math.round(Number(fontSize));
        const clamped = Number.isFinite(n) ? Math.min(32, Math.max(8, n)) : 13;
        if (!termCfg || clamped === termCfg.fontSize) {
            if (termCfg) setFontSize(String(termCfg.fontSize));
            return;
        }
        const ok = await onTermPatch({ fontSize: clamped });
        if (!ok) setFontSize(String(termCfg.fontSize));
    }

    /** 剪贴板时限提交：非法与越界夹回 0–60 秒；没改动不请求 */
    async function commitClipSec() {
        const n = Math.round(Number(clipSecEdit));
        const clamped = Number.isFinite(n) ? Math.min(60, Math.max(0, n)) : 5;
        if (clipSec === null || clamped === clipSec) {
            if (clipSec !== null) setClipSecEdit(String(clipSec));
            return;
        }
        try {
            const r = await api.setClipPaste(clamped);
            if (!r.ok) throw new Error(r.error.kind);
            setClipSec(r.data.seconds);
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
            setClipSecEdit(String(clipSec));
        }
    }

    /** @param e 数据目录错误按原因提示，其余错误使用通用文案。 */
    function dataDirErrorToast(e: ApiError) {
        const title = e.kind === "data-dir" ? t(`settings.dataDir.err.${e.reason}`) : t("toast.error");
        toast({ title, variant: "error" });
    }

    /** @param action 直接使用已有目录、迁移到新目录或迁移回默认位置。
     * @returns 成功时重启，取消选择或操作失败时保留当前目录。
     */
    async function changeDataDir(action: "existing" | "migrate" | "reset") {
        try {
            let target: string | null = null;
            if (action !== "reset") {
                const picked = await api.pickDirectory();
                if (!picked.ok) return dataDirErrorToast(picked.error);
                if (picked.data === null) return;
                target = picked.data;
            }
            onMigrating(true);
            await waitForApiSaves();
            const r = await api.changeDataDir(target, action === "existing" ? "existing" : "migrate");
            if (!r.ok) dataDirErrorToast(r.error);
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
        } finally {
            onMigrating(false);
        }
    }

    return (
        <div className="grid gap-5 divide-y divide-line">
            <section className="grid min-w-0 gap-3 pb-5 last:pb-0">
                <h3 className="text-sm font-semibold">{t("settings.group.interface")}</h3>
                <FormRow>
                    <FieldLabel>{t("settings.language")}</FieldLabel>
                    <OptionCombobox
                        value={lang}
                        onValueChange={onChangeLang}
                        aria-label={t("settings.language")}
                        options={[
                            { value: "zh", label: t("settings.lang.zh") },
                            { value: "en", label: t("settings.lang.en") },
                        ]}
                    />
                </FormRow>

                {/* 缩略图保持各自的主题颜色，切换前后都能比较亮度。 */}
                <FormRow>
                    <FieldLabel>{t("settings.theme")}</FieldLabel>
                    <ToggleGroup
                        type="single"
                        value={theme}
                        onValueChange={(value) => {
                            if (value) onTheme(value as ThemeId);
                        }}
                        aria-label={t("settings.theme")}
                        className="grid w-full grid-cols-2"
                        spacing={3}
                    >
                        {THEME_OPTIONS.map((opt) => (
                            <ToggleGroupItem
                                key={opt.id}
                                value={opt.id}
                                className="h-14 justify-start gap-3 rounded-lg border border-line px-2.5 data-[state=on]:border-primary data-[state=on]:bg-primary/8 data-[state=on]:shadow-none"
                            >
                                <span
                                    aria-hidden
                                    className={`grid h-9 w-16 shrink-0 grid-cols-[12px_1fr_1fr_1fr] grid-rows-[6px_1fr_1fr] gap-0.5 overflow-hidden rounded border border-black/15 p-1 ps-0 ${opt.id === "dark" ? "bg-[#1b1d22] text-[#b0b6c2]" : "bg-[#f4f8fa] text-[#71869a]"}`}
                                >
                                    <span className="row-span-3 -my-1 me-0.5 bg-current/30" />
                                    <span className="col-span-3 mb-0.5 rounded-full bg-current/40" />
                                    <span
                                        className={
                                            opt.id === "dark" ? "rounded-xs bg-[#0a84ff]" : "rounded-xs bg-[#38c7a5]"
                                        }
                                    />
                                    {Array.from({ length: 5 }, (_, i) => (
                                        <span key={i} className="rounded-xs bg-current/25" />
                                    ))}
                                </span>
                                {t(opt.labelKey)}
                                {theme === opt.id && <Check aria-hidden className="ms-auto size-4 text-primary" />}
                            </ToggleGroupItem>
                        ))}
                    </ToggleGroup>
                </FormRow>

                <FormRow className="items-start">
                    <FieldLabel className="pt-1">{t("settings.font.ui")}</FieldLabel>
                    <FontPicker value={fontCfg?.uiFont ?? ""} onCommit={(v) => void commitFont({ uiFont: v })} />
                </FormRow>

                <FormRow className="items-start">
                    <FieldLabel className="pt-1">{t("settings.font.mono")}</FieldLabel>
                    <FontPicker
                        mono
                        value={fontCfg?.monoFont ?? ""}
                        onCommit={(v) => void commitFont({ monoFont: v })}
                    />
                </FormRow>
            </section>
            <section className="grid min-w-0 gap-3 pb-5 last:pb-0">
                <h3 className="text-sm font-semibold">{t("settings.group.launch")}</h3>
                <FormRow>
                    <FieldLabel htmlFor="autostart-switch">{t("settings.autostart")}</FieldLabel>
                    {autostart === null ? (
                        <Spinner decorative className="size-3.5 text-dim-foreground" />
                    ) : !autostart.supported ? (
                        <span className="text-xs text-dim-foreground">{t("settings.autostart.unsupported")}</span>
                    ) : (
                        <span className="flex min-h-(--size-control-md) items-center gap-2.5">
                            <Switch
                                id="autostart-switch"
                                checked={autostart.enabled}
                                disabled={busy}
                                onCheckedChange={() => void toggleAutostart()}
                            />
                            <label
                                htmlFor="autostart-switch"
                                className="cursor-pointer text-xs font-normal text-muted-foreground"
                            >
                                {autostart.enabled ? t("settings.autostart.enabled") : t("settings.autostart.disabled")}
                            </label>
                        </span>
                    )}
                </FormRow>
                <FieldDescription className="-mt-1 ps-27">{t("settings.autostart.moveHint")}</FieldDescription>
                <FormRow>
                    <FieldLabel>{t("settings.hotkey")}</FieldLabel>
                    {hotkey === null ? (
                        <Spinner decorative className="size-3.5 text-dim-foreground" />
                    ) : (
                        <OptionCombobox
                            value={hotkey}
                            onValueChange={changeHotkey}
                            aria-label={t("settings.hotkey")}
                            options={(Object.keys(HOTKEY_LABEL) as HotkeyId[]).map((id) => ({
                                value: id,
                                label: t(HOTKEY_LABEL[id]),
                            }))}
                        />
                    )}
                </FormRow>

                {/* 前台程序屏蔽名单：只有 Windows 能查到前台程序，其他平台不显示，免得设了不生效 */}
                {platform === "win32" && (
                    <>
                        <FormRow className="items-start">
                            <FieldLabel htmlFor="hotkey-block" className="pt-1.5">
                                {t("settings.hotkeyBlock")}
                            </FieldLabel>
                            {blockSaved === null ? (
                                <Spinner decorative className="size-3.5 text-dim-foreground" />
                            ) : (
                                <Textarea
                                    id="hotkey-block"
                                    rows={2}
                                    spellCheck={false}
                                    value={blockText}
                                    placeholder={t("settings.hotkeyBlockPlaceholder")}
                                    onChange={(e) => setBlockText(e.target.value)}
                                    onBlur={() => void commitBlock()}
                                    className="min-h-14 font-mono"
                                />
                            )}
                        </FormRow>
                        <FieldDescription className="-mt-1 ps-27">{t("settings.hotkeyBlockHint")}</FieldDescription>
                    </>
                )}

                <FormRow>
                    <FieldLabel htmlFor="clip-sec">{t("settings.clip")}</FieldLabel>
                    <div className="flex items-center gap-2">
                        <CommitInput
                            id="clip-sec"
                            type="number"
                            value={clipSecEdit}
                            onChange={setClipSecEdit}
                            onCommit={() => void commitClipSec()}
                            className="w-24"
                        />
                        <span className="text-xs">{t("settings.clip.unit")}</span>
                    </div>
                </FormRow>
                <FieldDescription className="-mt-1 ps-27">{t("settings.clipHint")}</FieldDescription>
            </section>
            <section className="grid min-w-0 gap-3 pb-5 last:pb-0">
                <h3 className="text-sm font-semibold">{t("settings.group.workspace")}</h3>
                <FormRow>
                    <FieldLabel htmlFor="scratch-close">{t("settings.scratchClose")}</FieldLabel>
                    {scratchMinutes === null ? (
                        <Spinner decorative className="size-3.5 text-dim-foreground" />
                    ) : (
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <OptionCombobox
                                id="scratch-close"
                                aria-describedby={scratchMinutes > 0 ? "scratch-close-warning" : undefined}
                                className="w-28"
                                value={String(scratchMinutes)}
                                onValueChange={(value) => void onScratchMinutes(Number(value))}
                                options={SCRATCH_MINUTES_OPTIONS.map((minutes) => ({
                                    value: String(minutes),
                                    label:
                                        minutes === 0
                                            ? t("settings.scratchClose.off")
                                            : `${minutes} ${t("settings.scratchClose.unit")}`,
                                }))}
                            />
                            {scratchMinutes > 0 && (
                                <FieldDescription id="scratch-close-warning" className="font-medium text-foreground">
                                    {t("settings.scratchClose.warning")}
                                </FieldDescription>
                            )}
                        </div>
                    )}
                </FormRow>
                <FieldDescription className="-mt-1 ps-27">{t("settings.scratchCloseHint")}</FieldDescription>
            </section>
            <section className="grid min-w-0 gap-3 pb-5 last:pb-0">
                <h3 className="text-sm font-semibold">{t("tool.terminal.name")}</h3>
                <FormRow>
                    <FieldLabel>{t("settings.term.shell")}</FieldLabel>
                    {shell === null || termCfg === null ? (
                        <Spinner decorative className="size-3.5 text-dim-foreground" />
                    ) : (
                        <OptionCombobox
                            value={shell}
                            onValueChange={changeShell}
                            aria-label={t("settings.term.shell")}
                            options={termCfg.shells.map(({ id }) => ({
                                value: id,
                                label: id === "auto" ? `${id} · ${t("settings.term.shellAuto")}` : id,
                            }))}
                        />
                    )}
                </FormRow>
                <FieldDescription className="-mt-1 ps-27">{t("settings.term.shellHint")}</FieldDescription>

                <FormRow>
                    <FieldLabel htmlFor="term-size">{t("settings.term.fontSize")}</FieldLabel>
                    <CommitInput
                        id="term-size"
                        type="number"
                        value={fontSize}
                        onChange={setFontSize}
                        onCommit={() => void commitFontSize()}
                        className="w-24"
                    />
                </FormRow>
            </section>
            <section className="grid min-w-0 gap-3 pb-5 last:pb-0">
                <h3 className="text-sm font-semibold">{t("settings.group.data")}</h3>
                <FormRow className="items-start">
                    <FieldLabel>{t("settings.dataDir")}</FieldLabel>
                    {migrating ? (
                        <span className="text-xs text-dim-foreground">{t("settings.dataDir.changing")}</span>
                    ) : dataDirInfo === null ? (
                        <Spinner decorative className="size-3.5 text-dim-foreground" />
                    ) : (
                        <div className="flex min-w-0 flex-col gap-2">
                            <span className="select-text break-all font-mono text-xs leading-5 text-muted-foreground">
                                {dataDirInfo.dir}
                            </span>
                            <div className="flex flex-wrap gap-2">
                                <Button
                                    type="button"
                                    appearance="standard"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => void changeDataDir("existing")}
                                >
                                    {t("settings.dataDir.existing")}
                                </Button>
                                <Button
                                    type="button"
                                    appearance="standard"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => void changeDataDir("migrate")}
                                >
                                    {t("settings.dataDir.change")}
                                </Button>
                                {!dataDirInfo.isDefault && (
                                    <Button
                                        type="button"
                                        appearance="standard"
                                        variant="outline"
                                        size="sm"
                                        onClick={() => void changeDataDir("reset")}
                                    >
                                        {t("settings.dataDir.reset")}
                                    </Button>
                                )}
                            </div>
                            <FieldDescription>{t("settings.dataDir.hint")}</FieldDescription>
                        </div>
                    )}
                </FormRow>

                <FormRow>
                    <FieldLabel>{t("settings.info")}</FieldLabel>
                    <span className="text-xs text-muted-foreground">Electron · {platform}</span>
                </FormRow>
            </section>
        </div>
    );
}
