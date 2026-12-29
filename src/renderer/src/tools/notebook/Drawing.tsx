import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/useI18n";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Maximize } from "lucide-react";
import { TipButton } from "../TipButton";
import { Button } from "@/components/ui/button";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { assetPrefix, type EditorProps, type Files } from "./editor";

const origin = "knockdraw://editor";
const empty =
    '<mxfile><diagram id="main"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';
/** @param xml 画板原始数据。@param files 同一草稿的文件。@param load 在编辑器加载前恢复图元中的内嵌图像。@returns 不改动文字和链接的 XML。 */
async function images(xml: string, files: Files, load: boolean) {
    if (load) {
        for (const file of files.files.values()) {
            const key = assetPrefix + file.id;
            if (xml.includes("image=" + key))
                xml = xml.replaceAll("image=" + key, "image=" + (await files.toData(key)).replace(";base64,", ","));
        }
        return xml;
    }
    const matches = new Set(xml.match(/image=data:image\/(?:png|jpeg|gif|webp|bmp)(?:;base64)?,[A-Za-z0-9+/=]+/gi));
    for (const match of matches) {
        const uri = match.slice(6).replace(/^(data:image\/[^;,]+),/, "$1;base64,");
        const ref = await files.fromData(uri);
        xml = xml.replaceAll(match, "image=" + ref);
    }
    return xml;
}

/** @param xml draw.io 的快照。@returns 画面尺寸不属于编辑内容，分栏或缩放窗口不应单独触发保存。 */
function drawingContent(xml: string) {
    return xml.replace(/<mxGraphModel\b[^>]*>/g, (model) => model.replace(/\s(?:dx|dy)="[^"]*"/g, ""));
}

/** @param props 宿主只收发当前 iframe 的消息。@returns 使用本地协议和自有保存通道的画板。 */
export default function Drawing({ data, files, connect, change, save, readOnly, title, error, dark }: EditorProps) {
    const { t, lang } = useI18n();
    const frame = useRef<HTMLIFrameElement>(null);
    const loaded = useRef(false);
    const [page, setPage] = useState(0);
    const pages = useMemo(() => {
        if (!readOnly || typeof data !== "string") return [];
        const doc = new DOMParser().parseFromString(data, "application/xml");
        return Array.from(doc.querySelectorAll("mxfile > diagram"), (p) => p.getAttribute("name") ?? "");
    }, [readOnly, data]);
    const send = (msg: Record<string, unknown>) =>
        frame.current?.contentWindow?.postMessage(JSON.stringify(msg), origin);
    /** @param step 在只读查看器中切换页面。 */
    function turnPage(step: number) {
        send({ action: "invokeAction", actionName: step > 0 ? "nextPage" : "previousPage" });
        send({ action: "fit", border: 18 });
        setPage(page + step);
    }
    const options = useRef({ title, dark });
    options.current = { title, dark };
    const [settings, setSettings] = useState({ dark, lang });
    const [stage, setStage] = useState<"loading" | "ready" | "retrySave" | "failed">("loading");
    useEffect(() => {
        if (stage !== "loading") return;
        const timer = window.setTimeout(() => setStage("failed"), 15000);
        return () => clearTimeout(timer);
    }, [stage]);
    // draw.io 从入口地址读取语言。切换前先结束图元文字输入、保存最新 XML，失败则留在原画板。
    useEffect(() => {
        if (stage !== "ready" || lang === settings.lang) return;
        let cancelled = false;
        async function switchLanguage() {
            const ok = readOnly || (await save(false));
            if (cancelled) return;
            if (!ok) {
                setStage("retrySave");
                return;
            }
            // 这份图已落库。新页面就绪前不再向旧页面索取快照，加载失败也能安全关窗。
            loaded.current = false;
            connect(null);
            setStage("loading");
            setSettings({ dark: options.current.dark, lang });
        }
        void switchLanguage();
        return () => {
            cancelled = true;
        };
    }, [lang, settings.lang, stage, readOnly, save, connect]);
    const url = useMemo(
        () =>
            origin +
            "/index.html?" +
            new URLSearchParams({
                embed: "1",
                proto: "json",
                offline: "1",
                // 禁用 draw.io 自己的跨页面暂存区，所有内容由笔记库管理。
                local: "1",
                pwa: "0",
                lockdown: "1",
                stealth: "1",
                lang: settings.lang,
                ui: "kennedy",
                spin: "1",
                libraries: "1",
                configure: "1",
                noExitBtn: "1",
                saveAndExit: "0",
                noSaveBtn: readOnly ? "1" : "0",
                lightbox: readOnly ? "1" : "0",
                nav: readOnly ? "1" : "0",
                dark: settings.dark ? "1" : "0",
                suppressNewWindows: "1",
                noSplash: "1",
                plugins: "0",
            }),
        [settings, readOnly],
    );

    // 让正在编辑的画板切换主题，不重载 iframe，保留选区和撤销记录。
    useEffect(() => {
        if (loaded.current) send({ action: "invokeAction", actionName: dark ? "darkMode" : "lightMode" });
    }, [dark]);

    useEffect(() => {
        let stopped = false,
            xml = "",
            index = "",
            reply: ((ok: boolean) => void) | undefined,
            readText: (() => void) | undefined;
        const finish = () =>
            new Promise<boolean>((resolve) => {
                if (!loaded.current || reply) {
                    resolve(false);
                    return;
                }
                const timer = window.setTimeout(() => {
                    reply = undefined;
                    resolve(false);
                }, 6000);
                reply = (ok) => {
                    clearTimeout(timer);
                    reply = undefined;
                    resolve(ok);
                };
                send({ action: "resetEditor" });
                send({ action: "invokeAction", actionName: "save" });
            });
        async function capture() {
            const source = xml;
            await new Promise<void>((resolve, reject) => {
                const timer = window.setTimeout(() => {
                    readText = undefined;
                    reject(Error("drawing-index"));
                }, 4500);
                readText = () => {
                    clearTimeout(timer);
                    readText = undefined;
                    resolve();
                };
                send({ action: "textContent" });
            });
            return { data: await images(source, files, false), text: index };
        }
        const onMessage = async (event: MessageEvent) => {
            if (
                event.source !== frame.current?.contentWindow ||
                event.origin !== origin ||
                typeof event.data !== "string"
            )
                return;
            let m;
            try {
                m = JSON.parse(event.data);
            } catch {
                return;
            }
            if (!m?.event) return;
            if (m.event === "configure") {
                send({
                    action: "configure",
                    config: {
                        suppressNewWindows: true,
                        enableCustomLibraries: false,
                        hideMenuItems: [
                            "insertTemplate",
                            "mermaid",
                            "plantUml",
                            "import",
                            "importFrom",
                            "export",
                            "exportAs",
                            "open",
                            "openFrom",
                            "saveAs",
                            "newLibrary",
                            "openLibraryFrom",
                            "download",
                            "embed",
                            "publish",
                            "print",
                            "share",
                            "plugins",
                            "new",
                        ],
                        defaultLibraries: "general;flowchart;basic;arrows2;uml;er;pid;electrical;network",
                        enableCssDarkMode: true,
                    },
                });
            } else if (m.event === "init") {
                try {
                    loaded.current = false;
                    if (!xml) xml = await images(typeof data === "string" ? data : empty, files, true);
                    if (!stopped)
                        send({
                            action: "load",
                            xml,
                            autosave: !readOnly,
                            title: options.current.title,
                            dark: options.current.dark,
                            suppressNewWindows: true,
                        });
                } catch {
                    error("book.readError");
                }
            } else if (m.event === "load") {
                loaded.current = true;
                setStage("ready");
                if (typeof m.xml === "string") xml = m.xml;
                connect({
                    finish,
                    capture,
                    saved: () => {
                        send({ action: "status", modified: false, message: "" });
                        setStage((value) => (value === "retrySave" ? "ready" : value));
                    },
                });
                if (readOnly) {
                    setPage(0);
                    send({ action: "fit", border: 18 });
                }
            } else if (m.event === "textContent") {
                index = String(m.data ?? "");
                readText?.();
            } else if ((m.event === "save" || m.event === "autosave") && !readOnly && typeof m.xml === "string") {
                if (xml !== m.xml && drawingContent(xml) !== drawingContent(m.xml)) {
                    // 空白页第一次保存时组件会自动补全默认样式。
                    const blank =
                        xml === empty &&
                        m.event === "save" &&
                        !/\b(?:vertex|edge)="1"|<\/diagram>\s*<diagram/.test(m.xml);
                    if (!blank) {
                        xml = m.xml;
                        change();
                    }
                }
                if (m.event === "save") {
                    if (reply) reply(true);
                    else void save(true, false);
                }
            }
        };
        window.addEventListener("message", onMessage);
        return () => {
            stopped = true;
            loaded.current = false;
            connect(null);
            reply?.(false);
            readText?.();
            window.removeEventListener("message", onMessage);
        };
    }, [data, files, connect, change, error, save, readOnly]);
    if (stage === "failed")
        return (
            <div className="nb-loading" role="alert">
                <span>{t("book.readError")}</span>
                <Button onClick={() => setStage("loading")}>{t("book.retryLoad")}</Button>
            </div>
        );
    return (
        <>
            {readOnly && (
                <Toolbar className="nb-editorbar">
                    <ToolbarGroup>
                        {pages.length > 1 && (
                            <>
                                <TipButton
                                    label={t("book.prevPage")}
                                    aria-label={t("book.prevPage")}
                                    size="icon"
                                    variant="ghost"
                                    disabled={page === 0}
                                    onClick={() => turnPage(-1)}
                                >
                                    <ChevronLeft />
                                </TipButton>
                                <span className="truncate">
                                    {pages[page]} · {page + 1} / {pages.length}
                                </span>
                                <TipButton
                                    label={t("book.nextPage")}
                                    aria-label={t("book.nextPage")}
                                    size="icon"
                                    variant="ghost"
                                    disabled={page + 1 === pages.length}
                                    onClick={() => turnPage(1)}
                                >
                                    <ChevronRight />
                                </TipButton>
                            </>
                        )}
                        <TipButton
                            label={t("book.zoomOut")}
                            aria-label={t("book.zoomOut")}
                            size="icon"
                            variant="ghost"
                            onClick={() => send({ action: "invokeAction", actionName: "zoomOut" })}
                        >
                            <ZoomOut />
                        </TipButton>
                        <TipButton
                            label={t("book.zoomIn")}
                            aria-label={t("book.zoomIn")}
                            size="icon"
                            variant="ghost"
                            onClick={() => send({ action: "invokeAction", actionName: "zoomIn" })}
                        >
                            <ZoomIn />
                        </TipButton>
                        <TipButton
                            label={t("book.map.fit")}
                            aria-label={t("book.map.fit")}
                            size="icon"
                            variant="ghost"
                            onClick={() => send({ action: "fit", border: 18 })}
                        >
                            <Maximize />
                        </TipButton>
                    </ToolbarGroup>
                </Toolbar>
            )}
            <div className="nb-fit">
                <iframe
                    title={t("book.kind.drawing")}
                    ref={frame}
                    inert={stage === "loading" || (stage === "ready" && lang !== settings.lang)}
                    className="h-full w-full border-0"
                    src={url}
                    sandbox="allow-scripts allow-same-origin"
                />
            </div>
        </>
    );
}
