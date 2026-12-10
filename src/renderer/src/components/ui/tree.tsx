import * as React from "react"
import { Collapsible as CollapsiblePrimitive } from "radix-ui"
import { ChevronRight, RotateCcw } from "lucide-react"
import { cn } from "@/lib/utils"
import { inputSurface } from "@/components/ui/input"
import { useDirection } from "@/components/ui/direction"
import { getPlatform } from "@/lib/platform"
import { useVirtualRows } from "@/hooks/use-virtual-rows"
import { useSizeToken } from "@/hooks/use-size-token"
import { DragProvider, getDropInsertion, useDragHandle, useDropTarget, DragPreview, type DragEndEvent, type Insertion, type UseDragHandleResult, type UseDropTargetResult } from "@/components/ui/drag"
import { getClientRect, type KeyboardCoordinateGetter } from "@dnd-kit/core"
import { Spinner } from "@/components/ui/spinner"

export interface TreeNode {
  id: string
  label: React.ReactNode
  icon?: React.ReactNode
  children?: TreeNode[]
  /** 子节点未知（懒加载）时声明 true；箭头照常显示。 */
  hasChildren?: boolean
  disabled?: boolean
  /** 业务数据，拖拽等回调原样带回。 */
  data?: unknown
}

export type TreeSelectionMode = "single" | "multiple"
export type TreeDropPosition = "before" | "after" | "inside"

export interface TreeLabels {
  loading: string
  retry: string
  loadError: string
  collapse: string
  expand: string
  rename: string
  dragHandle: (label: string) => string
}

const defaultLabels: TreeLabels = {
  loading: "加载中…",
  retry: "重试",
  loadError: "加载失败",
  collapse: "折叠",
  expand: "展开",
  rename: "重命名",
  dragHandle: label => `拖动 ${label} 以移动`,
}

export interface TreeRenameOptions {
  enabled?: boolean
  validate?: (value: string, node: TreeNode) => string | null
  onRename: (node: TreeNode, value: string) => void
}

export interface TreeDndOptions {
  reorder?: boolean
  moveInto?: boolean
  canDrop?: (drag: TreeNode, target: TreeNode, position: TreeDropPosition) => boolean
  onMove: (drag: TreeNode, target: TreeNode, position: TreeDropPosition) => void
}

export interface TreeRowContext {
  node: TreeNode
  depth: number
  expanded: boolean
  hasChildren: boolean
  selected: boolean
  active: boolean
  loading: boolean
}

/** 通过 `commandRef` 拿到的命令句柄，供树外的入口（右键菜单项、按钮）驱动树。 */
export interface TreeHandle {
  /** 让 `id` 行（省略为当前活动行）进入原地重命名；`rename.enabled` 没开、行被禁用或不在可见行里时什么都不做。 */
  startRename: (id?: string) => void
}

export interface TreeProps {
  nodes: TreeNode[]
  expandedIds?: string[]
  defaultExpandedIds?: string[]
  onExpandedChange?: (ids: string[]) => void
  selectedIds?: string[]
  defaultSelectedIds?: string[]
  onSelectedChange?: (ids: string[]) => void
  selectionMode?: TreeSelectionMode
  activeId?: string | null
  onActiveChange?: (id: string | null) => void
  /** 叶子行单击或按 Enter 时触发；分组行只切换展开。多选时带 Shift 或平台修饰键的点击只选择，双击只执行一次。 */
  onActivate?: (node: TreeNode) => void
  loadChildren?: (node: TreeNode) => Promise<TreeNode[]>
  onLoadError?: (node: TreeNode, error: unknown) => void
  /** 重命名只走 F2 或 `commandRef.startRename`。 */
  rename?: TreeRenameOptions
  commandRef?: React.Ref<TreeHandle>
  dnd?: TreeDndOptions
  virtual?: boolean | { estimateRowHeight?: number; overscan?: number }
  indentGuides?: boolean
  /** 行高（px）。省略时跟随密度档（令牌 `--size-tree-row`：紧凑 20 / 标准 24 / 宽松 26）；传数值则固定为该值，不随密度变化。 */
  rowHeight?: number
  indent?: number
  renderRow?: (context: TreeRowContext) => React.ReactNode
  labels?: Partial<TreeLabels>
  label?: string
  className?: string
}

interface FlatRow {
  node: TreeNode
  depth: number
  parentId: string | null
  posinset: number
  setsize: number
  hasChildren: boolean
  expanded: boolean
}

// 焦点常驻容器（outline-none），键盘光标靠活动行的内缩环表示：只在容器 :focus-visible 时出现，
// 鼠标点击后不画。行紧贴容器，向外偏移会被 overflow 裁掉，所以用负偏移。
const activeRing = "group-focus-visible/tree:data-active:outline-[1.5px] group-focus-visible/tree:data-active:outline-solid group-focus-visible/tree:data-active:outline-(--ring) group-focus-visible/tree:data-active:outline-offset-[-1.5px]"

// 虚拟行用 transform 固定位置，拖放测量需要保留这段位移。
const virtualRowMeasuring = { draggable: { measure: getClientRect }, droppable: { measure: getClientRect } }

function textOf(label: React.ReactNode): string {
  return typeof label === "string" ? label : ""
}

function childrenOf(node: TreeNode, loaded: Record<string, TreeNode[] | undefined>): TreeNode[] | undefined {
  return node.children ?? loaded[node.id]
}

function hasChildrenOf(node: TreeNode, loaded: Record<string, TreeNode[] | undefined>): boolean {
  const resolved = node.children ?? loaded[node.id]
  if (resolved) return resolved.length > 0
  return node.hasChildren === true
}

function flatten(nodes: TreeNode[], expanded: Set<string>, loaded: Record<string, TreeNode[] | undefined>, depth: number, parentId: string | null, acc: FlatRow[]) {
  nodes.forEach((node, index) => {
    const hasChildren = hasChildrenOf(node, loaded)
    const isExpanded = expanded.has(node.id)
    acc.push({ node, depth, parentId, posinset: index + 1, setsize: nodes.length, hasChildren, expanded: isExpanded })
    if (isExpanded) {
      const children = childrenOf(node, loaded)
      if (children?.length) flatten(children, expanded, loaded, depth + 1, node.id, acc)
    }
  })
}

/** 合并默认文案；内容未变时沿用上一份对象，行组件的 memo 才不会被每次渲染新建的 copy 击穿。 */
function useStableLabels(labels: Partial<TreeLabels> | undefined): TreeLabels {
  const ref = React.useRef<TreeLabels>(defaultLabels)
  const next = { ...defaultLabels, ...labels }
  if ((Object.keys(next) as (keyof TreeLabels)[]).some(key => next[key] !== ref.current[key])) ref.current = next
  return ref.current
}

/**
 * 树视图：可见行列表 + aria-activedescendant（不用 roving tabindex、不渲染嵌套 role="group"）。
 * 普通树按分支裁出展开高度，虚拟树按行定位；焦点常驻容器，行被回收/折叠不丢焦点；层级靠
 * aria-level/aria-posinset/aria-setsize 表达。
 * 分组行上 Enter/单击只切换展开，叶子行上 Enter/单击触发 onActivate；选中跟随键盘光标；
 * 重命名走 F2 或 commandRef.startRename。
 */
function Tree({
  nodes,
  expandedIds,
  defaultExpandedIds,
  onExpandedChange,
  selectedIds,
  defaultSelectedIds,
  onSelectedChange,
  selectionMode = "single",
  activeId: activeIdProp,
  onActiveChange,
  onActivate,
  loadChildren,
  onLoadError,
  rename,
  commandRef,
  dnd,
  virtual,
  indentGuides = true,
  rowHeight: rowHeightProp,
  indent = 12,
  renderRow,
  labels,
  label = "树",
  className,
}: TreeProps) {
  const dir = useDirection()
  const rtl = dir === "rtl"
  const copy = useStableLabels(labels)
  const treeId = React.useId()
  const containerRef = React.useRef<HTMLDivElement>(null)
  // 行高默认读 --size-tree-row 的计算值：行样式与虚拟化估算用同一个数，密度变化后一起更新。
  const tokenRowHeight = useSizeToken(containerRef, "--size-tree-row", 24)
  const rowHeight = rowHeightProp ?? tokenRowHeight
  const rowNodesRef = React.useRef(new Map<string, HTMLElement>())
  const dragging = React.useRef<TreeNode | null>(null)

  const [internalExpanded, setInternalExpanded] = React.useState<string[]>(() => defaultExpandedIds ?? [])
  const [internalSelected, setInternalSelected] = React.useState<string[]>(() => defaultSelectedIds ?? [])
  const [internalActive, setInternalActive] = React.useState<string | null>(null)
  const [loadedChildren, setLoadedChildren] = React.useState<Record<string, TreeNode[] | undefined>>({})
  const [loadState, setLoadState] = React.useState<Record<string, "loading" | { error: unknown } | undefined>>({})
  const [renamingId, setRenamingId] = React.useState<string | null>(null)
  const [renameValue, setRenameValue] = React.useState("")
  const [renameError, setRenameError] = React.useState<string | null>(null)
  const [keyboardMotion, setKeyboardMotion] = React.useState(false)

  const expandedArray = expandedIds ?? internalExpanded
  const expandedSet = React.useMemo(() => new Set(expandedArray), [expandedArray])
  const selectedArray = selectedIds ?? internalSelected
  const selectedSet = React.useMemo(() => new Set(selectedArray), [selectedArray])

  const flatRows = React.useMemo(() => {
    const acc: FlatRow[] = []
    flatten(nodes, expandedSet, loadedChildren, 0, null, acc)
    return acc
  }, [nodes, expandedSet, loadedChildren])

  const rowsById = React.useMemo(() => {
    const map = new Map<string, FlatRow>()
    for (const row of flatRows) map.set(row.node.id, row)
    return map
  }, [flatRows])

  const activeId = activeIdProp !== undefined ? activeIdProp : internalActive
  const resolvedActiveId = activeId && rowsById.has(activeId) ? activeId : (flatRows[0]?.node.id ?? null)

  const loadChildrenRef = React.useRef(loadChildren)
  loadChildrenRef.current = loadChildren
  const onLoadErrorRef = React.useRef(onLoadError)
  onLoadErrorRef.current = onLoadError
  const pendingLoads = React.useRef(new Set<string>())
  const anchorRef = React.useRef<string | null>(null)

  function commitExpanded(next: Set<string>) {
    const ids = [...next]
    if (expandedIds === undefined) setInternalExpanded(ids)
    onExpandedChange?.(ids)
  }

  function commitSelected(ids: string[]) {
    if (selectedIds === undefined) setInternalSelected(ids)
    onSelectedChange?.(ids)
  }

  function setActive(id: string | null) {
    if (activeIdProp === undefined) setInternalActive(id)
    onActiveChange?.(id)
  }

  const loadNode = React.useCallback(async (node: TreeNode) => {
    const loader = loadChildrenRef.current
    if (!loader || pendingLoads.current.has(node.id)) return
    pendingLoads.current.add(node.id)
    setLoadState(state => ({ ...state, [node.id]: "loading" }))
    try {
      const children = await loader(node)
      setLoadedChildren(current => ({ ...current, [node.id]: children }))
      setLoadState(state => { const next = { ...state }; delete next[node.id]; return next })
    } catch (error) {
      setLoadState(state => ({ ...state, [node.id]: { error } }))
      onLoadErrorRef.current?.(node, error)
    } finally {
      pendingLoads.current.delete(node.id)
    }
  }, [])

  const expandedLazyIds = React.useRef(new Set<string>())
  const hasLoader = !!loadChildren
  React.useEffect(() => {
    if (!hasLoader) { expandedLazyIds.current.clear(); return }
    const next = new Set<string>()
    for (const { node, expanded } of flatRows) {
      if (!expanded || !node.hasChildren || childrenOf(node, loadedChildren)) continue
      next.add(node.id)
      // 失败的节点保持重试入口，折叠并重新展开时可以再次请求。
      if (!expandedLazyIds.current.has(node.id)) void loadNode(node)
    }
    expandedLazyIds.current = next
  }, [flatRows, loadedChildren, hasLoader, loadNode])

  function setExpanded(id: string, expand: boolean) {
    setExpandedMany([id], expand)
  }

  // 多个 id 一次提交：逐个调 setExpanded 时每次都基于同一份 expandedSet，后一次会覆盖前一次。
  function setExpandedMany(ids: string[], expand: boolean) {
    if (ids.length === 0) return
    const next = new Set(expandedSet)
    for (const id of ids) {
      if (expand) next.add(id); else next.delete(id)
    }
    commitExpanded(next)
  }

  function toggleExpanded(row: FlatRow) {
    if (!row.hasChildren) return
    setExpanded(row.node.id, !row.expanded)
  }

  function retryLoad(node: TreeNode) {
    void loadNode(node)
  }

  function scrollRowIntoView(id: string) {
    const index = flatRows.findIndex(row => row.node.id === id)
    if (index < 0) return
    // useVirtualRows is always called (count: 0 when virtual is off), so virtualRows itself is
    // never falsy — branch on virtualEnabled, not on the hook result, or the DOM fallback below
    // (needed for non-virtual trees, which is most of them) is permanently dead code.
    if (virtualEnabled) virtualRows.scrollToIndex(index, { align: "auto" })
    else rowNodesRef.current.get(id)?.scrollIntoView({ block: "nearest" })
  }

  /**
   * 键盘光标移动：选中跟随光标（Shift 扩展范围；keepSelection 只移光标，多选下 mod+方向键用）。
   * 禁用行光标可以经过，但不会被选中。
   */
  function moveActive(id: string | null, { extend = false, keepSelection = false }: { extend?: boolean; keepSelection?: boolean } = {}) {
    if (!id) return
    const anchor = anchorRef.current ?? resolvedActiveId
    if (extend && selectionMode === "multiple" && anchor) {
      anchorRef.current = anchor
      selectRange(anchor, id)
    } else {
      anchorRef.current = id
      if (!keepSelection && !rowsById.get(id)?.node.disabled) selectOnly(id)
    }
    setActive(id)
    scrollRowIntoView(id)
  }

  function selectOnly(id: string) {
    if (selectedArray.length === 1 && selectedArray[0] === id) return
    commitSelected([id])
  }

  function selectRange(fromId: string, toId: string) {
    const fromIndex = flatRows.findIndex(row => row.node.id === fromId)
    const toIndex = flatRows.findIndex(row => row.node.id === toId)
    if (fromIndex < 0 || toIndex < 0) return
    const [start, end] = fromIndex <= toIndex ? [fromIndex, toIndex] : [toIndex, fromIndex]
    commitSelected(flatRows.slice(start, end + 1).filter(row => !row.node.disabled).map(row => row.node.id))
  }

  function toggleSelected(id: string) {
    const next = new Set(selectedSet)
    if (next.has(id)) next.delete(id); else next.add(id)
    commitSelected([...next])
  }

  function isModPressed(event: React.MouseEvent | React.KeyboardEvent) {
    return getPlatform() === "mac" ? event.metaKey : event.ctrlKey
  }

  function handleRowClick(row: FlatRow, event: React.MouseEvent) {
    // 双击的第二次点击不重复选择、展开或激活。
    if (row.node.disabled || event.detail > 1) return
    setActive(row.node.id)
    if (selectionMode === "multiple" && event.shiftKey && anchorRef.current) selectRange(anchorRef.current, row.node.id)
    else if (selectionMode === "multiple" && isModPressed(event)) { toggleSelected(row.node.id); anchorRef.current = row.node.id }
    else { commitSelected([row.node.id]); anchorRef.current = row.node.id }
    scrollRowIntoView(row.node.id)
    // 多选时修饰键只用于选择，不展开分组或打开叶子。
    if (selectionMode === "multiple" && (event.shiftKey || isModPressed(event))) return
    if (row.hasChildren) toggleExpanded(row)
    else onActivate?.(row.node)
  }

  // 不 preventDefault：外层的 ContextMenu 照常弹出，只是先让菜单作用于被右键的行。
  function handleRowContextMenu(row: FlatRow) {
    if (row.node.disabled) return
    setActive(row.node.id)
    anchorRef.current = row.node.id
    if (!selectedSet.has(row.node.id)) commitSelected([row.node.id])
  }

  function startRename(row: FlatRow): boolean {
    if (!rename?.enabled || row.node.disabled) return false
    setRenamingId(row.node.id)
    setRenameValue(textOf(row.node.label))
    setRenameError(null)
    return true
  }

  function startRenameById(id: string | undefined) {
    const row = rowsById.get(id ?? resolvedActiveId ?? "")
    if (row && startRename(row)) scrollRowIntoView(row.node.id)
  }

  // 从菜单项触发重命名时，输入框挂载时的 focus() 会被菜单的焦点陷阱挡回去，菜单关闭后焦点又被还给树容器，
  // 输入框就留在编辑态却没有焦点。编辑期间容器自己拿到焦点（不是点了别处——那会先让输入框失焦提交）时还给输入框。
  function refocusRenameInput() {
    const input = containerRef.current?.querySelector<HTMLInputElement>('[role="treeitem"] input')
    input?.focus({ preventScroll: true })
    input?.select()
  }

  function cancelRename() {
    setRenamingId(null)
    setRenameError(null)
    requestAnimationFrame(() => containerRef.current?.focus({ preventScroll: true }))
  }

  function commitRename(row: FlatRow) {
    const validate = rename?.validate
    const error = validate ? validate(renameValue, row.node) : null
    if (error) { setRenameError(error); return }
    rename?.onRename(row.node, renameValue)
    setRenamingId(null)
    setRenameError(null)
    setActive(row.node.id)
    requestAnimationFrame(() => containerRef.current?.focus({ preventScroll: true }))
  }

  const typeaheadRef = React.useRef({ buffer: "", timer: 0 as unknown as ReturnType<typeof setTimeout> })

  function handleTypeahead(char: string) {
    const state = typeaheadRef.current
    window.clearTimeout(state.timer)
    state.buffer += char.toLowerCase()
    state.timer = setTimeout(() => { state.buffer = "" }, 500)
    const activeIndex = flatRows.findIndex(row => row.node.id === resolvedActiveId)
    const order = [...flatRows.slice(activeIndex + 1), ...flatRows.slice(0, activeIndex + 1)]
    const match = order.find(row => !row.node.disabled && textOf(row.node.label).toLowerCase().startsWith(state.buffer))
    if (match) moveActive(match.node.id)
  }

  function expandSiblings(row: FlatRow) {
    setExpandedMany(flatRows.filter(sibling => sibling.parentId === row.parentId && sibling.hasChildren && !sibling.expanded).map(sibling => sibling.node.id), true)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    // 拖动期间由键盘传感器处理方向键，避免树的活动行跟着移动。
    if (renamingId || dragging.current || event.defaultPrevented) return
    setKeyboardMotion(true)
    const activeIndex = flatRows.findIndex(row => row.node.id === resolvedActiveId)
    const activeRow = activeIndex >= 0 ? flatRows[activeIndex] : undefined
    const forward = rtl ? "ArrowLeft" : "ArrowRight"
    const backward = rtl ? "ArrowRight" : "ArrowLeft"

    const moveOptions = { extend: event.shiftKey, keepSelection: selectionMode === "multiple" && isModPressed(event) }
    if (event.key === "ArrowDown") { event.preventDefault(); const next = flatRows[activeIndex + 1]; if (next) moveActive(next.node.id, moveOptions); return }
    if (event.key === "ArrowUp") { event.preventDefault(); const next = flatRows[activeIndex - 1]; if (next) moveActive(next.node.id, moveOptions); return }
    if (event.key === "Home") { event.preventDefault(); const first = flatRows[0]; if (first) moveActive(first.node.id, moveOptions); return }
    if (event.key === "End") { event.preventDefault(); const last = flatRows[flatRows.length - 1]; if (last) moveActive(last.node.id, moveOptions); return }
    if (event.key === forward) {
      event.preventDefault()
      if (!activeRow) return
      if (activeRow.hasChildren && !activeRow.expanded) setExpanded(activeRow.node.id, true)
      else if (activeRow.expanded) { const child = flatRows[activeIndex + 1]; if (child?.parentId === activeRow.node.id) moveActive(child.node.id) }
      return
    }
    if (event.key === backward) {
      event.preventDefault()
      if (!activeRow) return
      if (activeRow.expanded) setExpanded(activeRow.node.id, false)
      else if (activeRow.parentId) moveActive(activeRow.parentId)
      return
    }
    if (event.key === "*") { event.preventDefault(); if (activeRow) expandSiblings(activeRow); return }
    if (event.key === "Enter") {
      event.preventDefault()
      // 与单击一致：分组行只切换展开，叶子行才“打开”。
      if (activeRow && !activeRow.node.disabled) { if (activeRow.hasChildren) toggleExpanded(activeRow); else onActivate?.(activeRow.node) }
      return
    }
    if (event.key === "F2") { event.preventDefault(); if (activeRow) startRename(activeRow); return }
    if (event.key === " ") {
      event.preventDefault()
      if (!activeRow || activeRow.node.disabled) return
      if (selectionMode === "multiple") { toggleSelected(activeRow.node.id); anchorRef.current = activeRow.node.id }
      else { commitSelected([activeRow.node.id]); anchorRef.current = activeRow.node.id }
      return
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) { handleTypeahead(event.key) }
  }

  const virtualConfig = typeof virtual === "object" ? virtual : undefined
  const virtualEnabled = !!virtual
  const getRowKey = React.useCallback((index: number) => flatRows[index]?.node.id ?? index, [flatRows])
  const virtualRows = useVirtualRows({
    count: virtualEnabled ? flatRows.length : 0,
    getScrollElement: () => containerRef.current,
    estimateRowHeight: virtualConfig?.estimateRowHeight ?? rowHeight,
    overscan: virtualConfig?.overscan ?? 8,
    getItemKey: getRowKey,
  })

  // A caller driving `activeId` externally can point it at a row outside the currently rendered/
  // overscanned window; without this, aria-activedescendant would reference a DOM id that isn't
  // mounted. moveActive/handleRowClick already call scrollRowIntoView for the internal paths, but
  // nothing reacted to the controlled prop itself.
  React.useEffect(() => {
    if (activeIdProp === undefined || activeIdProp === null) return
    scrollRowIntoView(activeIdProp)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdProp])

  const flatRowsRef = React.useRef(flatRows)
  flatRowsRef.current = flatRows
  // 从当前命中的行继续移动，拖动中的活动节点始终是起点。
  const treeCoordinateGetter = React.useCallback<KeyboardCoordinateGetter>((event, { active, context }) => {
    if (event.code !== "ArrowUp" && event.code !== "ArrowDown") return undefined
    const rows = flatRowsRef.current
    const activeIndex = rows.findIndex(row => row.node.id === (context.over?.id ?? active))
    if (activeIndex < 0) return undefined
    const targetRow = rows[event.code === "ArrowUp" ? activeIndex - 1 : activeIndex + 1]
    if (!targetRow) return undefined
    // 拾起后的首次测量可能尚未完成，此时直接读取行节点。
    const rect = context.droppableRects.get(targetRow.node.id) ?? rowNodesRef.current.get(targetRow.node.id)?.getBoundingClientRect()
    if (!rect) return undefined
    event.preventDefault()
    const height = context.collisionRect?.height ?? rect.height
    return { x: rect.left, y: rect.top + (rect.height - height) / 2 }
  }, [])

  const dndEnabled = !!dnd
  const dndPositions = React.useMemo<Insertion[]>(() => {
    const positions: Insertion[] = []
    if (dnd?.reorder) { positions.push("before", "after") }
    if (dnd?.moveInto) positions.push("inside")
    return positions.length ? positions : ["inside"]
  }, [dnd?.reorder, dnd?.moveInto])
  function isDropForbidden(dragId: string, targetId: string) {
    if (dragId === targetId) return true
    let cursor = rowsById.get(targetId)
    while (cursor) {
      if (cursor.node.id === dragId) return true
      cursor = cursor.parentId ? rowsById.get(cursor.parentId) : undefined
    }
    return false
  }

  function handleDragEnd(event: DragEndEvent) {
    const dragNode = dragging.current
    dragging.current = null
    const overId = event.over?.id
    if (!dragNode || typeof overId !== "string") return
    const targetRow = rowsById.get(overId)
    if (!targetRow || isDropForbidden(dragNode.id, overId)) return
    const position = getDropInsertion(event, dndPositions)
    if (!position) return
    if (dnd?.canDrop && !dnd.canDrop(dragNode, targetRow.node, position)) return
    dnd?.onMove(dragNode, targetRow.node, position)
  }

  // 传给行的回调必须稳定，行组件的 React.memo 才有意义：行 id 作参数，处理函数每次渲染写进 ref，
  // 稳定包装在事件触发时读最新的那份。这样选中/活动行变化只会重渲染受影响的行。
  const rowHandlersRef = React.useRef<RowHandlers>(null as unknown as RowHandlers)
  rowHandlersRef.current = {
    click: (id, event) => { const row = rowsById.get(id); if (row) handleRowClick(row, event) },
    toggleExpand: id => { const row = rowsById.get(id); if (row) toggleExpanded(row) },
    retry: id => { const row = rowsById.get(id); if (row) retryLoad(row.node) },
    contextMenu: id => { const row = rowsById.get(id); if (row) handleRowContextMenu(row) },
    startRenameById,
    commitRename: id => { const row = rowsById.get(id); if (row) commitRename(row) },
    cancelRename,
    autoExpand: id => { const row = rowsById.get(id); if (row?.hasChildren && !row.expanded) setExpanded(id, true) },
    canAcceptDrop: (target, position) => {
      const dragNode = dragging.current
      if (!dragNode || isDropForbidden(dragNode.id, target.id)) return false
      const canDrop = dnd?.canDrop
      if (!canDrop) return true
      return canDrop(dragNode, target, position)
    },
  }
  React.useImperativeHandle(commandRef, () => ({
    startRename: id => rowHandlersRef.current.startRenameById(id),
  }), [])

  const rowActions = React.useMemo<RowActions>(() => ({
    onClick: (id, event) => rowHandlersRef.current.click(id, event),
    onToggleExpand: id => rowHandlersRef.current.toggleExpand(id),
    onRetry: id => rowHandlersRef.current.retry(id),
    onContextMenu: id => rowHandlersRef.current.contextMenu(id),
    onRenameCommit: id => rowHandlersRef.current.commitRename(id),
    onRenameCancel: () => rowHandlersRef.current.cancelRename(),
    onAutoExpand: id => rowHandlersRef.current.autoExpand(id),
    canAcceptDrop: (target, position) => rowHandlersRef.current.canAcceptDrop(target, position),
    registerNode: (id, node) => { if (node) rowNodesRef.current.set(id, node); else rowNodesRef.current.delete(id) },
  }), [])

  function renderRowItem(row: FlatRow, virtualItem?: { start: number; size: number }) {
    const id = row.node.id
    const renaming = renamingId === id
    return <TreeRow
      key={id}
      treeId={treeId}
      row={row}
      rtl={rtl}
      indent={indent}
      indentGuides={indentGuides}
      rowHeight={rowHeight}
      virtualStart={virtualItem?.start}
      virtualSize={virtualItem?.size}
      active={id === resolvedActiveId}
      selected={selectedSet.has(id)}
      loading={loadState[id] === "loading"}
      loadError={(loadState[id] as { error: unknown } | undefined)?.error}
      renaming={renaming}
      // 改名输入态只下发给正在改名的行，输入时不会牵动其他行。
      renameValue={renaming ? renameValue : ""}
      renameError={renaming ? renameError : null}
      onRenameValueChange={setRenameValue}
      actions={rowActions}
      copy={copy}
      renderRow={renderRow}
      dndEnabled={dndEnabled}
      dndPositions={dndPositions}
    />
  }

  const treeNode = (
    <div
      ref={containerRef}
      id={treeId}
      role="tree"
      dir={dir}
      data-motion={keyboardMotion ? "instant" : undefined}
      aria-label={label}
      aria-multiselectable={selectionMode === "multiple" || undefined}
      tabIndex={flatRows.length ? 0 : -1}
      aria-activedescendant={resolvedActiveId ? `${treeId}-${resolvedActiveId}` : undefined}
      onKeyDown={handleKeyDown}
      onPointerDownCapture={() => setKeyboardMotion(false)}
      onFocus={event => { if (renamingId && event.target === event.currentTarget) refocusRenameInput() }}
      className={cn("group/tree relative overflow-auto text-xs outline-none", keyboardMotion && "[--motion-quick-in:0ms]", className)}
      style={virtualEnabled ? { maxHeight: 320 } : undefined}
    >
      {virtualEnabled ? (
        <div style={{ height: virtualRows.totalSize, position: "relative" }}>
          {virtualRows.items.map(item => {
            const row = flatRows[item.index]
            return row ? renderRowItem(row, item) : null
          })}
        </div>
      ) : <TreeBranchRows nodes={nodes} rowsById={rowsById} expanded={expandedSet} loaded={loadedChildren} depth={0} parentId={null} renderRow={renderRowItem} />}
    </div>
  )

  // 行内的拖拽 hooks（useDraggable/useDroppable/useDndMonitor）都要求 DndContext 祖先，且每行
  // 挂载都会向 DndContext 派发注册；所以只有传了 dnd 才包 DragProvider 并渲染可拖拽行，
  // 否则就是不带任何 dnd-kit 开销的普通行。
  if (!dndEnabled) return treeNode
  return <DragProvider onDragStart={({ active }) => { dragging.current = rowsById.get(String(active.id))?.node ?? null }}
    onDragCancel={() => { dragging.current = null }} onDragEnd={handleDragEnd} coordinateGetter={treeCoordinateGetter}
    measuring={virtualEnabled ? virtualRowMeasuring : undefined}>
    {treeNode}
    <DragPreview>{() => {
      const node = dragging.current
      return node ? <>{node.icon}<span>{node.label}</span></> : null
    }}</DragPreview>
  </DragProvider>
}

interface TreeBranchRowsProps {
  /** 当前分支的直接子节点。 */
  nodes: TreeNode[]
  /** 当前可见行；收起期间保留的后代按节点数据补齐。 */
  rowsById: Map<string, FlatRow>
  /** 已展开节点的标识集合。 */
  expanded: Set<string>
  /** 懒加载返回的子节点。 */
  loaded: Record<string, TreeNode[] | undefined>
  /** 当前层级，从零开始。 */
  depth: number
  /** 当前分支的父节点标识。 */
  parentId: string | null
  /** 接收一条行记录，返回行界面。 */
  renderRow: (row: FlatRow) => React.ReactNode
}

/** 返回当前分支的行；折叠内容只在展开和退出期间挂载，收起时立即退出交互与无障碍树。 */
function TreeBranchRows({ nodes, rowsById, expanded, loaded, depth, parentId, renderRow }: TreeBranchRowsProps) {
  return nodes.map((node, index) => {
    const row = rowsById.get(node.id) ?? {
      node, depth, parentId, posinset: index + 1, setsize: nodes.length,
      hasChildren: hasChildrenOf(node, loaded), expanded: expanded.has(node.id),
    }
    if (!row.hasChildren) return renderRow(row)
    return <CollapsiblePrimitive.Root key={node.id} open={row.expanded} data-slot="tree-branch">
      {renderRow(row)}
      {/* 空分支也保留网格盒，首次展开才能从零高度过渡。 */}
      <div data-slot="tree-children" className={cn(
        "gan-fold [--motion-standard-in:120ms] [--motion-standard-out:80ms]",
        "motion-reduce:[--motion-standard-in:0ms] motion-reduce:[--motion-standard-out:0ms]",
        "group-data-[motion=instant]/tree:[--motion-standard-in:0ms] group-data-[motion=instant]/tree:[--motion-standard-out:0ms]",
      )} style={{ display: "grid" }}>
        <CollapsiblePrimitive.Content aria-hidden={!row.expanded} inert={!row.expanded} className="min-h-0 overflow-hidden">
          <TreeBranchRows nodes={childrenOf(node, loaded) ?? []} rowsById={rowsById} expanded={expanded} loaded={loaded} depth={depth + 1} parentId={node.id} renderRow={renderRow} />
        </CollapsiblePrimitive.Content>
      </div>
    </CollapsiblePrimitive.Root>
  })
}

/** 传给行的稳定回调集合（行 id 作参数），整个 Tree 生命周期内引用不变。 */
interface RowActions {
  onClick: (id: string, event: React.MouseEvent) => void
  onContextMenu: (id: string) => void
  onToggleExpand: (id: string) => void
  onRetry: (id: string) => void
  onRenameCommit: (id: string) => void
  onRenameCancel: () => void
  onAutoExpand: (id: string) => void
  /** 拖拽项能否放到目标行上（含禁止落入自身/后代与 canDrop 判定）。 */
  canAcceptDrop: (target: TreeNode, position: Insertion) => boolean
  registerNode: (id: string, node: HTMLElement | null) => void
}

interface RowHandlers {
  click: (id: string, event: React.MouseEvent) => void
  contextMenu: (id: string) => void
  toggleExpand: (id: string) => void
  retry: (id: string) => void
  startRenameById: (id: string | undefined) => void
  commitRename: (id: string) => void
  cancelRename: () => void
  autoExpand: (id: string) => void
  canAcceptDrop: (target: TreeNode, position: Insertion) => boolean
}

interface TreeRowProps {
  treeId: string
  row: FlatRow
  rtl: boolean
  indent: number
  indentGuides: boolean
  rowHeight: number
  /** 虚拟化时的绝对定位参数；用数值而不是 style 对象，才不会每次渲染击穿 memo。 */
  virtualStart?: number
  virtualSize?: number
  active: boolean
  selected: boolean
  loading: boolean
  loadError: unknown
  renaming: boolean
  renameValue: string
  renameError: string | null
  onRenameValueChange: (value: string) => void
  actions: RowActions
  copy: TreeLabels
  renderRow?: (context: TreeRowContext) => React.ReactNode
  dndEnabled: boolean
  dndPositions: Insertion[]
}

/** 可拖拽行额外交给视图的 dnd 绑定。 */
interface RowDnd {
  setActivatorNodeRef: UseDragHandleResult["setActivatorNodeRef"]
  attributes: UseDragHandleResult["attributes"]
  listeners: UseDragHandleResult["listeners"]
  dropProps: UseDropTargetResult["dropProps"]
}

/** 行组件：memo 之后只有自己的 props 变化才重渲染；传了 dnd 才走带拖拽 hooks 的分支。 */
const TreeRow = React.memo(function TreeRow(props: TreeRowProps) {
  return props.dndEnabled ? <DraggableTreeRow {...props} /> : <PlainTreeRow {...props} />
})

function PlainTreeRow(props: TreeRowProps) {
  const { registerNode } = props.actions
  const id = props.row.node.id
  const setNodeRef = React.useCallback((element: HTMLElement | null) => registerNode(id, element), [registerNode, id])
  return <TreeRowView {...props} setNodeRef={setNodeRef} />
}

function DraggableTreeRow(props: TreeRowProps) {
  const { row, dndPositions, actions } = props
  const { node, hasChildren, expanded } = row
  const { registerNode, onAutoExpand, canAcceptDrop } = actions
  const autoExpandTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const dragHandle = useDragHandle({ id: node.id, data: { node }, disabled: node.disabled })
  const dropTarget = useDropTarget({
    id: node.id,
    data: { node },
    positions: dndPositions,
    accepts: (_, position) => canAcceptDrop(node, position),
  })

  React.useEffect(() => {
    if (dropTarget.isOver && !dropTarget.isInvalid && hasChildren && !expanded) {
      autoExpandTimer.current = setTimeout(() => onAutoExpand(node.id), 600)
    }
    return () => clearTimeout(autoExpandTimer.current)
  }, [dropTarget.isOver, dropTarget.isInvalid, hasChildren, expanded, onAutoExpand, node.id])

  const dragSetNodeRef = dragHandle.setNodeRef
  const dropSetNodeRef = dropTarget.setNodeRef
  const setNodeRef = React.useCallback((element: HTMLElement | null) => {
    registerNode(node.id, element)
    dragSetNodeRef(element)
    dropSetNodeRef(element)
  }, [registerNode, node.id, dragSetNodeRef, dropSetNodeRef])

  const dnd: RowDnd = {
    setActivatorNodeRef: dragHandle.setActivatorNodeRef,
    attributes: dragHandle.attributes,
    listeners: dragHandle.listeners,
    dropProps: dropTarget.dropProps,
  }
  return <TreeRowView {...props} setNodeRef={setNodeRef} dnd={dnd} />
}

function TreeRowView({
  treeId, row, rtl, indent, indentGuides, rowHeight, virtualStart, virtualSize, active, selected, loading, loadError,
  renaming, renameValue, renameError, onRenameValueChange, actions, copy, renderRow, setNodeRef, dnd,
}: TreeRowProps & { setNodeRef: (element: HTMLElement | null) => void; dnd?: RowDnd }) {
  const { node, depth, hasChildren, expanded, posinset, setsize } = row
  const { onClick, onContextMenu, onToggleExpand, onRetry, onRenameCommit, onRenameCancel } = actions
  const renameInputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => { if (renaming) { renameInputRef.current?.focus(); renameInputRef.current?.select() } }, [renaming])

  const rowId = `${treeId}-${node.id}`
  const inset = depth * indent + 6
  const virtualStyle: React.CSSProperties | undefined = virtualStart === undefined ? undefined
    : { position: "absolute", insetInlineStart: 0, insetInlineEnd: 0, top: 0, transform: `translateY(${virtualStart}px)`, height: virtualSize }

  const context: TreeRowContext = { node, depth, expanded, hasChildren, selected, active, loading }

  return <div
    id={rowId}
    ref={setNodeRef}
    role="treeitem"
    aria-level={depth + 1}
    aria-posinset={posinset}
    aria-setsize={setsize}
    aria-expanded={hasChildren ? expanded : undefined}
    aria-selected={selected}
    aria-disabled={node.disabled || undefined}
    data-active={active || undefined}
    data-depth={depth}
    data-loading={loading || undefined}
    {...dnd?.dropProps}
    style={{ height: rowHeight, paddingInlineStart: inset, ...virtualStyle }}
    className={cn(
      "group/tree-row relative flex cursor-default select-none items-center gap-(--space-xs) pe-(--space-md) text-foreground",
      // 选中贯通整行、不加圆角，并在逻辑起始边留一条 2px 标记，与 Table 选中行同一套语言。
      "before:pointer-events-none before:absolute before:inset-y-0 before:start-0 before:w-[2px] before:content-['']",
      selected ? "bg-(--state-selected) text-(--state-selected-foreground) before:bg-(--state-selected-marker)" : "hover:bg-(--state-hover)",
      activeRing,
      node.disabled && "pointer-events-none opacity-(--state-disabled-opacity)",
    )}
    onClick={event => onClick(node.id, event)}
    onContextMenu={() => onContextMenu(node.id)}
  >

    {indentGuides && Array.from({ length: depth }, (_, level) => (
      <span key={level} aria-hidden="true" className="absolute top-0 bottom-0 w-0 border-s border-line" style={{ insetInlineStart: level * indent + 6 }} />
    ))}

    {dnd && <button
      type="button"
      aria-label={copy.dragHandle(textOf(node.label))}
      className="flex size-3.5 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground/0 group-hover/tree-row:text-muted-foreground focus-visible:text-foreground active:cursor-grabbing"
      ref={dnd.setActivatorNodeRef}
      {...dnd.attributes}
      {...dnd.listeners}
      tabIndex={active ? 0 : -1}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    ><svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor" aria-hidden="true"><circle cx="5" cy="4" r="1.1" /><circle cx="5" cy="8" r="1.1" /><circle cx="5" cy="12" r="1.1" /><circle cx="11" cy="4" r="1.1" /><circle cx="11" cy="8" r="1.1" /><circle cx="11" cy="12" r="1.1" /></svg></button>}

    {loading ? <Spinner decorative className="size-3 shrink-0" /> : hasChildren ? (
      <button
        type="button"
        tabIndex={-1}
        aria-label={expanded ? copy.collapse : copy.expand}
        onClick={event => { event.stopPropagation(); onToggleExpand(node.id) }}
        onDoubleClick={event => event.stopPropagation()}
        className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
      ><ChevronRight aria-hidden="true" className={cn("size-3 transition-transform duration-(--motion-quick-in) ease-(--motion-ease) motion-reduce:transition-none", expanded && "rotate-90", rtl && !expanded && "rotate-180")} /></button>
    ) : <span className="size-3.5 shrink-0" aria-hidden="true" />}

    {loadError !== undefined ? (
      <span className="flex min-w-0 flex-1 items-center gap-(--space-sm)">
        {node.icon && <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground group-aria-selected/tree-row:text-(--state-selected-foreground) [&_svg]:size-3.5">{node.icon}</span>}
        <span className="min-w-0 flex-1 truncate">{node.label}</span>
        <span className="shrink-0 truncate text-destructive">{copy.loadError}</span>
        <button type="button" onClick={event => { event.stopPropagation(); onRetry(node.id) }} onDoubleClick={event => event.stopPropagation()} className="inline-flex shrink-0 items-center gap-1 text-destructive underline underline-offset-2"><RotateCcw aria-hidden="true" className="size-3" />{copy.retry}</button>
      </span>
    ) : renaming ? (
      <span className="flex min-w-0 flex-1 flex-col">
        <input
          ref={renameInputRef}
          data-slot="input"
          aria-label={copy.rename}
          aria-invalid={!!renameError}
          value={renameValue}
          onClick={event => event.stopPropagation()}
          onDoubleClick={event => event.stopPropagation()}
          // 输入框里右键应是原生的编辑菜单，不能冒泡去弹外层的树菜单（它会抢走焦点并触发失焦提交）。
          onContextMenu={event => event.stopPropagation()}
          onChange={event => onRenameValueChange(event.target.value)}
          onKeyDown={event => {
            event.stopPropagation()
            if (event.key === "Enter") { event.preventDefault(); onRenameCommit(node.id) }
            else if (event.key === "Escape") { event.preventDefault(); onRenameCancel() }
          }}
          onBlur={() => onRenameCommit(node.id)}
          className={cn(inputSurface, "h-(--size-control-xs) px-1 text-small")}
        />
        {renameError && <span role="alert" className="mt-0.5 text-caption text-destructive">{renameError}</span>}
      </span>
    ) : renderRow ? renderRow(context) : <>
      {node.icon && <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground group-aria-selected/tree-row:text-(--state-selected-foreground) [&_svg]:size-3.5">{node.icon}</span>}
      <span className="min-w-0 flex-1 truncate">{node.label}</span>
    </>}
  </div>
}

export { Tree }
