import { useRef } from "react";
import { isManagedHeader } from "../../../../httpHeaders";
import { FileUp, Plus, Trash2 } from "lucide-react";
import { api, type HttpField } from "@/api/client";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Switch } from "@/components/ui/switch";
import { useToastManager } from "@/components/ui/toast";
import { useI18n } from "@/i18n/useI18n";
import { TipButton } from "../TipButton";
import { emptyField } from "./model";

type Props = {
    /** 同名参数按行保留，提交顺序与这里一致。 */
    rows: HttpField[];
    /** 只更新当前编辑的那一组键值对。 */
    onChange: (rows: HttpField[]) => void;
    /** 上传表单额外显示文件类型。 */
    multipart?: boolean;
    /** 请求头表格允许覆盖自动推导的 Content-Type。 */
    contentType?: string;
};

/** @param props 当前键值对与变更回调。
 * @returns 带启用开关和备注的参数表格。
 */
export function FieldTable({ rows, onChange, multipart = false, contentType }: Props) {
    const { t } = useI18n();
    const { toast } = useToastManager();
    const table = useRef<HTMLDivElement>(null);
    const headers = contentType !== undefined;
    const nameLabel = t(headers ? "api.headerKey" : "api.key");
    const showAuto = contentType && !rows.some((row) => row.enabled && row.key.trim().toLowerCase() === "content-type");

    /** @param index 最末的空白行在首次输入后才纳入草稿。
     * @param patch 此次编辑的字段。
     */
    function update(index: number, patch: Partial<HttpField>) {
        const next = [...rows];
        next[index] = { ...(rows[index] ?? emptyField()), ...patch };
        if (patch.key) delete next[index].emptyKey;
        onChange(next);
    }

    /** @param index 结果只回填到发起选择的文件行。
     * @returns 输入表格卸载后放弃回填，不重建已关闭的接口。
     */
    async function pickFile(index: number) {
        const result = await api.pickFile("upload", rows[index]?.value || undefined);
        if (!table.current) return;
        if (!result.ok) toast({ title: t("api.err.file"), variant: "error" });
        else if (result.data) update(index, { value: result.data });
    }

    return (
        <div className="api-fields h-full overflow-auto" ref={table}>
            <div className="api-fields-grid" data-files={multipart}>
                <div className="api-field-line api-field-label">
                    <span />
                    <span>{nameLabel}</span>
                    {multipart && <span>{t("api.fieldType")}</span>}
                    <span>{t("api.value")}</span>
                    <span>{t("api.description")}</span>
                    <span />
                </div>
                {headers && rows.some((row) => isManagedHeader(row.key)) && (
                    <p role="status" className="border-b border-line px-3 py-1.5 text-xs text-warning">
                        {t("api.managedHeaders")}
                    </p>
                )}
                {showAuto && (
                    <div className="api-field-line text-muted-foreground">
                        <span />
                        <span className="truncate ps-2 font-mono">Content-Type</span>
                        <span className="select-text ps-2 font-mono break-all">{contentType}</span>
                        <span className="ps-2">{t("api.auto")}</span>
                        <span />
                    </div>
                )}
                {[...rows, emptyField()].map((row, index) => {
                    const extra = index === rows.length;
                    const managed = headers && isManagedHeader(row.key);
                    return (
                        <div key={index} className="api-field-line" data-disabled={managed || !row.enabled}>
                            <Switch
                                size="sm"
                                aria-label={t("api.enable")}
                                disabled={managed}
                                checked={!managed && row.enabled}
                                onCheckedChange={(enabled) => update(index, { enabled })}
                            />
                            <Input
                                aria-label={nameLabel}
                                placeholder={extra ? nameLabel : ""}
                                value={row.key}
                                spellCheck={false}
                                onChange={(e) => update(index, { key: e.target.value })}
                            />
                            {multipart && (
                                <OptionCombobox
                                    aria-label={t("api.fieldType")}
                                    value={row.file ? "file" : "text"}
                                    options={[
                                        { value: "text", label: t("api.fieldText") },
                                        { value: "file", label: t("api.fieldFile") },
                                    ]}
                                    onValueChange={(value) => {
                                        if (Boolean(row.file) !== (value === "file"))
                                            update(index, { file: value === "file", value: "" });
                                    }}
                                />
                            )}
                            {multipart && row.file ? (
                                <InputGroup>
                                    <InputGroupInput
                                        aria-label={t("api.value")}
                                        placeholder={t("api.pickFile")}
                                        value={row.value}
                                        readOnly
                                        onClick={() => void pickFile(index)}
                                    />
                                    <InputGroupAddon align="inline-end">
                                        <TipButton
                                            size="icon"
                                            variant="ghost"
                                            label={t("api.pickFile")}
                                            aria-label={t("api.pickFile")}
                                            onClick={() => void pickFile(index)}
                                        >
                                            <FileUp />
                                        </TipButton>
                                    </InputGroupAddon>
                                </InputGroup>
                            ) : (
                                <Input
                                    aria-label={t("api.value")}
                                    placeholder={extra ? t("api.value") : ""}
                                    value={row.value}
                                    spellCheck={false}
                                    onChange={(e) => update(index, { value: e.target.value })}
                                />
                            )}
                            <Input
                                aria-label={t("api.description")}
                                placeholder={extra ? t("api.description") : ""}
                                value={row.description}
                                onChange={(e) => update(index, { description: e.target.value })}
                            />
                            {!extra && (
                                <TipButton
                                    size="icon"
                                    variant="ghost"
                                    className="text-destructive"
                                    label={t("api.removeRow")}
                                    aria-label={t("api.removeRow")}
                                    onClick={() => onChange(rows.filter((_, i) => i !== index))}
                                >
                                    <Trash2 className="size-3.5" />
                                </TipButton>
                            )}
                        </div>
                    );
                })}
            </div>
            <div className="flex items-center gap-3 px-2 py-1.5">
                <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground"
                    onClick={() => {
                        onChange([...rows, emptyField()]);
                        table.current?.querySelector<HTMLInputElement>(".api-field-line:last-child input")?.focus();
                    }}
                >
                    <Plus className="size-3.5" />
                    {t("api.addRow")}
                </Button>
                {multipart && <span className="text-xs text-muted-foreground">{t("api.fileHint")}</span>}
            </div>
        </div>
    );
}
