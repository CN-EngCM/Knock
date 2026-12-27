import { TooltipProvider } from "@/components/ui/tooltip";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/i18n";
import { useI18n } from "@/i18n/useI18n";
import type { ShotStart } from "../../../main/shot/protocol";
import { ImageReader } from "./ImageReader";
import { Editor } from "./Editor";
import { PinView } from "./PinView";
import { send } from "./bridge";
import "../index.css";
import "./shot.css";

/** @param start 主进程交给本窗口的任务。 @returns 与主工作区完全独立的视图。 */
function Shot({ start }: { start: ShotStart }) {
    const { t } = useI18n();
    const { mode } = start.view;
    document.title = t(
        mode === "edit"
            ? "shot.editor"
            : mode === "pin"
              ? "shot.pin"
              : mode === "image"
                ? "shot.image"
                : "shot.capture",
    );
    if (mode === "image") return <ImageReader start={start} />;
    if (mode === "pin" && start.view.mode === "pin" && start.view.png) return <PinView png={start.view.png} />;
    return <Editor start={start} />;
}

void send({ op: "init" }).then(({ start }) => {
    if (!start) {
        window.close();
        return;
    }
    document.body.dataset.mode = start.view.mode;
    // 编辑器还需要用 Esc 结束输入或取消选中的标注，由编辑器自己处理。
    if (start.view.mode === "pin" || start.view.mode === "image") {
        window.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) void send({ op: "close" });
        });
    }
    createRoot(document.getElementById("root")!).render(
        <I18nProvider>
            <TooltipProvider>
                <Shot start={start} />
            </TooltipProvider>
        </I18nProvider>,
    );
});
