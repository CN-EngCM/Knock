import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./i18n";
import { useI18n } from "./i18n/useI18n";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ToastManagerProvider } from "./components/ui/toast";
import App from "./App";
import "./index.css";

function AppWithToast() {
    const { t } = useI18n();
    return (
        <ToastManagerProvider position="bottom-center" label={t("toast.label")} closeLabel={t("toast.close")}>
            <App />
        </ToastManagerProvider>
    );
}

// 主题已由 index.html 的内联脚本在首帧前套好（读 settings 表同源值），这里不再重复读取。
// 非空断言 !：index.html 里必然存在 #root，
// 若缺失则说明页面结构被破坏，直接抛错比静默渲染更诚实。
createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <ErrorBoundary>
            <I18nProvider>
                <AppWithToast />
            </I18nProvider>
        </ErrorBoundary>
    </StrictMode>,
);
