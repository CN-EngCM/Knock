import { useId, useState } from "react";
import type { HttpNode } from "@/api/client";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialogs/dialog";
import { FormRow } from "@/components/dialogs/settings/shared";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n/useI18n";
import { folderPath } from "./model";

type Props = {
    /** 首次保存的接口或待创建文件夹。 */
    node: HttpNode;
    /** 仅列出本工作区已保存的目录。 */
    nodes: HttpNode[];
    /** 保存期间禁止重复提交。 */
    busy: boolean;
    /** 保存失败时保留表单和原因，允许再次提交。 */
    error: string | null;
    /** 取消对话框后保留请求草稿。 */
    onClose: () => void;
    /** 提交已确定名称和位置的节点。 */
    onSave: (node: HttpNode) => void;
};

/** @param props 当前准备保存的节点。
 * @returns 请求和目录共用的命名对话框。
 */
export function NodeDialog({ node, nodes, busy, error, onClose, onSave }: Props) {
    const { t } = useI18n();
    const id = useId();
    const [name, setName] = useState(node.name);
    const [folder, setFolder] = useState(node.parentId ?? "");
    const options = [
        { value: "", label: t("api.root") },
        ...nodes.filter((item) => !item.request).map((item) => ({ value: item.id, label: folderPath(nodes, item.id) })),
    ];
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open && !busy) onClose();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t(node.request ? "api.saveAs" : "api.newFolder")}</DialogTitle>
                </DialogHeader>
                <form
                    className="grid gap-4"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (!busy && name.trim()) onSave({ ...node, name: name.trim(), parentId: folder || null });
                    }}
                >
                    <FormRow>
                        <FieldLabel htmlFor={id}>{t("common.name")}</FieldLabel>
                        <Input
                            id={id}
                            autoFocus
                            required
                            maxLength={100}
                            value={name}
                            placeholder={t(node.request ? "api.nameHint" : "api.folderHint")}
                            onChange={(e) => setName(e.target.value)}
                        />
                    </FormRow>
                    <FormRow>
                        <FieldLabel htmlFor={id + "-parent"}>{t("api.folder")}</FieldLabel>
                        <OptionCombobox
                            id={id + "-parent"}
                            value={folder}
                            options={options}
                            onValueChange={setFolder}
                        />
                    </FormRow>
                    {error && (
                        <p role="alert" className="text-xs text-destructive">
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" size="default" disabled={busy} onClick={onClose}>
                            {t("common.cancel")}
                        </Button>
                        <Button type="submit" variant="primary" size="default" disabled={busy || !name.trim()}>
                            {t(node.request ? "common.save" : "common.create")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
