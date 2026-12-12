import { useEffect, useState } from "react";
import { Check, Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { useToastManager } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, type AiModelConfig, type AiProviderId } from "@/api/client";
import { saveAiModels, useAiModels } from "@/lib/aiModels";
import { aiErrKey } from "@/tools/aiErr";
import { useI18n } from "@/i18n/useI18n";
import { FormRow } from "./shared";

// 供应商词汇表：须与 server/schemas.AI_PROVIDER_IDS 手工对齐（渲染进程禁止运行时
// import server/ 的值，zod 在主进程仍会兜底校验）；键为下拉展示名。
const PROVIDER_IDS: readonly AiProviderId[] = ["deepseek", "zhipu"];
const PROVIDER_LABEL: Record<AiProviderId, string> = { deepseek: "DeepSeek", zhipu: "智谱 GLM" };

// 模型 id 建议：仅 datalist 提示帮助输入，不是白名单——模型 id 自由填写。
// 条目要与两家供应商现役型号对齐，过期条目只会误导，定期审视。
const MODEL_SUGGESTIONS = [
    "deepseek-chat",
    "deepseek-reasoner",
    "deepseek-v4-flash-vision-exp",
    "glm-5.3-flash",
    "glm-4.6",
];

type TestState = { state: "idle" } | { state: "testing" } | { state: "ok" } | { state: "fail"; msg: string };

/** 配置卡片完整才可保存/测试（schema 也是 min(1)，这里先行挡下给出可用性反馈） */
function complete(cfg: AiModelConfig): boolean {
    return cfg.id !== "" && cfg.model.trim() !== "" && cfg.apiKey.trim() !== "";
}

/** AI 分节：多套模型配置增删改 + 逐卡测试连接。挂载即持有整表编辑态，关闭即丢；
 *  模型表来自共享 store，保存后 AiTool 立即看到新值 */
export function AiSection() {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const aiModels = useAiModels();
    // 整表编辑态（id 是本地标识 UUID，新增时生成）
    const [list, setList] = useState<AiModelConfig[]>([]);
    // 测试状态按卡片隔离（key=配置 id）
    const [tests, setTests] = useState<Record<string, TestState>>({});
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (aiModels) setList(aiModels);
    }, [aiModels]);

    /** 只改本地编辑态；落库统一由「保存」整表提交 */
    function patchCard(id: string, patch: Partial<AiModelConfig>): void {
        setList((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
        // 连接结果只适用于测试时的模型和密钥。
        if (tests[id]) setTests((prev) => ({ ...prev, [id]: { state: "idle" } }));
    }

    function addCard(): void {
        const id = crypto.randomUUID();
        setList((prev) => [...prev, { id, provider: "deepseek", model: "", apiKey: "" }]);
        requestAnimationFrame(() => document.getElementById(`ai-model-${id}`)?.focus());
    }

    function removeCard(id: string): void {
        setList((prev) => prev.filter((m) => m.id !== id));
    }

    /** 测试当前编辑值（不落库）：mini 非流式请求，结果按卡片内联展示 */
    async function testCard(cfg: AiModelConfig): Promise<void> {
        setTests((prev) => ({ ...prev, [cfg.id]: { state: "testing" } }));
        const r = await api.aiTestModel(cfg);
        if (r.ok) {
            setTests((prev) => ({ ...prev, [cfg.id]: { state: "ok" } }));
            return;
        }
        let msg = t("toast.error");
        if (r.error.kind === "ai") {
            const k = aiErrKey(r.error.status);
            if (k) msg = t(k);
            else msg = `${t("ai.err.other")}: ${r.error.status}`;
        }
        setTests((prev) => ({ ...prev, [cfg.id]: { state: "fail", msg } }));
    }

    async function save(): Promise<void> {
        if (!list.every(complete)) return; // 有半成品行时按钮已禁用，双保险
        setSaving(true);
        const ok = await saveAiModels(list);
        setSaving(false);
        if (ok) toast({ title: t("toast.saved"), variant: "success" });
        else toast({ title: t("toast.error"), variant: "error" });
    }

    if (!aiModels) return <Spinner decorative className="text-muted-foreground" />;

    return (
        <div className="flex flex-col gap-3">
            {/* 所有卡片共用一份模型 id 建议 */}
            <datalist id="mp-ai-model-suggestions">
                {MODEL_SUGGESTIONS.map((s) => (
                    <option key={s} value={s} />
                ))}
            </datalist>

            <div className="grid gap-1">
                <h3 className="text-sm font-semibold">{t("settings.ai.title")}</h3>
                <FieldDescription>{t("settings.ai.hint")}</FieldDescription>
            </div>

            {list.map((cfg) => {
                const test = tests[cfg.id] ?? { state: "idle" as const };
                return (
                    <Card key={cfg.id} size="sm" className="gap-2">
                        <CardContent>
                            <fieldset className="grid min-w-0 gap-3" disabled={test.state === "testing" || saving}>
                                <FormRow>
                                    <FieldLabel htmlFor={`ai-provider-${cfg.id}`}>
                                        {t("settings.ai.provider")}
                                    </FieldLabel>
                                    <OptionCombobox
                                        id={`ai-provider-${cfg.id}`}
                                        value={cfg.provider}
                                        onValueChange={(provider) => patchCard(cfg.id, { provider })}
                                        options={PROVIDER_IDS.map((provider) => ({
                                            value: provider,
                                            label: PROVIDER_LABEL[provider],
                                        }))}
                                    />
                                </FormRow>

                                <FormRow>
                                    <FieldLabel htmlFor={`ai-model-${cfg.id}`}>{t("settings.ai.model")}</FieldLabel>
                                    <Input
                                        id={`ai-model-${cfg.id}`}
                                        list="mp-ai-model-suggestions"
                                        value={cfg.model}
                                        maxLength={100}
                                        placeholder={MODEL_SUGGESTIONS[0]}
                                        onChange={(e) => patchCard(cfg.id, { model: e.target.value })}
                                    />
                                </FormRow>

                                <FormRow>
                                    <FieldLabel htmlFor={`ai-key-${cfg.id}`}>{t("settings.ai.apiKey")}</FieldLabel>
                                    <ApiKeyInput
                                        id={`ai-key-${cfg.id}`}
                                        value={cfg.apiKey}
                                        onChange={(v) => patchCard(cfg.id, { apiKey: v })}
                                    />
                                </FormRow>

                                <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
                                    <span
                                        role="status"
                                        className="mr-auto flex items-center gap-1 text-xs text-muted-foreground"
                                    >
                                        {!complete(cfg) && t("settings.ai.incomplete")}
                                        {test.state === "ok" && (
                                            <>
                                                <Check size={13} />
                                                {t("settings.ai.testOk")}
                                            </>
                                        )}
                                        {test.state === "fail" && <span className="text-destructive">{test.msg}</span>}
                                    </span>
                                    <Button
                                        type="button"
                                        appearance="standard"
                                        variant="outline"
                                        size="default"
                                        className="w-fit px-4"
                                        disabled={!complete(cfg) || test.state === "testing"}
                                        onClick={() => void testCard(cfg)}
                                    >
                                        {test.state === "testing" ? t("settings.ai.testing") : t("settings.ai.test")}
                                    </Button>
                                    <Button
                                        type="button"
                                        appearance="standard"
                                        variant="ghost"
                                        size="default"
                                        className="w-fit px-3 text-muted-foreground enabled:hover:text-destructive"
                                        onClick={() => removeCard(cfg.id)}
                                    >
                                        <Trash2 aria-hidden className="size-3.5" />
                                        {t("settings.ai.remove")}
                                    </Button>
                                </div>
                            </fieldset>
                        </CardContent>
                    </Card>
                );
            })}

            {list.length === 0 && (
                <Empty className="py-6">
                    <EmptyDescription>{t("settings.ai.empty")}</EmptyDescription>
                </Empty>
            )}

            <div className={list.length || aiModels.length ? "flex justify-between" : "flex justify-center"}>
                <Button
                    type="button"
                    appearance="standard"
                    variant={list.length || aiModels.length ? "outline" : "primary"}
                    size="default"
                    disabled={saving}
                    onClick={addCard}
                >
                    <Plus aria-hidden className="size-3.5" />
                    {t("settings.ai.add")}
                </Button>
                {(list.length > 0 || aiModels.length > 0) && (
                    <Button
                        type="button"
                        appearance="standard"
                        variant="primary"
                        size="default"
                        className="w-fit px-6"
                        disabled={saving || !list.every(complete)}
                        onClick={() => void save()}
                    >
                        {t("settings.ai.save")}
                    </Button>
                )}
            </div>
        </div>
    );
}

/** 密钥输入：默认打码、眼睛切明文（照 TranslateSection 先例；受控即时同步编辑态，
 *  提交统一走整表「保存」，因此不需要失焦提交语义） */
function ApiKeyInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
    const { t } = useI18n();
    const [show, setShow] = useState(false);
    return (
        <span className="flex items-center gap-1.5">
            <Input
                id={id}
                type={show ? "text" : "password"}
                value={value}
                maxLength={200}
                onChange={(e) => onChange(e.target.value)}
            />
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        type="button"
                        appearance="standard"
                        variant="ghost"
                        size="icon"
                        active={show}
                        aria-label={t("settings.translate.toggleSecret")}
                        onClick={() => setShow((v) => !v)}
                    >
                        {show ? <EyeOff size={14} /> : <Eye size={14} />}
                    </Button>
                </TooltipTrigger>
                <TooltipContent>{t("settings.translate.toggleSecret")}</TooltipContent>
            </Tooltip>
        </span>
    );
}
