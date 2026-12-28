import {
    PropertyKind as P,
    ViewKind as V,
    AggregateKind,
    CalendarRange,
    TimelineScale,
    ChartKind,
    type PropertySpec,
    type ViewInit,
    type FileItem,
    type SelectOption,
} from "@react-fancy-grid/core/grid";
import type { I18n } from "@/i18n";

/** 字段使用不随表头改名变化的标识。 */
export type Row = { id: string; [key: string]: unknown };
export type Field = PropertySpec<Row>;
export type Table = {
    /** 一张表独立拥有字段、记录和所有视图。 */
    id: string;
    /** 用户指定的表名。 */
    name: string;
    /** 纯数据，不保存菜单回调和本地预览地址。 */
    fields: Field[];
    /** 视图共用的原始记录。 */
    rows: Row[];
    /** 各视图的筛选、分组、列宽等设置。 */
    views: ViewInit[];
    /** 当前视图标识。 */
    current: string;
};
export type Tables = {
    /** 数据表有自己的命名空间。 */
    tables: Table[];
    /** 当前数据表标识。 */
    active: string;
};
export const kinds = [V.Grid, V.List, V.Board, V.Gallery, V.Calendar, V.Timeline, V.Chart];
export const fieldKinds = [P.Text, P.Number, P.Date, P.Select, P.MultiSelect, P.Checkbox, P.File, P.Url];

/** @param name 表名。@param t 新表使用当前界面语言命名。@returns 从表格开始，日期、看板与图表可直接切换。 */
export function newTable(name: string, t: I18n["t"]): Table {
    const fields: Field[] = [
        { key: "title", kind: P.Text, primary: true, name: t("book.grid.name"), width: { default: 186 } },
        {
            key: "status",
            kind: P.Select,
            name: t("book.grid.status"),
            width: { default: 120 },
            options: [
                { id: "pending", name: t("book.grid.pending"), color: "orange" },
                { id: "progress", name: t("book.grid.progress"), color: "blue" },
                { id: "done", name: t("book.grid.done"), color: "green" },
            ],
        },
        { key: "value", kind: P.Number, name: t("book.grid.value"), width: { default: 98 } },
        { key: "start", kind: P.Date, name: t("book.grid.start"), width: { default: 140 } },
        { key: "end", kind: P.Date, name: t("book.grid.end"), width: { default: 140 } },
        { key: "checked", kind: P.Checkbox, name: t("book.grid.checked"), width: { default: 100 } },
        { key: "files", kind: P.File, name: t("book.grid.files"), width: { default: 156 } },
        { key: "tags", kind: P.MultiSelect, name: t("book.grid.tags"), options: [] },
        { key: "url", kind: P.Url, name: t("book.grid.link") },
    ];
    const views: ViewInit[] = [
        {
            id: "data",
            kind: V.Grid,
            name: t("book.grid.data"),
            properties: fields.map((f) => ({
                key: f.key,
                visible: true,
                aggregate: f.key === "value" ? AggregateKind.Sum : undefined,
            })),
        },
        { id: "list", kind: V.List, name: t("book.grid.list") },
        {
            id: "board",
            kind: V.Board,
            name: t("book.grid.board"),
            groupBy: { key: "status", collapsed: [], hidden: [], order: [] },
        },
        { id: "gallery", kind: V.Gallery, name: t("book.grid.gallery") },
        {
            id: "calendar",
            kind: V.Calendar,
            name: t("book.grid.calendar"),
            calendar: { dateKey: "start", endKey: "end", range: CalendarRange.Month },
        },
        {
            id: "timeline",
            kind: V.Timeline,
            name: t("book.grid.timeline"),
            timeline: { startKey: "start", endKey: "end", scale: TimelineScale.Day, colorKey: "status" },
        },
        {
            id: "chart",
            kind: V.Chart,
            name: t("book.grid.chart"),
            chart: {
                kind: ChartKind.Bar,
                xKey: "status",
                yKey: "value",
                aggregate: AggregateKind.Sum,
                showValues: true,
            },
        },
    ];
    return { id: crypto.randomUUID(), name, fields, rows: [], views, current: "data" };
}

/** @param key 持久标识。@param name 字段名。@param kind 字段类型。@returns 选项也由笔记保存，重开后保持相同标识。 */
export function newField(key: string, name: string, kind: P): Field {
    return (
        kind === P.Select || kind === P.MultiSelect ? { key, name, kind, options: [] } : { key, name, kind }
    ) as Field;
}

/** @param field 选项所属字段。@returns 固定选项列表，不依赖当前视图的菜单对象。 */
export function options(field: Field): SelectOption[] {
    return "options" in field && Array.isArray(field.options) ? field.options : [];
}
/** @param field 字段信息。@param raw 记录中的值。@returns 用户实际看到的选项名、附件名或单元格文字。 */
function labels(field: Field, raw: unknown): string[] {
    if (raw == null) return [];
    if (field.kind === P.File) return (raw as FileItem[]).map((f) => f.name);
    const choices = options(field);
    return (Array.isArray(raw) ? raw : [raw]).map((v) => choices.find((o) => o.id === v)?.name ?? String(v));
}

/** @param table 当前数据表。@param key 待转换字段。@param kind 目标类型。@returns 整列都能转换才提交，避免中间一条失败使前面的记录被覆盖。 */
export function convertField(table: Table, key: string, kind: P) {
    const prev = table.fields.find((f) => f.key === key);
    if (!prev || prev.primary || !fieldKinds.includes(kind)) return false;
    if (prev.kind === kind) return true;
    const fromChoice = prev.kind === P.Select || prev.kind === P.MultiSelect;
    const toChoice = kind === P.Select || kind === P.MultiSelect;
    // 选项标识可能仍被视图引用，即使当前记录没有选中它也要保留。
    if (fromChoice && !toChoice && options(prev).length) return false;
    const next =
        fromChoice && toChoice
            ? ({ ...prev, kind } as Field)
            : { ...newField(key, prev.name, kind), width: prev.width };
    const rows: Row[] = [];
    for (const row of table.rows) {
        const raw = row[key];
        let value: unknown;
        if (raw == null || raw === "" || (Array.isArray(raw) && !raw.length)) {
            value = kind === P.File || kind === P.MultiSelect ? [] : null;
        } else if (fromChoice && toChoice) {
            if (Array.isArray(raw) && raw.length > 1) return false;
            value = kind === P.MultiSelect ? [raw] : (raw as string[])[0];
        } else if (prev.kind === P.Text && kind === P.Number) {
            const number = Number(raw);
            // 转回文本后必须逐字相同，避免丢失编号的前导零或长整数的低位。
            if (
                !Number.isFinite(number) ||
                String(number) !== raw ||
                (Number.isInteger(number) && !Number.isSafeInteger(number))
            )
                return false;
            value = number;
        } else if (prev.kind === P.Text && kind === P.Date) {
            if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
            const date = new Date(raw);
            if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== raw) return false;
            value = raw;
        } else if (kind === P.Text && (prev.kind === P.Number || prev.kind === P.Date || prev.kind === P.Url)) {
            value = String(raw);
        } else return false;
        rows.push({ ...row, [key]: value });
    }
    table.rows = rows;
    table.fields = table.fields.map((f) => (f.key === key ? next : f));
    return true;
}

/** @param table 字段已更新的数据表。@param key 移除或转换的字段。只清理依赖旧类型的设置，保留其余分组和筛选。 */
export function repairViews(table: Table, key: string) {
    const field = table.fields.find((f) => f.key === key);
    const choice = field?.kind === P.Select || field?.kind === P.MultiSelect;
    const firstDate = table.fields.find((f) => f.kind === P.Date)?.key;
    const category = table.fields.find((f) => f.kind === P.Select)?.key;
    function prune(group: NonNullable<ViewInit["filter"]>) {
        group.rules = group.rules.filter((node) => {
            if ("rules" in node) {
                prune(node);
                return node.rules.length > 0;
            }
            return node.key !== key && node.ref?.key !== key;
        });
    }
    // Fancy Grid 仍在使用旧的视图对象，先复制再清理。
    table.views = structuredClone(table.views);
    for (const view of table.views) {
        if (view.filter) prune(view.filter);
        if (!field) {
            view.sorts = view.sorts?.filter((rule) => rule.key !== key);
            view.properties = view.properties?.filter((p) => p.key !== key);
        } else {
            const column = view.properties?.find((p) => p.key === key);
            if (column) delete column.aggregate;
        }
        if (view.groupBy?.key === key && !choice) {
            view.groupBy = category ? { key: category, collapsed: [], hidden: [], order: [] } : undefined;
        }
        if (view.groupBy?.laneKey === key) delete view.groupBy.laneKey;
        if (view.card?.coverKey === key) delete view.card.coverKey;
        const { calendar, timeline, chart } = view;
        if (calendar?.dateKey === key) calendar.dateKey = firstDate;
        if (calendar && (calendar.endKey === key || calendar.endKey === calendar.dateKey)) delete calendar.endKey;
        if (timeline?.startKey === key) timeline.startKey = firstDate;
        if (timeline && (timeline.endKey === key || timeline.endKey === timeline.startKey)) delete timeline.endKey;
        if (timeline?.colorKey === key && !choice) delete timeline.colorKey;
        if (timeline?.laneKey === key) delete timeline.laneKey;
        if (chart?.xKey === key && !field) chart.xKey = category ?? "title";
        if (chart?.seriesKey === key && !choice) delete chart.seriesKey;
        if (chart?.yKey === key && field?.kind !== P.Number) delete chart.yKey;
    }
}

/** @param data 完整多维表格。@returns 包含所有记录，筛选和隐藏列不影响全文搜索。 */
export function tableText(data: Tables) {
    const lines: string[] = [];
    for (const table of data.tables) {
        lines.push(table.name, ...table.fields.map((f) => f.name));
        for (const view of table.views) {
            if (view.name) lines.push(view.name);
            for (const p of view.properties ?? []) if (p.label) lines.push(p.label);
        }
        for (const row of table.rows) for (const field of table.fields) lines.push(...labels(field, row[field.key]));
    }
    return lines.join("\n");
}
