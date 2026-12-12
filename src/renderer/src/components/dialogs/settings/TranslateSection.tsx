import { useEffect, useState } from "react";
import { Check, Eye, EyeOff } from "lucide-react";
import { useToastManager } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, type TranslateConfig, type TranslateConfigPatch } from "@/api/client";
import { youdaoErrKey } from "@/tools/youdaoErr";
import { useI18n } from "@/i18n/useI18n";
import { CommitInput, FormRow } from "./shared";

/** 翻译分节：有道密钥 + 测试连接。分节挂载即读取配置并持有全部编辑态，关闭即丢弃；
 *  翻译请求由主进程现读库，所以密钥只在这里读写，不放进 App */
export function TranslateSection() {
    const { t } = useI18n();
    const { toast } = useToastManager();
    // 已落库的值（null = 尚未读到）：编辑态与它比较来判断「没改动不请求」
    const [translateCfg, setTranslateCfg] = useState<TranslateConfig | null>(null);
    // 密钥编辑态：失焦提交；密钥默认打码，眼睛切换明文便于核对粘贴
    const [appKeyEdit, setAppKeyEdit] = useState("");
    const [secretEdit, setSecretEdit] = useState("");
    const [showSecret, setShowSecret] = useState(false);
    // 测试连接状态：idle；testing；ok；fail（failMsg 带错误码释义或空密钥提示）
    const [test, setTest] = useState<"idle" | "testing" | "ok" | "fail">("idle");
    const [testMsg, setTestMsg] = useState("");

    useEffect(() => {
        api.getTranslateConfig().then((r) => {
            if (r.ok) {
                setTranslateCfg(r.data);
                setAppKeyEdit(r.data.appKey);
                setSecretEdit(r.data.secret);
            }
        });
    }, []);

    /** 提交密钥：失败统一 toast 并返回 false（调用方自行回滚编辑态），成功回填已落库值 */
    async function onTranslateCfg(patch: TranslateConfigPatch): Promise<boolean> {
        try {
            const r = await api.setTranslateConfig(patch);
            if (!r.ok) throw new Error(r.error.kind);
            setTranslateCfg(r.data);
            return true;
        } catch {
            toast({ title: t("toast.error"), variant: "error" });
            return false;
        }
    }

    /** 翻译密钥失焦提交：空串 = 清除（工具随之进入未配置态）；没改动不请求；失败回滚 */
    async function commitTranslateKey(field: "appKey" | "secret") {
        if (!translateCfg) return;
        const edit = field === "appKey" ? appKeyEdit : secretEdit;
        const value = edit.trim();
        const ok = value === translateCfg[field] || (await onTranslateCfg({ [field]: value }));
        // 失焦保存期间用户可能已经在输入另一项，回填仅限已提交的字段。
        const setEdit = field === "appKey" ? setAppKeyEdit : setSecretEdit;
        setEdit((current) => (current === edit ? (ok ? value : translateCfg[field]) : current));
    }

    /** 测试连接：先落库（translate 每次现读 settings），再发一次 mini 翻译请求 */
    async function testTranslate() {
        const appKey = appKeyEdit.trim();
        const secret = secretEdit.trim();
        if (!appKey || !secret) {
            setTest("fail");
            setTestMsg(t("settings.translate.testEmpty"));
            return;
        }
        setTest("testing");
        setTestMsg("");
        if (!(await onTranslateCfg({ appKey, secret }))) {
            setTest("fail");
            setTestMsg(t("toast.error"));
            return;
        }
        const r = await api.translate({ text: "hello", from: "auto", to: "zh-CHS" });
        if (r.ok) {
            setTest("ok");
            return;
        }
        setTest("fail");
        if (r.error.kind === "youdao") {
            const k = youdaoErrKey(r.error.code);
            setTestMsg(k ? t(k) : `${t("translate.errFallback")}: ${r.error.code}`);
        } else if (r.error.kind === "not-configured") {
            setTestMsg(t("settings.translate.testEmpty"));
        } else {
            setTestMsg(t("toast.error"));
        }
    }

    if (!translateCfg) return <Spinner decorative className="text-muted-foreground" />;

    return (
        <fieldset disabled={test === "testing"} className="grid min-w-0 gap-3">
            <h3 className="text-sm font-semibold">{t("settings.translate.title")}</h3>
            <FormRow>
                <FieldLabel htmlFor="youdao-key">{t("settings.translate.appKey")}</FieldLabel>
                <CommitInput
                    id="youdao-key"
                    value={appKeyEdit}
                    maxLength={64}
                    onChange={(v) => {
                        setAppKeyEdit(v);
                        setTest("idle");
                    }}
                    onCommit={() => void commitTranslateKey("appKey")}
                />
            </FormRow>

            <FormRow>
                <FieldLabel htmlFor="youdao-secret">{t("settings.translate.secret")}</FieldLabel>
                <span className="flex items-center gap-1.5">
                    <CommitInput
                        id="youdao-secret"
                        type={showSecret ? "text" : "password"}
                        value={secretEdit}
                        maxLength={128}
                        onChange={(v) => {
                            setSecretEdit(v);
                            setTest("idle");
                        }}
                        onCommit={() => void commitTranslateKey("secret")}
                    />
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button
                                type="button"
                                appearance="standard"
                                variant="ghost"
                                size="icon"
                                active={showSecret}
                                aria-label={t("settings.translate.toggleSecret")}
                                onClick={() => setShowSecret((v) => !v)}
                            >
                                {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t("settings.translate.toggleSecret")}</TooltipContent>
                    </Tooltip>
                </span>
            </FormRow>
            <FieldDescription className="-mt-1 ps-27">{t("settings.translate.hint")}</FieldDescription>

            <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 ps-27">
                <Button
                    type="button"
                    appearance="standard"
                    variant="primary"
                    size="default"
                    className="w-fit px-4"
                    disabled={test === "testing"}
                    onClick={() => void testTranslate()}
                >
                    {test === "testing" ? t("settings.translate.testing") : t("settings.translate.testBtn")}
                </Button>
                {test === "ok" && (
                    <span role="status" className="flex items-center gap-1 text-xs text-foreground">
                        <Check size={13} />
                        {t("settings.translate.testOk")}
                    </span>
                )}
                {test === "fail" && !!testMsg && (
                    <span role="alert" className="text-xs text-destructive">
                        {testMsg}
                    </span>
                )}
            </div>
        </fieldset>
    );
}
