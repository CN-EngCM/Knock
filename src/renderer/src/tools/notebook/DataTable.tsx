import { useEffect, useMemo, useRef, useState } from "react";
import { MenuProvider } from "@react-fancy-menus/core";
import {
    PropertyKind as P,
    createFancyGrid,
    SourceKind,
    ToolbarItemKind as T,
    defaultLocale,
    type GridConfig,
    type FileItem,
} from "@react-fancy-grid/core/grid";
import "@react-fancy-menus/core/runtime.css";
import "@react-fancy-grid/core/runtime.css";
import { Paperclip, Pencil, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/dialogs/ConfirmDialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { OptionCombobox } from "@/components/OptionCombobox";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { useI18n } from "@/i18n/useI18n";
import { gridZh } from "@/i18n/fancyGrid";
import { TipButton } from "../TipButton";
import type { EditorProps } from "./editor";
import {
    convertField,
    fieldKinds,
    kinds,
    newField,
    newTable,
    options,
    repairViews,
    tableText,
    type Tables,
    type Row,
    type Field,
} from "./gridData";
import { dndKitDrag } from "@react-fancy-grid/core/drag";
import {
    GridView,
    ListView,
    GalleryView,
    BoardView,
    ChartView,
    CalendarView,
    TimelineView,
} from "@react-fancy-grid/core/layouts";
const FancyGrid = createFancyGrid({
    layouts: {
        grid: GridView,
        list: ListView,
        board: BoardView,
        gallery: GalleryView,
        chart: ChartView,
        calendar: CalendarView,
        timeline: TimelineView,
    },
    drag: dndKitDrag,
});

/** @param props 每篇有独立的数据表集。@returns 当前数据表和切换入口。 */
export default function DataTable({ data, files, instance, readOnly, connect, change, error }: EditorProps) {
    const { t, lang } = useI18n();
    const [book] = useState<Tables>(() => {
        // 每个会话均独立解析自己的快照。
        if (data) return data as Tables;
        const first = newTable(t("book.grid.table") + " 1", t);
        return { tables: [first], active: first.id };
    });
    const box = useRef<HTMLDivElement>(null);
    const nameInput = useRef<HTMLInputElement>(null);
    const [active, select] = useState(book.active);
    const table = book.tables.find((i) => i.id === active)!;
    const [schema, updateSchema] = useState(0);
    const [layout, reloadViews] = useState(0);
    const [rename, setRename] = useState<string>();
    const [removeTable, askRemoveTable] = useState(false);
    const [removeField, askRemoveField] = useState<string>();
    useEffect(() => {
        connect({
            editing: () => !!nameInput.current || !!box.current?.querySelector(".fg-editor:focus"),
            finish: async () => {
                const element = document.activeElement;
                if (
                    element instanceof HTMLElement &&
                    (element === nameInput.current || box.current?.contains(element))
                ) {
                    element.blur();
                    await Promise.resolve();
                }
                return !files.busy();
            },
            capture: () => ({ data: book, text: tableText(book) }),
        });
        return () => connect(null);
    }, [book, connect, files]);

    /** @param id 新的当前表。预览可以在表之间切换，不会写回快照。 */
    function activate(id: string) {
        if (!readOnly) {
            book.active = id;
            change();
        }
        select(id);
        setRename(undefined);
    }
    function add() {
        let index = book.tables.length + 1;
        let name = t("book.grid.table") + " " + index;
        while (book.tables.some((i) => i.name === name)) name = t("book.grid.table") + " " + ++index;
        const item = newTable(name, t);
        book.tables.push(item);
        activate(item.id);
        setRename(item.name);
    }
    function applyName() {
        const value = rename?.trim();
        if (value && table.name !== value) {
            if (book.tables.some((i) => i.name === value)) {
                error("book.duplicate");
                return;
            }
            table.name = value;
            change();
        }
        setRename(undefined);
    }
    /** @param key 用户确认移除的字段。 */
    function dropField(key: string) {
        if (!table.fields.some((f) => f.key === key && !f.primary)) return;
        table.rows = table.rows.map((r) => {
            const row = { ...r };
            delete row[key];
            return row;
        });
        table.fields = table.fields.filter((f) => f.key !== key);
        repairViews(table, key);
        reloadViews((v) => v + 1);
        updateSchema((v) => v + 1);
        change();
    }

    const config = useMemo<GridConfig<Row>>(() => {
        function changedSchema() {
            updateSchema((v) => v + 1);
            change();
        }
        const properties = table.fields.map((field): Field => {
            if (field.kind === P.File)
                return {
                    ...field,
                    cell: {
                        render: (items: FileItem[]) => {
                            if (!items?.length) return null;
                            const names = items.map((f) => f.name).join(", ");
                            return (
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <span className="flex min-w-0 items-center gap-1.5 truncate">
                                            {items.slice(0, 3).map((file) => {
                                                const image = files.resolve(file.id);
                                                return image ? (
                                                    <img
                                                        key={file.id}
                                                        src={image}
                                                        className="size-6 shrink-0 rounded object-cover"
                                                        alt={file.name}
                                                    />
                                                ) : (
                                                    <Paperclip key={file.id} className="size-3.5 shrink-0" />
                                                );
                                            })}
                                            <span className="truncate">{names}</span>
                                        </span>
                                    </TooltipTrigger>
                                    <TooltipContent>{names}</TooltipContent>
                                </Tooltip>
                            );
                        },
                    },
                    upload: async (list) => {
                        const result: FileItem[] = [];
                        for (const file of list) {
                            const id = await files.upload(file);
                            result.push({ id, name: file.name, mime: file.type });
                        }
                        return result;
                    },
                };
            if (field.kind === P.Date) return { ...field, locale: lang === "zh" ? "zh-CN" : "en-US" };
            if (field.kind === P.Select || field.kind === P.MultiSelect)
                return {
                    ...field,
                    onOptionCreate: (name: string) => {
                        const option = { id: crypto.randomUUID(), name };
                        options(field).push(option);
                        changedSchema();
                        return option;
                    },
                };
            return field;
        });
        return {
            id: "knock." + instance + "." + table.id,
            locale: lang === "zh" ? gridZh : defaultLocale,
            theme: { "--fg-font": "Outfit,system-ui,sans-serif" },
            // 视图属于笔记快照，浏览器缓存不能覆盖刚恢复的历史版本。
            storage: { get: () => undefined, set: () => {} },
            properties,
            source: {
                kind: SourceKind.Memory,
                records: table.rows,
                readonly: readOnly,
                getId: (r) => r.id,
                onChange: (rows) => {
                    if (readOnly) return;
                    table.rows = rows;
                    change();
                },
            },
            views: {
                initial: table.views,
                activeId: table.current,
                cards: {
                    getCover: (row) => {
                        for (const field of table.fields) {
                            if (field.kind !== P.File) continue;
                            const item = (row[field.key] as FileItem[] | undefined)?.find((f) =>
                                f.mime?.startsWith("image/"),
                            );
                            if (item) return files.resolve(item.id);
                        }
                    },
                },
                onChange: (views, current) => {
                    if (readOnly) return;
                    table.views = views;
                    table.current = current;
                    change();
                },
            },
            chrome: {
                toolbar: {
                    className: "nb-grid-tools",
                    left: [
                        {
                            kind: T.Custom,
                            render: (ctx) => (
                                <OptionCombobox
                                    className="nb-view-choice"
                                    aria-label={t("book.grid.view")}
                                    size="sm"
                                    options={ctx.views.map((v) => ({ value: v.id, label: v.name }))}
                                    value={ctx.view.id}
                                    onValueChange={(value) => ctx.setActiveView(value)}
                                />
                            ),
                        },
                        ...(readOnly ? [] : [{ kind: T.ViewTabs as const, className: "nb-grid-tabs" }]),
                    ],
                    right: readOnly ? [] : undefined,
                },
            },
            features: {
                views: { kinds },
                propertyEditing: readOnly ? false : { kinds: fieldKinds },
                editing: !readOnly,
            },
            lifecycle: {
                onError: () => error(),
                onPropertyCreate: (req) => {
                    if (readOnly) return;
                    const key = crypto.randomUUID();
                    table.fields = [...table.fields, newField(key, req.name, req.kind)];
                    changedSchema();
                    return key;
                },
                onPropertyChangeKind: (key, kind) => {
                    if (readOnly) return;
                    if (!convertField(table, key, kind)) {
                        error("book.grid.convert");
                        return;
                    }
                    repairViews(table, key);
                    reloadViews((v) => v + 1);
                    changedSchema();
                },
                onPropertyDelete: (key) => {
                    if (!readOnly && key !== "title") askRemoveField(key);
                },
            },
        };
    }, [instance, table, readOnly, files, change, error, schema, lang, t]);
    return (
        <>
            <Toolbar className="nb-editorbar nb-table-bar">
                <ToolbarGroup>
                    {book.tables.map((item) =>
                        item.id === active && rename != null ? (
                            <Input
                                ref={nameInput}
                                key={item.id}
                                autoFocus
                                aria-label={t("book.rename")}
                                className="w-36 shrink-0"
                                value={rename}
                                onChange={(e) => setRename(e.target.value)}
                                onFocus={(e) => e.target.select()}
                                onBlur={applyName}
                                onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing) return;
                                    if (e.key === "Enter") applyName();
                                    if (e.key === "Escape") {
                                        e.stopPropagation();
                                        setRename(undefined);
                                    }
                                }}
                            />
                        ) : (
                            <Button
                                key={item.id}
                                variant="ghost"
                                active={item.id === active}
                                size="sm"
                                onClick={() => {
                                    if (item.id !== active) activate(item.id);
                                }}
                                onDoubleClick={() => {
                                    if (!readOnly) setRename(item.name);
                                }}
                            >
                                {item.name}
                            </Button>
                        ),
                    )}
                    {!readOnly && (
                        <>
                            <TipButton
                                size="icon"
                                variant="ghost"
                                label={t("book.grid.new")}
                                aria-label={t("book.grid.new")}
                                onClick={add}
                            >
                                <Plus />
                            </TipButton>
                            <TipButton
                                size="icon"
                                variant="ghost"
                                label={t("book.rename")}
                                aria-label={t("book.rename")}
                                onClick={() => setRename(table.name)}
                            >
                                <Pencil />
                            </TipButton>
                            <TipButton
                                size="icon"
                                variant="ghost"
                                disabled={book.tables.length === 1}
                                label={t("book.grid.delete")}
                                aria-label={t("book.grid.delete")}
                                onClick={() => askRemoveTable(true)}
                            >
                                <Trash2 />
                            </TipButton>
                        </>
                    )}
                </ToolbarGroup>
            </Toolbar>
            <div className="nb-fit nb-table" ref={box} data-readonly={readOnly}>
                <MenuProvider key={active + "-" + layout}>
                    <FancyGrid config={config} />
                </MenuProvider>
            </div>
            {removeTable && (
                <ConfirmDialog
                    open
                    title={t("book.grid.delete") + " · " + table.name}
                    description={t("book.grid.deleteHint")}
                    onClose={() => askRemoveTable(false)}
                    onConfirm={async () => {
                        book.tables = book.tables.filter((i) => i !== table);
                        activate(book.tables[0].id);
                    }}
                />
            )}
            {removeField && (
                <ConfirmDialog
                    open
                    title={t("book.grid.deleteField") + " · " + table.fields.find((f) => f.key === removeField)?.name}
                    description={t("book.grid.deleteFieldHint")}
                    onClose={() => askRemoveField(undefined)}
                    onConfirm={async () => dropField(removeField)}
                />
            )}
        </>
    );
}
