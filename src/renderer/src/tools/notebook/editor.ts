import type { ReactNode } from "react";
import { api } from "@/api/client";
import type { BookEntry, BookFile } from "./catalog";
import type { I18n } from "@/i18n";

export const assetPrefix = "mpimg://notebook/";
// 图片缺失时只读展示占位图，不能把它写回原始快照。
const missingImage =
    "data:image/svg+xml," +
    encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><path fill="none" stroke="gray" stroke-width="2" d="M2 2h92v60H2zM2 2l92 60M2 62L94 2"/></svg>',
    );
/** @param initial 这份快照引用的文件。@returns 只在本编辑器中存活的预览地址和上传方法。 */
export function createFiles(initial: BookFile[]) {
    const base64 = new Map<string, string>();
    const urls = new Map<string, string>();
    const loading = new Map<string, Promise<boolean>>();
    const files = new Map(initial.map((file) => [assetPrefix + file.id, file]));
    let closed = false;
    let pending = 0;
    /** @param file 附件。@param bytes 图片内容。 */
    function preview(file: BookFile, bytes: Uint8Array) {
        if (!closed && file.mime.startsWith("image/"))
            urls.set(
                assetPrefix + file.id,
                URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file.mime })),
            );
    }
    /** @param ref 块或节点携带的附件地址。@returns 能否在笔记库中使用该文件。 */
    async function include(ref: string) {
        if (!ref.startsWith(assetPrefix)) return false;
        const known = files.get(ref);
        if (known && (!known.mime.startsWith("image/") || urls.has(ref))) return true;
        // 连续粘贴同一附件时共用一次读取，避免两个预览地址互相覆盖。
        const existing = loading.get(ref);
        if (existing) return existing;
        const task = read(ref);
        loading.set(ref, task);
        try {
            return await task;
        } finally {
            loading.delete(ref);
        }
    }
    /** @param ref 附件地址。@returns 读取完成且页面仍然打开。 */
    async function read(ref: string) {
        const id = ref.slice(assetPrefix.length);
        pending++;
        try {
            const r = await api.notebookFile(id).catch(() => null);
            if (!r?.ok || closed) return false;
            const { file, bytes } = r.data;
            files.set(ref, file);
            if (bytes) preview(file, bytes);
            return true;
        } finally {
            pending--;
        }
    }
    return {
        files,
        include,
        /** 当前编辑器仍在读取或提交文件。 */
        busy: () => pending > 0,
        /** @param ref 持久标识。@returns 仅返回已加载的预览地址。 */
        resolve: (ref: string) => urls.get(ref) ?? "",
        /** @returns 所有图片是否完整。单张失败仍允许查看正文和历史。 */
        async load() {
            let complete = true;
            for (const file of files.values()) {
                if (!file.mime.startsWith("image/")) continue;
                const ref = assetPrefix + file.id;
                if (!(await include(ref))) {
                    urls.set(ref, missingImage);
                    complete = false;
                }
            }
            return complete;
        },
        /** @param file 用户选中的本地文件。@returns 用于快照的标识。 */
        async upload(file: File) {
            pending++;
            try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const response = await api.notebookUpload({
                    bytes,
                    mime: file.type,
                    name: file.name || "file",
                });
                if (!response.ok || closed) throw Error("attachment");
                files.set(assetPrefix + response.data.id, response.data);
                preview(response.data, bytes);
                return assetPrefix + response.data.id;
            } finally {
                pending--;
            }
        },
        /** @param src PNG、JPEG 等本地图片。@returns 文件标识。 */
        async fromData(src: string) {
            const existing = base64.get(src);
            if (existing) return existing;
            const blob = await fetch(src).then((r) => r.blob());
            const ref = await this.upload(new File([blob], "image." + blob.type.split("/")[1], { type: blob.type }));
            base64.set(src, ref);
            return ref;
        },
        /** @param ref 本地图片。@returns 图形和工作簿内部使用的内嵌数据。 */
        async toData(ref: string) {
            const url = urls.get(ref);
            if (!url) throw Error("attachment");
            const blob = await fetch(url).then((r) => r.blob());
            const src = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
            });
            base64.set(src, ref);
            return src;
        },
        /** 各篇笔记单独释放自己的临时地址。 */
        dispose() {
            closed = true;
            for (const url of urls.values()) if (url.startsWith("blob:")) URL.revokeObjectURL(url);
            urls.clear();
            base64.clear();
        },
    };
}
export type Files = ReturnType<typeof createFiles>;
export interface Snapshot {
    /** 可再次编辑的原生数据。 */
    data: unknown;
    /** 笔记搜索文本。 */
    text: string;
    /** 正文引用的笔记。 */
    inline?: number[];
}
export interface Port {
    /** 编辑器内尚未交给数据模型的输入。 */
    editing?: () => boolean;
    /** 主动保存、关页前提交文本框中尚未交给模型的内容。 */
    finish?: () => Promise<boolean>;
    /** 读取完整快照。 */
    capture: () => Snapshot | Promise<Snapshot>;
    /** 确认写入完成，通知有自己保存按钮的编辑器。 */
    saved?: () => void;
}
export interface EditorProps {
    /** 当前笔记的标识，供正文引用排除自身。 */
    noteId: number;
    /** 稳定实例标识，区分当前稿和历史预览。 */
    instance: string;
    /** 当前页面标题。 */
    title: string;
    /** 文档顶部正在编辑的笔记名。 */
    titleInput: ReactNode;
    /** 从文档大标题开始改名。 */
    onRename: () => void;
    /** 解码后的组件自有数据。 */
    data: unknown;
    /** 当前稿和快照分别持有的文件。 */
    files: Files;
    /** 预览模式禁止编辑。 */
    readOnly: boolean;
    /** 组件就绪后供笔记页读取快照。 */
    connect: (port: Port | null) => void;
    /** 通知当前笔记页内容变动。 */
    change: () => void;
    /** @param manual 是否主动留版。@param finish 是否提交编辑框。@returns 当前草稿是否全部落库。 */
    save: (manual: boolean, finish?: boolean) => Promise<boolean>;
    /** 编辑器上报错误。 */
    error: (reason?: Parameters<I18n["t"]>[0]) => void;
    /** 所有工作区共享的笔记目录和链接。 */
    entries: BookEntry[];
    /** 跳转到关联笔记。 */
    open: (id: number) => void;
    /** 用户请求打开一个附件。 */
    openFile: (file: BookFile) => void;
    /** 宿主主题。 */
    dark: boolean;
}
