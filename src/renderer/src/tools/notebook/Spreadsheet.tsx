import { useRef, useEffect } from "react";
import { createUniver, LocaleType, mergeLocales, defaultTheme, CommandType } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import zhCore from "@univerjs/preset-sheets-core/locales/zh-CN";
import enCore from "@univerjs/preset-sheets-core/locales/en-US";
import "@univerjs/preset-sheets-core/lib/index.css";
import { UniverSheetsFilterPreset } from "@univerjs/preset-sheets-filter";
import zhFilter from "@univerjs/preset-sheets-filter/locales/zh-CN";
import enFilter from "@univerjs/preset-sheets-filter/locales/en-US";
import "@univerjs/preset-sheets-filter/lib/index.css";
import { UniverSheetsSortPreset } from "@univerjs/preset-sheets-sort";
import zhSort from "@univerjs/preset-sheets-sort/locales/zh-CN";
import enSort from "@univerjs/preset-sheets-sort/locales/en-US";
import "@univerjs/preset-sheets-sort/lib/index.css";
import { UniverSheetsDataValidationPreset } from "@univerjs/preset-sheets-data-validation";
import zhDataValidation from "@univerjs/preset-sheets-data-validation/locales/zh-CN";
import enDataValidation from "@univerjs/preset-sheets-data-validation/locales/en-US";
import "@univerjs/preset-sheets-data-validation/lib/index.css";
import { UniverSheetsConditionalFormattingPreset } from "@univerjs/preset-sheets-conditional-formatting";
import zhConditionalFormatting from "@univerjs/preset-sheets-conditional-formatting/locales/zh-CN";
import enConditionalFormatting from "@univerjs/preset-sheets-conditional-formatting/locales/en-US";
import "@univerjs/preset-sheets-conditional-formatting/lib/index.css";
import { UniverSheetsFindReplacePreset } from "@univerjs/preset-sheets-find-replace";
import zhFindReplace from "@univerjs/preset-sheets-find-replace/locales/zh-CN";
import enFindReplace from "@univerjs/preset-sheets-find-replace/locales/en-US";
import "@univerjs/preset-sheets-find-replace/lib/index.css";
import { UniverSheetsDrawingPreset } from "@univerjs/preset-sheets-drawing";
import zhDrawing from "@univerjs/preset-sheets-drawing/locales/zh-CN";
import enDrawing from "@univerjs/preset-sheets-drawing/locales/en-US";
import "@univerjs/preset-sheets-drawing/lib/index.css";

import type { IWorkbookData } from "@univerjs/presets";
import { useI18n } from "@/i18n/useI18n";
import { assetPrefix, type EditorProps, type Files } from "./editor";

type Drawing = { /** 工作簿内部的图片来源。 */ imageSourceType: string; /** 图片内容或持久标识。 */ source: string };
/** @param input 原生工作簿，保留公式、样式、筛选与各插件资源。@param files 当前稿附件。@param load 读取时还原内嵌图片，保存时只留引用。@returns 可交给组件或数据库的副本和搜索文本。 */
async function snapshot(input: IWorkbookData, files: Files, load: boolean) {
    const book = structuredClone(input);
    const text: string[] = [];
    async function pictures(images: Record<string, Drawing>) {
        for (const image of Object.values(images)) {
            if (image.imageSourceType !== "BASE64" || !image.source) continue;
            if (load && image.source.startsWith(assetPrefix)) image.source = await files.toData(image.source);
            else if (!load && image.source.startsWith("data:image/")) image.source = await files.fromData(image.source);
        }
    }
    for (const sheet of Object.values(book.sheets)) {
        if (!sheet) continue;
        if (sheet.name) text.push(sheet.name);
        if (!sheet.cellData) continue;
        for (const r of Object.keys(sheet.cellData)) {
            const row = sheet.cellData[Number(r)];
            if (!row) continue;
            for (const c of Object.keys(row)) {
                const cell = row[Number(c)];
                if (cell?.p?.drawings) await pictures(cell.p.drawings as unknown as Record<string, Drawing>);
                if (cell?.p?.body?.dataStream) text.push(cell.p.body.dataStream);
                if (cell?.v != null) text.push(String(cell.v));
                if (cell?.f) text.push(cell.f);
            }
        }
    }
    const resource = book.resources?.find((item) => item.name === "SHEET_DRAWING_PLUGIN");
    if (resource?.data) {
        const sheets: Record<string, { data?: Record<string, Drawing> }> = JSON.parse(resource.data);
        for (const page of Object.values(sheets)) if (page.data) await pictures(page.data);
        resource.data = JSON.stringify(sheets);
    }
    return { data: book, text: text.join("\n") };
}
/** @param props 每篇笔记创建一个独立的表格实例。@returns 容器隐藏时保留当前工作表和选区。 */
export default function Spreadsheet({ data, title, dark, readOnly, files, connect, change, error }: EditorProps) {
    const { lang } = useI18n();
    const preferences = useRef({ lang, dark, title });
    preferences.current = { lang, dark, title };
    const box = useRef<HTMLDivElement>(null);
    const facade = useRef<ReturnType<typeof createUniver>["univerAPI"] | null>(null);
    useEffect(() => {
        let cancel = false,
            dispose: (() => void) | undefined;
        async function start() {
            const initial = data ? (await snapshot(data as IWorkbookData, files, true)).data : null;
            if (cancel) return;
            const { univer, univerAPI: api } = createUniver({
                locale: preferences.current.lang === "zh" ? LocaleType.ZH_CN : LocaleType.EN_US,
                locales: {
                    [LocaleType.ZH_CN]: mergeLocales(
                        zhCore,
                        zhFilter,
                        zhSort,
                        zhDataValidation,
                        zhConditionalFormatting,
                        zhFindReplace,
                        zhDrawing,
                    ),
                    [LocaleType.EN_US]: mergeLocales(
                        enCore,
                        enFilter,
                        enSort,
                        enDataValidation,
                        enConditionalFormatting,
                        enFindReplace,
                        enDrawing,
                    ),
                },
                theme: defaultTheme,
                darkMode: preferences.current.dark,
                presets: [
                    UniverSheetsCorePreset({ container: box.current!, disableAutoFocus: true }),
                    UniverSheetsFilterPreset(),
                    UniverSheetsSortPreset(),
                    UniverSheetsDataValidationPreset(),
                    UniverSheetsConditionalFormattingPreset(),
                    UniverSheetsFindReplacePreset(),
                    UniverSheetsDrawingPreset(),
                ],
            });

            facade.current = api;
            dispose = () => univer.dispose();
            const book = api.createWorkbook(initial ?? { name: preferences.current.title });
            if (readOnly) book.setEditable(false);
            let edited = false;
            const sub = book.onCommandExecuted((cmd) => {
                if (cmd.type !== CommandType.MUTATION || readOnly) return;
                // 首次计算会写回单元格结果，按只读打开处理，不能因此产生历史版本。
                if (
                    !edited &&
                    cmd.id === "sheet.mutation.set-range-values" &&
                    Object.hasOwn(cmd.params ?? {}, "sourceFormulaData")
                )
                    return;
                edited = true;
                change();
            });
            connect({
                editing: () => book.isCellEditing(),
                capture: () => snapshot(book.save(), files, false),
                finish: async () => {
                    if (book.isCellEditing()) await book.endEditingAsync(true);
                    return !book.isCellEditing();
                },
            });
            dispose = () => {
                sub.dispose();
                univer.dispose();
            };
        }
        void Promise.resolve()
            .then(start)
            .catch(() => {
                if (!cancel) error("book.readError");
            });
        return () => {
            cancel = true;
            connect(null);
            facade.current = null;
            // 等宿主完成提交再卸载 Univer 自己的 React 根。
            if (dispose) queueMicrotask(dispose);
        };
    }, [data, files, connect, change, error, readOnly]);
    useEffect(() => {
        facade.current?.toggleDarkMode(dark);
    }, [dark]);
    useEffect(() => {
        facade.current?.setLocale(lang === "zh" ? LocaleType.ZH_CN : LocaleType.EN_US);
    }, [lang]);
    return <div ref={box} className="nb-fit nb-sheet-editor" />;
}
