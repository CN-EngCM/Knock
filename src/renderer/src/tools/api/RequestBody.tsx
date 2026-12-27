import { useId, useMemo, useRef, useState } from "react";
import { Braces } from "lucide-react";
import type { HttpRequest } from "@/api/client";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n/useI18n";
import { highlightJson, locateError } from "../jsonView";
import { FieldTable } from "./FieldTable";
import { formatJson } from "./model";

type Props = {
    /** 接口当前的正文和表单。 */
    request: HttpRequest;
    /** 每次只替换发生变化的字段。 */
    onChange: (patch: Partial<HttpRequest>) => void;
};

/** @param props 请求体编辑状态。
 * @returns JSON 高亮编辑器、纯文本编辑器或表单。
 */
export function RequestBody({ request, onChange }: Props) {
    const { t } = useI18n();
    const textarea = useRef<HTMLTextAreaElement>(null);
    const colors = useRef<HTMLPreElement>(null);
    const id = useId();
    const [error, setError] = useState("");
    const { bodyType, body } = request;
    const highlight = bodyType === "json" && body.length > 0 && body.length <= 50000;
    const colored = useMemo(() => (highlight ? highlightJson(body) : null), [body, highlight]);

    function format() {
        try {
            onChange({ body: formatJson(body) });
            setError("");
        } catch (e) {
            if (e instanceof RangeError) {
                setError(t("api.jsonLimit"));
                return;
            }
            const { error: cause, pos } = locateError(body, e);
            setError(
                typeof cause === "object"
                    ? t("json.errAt").replace("{line}", String(cause.line)).replace("{col}", String(cause.col))
                    : t(cause === "end" ? "json.errEnd" : "json.errUnknown"),
            );
            const el = textarea.current;
            if (!el) return;
            el.focus();
            if (pos !== null) {
                el.setSelectionRange(pos, Math.min(pos + 1, body.length));
                el.blur();
                el.focus();
            }
        }
    }

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex flex-none items-center gap-2 overflow-auto border-b border-line px-3 py-1.5">
                <OptionCombobox
                    className="w-48"
                    id={id}
                    aria-label={t("api.bodyType")}
                    value={bodyType}
                    onValueChange={(type) => {
                        setError("");
                        onChange({ bodyType: type });
                    }}
                    options={(["none", "json", "text", "urlencoded", "multipart"] as const).map((value) => ({
                        value,
                        label: t(`api.body.${value}`),
                    }))}
                />
                {bodyType === "json" && (
                    <Button size="sm" variant="ghost" onClick={format} disabled={!body.trim()}>
                        <Braces className="size-3.5" />
                        {t("json.format")}
                    </Button>
                )}
                {error && (
                    <span role="alert" className="text-xs whitespace-nowrap text-destructive">
                        {error}
                    </span>
                )}
            </div>
            <div className="min-h-0 flex-1">
                {bodyType === "none" ? (
                    <Empty className="h-full py-1">
                        <EmptyDescription>{t("api.bodyEmpty")}</EmptyDescription>
                    </Empty>
                ) : bodyType === "multipart" ? (
                    <FieldTable key="form" multipart rows={request.form} onChange={(form) => onChange({ form })} />
                ) : bodyType === "urlencoded" ? (
                    <FieldTable key="encoded" rows={request.encoded} onChange={(encoded) => onChange({ encoded })} />
                ) : (
                    <div className="api-code-input" data-highlight={highlight}>
                        {/* 着色层与原生输入共用字号、内边距和滚动位置，光标、选区和中文输入全交给 textarea。 */}
                        <pre ref={colors} aria-hidden="true">
                            {colored}
                            {"\n"}
                        </pre>
                        <Textarea
                            ref={textarea}
                            spellCheck={false}
                            wrap="off"
                            value={body}
                            aria-label={t("api.body")}
                            className="rounded-none shadow-none dark:shadow-none"
                            placeholder={t(bodyType === "json" ? "api.jsonHint" : "api.rawHint")}
                            onScroll={(e) =>
                                colors.current?.scrollTo(e.currentTarget.scrollLeft, e.currentTarget.scrollTop)
                            }
                            onChange={(e) => {
                                setError("");
                                onChange({ body: e.target.value });
                            }}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
