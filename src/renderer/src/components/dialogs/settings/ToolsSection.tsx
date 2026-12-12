import { useState } from "react";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { type ToolAliasPatch, type ToolAliases, type ToolId } from "@/api/client";
import { TOOLS } from "@/tools/registry";
import { useI18n } from "@/i18n/useI18n";
import { CommitInput, FormRow } from "./shared";

type Props = {
    /** 工具别名：提交走 onToolAlias（App 负责落库与回填，SearchBox 随之生效） */
    toolAliases: ToolAliases | null;
    onToolAlias: (patch: ToolAliasPatch) => Promise<boolean>;
};

/** 工具分节：内置工具的搜索别名 */
export function ToolsSection({ toolAliases, onToolAlias }: Props) {
    const { t } = useI18n();
    // 工具别名本地编辑态：失焦提交
    const [aliasEdits, setAliasEdits] = useState<Partial<Record<ToolId, string>>>({});

    /** 每行只清理自己提交的草稿，避免上一个保存结果覆盖正在输入的其他行。 */
    async function commitAlias(id: ToolId) {
        const edit = aliasEdits[id];
        if (!toolAliases || edit === undefined) return;
        const value = edit.trim();
        if (value !== (toolAliases[id] ?? "")) {
            const saved = await onToolAlias({ aliases: { [id]: value } });
            if (!saved) return;
        }
        setAliasEdits((prev) => {
            if (prev[id] !== edit) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
        });
    }

    return (
        <>
            <div className="grid gap-1 pb-1">
                <h3 className="text-sm font-semibold">{t("settings.tools.aliasTitle")}</h3>
                <FieldDescription>{t("settings.tools.aliasHint")}</FieldDescription>
            </div>
            {toolAliases === null ? (
                <Spinner decorative className="m-1 size-3.5 text-dim-foreground" />
            ) : (
                TOOLS.map((tool) => (
                    <FormRow key={tool.id} className="grid-cols-[8rem_minmax(0,1fr)]">
                        <FieldLabel htmlFor={`alias-${tool.id}`} className="items-center gap-2">
                            <tool.Icon aria-hidden data-tool={tool.id} className="tool-symbol size-[18px] shrink-0" />
                            {t(tool.nameKey)}
                        </FieldLabel>
                        <CommitInput
                            id={`alias-${tool.id}`}
                            maxLength={200}
                            value={aliasEdits[tool.id] ?? toolAliases[tool.id] ?? ""}
                            onChange={(v) => setAliasEdits((prev) => ({ ...prev, [tool.id]: v }))}
                            onCommit={() => void commitAlias(tool.id)}
                            placeholder={t("settings.tools.aliasPlaceholder")}
                        />
                    </FormRow>
                ))
            )}
        </>
    );
}
