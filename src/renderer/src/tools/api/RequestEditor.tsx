import { useId, useState } from "react";
import { isActiveHeader } from "../../../../httpHeaders";
import { SendHorizontal, ShieldAlert, Square } from "lucide-react";
import type { HttpRequest } from "@/api/client";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Badge } from "@/components/ui/badge";
import { FormRow } from "@/components/dialogs/settings/shared";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Scope, Scopebar } from "@/components/ui/toolbar";
import { useI18n } from "@/i18n/useI18n";
import { AuthForm } from "./AuthForm";
import { FieldTable } from "./FieldTable";
import { RequestBody } from "./RequestBody";
import { defaultContentType, isQueryParam, paramsFromUrl, urlWithParams } from "./model";

const methods = (["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const).map((value) => ({
    value,
    label: value,
}));
const tabs = ["params", "headers", "auth", "body", "options"] as const;

type Props = {
    /** 当前叶子的请求快照。 */
    request: HttpRequest;
    /** 等待服务器响应时发送按钮切换为取消。 */
    sending: boolean;
    /** 编辑只影响当前接口的草稿。 */
    onChange: (patch: Partial<HttpRequest>) => void;
    /** 手动发送。 */
    onSend: () => void;
    /** 取消当前接口的发送。 */
    onCancel: () => void;
};

/** @param props 选中的请求及其操作。
 * @returns 请求地址、参数和正文编辑区。
 */
export function RequestEditor({ request, sending, onChange, onSend, onCancel }: Props) {
    const { t } = useI18n();
    const [tab, setTab] = useState<(typeof tabs)[number]>(request.bodyType === "none" ? "params" : "body");
    const id = useId();
    const counts = {
        params: request.params.filter(isQueryParam).length,
        headers: request.headers.filter(isActiveHeader).length,
    };
    return (
        <div className="api-request flex h-full min-h-0 flex-col">
            <div className="api-address">
                <OptionCombobox
                    className={`api-method api-method-${request.method}`}
                    aria-label={t("api.method")}
                    options={methods}
                    value={request.method}
                    onValueChange={(method) => onChange({ method })}
                />
                <Input
                    data-tool-focus
                    autoFocus
                    type="text"
                    value={request.url}
                    aria-label={t("api.url")}
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono"
                    placeholder={t("api.urlHint")}
                    onChange={(e) =>
                        onChange({ url: e.target.value, params: paramsFromUrl(e.target.value, request.params) })
                    }
                />
                {sending ? (
                    <Button
                        size="sm"
                        variant="outline"
                        aria-label={t("api.cancel")}
                        className="api-send text-destructive"
                        onClick={onCancel}
                    >
                        <Square className="size-3" />
                        {t("common.cancel")}
                    </Button>
                ) : (
                    <Button
                        size="sm"
                        variant="primary"
                        appearance="standard"
                        className="api-send"
                        disabled={!request.url.trim()}
                        aria-keyshortcuts="Control+Enter"
                        onClick={onSend}
                    >
                        <SendHorizontal className="size-3.5" />
                        {t("api.send")}
                    </Button>
                )}
            </div>
            <Scopebar className="api-scopes flex-none">
                {tabs.map((key) => (
                    <Scope key={key} active={key === tab} onClick={() => setTab(key)}>
                        {key === "options" && request.ignoreTls && (
                            <ShieldAlert className="size-3.5 text-warning" aria-label={t("api.tlsOff")} />
                        )}
                        {t(`api.${key}`)}
                        {(key === "params" || key === "headers") && counts[key] > 0 && (
                            <Badge variant="ghost" className="px-0 font-mono opacity-80">
                                {counts[key]}
                            </Badge>
                        )}
                        {((key === "auth" && request.auth.type !== "none") ||
                            (key === "body" && request.bodyType !== "none")) && (
                            <span className="size-1.5 rounded-full bg-current" />
                        )}
                    </Scope>
                ))}
            </Scopebar>
            <div className="min-h-0 flex-1">
                {tab === "params" && (
                    <FieldTable
                        rows={request.params}
                        onChange={(params) => onChange({ params, url: urlWithParams(request.url, params) })}
                    />
                )}
                {tab === "headers" && (
                    <FieldTable
                        rows={request.headers}
                        contentType={defaultContentType(request)}
                        onChange={(headers) => onChange({ headers })}
                    />
                )}
                {tab === "auth" && <AuthForm auth={request.auth} onChange={(auth) => onChange({ auth })} />}
                {tab === "body" && <RequestBody request={request} onChange={onChange} />}
                {tab === "options" && (
                    <div className="h-full space-y-2 overflow-auto p-3 text-xs leading-5 text-muted-foreground">
                        <FormRow className="grid-cols-[auto_1fr]">
                            <FieldLabel htmlFor={id}>{t("api.tls")}</FieldLabel>
                            <Switch
                                id={id}
                                size="sm"
                                checked={request.ignoreTls}
                                onCheckedChange={(ignoreTls) => onChange({ ignoreTls })}
                            />
                        </FormRow>
                        <p className={request.ignoreTls ? "text-warning" : ""}>{t("api.tlsHint")}</p>
                        <p>{t("api.networkHint")}</p>
                    </div>
                )}
            </div>
        </div>
    );
}
