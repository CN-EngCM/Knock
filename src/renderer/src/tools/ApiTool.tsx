import {
    useCallback,
    useContext,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type PointerEvent,
} from "react";
import { FilePlus2, PanelLeftClose, PanelLeftOpen, Save } from "lucide-react";
import { ConfirmDialog } from "@/components/dialogs/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Toolbar, ToolbarGroup, ToolbarSeparator } from "@/components/ui/toolbar";
import { useI18n } from "@/i18n/useI18n";
import { overlayOpen } from "@/lib/appShortcuts";
import { ToolWorkspaceContext } from "./toolInput";
import { TipButton } from "./TipButton";
import { CollectionTree } from "./api/CollectionTree";
import { NodeDialog } from "./api/NodeDialog";
import { RequestEditor } from "./api/RequestEditor";
import { ResponseView } from "./api/ResponseView";
import { folderPath } from "./api/model";
import { useApiEditGuard } from "./api/dirty";
import { useCollection } from "./api/useCollection";
import { useRuns } from "./api/useRuns";
import "./api/api.css";

/** @returns 每个工作区各自挂载的接口集合与编辑面板。 */
export default function ApiTool() {
    const workspaceId = useContext(ToolWorkspaceContext);
    return workspaceId === null ? null : <ApiWorkspace key={workspaceId} workspaceId={workspaceId} />;
}

/** @param props 接口集合所属工作区。
 * @returns 共享一棵树、只显示一个接口的编辑区。
 */
function ApiWorkspace({ workspaceId }: { workspaceId: number }) {
    const { t } = useI18n();
    const root = useRef<HTMLDivElement>(null);
    const { runs, send, cancel, remove } = useRuns();
    const collection = useCollection(workspaceId, remove);
    const { current, nodes, dirty, saved, busy, naming, deleting } = collection;
    const run = runs[current.id];
    const sending = run?.status === "loading";
    const [treeWidth, setTreeWidth] = useState(230);
    const [requestHeight, setRequestHeight] = useState(53);
    const [compact, setCompact] = useState(false);
    const [collapsed, setCollapsed] = useState(false);
    const [drawer, setDrawer] = useState(false);
    const treeVisible = compact ? drawer : !collapsed;
    const toggleLabel = t(treeVisible ? "api.collapse" : "api.expand");
    const path = folderPath(nodes, current.parentId);
    // 树只接收显示和排序所需的信息。编辑内容和响应都由面板按标识管理。
    const rows = useMemo(() => {
        const savedIds = new Set(saved?.map((node) => node.id));
        return nodes.map(({ id, parentId, name, request }) => ({
            id,
            parentId,
            name,
            method: request?.method,
            url: request?.url,
            saved: savedIds.has(id),
            dirty: dirty.has(id),
            sending: runs[id]?.status === "loading",
        }));
    }, [nodes, saved, dirty, runs]);
    const selectRequest = useCallback(
        (id: string) => {
            collection.select(id);
            setDrawer(false);
        },
        [collection.select],
    );
    useApiEditGuard(workspaceId, dirty.has(current.id) ? current.id : dirty.values().next().value, selectRequest);

    useLayoutEffect(() => {
        const el = root.current;
        if (!el) return;
        const observer = new ResizeObserver(([entry]) => {
            // 工作区切走时宽度为零，保留切走前的视图。
            if (entry.contentRect.width) setCompact(entry.contentRect.width < 640);
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    /** @param parentId 新接口首次保存时默认选中的文件夹。 */
    function start(parentId: string | null) {
        setDrawer(false);
        collection.start(parentId);
    }

    /** @param event 对话框、菜单和中文输入期间不触发发送。 */
    function shortcut(event: KeyboardEvent<HTMLDivElement>) {
        if (event.nativeEvent.isComposing || event.defaultPrevented || event.altKey || event.shiftKey || overlayOpen())
            return;
        if (event.key === "Escape" && drawer) {
            event.stopPropagation();
            event.preventDefault();
            setDrawer(false);
            return;
        }
        if (!event.ctrlKey && !event.metaKey) return;
        // 接口树的筛选结果可能已隐藏右侧请求，发送键只归请求编辑区。
        const sendKey = event.code === "Enter" || event.code === "NumpadEnter";
        if (sendKey && !(event.target instanceof Element && event.target.closest(".api-request-pane"))) return;
        if (!sendKey && event.code !== "KeyS" && event.code !== "KeyF") return;
        event.preventDefault();
        if (event.repeat) return;
        if (event.code === "KeyS") collection.save();
        else if (event.code === "KeyF") {
            const search = root.current?.querySelector<HTMLInputElement>('.api-response input[type="search"]');
            if (search) search.select();
            else root.current?.querySelector<HTMLButtonElement>("[data-api-find]")?.click();
        } else if (!sending) void send(current);
    }

    /** @param event 捕获指针后拖出分隔条也能继续调整，松开时浏览器自动释放。 */
    function beginResize(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
    }

    return (
        <div ref={root} className="api-tool" onKeyDown={shortcut}>
            {!saved || !current.request ? (
                <Empty className="h-full w-full">
                    {collection.error ? (
                        <>
                            <EmptyDescription>{t(collection.error)}</EmptyDescription>
                            <Button variant="outline" size="sm" onClick={collection.retry}>
                                {t("offline.retry")}
                            </Button>
                        </>
                    ) : (
                        <Spinner decorative />
                    )}
                </Empty>
            ) : (
                <>
                    {compact && drawer && (
                        <button
                            className="api-backdrop"
                            aria-label={t("api.collapse")}
                            onClick={() => setDrawer(false)}
                        />
                    )}
                    <div
                        hidden={!treeVisible}
                        className="api-tree-pane"
                        data-drawer={compact}
                        style={{ width: treeWidth }}
                    >
                        <CollectionTree
                            nodes={rows}
                            currentId={current.id}
                            busy={busy}
                            onSelect={selectRequest}
                            onNew={start}
                            onFolder={(parentId) =>
                                collection.setNaming({ id: crypto.randomUUID(), name: "", parentId, request: null })
                            }
                            onCopy={collection.copy}
                            onDelete={collection.setDeleteId}
                            onRename={collection.rename}
                            onMove={collection.move}
                        />
                        {!compact && (
                            <div
                                className="api-split api-vertical"
                                role="separator"
                                aria-orientation="vertical"
                                aria-label={t("api.resizeTree")}
                                onPointerDown={beginResize}
                                onDoubleClick={() => setTreeWidth(230)}
                                onPointerMove={(event) => {
                                    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                                    const rect = root.current!.getBoundingClientRect();
                                    setTreeWidth(
                                        Math.round(
                                            Math.max(178, Math.min(event.clientX - rect.left, rect.width * 0.46)),
                                        ),
                                    );
                                }}
                            />
                        )}
                    </div>
                    <div className="api-main">
                        <Toolbar className="api-toolbar">
                            <ToolbarGroup className="gap-0.5">
                                <TipButton
                                    size="icon"
                                    variant="ghost"
                                    label={toggleLabel}
                                    aria-label={toggleLabel}
                                    onClick={() => (compact ? setDrawer(!drawer) : setCollapsed(!collapsed))}
                                >
                                    {treeVisible ? <PanelLeftClose /> : <PanelLeftOpen />}
                                </TipButton>
                                {!treeVisible && (
                                    <TipButton
                                        size="icon"
                                        variant="ghost"
                                        label={t("api.new")}
                                        aria-label={t("api.new")}
                                        onClick={() => start(null)}
                                    >
                                        <FilePlus2 />
                                    </TipButton>
                                )}
                            </ToolbarGroup>
                            <ToolbarSeparator />
                            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
                                {path && <span className="max-w-[45%] truncate text-muted-foreground">{path} /</span>}
                                <strong className="truncate font-semibold">{current.name || t("api.untitled")}</strong>
                                {dirty.has(current.id) && (
                                    <span className="api-dirty" role="img" aria-label={t("api.dirty")} />
                                )}
                            </div>
                            <Button
                                variant="outline"
                                appearance="standard"
                                size="sm"
                                aria-keyshortcuts="Control+S"
                                disabled={!collection.canSave}
                                onClick={collection.save}
                            >
                                {busy ? (
                                    <Spinner aria-label={t("api.saving")} className="size-3.5" />
                                ) : (
                                    <Save className="size-3.5" />
                                )}
                                {t("common.save")}
                            </Button>
                        </Toolbar>
                        {collection.saveError && !naming && (
                            <p role="alert" className="border-b border-line px-3 py-1.5 text-xs text-destructive">
                                {t(collection.saveError)}
                            </p>
                        )}
                        <div className="api-stack">
                            <div className="api-request-pane" style={{ height: requestHeight + "%" }}>
                                <RequestEditor
                                    key={current.id}
                                    request={current.request}
                                    sending={sending}
                                    onChange={collection.edit}
                                    onSend={() => void send(current)}
                                    onCancel={() => cancel(current.id)}
                                />
                            </div>
                            <div
                                role="separator"
                                aria-orientation="horizontal"
                                aria-label={t("api.resizeResponse")}
                                className="api-split api-horizontal"
                                onPointerDown={beginResize}
                                onDoubleClick={() => setRequestHeight(53)}
                                onPointerMove={(event) => {
                                    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                                    const rect = event.currentTarget.parentElement!.getBoundingClientRect();
                                    setRequestHeight(
                                        Math.max(20, Math.min(85, ((event.clientY - rect.top) * 100) / rect.height)),
                                    );
                                }}
                            />
                            <ResponseView key={run?.id ?? current.id} run={run} />
                        </div>
                    </div>
                    {naming && (
                        <NodeDialog
                            node={naming}
                            nodes={saved}
                            error={collection.saveError && t(collection.saveError)}
                            busy={busy}
                            onClose={() => collection.setNaming(null)}
                            onSave={collection.saveNode}
                        />
                    )}
                    <ConfirmDialog
                        open={!!deleting}
                        title={t("api.delete").replace("{name}", () => deleting?.name || t("api.untitled"))}
                        description={t(deleting?.request ? "api.deleteOne" : "api.deleteHint")}
                        onClose={() => collection.setDeleteId(null)}
                        onConfirm={collection.remove}
                    />
                </>
            )}
        </div>
    );
}
