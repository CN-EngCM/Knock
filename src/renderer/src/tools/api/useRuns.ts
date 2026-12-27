import { useEffect, useRef, useState } from "react";
import { api, type HttpNode } from "@/api/client";
import { errorKey, withoutIds, type RequestRun } from "./model";

/** @returns 当前面板按接口标识保留的最后一次结果与发送操作，面板卸载时全部释放。 */
export function useRuns() {
    const [runs, setRuns] = useState<Record<string, RequestRun>>({});
    const ids = useRef(new Map<string, string>());
    useEffect(() => {
        const active = ids.current;
        return () => {
            for (const id of active.values()) void api.httpRelease(id);
            active.clear();
        };
    }, []);

    /** @param node 点击发送时选中的叶子。
     * @returns 完成本次状态更新的任务，旧响应不能覆盖新的发送。
     */
    async function send(node: HttpNode) {
        if (!node.request?.url.trim()) return;
        const key = node.id;
        const previous = ids.current.get(key);
        if (previous) void api.httpRelease(previous);
        const id = crypto.randomUUID();
        ids.current.set(key, id);
        setRuns((old) => ({ ...old, [key]: { id, status: "loading" } }));
        let run: RequestRun;
        try {
            const result = await api.httpSend(id, node.request);
            run = result.ok
                ? { id, status: "done", response: result.data }
                : { id, status: "error", error: errorKey(result.error) };
        } catch {
            run = { id, status: "error", error: "toast.error" };
        }
        if (ids.current.get(key) !== id) return;
        setRuns((old) => ({ ...old, [key]: run }));
    }

    /** @param key 取消这个接口正在发送的请求，保留独立的取消提示。 */
    function cancel(key: string) {
        const id = ids.current.get(key);
        if (!id) return;
        ids.current.delete(key);
        void api.httpRelease(id);
        setRuns((old) => ({ ...old, [key]: { id, status: "error", error: "api.err.cancelled" } }));
    }

    /** @param keys 要删除的接口及其子项。 */
    function remove(keys: Set<string>) {
        for (const key of keys) {
            const id = ids.current.get(key);
            if (id) void api.httpRelease(id);
            ids.current.delete(key);
        }
        setRuns((old) => withoutIds(old, keys));
    }

    return { runs, send, cancel, remove };
}
