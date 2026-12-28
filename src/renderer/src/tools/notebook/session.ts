import { api } from "@/api/client";
import { contentSaved, type BookDraft, type BookKind } from "./catalog";
import { assetPrefix, createFiles, type Port } from "./editor";
import { message } from "./actions";
import type { MessageKey } from "@/i18n/zh";

export type Status = "dirty" | "saving" | "saved" | "error";
type Options = {
    /** 工作区标识。 */
    ws: number;
    /** 笔记标识。 */
    id: number;
    /** 笔记类型。 */
    kind: BookKind;
    /** 版本号只用于历史预览。 */
    versionId?: number;
    /** 刷新保存状态。 */
    status: (value: Status) => void;
    /** 失败原因。 */
    error: (key: MessageKey) => void;
    /** 关联或附件列表变化。 */
    refresh: () => void;
};
/** @param options 当前标签的生命周期和界面回调。@returns 此标签专有的草稿、编辑器和串行保存队列。 */
export async function readSession({ ws, id, kind, versionId, status, error, refresh }: Options) {
    const result = await api.notebookRead(ws, id, versionId);
    if (!result.ok) throw Error("read");
    const initial: BookDraft = result.data;
    const parsed = JSON.parse(initial.body);
    if (parsed !== null && (parsed.version !== 1 || parsed.kind !== kind)) throw Error("format");
    const files = createFiles(ws, initial.assets);
    const incomplete = !(await files.load());
    let editor: Port | null = null;
    let timer = 0,
        dirty = 0,
        stored = 0,
        disposed = false;
    let revision = initial.revision;
    let links = initial.links,
        inline = initial.inline;
    let assets = initial.assets;
    let queue = Promise.resolve(true);
    /** @param key 保存失败原因。@returns 阻止关闭的结果。 */
    function fail(key: MessageKey = "book.storage") {
        if (!disposed) {
            status("error");
            error(key);
        }
        return false;
    }
    /** 自动保存不打断尚未结束的单元格输入。 */
    function change() {
        if (disposed || versionId || incomplete) return;
        dirty++;
        status("dirty");
        clearTimeout(timer);
        timer = window.setTimeout(() => void save(false, false), 1000);
    }
    /** @param manual 是否主动留版。@param finish 是否结束编辑框输入。@returns 能否安全关闭。 */
    async function write(manual: boolean, finish: boolean) {
        if (disposed || versionId || incomplete) return true;
        try {
            if (finish && editor?.finish && !(await editor.finish())) return fail();
            if (files.busy()) return fail("book.attachment");
            if (finish && editor?.editing?.()) {
                error("book.finishEdit");
                return false;
            }
            clearTimeout(timer);
            if (stored === dirty) {
                // 已自动保存的内容只需留版，避免把刚打开时生成的空白块或视图参数当成用户修改。
                if (manual) {
                    const r = await api.notebookChange({ workspaceId: ws, id, action: "archive", revision });
                    if (!r.ok) return fail(message(r.error));
                    if (stored !== dirty) return false;
                    editor?.saved?.();
                }
                status("saved");
                return true;
            }
            if (!editor) return fail();
            const generation = dirty;
            status("saving");
            const snapshot = await editor.capture();
            if (disposed) return true;
            const body = JSON.stringify({ version: 1, kind, data: snapshot.data });
            const nextInline = snapshot.inline ?? [];
            const nextLinks = links;
            const r = await api.notebookSave({
                workspaceId: ws,
                id,
                body,
                text: snapshot.text,
                revision,
                manual,
                inline: nextInline,
                links: nextLinks,
            });
            if (!r.ok) return fail(message(r.error));
            const changed = r.data.revision !== revision;
            revision = r.data.revision;
            stored = generation;
            assets = r.data.assets;
            inline = r.data.inline;
            if (nextLinks === links) links = r.data.links;
            if (changed) contentSaved(ws, id, r.data);
            // 表格等编辑器可以直接粘贴文件标识，附件清单以保存结果为准。
            for (const file of assets) {
                if (!files.files.has(assetPrefix + file.id)) await files.include(assetPrefix + file.id);
            }
            if (!disposed && generation === dirty) {
                status("saved");
                editor?.saved?.();
                refresh();
                return true;
            }
            return false;
        } catch {
            return fail();
        }
    }
    /** @param manual 用户手动保存。@param finish 是否先结束当前输入。@returns 是否所有修改均已写完。 */
    function save(manual: boolean, finish = true) {
        queue = queue.then(() => write(manual, finish));
        return queue;
    }
    return {
        files,
        incomplete,
        data: parsed?.data ?? null,
        save,
        /** @returns 批量关页等待其他标签时，本页是否又收到输入。 */
        pending: () => dirty !== stored || files.busy() || !!editor?.editing?.(),
        change,
        /** @param port 编辑器在挂载和卸载时通知宿主。 */
        connect: (port: Port | null) => {
            editor = port;
        },
        manual: () => {
            void save(true, false);
        },
        revision: () => revision,
        links: () => links,
        inline: () => inline,
        assets: () => assets,
        /** @param target 用户选中的本区目标。 */
        toggle(target: number) {
            links = links.includes(target) ? links.filter((i) => i !== target) : [...links, target];
            change();
            refresh();
            void save(false);
        },
        dispose() {
            disposed = true;
            clearTimeout(timer);
            files.dispose();
        },
    };
}
export type BookSession = Awaited<ReturnType<typeof readSession>>;
