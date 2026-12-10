import type { ComponentProps } from "react";
import { DialogContent as UiDialogContent } from "@/components/ui/dialog";
import { useI18n } from "@/i18n/useI18n";

export { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** 防止误点弹窗外部时丢失表单草稿。 */
export function DialogContent(props: ComponentProps<typeof UiDialogContent>) {
    const { t } = useI18n();
    return (
        <UiDialogContent
            closeLabel={t("common.close")}
            onInteractOutside={(event) => event.preventDefault()}
            {...props}
        />
    );
}
