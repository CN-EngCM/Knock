import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { I18nProvider, type MessageKey } from "@/i18n";
import { useI18n } from "@/i18n/useI18n";
import type { ShotStart } from "../../../main/shot/protocol";
import { Editor } from "./Editor";
import { send } from "./bridge";
import "../index.css";
import "./shot.css";

/** @param props 窗口标题与内容。 @returns 与主工作区独立的窗口视图。 */
function Shot({ title, children }: { title: MessageKey; children: ReactNode }) {
    const { t } = useI18n();
    document.title = t(title);
    return children;
}

/** @param start 本窗口的任务。 @returns 截图首帧无需加载贴图、识字和工具提示组件。 */
async function content(start: ShotStart) {
    const { view } = start;
    if (view.mode === "capture" || view.mode === "edit") {
        return (
            <Shot title={view.mode === "capture" ? "shot.capture" : "shot.editor"}>
                <Editor start={start} />
            </Shot>
        );
    }
    window.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) void send({ op: "close" });
    });
    const tooltip = import("@/components/ui/tooltip");
    if (view.mode === "pin") {
        const [{ TooltipProvider }, { PinView }] = await Promise.all([tooltip, import("./PinView")]);
        return (
            <Shot title="shot.pin">
                <TooltipProvider>
                    <PinView png={view.png} />
                </TooltipProvider>
            </Shot>
        );
    }
    const [{ TooltipProvider }, { ImageReader }] = await Promise.all([tooltip, import("./ImageReader")]);
    return (
        <Shot title="shot.image">
            <TooltipProvider>
                <ImageReader start={start} />
            </TooltipProvider>
        </Shot>
    );
}

/** 取走页面加载期间请求的画面，让全局对象尽早释放原图。 */
async function mount() {
    const { start } = (await window.shotStart) ?? {};
    delete window.shotStart;
    if (!start) {
        window.close();
        return;
    }
    document.body.dataset.mode = start.view.mode;
    const view = await content(start);
    createRoot(document.getElementById("root")!).render(<I18nProvider>{view}</I18nProvider>);
}

void mount().catch(() => send({ op: "close" }));
