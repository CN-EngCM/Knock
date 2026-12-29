import { StrictMode, useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./i18n";
import { useI18n } from "./i18n/useI18n";
import { applyFonts } from "./lib/fonts";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Titlebar } from "./components/ui/titlebar";
import { ToastManagerProvider } from "./components/ui/toast";
import { TooltipProvider } from "./components/ui/tooltip";
import "./index.css";
import NotebookTool from "./tools/NotebookTool";

/** @returns 只挂载笔记工具，主窗口的工作区、快捷键和停靠面板保持独立。 */
function NotebookWindow() {
    const { t } = useI18n();
    const [maximized, setMaximized] = useState(false);
    const title = t("book.window");
    // 在笔记工具通知主进程窗口就绪前订阅，确保能收到首次下发的字体。
    useLayoutEffect(() => window.book.onFonts(({ uiFont, monoFont }) => applyFonts(uiFont, monoFont)), []);
    useEffect(() => {
        document.title = title;
    }, [title]);
    useEffect(() => window.book.onMaximized(setMaximized), []);
    useEffect(
        () =>
            window.book.onTheme((theme) => {
                document.documentElement.classList.toggle("dark", theme === "dark");
            }),
        [],
    );
    return (
        <ToastManagerProvider position="bottom-center" label={t("toast.label")} closeLabel={t("toast.close")}>
            <TooltipProvider>
                <div className="flex h-screen flex-col overflow-hidden font-sans text-foreground">
                    <Titlebar
                        className="shrink-0 [&_[data-slot=titlebar-left]]:gan-drag [&_[data-slot=titlebar-right]]:gan-drag [&_[data-slot=titlebar-window-controls]]:gan-no-drag"
                        title={title}
                        windowControls="buttons"
                        maximized={maximized}
                        windowControlLabels={{
                            minimize: t("book.minimize"),
                            maximize: t("book.maximize"),
                            restore: t("book.restoreWindow"),
                            close: t("common.close"),
                        }}
                        onMinimize={() => window.book.control("minimize")}
                        onMaximize={() => window.book.control("maximize")}
                        onClose={() => window.book.control("close")}
                    />
                    <main className="min-h-0 flex-1">
                        <NotebookTool />
                    </main>
                </div>
            </TooltipProvider>
        </ToastManagerProvider>
    );
}

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <ErrorBoundary>
            <I18nProvider>
                <NotebookWindow />
            </I18nProvider>
        </ErrorBoundary>
    </StrictMode>,
);
