import { useId, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import type { HttpRequest } from "@/api/client";
import { OptionCombobox } from "@/components/OptionCombobox";
import { FormRow } from "@/components/dialogs/settings/shared";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { useI18n } from "@/i18n/useI18n";
import { TipButton } from "../TipButton";

type Props = {
    /** 只编辑所选接口的身份验证。 */
    auth: HttpRequest["auth"];
    /** 新值仅存在草稿中，保存时由主进程加密。 */
    onChange: (auth: HttpRequest["auth"]) => void;
};

/** @param props 认证方式和编辑回调。
 * @returns 与当前方式匹配的凭据输入框。
 */
export function AuthForm({ auth, onChange }: Props) {
    const { t } = useI18n();
    const id = useId();
    const [visible, setVisible] = useState(false);
    const visibilityLabel = t(visible ? "api.mask" : "api.reveal");
    return (
        <div className="h-full overflow-auto">
            <div className="grid min-w-64 max-w-xl gap-2.5 p-3">
                <FormRow>
                    <FieldLabel htmlFor={id}>{t("api.authType")}</FieldLabel>
                    <OptionCombobox
                        id={id}
                        value={auth.type}
                        options={(["none", "bearer", "basic", "key"] as const).map((value) => ({
                            value,
                            label: t(`api.auth.${value}`),
                        }))}
                        onValueChange={(type) => {
                            if (type === auth.type) return;
                            setVisible(false);
                            // 不把上一种模式下的密码误作另一种模式的令牌发送。
                            onChange({ type, name: "", secret: "", location: "header" });
                        }}
                    />
                </FormRow>
                {auth.type === "key" && (
                    <FormRow>
                        <FieldLabel htmlFor={id + "-location"}>{t("api.location")}</FieldLabel>
                        <OptionCombobox
                            id={id + "-location"}
                            value={auth.location}
                            options={[
                                { value: "header", label: t("api.headers") },
                                { value: "query", label: t("api.params") },
                            ]}
                            onValueChange={(location) => onChange({ ...auth, location })}
                        />
                    </FormRow>
                )}
                {(auth.type === "basic" || auth.type === "key") && (
                    <FormRow>
                        <FieldLabel htmlFor={id + "-name"}>
                            {t(auth.type === "basic" ? "api.username" : "api.keyName")}
                        </FieldLabel>
                        <Input
                            id={id + "-name"}
                            value={auth.name}
                            spellCheck={false}
                            autoComplete="off"
                            onChange={(e) => onChange({ ...auth, name: e.target.value })}
                        />
                    </FormRow>
                )}
                {auth.type !== "none" && (
                    <FormRow>
                        <FieldLabel htmlFor={id + "-secret"}>
                            {t(
                                auth.type === "basic"
                                    ? "api.password"
                                    : auth.type === "bearer"
                                      ? "api.token"
                                      : "api.secret",
                            )}
                        </FieldLabel>
                        <InputGroup>
                            <InputGroupInput
                                id={id + "-secret"}
                                type={visible ? "text" : "password"}
                                spellCheck={false}
                                autoComplete="off"
                                value={auth.secret}
                                onChange={(e) => onChange({ ...auth, secret: e.target.value })}
                            />
                            <InputGroupAddon align="inline-end">
                                <TipButton
                                    size="icon"
                                    variant="ghost"
                                    label={visibilityLabel}
                                    aria-label={visibilityLabel}
                                    onClick={() => setVisible(!visible)}
                                >
                                    {visible ? <EyeOff /> : <Eye />}
                                </TipButton>
                            </InputGroupAddon>
                        </InputGroup>
                    </FormRow>
                )}
                <p className="text-xs leading-5 text-muted-foreground">{t("api.authHint")}</p>
            </div>
        </div>
    );
}
