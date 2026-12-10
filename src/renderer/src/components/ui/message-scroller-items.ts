// Internal to MessageScroller (not exported from the package entry): everything items mode adds on
// top of the shared scroller core — data-derived turns, virtualizer wiring, index-based commands,
// prepend anchoring and follow-the-end. Scroll state, programmatic-scroll bookkeeping and the DOM
// mode stay in message-scroller.tsx and reach this hook through `ItemsHost`.
import * as React from "react"
import { resolveScrollBehavior } from "@/lib/scroll"
import { useVirtualRows } from "@/hooks/use-virtual-rows"
import type {
  MessageScrollerAnchorRole,
  MessageScrollerCommandResult,
  MessageScrollerDirection,
  MessageScrollerInitialPosition,
  MessageScrollerScrollOptions,
  MessageScrollerScrollState,
  MessageScrollerTurn,
} from "./message-scroller"

interface ItemsHost {
  viewportRef: React.RefObject<HTMLDivElement | null>
  contentRef: React.RefObject<HTMLDivElement | null>
  followRef: React.RefObject<boolean>
  programmaticRef: React.RefObject<boolean>
  bottomThresholdRef: React.RefObject<number>
  previousContextPeekRef: React.RefObject<number>
  readDirection: (scrollTop: number, commit: boolean) => MessageScrollerDirection
  beginProgrammaticScroll: () => number
  endProgrammaticScroll: (token: number) => void
  setFollowing: (next: boolean) => void
  finishCommand: (result: MessageScrollerCommandResult) => MessageScrollerCommandResult
  syncAtBottom: (viewport: HTMLDivElement) => boolean
  scheduleStateUpdate: () => void
}

interface ItemsOptions<T> {
  items: readonly T[] | undefined
  getItemKey?: (item: T, index: number) => string
  getItemMessageId?: (item: T, index: number) => string | undefined
  getItemRole?: (item: T, index: number) => string | undefined
  estimateItemHeight: number
  turnAnchorRole: MessageScrollerAnchorRole
  /** 是否有调用方订阅轮次或滚动状态。 */
  observesTurns: boolean
  initialPosition: MessageScrollerInitialPosition
  bottomThreshold: number
}

// virtualizer.scrollToIndex/scrollBy are fire-and-forget; wait for the browser's scrollend (or a
// timeout fallback) so command Promises still resolve once the jump has settled.
function waitForScrollEnd(viewport: HTMLDivElement, behavior: ScrollBehavior) {
  if (behavior !== "smooth") return Promise.resolve()
  return new Promise<void>(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      viewport.removeEventListener("scrollend", finish)
      resolve()
    }
    viewport.addEventListener("scrollend", finish)
    timer = setTimeout(finish, 700)
  })
}

function useMessageScrollerItems<T>(options: ItemsOptions<T>, host: ItemsHost) {
  const { items, getItemKey, getItemMessageId, getItemRole, estimateItemHeight, turnAnchorRole, observesTurns, initialPosition, bottomThreshold } = options
  const itemsMode = items !== undefined
  const itemsRef = React.useRef(items)
  itemsRef.current = items
  const getItemKeyRef = React.useRef(getItemKey)
  getItemKeyRef.current = getItemKey
  const getItemMessageIdRef = React.useRef(getItemMessageId)
  getItemMessageIdRef.current = getItemMessageId

  // 只有键序改变才更新虚拟器的位置映射。只改一条消息的正文时可以沿用尺寸缓存。
  const previousKeys = React.useRef<{ items: typeof items; getKey: typeof getItemKey; keys: string[] | undefined } | null>(null)
  const keys = React.useMemo(() => {
    const getKey = getItemKey
    if (!items || !getKey) return undefined
    const previous = previousKeys.current
    const next = items.map((item, index) => previous?.getKey === getKey && previous.keys && index < previous.keys.length && previous.items?.[index] === item
      ? previous.keys[index]
      : getKey(item, index))
    const oldKeys = previous?.keys
    return oldKeys?.length === next.length && next.every((key, index) => key === oldKeys[index]) ? oldKeys : next
  }, [items, getItemKey])
  React.useLayoutEffect(() => { previousKeys.current = { items, getKey: getItemKey, keys } }, [items, getItemKey, keys])
  const keyAt = React.useCallback((index: number) => keys?.[index] ?? index, [keys])

  // 普通跟随滚动只依赖虚拟器的行键。轮次订阅和跳转命令首次需要索引时才建立。
  function buildTurns(list: readonly T[] | undefined, getMessageId: typeof getItemMessageId, getRole: typeof getItemRole) {
    const anchors: { turn: MessageScrollerTurn; index: number }[] = []
    const anchorByIndex = new Map<number, MessageScrollerTurn>()
    const messageIndex = new Map<string, number>()
    let anchorIndex = 0
    list?.forEach((item, index) => {
      const messageId = getMessageId?.(item, index)
      if (messageId !== undefined) messageIndex.set(messageId, index)
      const role = getRole?.(item, index) ?? null
      if (turnAnchorRole !== "none" && role === turnAnchorRole) {
        const turnId = messageId ?? `turn-${anchorIndex}`
        const turn: MessageScrollerTurn = { id: turnId, messageId: messageId ?? null, role, index: anchorIndex }
        anchors.push({ turn, index })
        anchorByIndex.set(index, turn)
        anchorIndex += 1
      }
    })
    return { anchors, anchorByIndex, messageIndex }
  }
  const previousTurns = React.useRef<{
    list: readonly T[]; role: MessageScrollerAnchorRole
    getId: typeof getItemMessageId; getRole: typeof getItemRole
    index: ReturnType<typeof buildTurns>
  } | null>(null)
  const readTurns = React.useMemo(() => {
    let cache: ReturnType<typeof buildTurns> | undefined
    const getId = getItemMessageId, getRole = getItemRole
    return () => {
      if (cache) return cache
      const prev = previousTurns.current
      // 调用方复用读取函数时，只校验同一位置上替换过的记录；任何轮次或标识变化都重建索引。
      const unchanged = prev && items && prev.list.length === items.length && prev.role === turnAnchorRole
        && prev.getId === getId && prev.getRole === getRole
        && items.every((item, index) => {
          const old = prev.list[index]
          return Object.is(old, item) || (getId?.(old, index) === getId?.(item, index) && getRole?.(old, index) === getRole?.(item, index))
        })
      cache = unchanged ? prev.index : buildTurns(items, getId, getRole)
      previousTurns.current = items && observesTurns ? { list: items, role: turnAnchorRole, getId, getRole, index: cache } : null
      return cache
    }
  }, [items, turnAnchorRole, observesTurns, getItemMessageId, getItemRole])
  React.useLayoutEffect(() => {
    if (!observesTurns || !items?.length) previousTurns.current = null
  }, [items, observesTurns])
  const readTurnsRef = React.useRef(readTurns)
  readTurnsRef.current = readTurns

  const getScrollElement = React.useCallback(() => host.viewportRef.current, [host.viewportRef])
  const virtualRows = useVirtualRows({
    count: items?.length ?? 0,
    getScrollElement,
    estimateRowHeight: estimateItemHeight,
    dynamic: true,
    getItemKey: keyAt,
  })
  const virtualRowsRef = React.useRef(virtualRows)
  virtualRowsRef.current = virtualRows

  // Counterpart of the DOM mode's prependAnchorRef: remembers which item key sits at the top of the
  // viewport (and its pixel offset) so a prepend/append while not following can be compensated by
  // looking that key up again and restoring the same offset, instead of reading a DOM rect.
  const anchorKeyRef = React.useRef<string | number | null>(null)
  const anchorIndexRef = React.useRef(-1)
  const anchorOffsetRef = React.useRef(0)
  const initialRef = React.useRef(false)
  // The items identity/length the anchor was last reconciled against: positions only need
  // restoring when the list itself changed, not on every scroll- or measurement-driven render
  // (virtual-core already compensates size changes above the fold on its own).
  const reconciledItemsRef = React.useRef<readonly T[] | undefined>(undefined)
  const reconciledLengthRef = React.useRef(-1)

  function rememberAnchor() {
    const viewport = host.viewportRef.current
    const getKey = getItemKeyRef.current
    const list = itemsRef.current
    if (!viewport || !getKey || !list) { anchorKeyRef.current = null; return }
    const rows = virtualRowsRef.current.items
    const visible = rows.find(entry => entry.start - viewport.scrollTop >= -1) ?? rows[rows.length - 1]
    const item = visible ? list[visible.index] : undefined
    if (!visible || item === undefined) { anchorKeyRef.current = null; return }
    anchorKeyRef.current = getKey(item, visible.index)
    anchorIndexRef.current = visible.index
    anchorOffsetRef.current = visible.start - viewport.scrollTop
  }

  function stickToEnd(viewport: HTMLDivElement) {
    // scrollTop clamps to the real maximum, so compare against that, not totalSize.
    if (viewport.scrollTop < viewport.scrollHeight - viewport.clientHeight - 0.5) viewport.scrollTop = virtualRowsRef.current.totalSize
  }

  function restoreAnchor(viewport: HTMLDivElement) {
    const key = anchorKeyRef.current
    if (key === null) return
    if (!keys || typeof key !== "string") return
    const lastIndex = anchorIndexRef.current
    const index = keys[lastIndex] === key ? lastIndex : keys.indexOf(key)
    if (index < 0) return
    // Use the layout-wide offset, not the currently-rendered/overscanned rows: a prepend typically
    // shifts the anchor well outside the stale (pre-scroll) viewport.
    const offset = virtualRowsRef.current.getOffsetForIndex(index)
    if (offset === undefined) return
    const top = Math.max(0, offset - anchorOffsetRef.current)
    if (Math.abs(viewport.scrollTop - top) > 0.5) viewport.scrollTop = top
  }

  function publish(viewport: HTMLDivElement) {
    host.syncAtBottom(viewport)
    host.scheduleStateUpdate()
  }

  // After every React commit: keep the end pinned while following, otherwise re-find the anchor
  // only if the list changed.
  function applyCommit() {
    const viewport = host.viewportRef.current
    if (!viewport || host.programmaticRef.current) return
    const length = items?.length ?? 0
    const listChanged = reconciledItemsRef.current !== items || reconciledLengthRef.current !== length
    reconciledItemsRef.current = items
    reconciledLengthRef.current = length
    if (host.followRef.current) stickToEnd(viewport)
    else if (listChanged) restoreAnchor(viewport)
    rememberAnchor()
    publish(viewport)
  }

  // Streamed row growth or a viewport resize: only the live edge needs pinning here. A reader
  // paused above it is already held by virtual-core's own above-the-fold size compensation, and
  // list changes are handled by applyCommit, so there is nothing left to restore.
  function applyResize() {
    const viewport = host.viewportRef.current
    if (!viewport || host.programmaticRef.current) return
    if (host.followRef.current) stickToEnd(viewport)
    publish(viewport)
  }

  function positionInitial() {
    const viewport = host.viewportRef.current
    if (!viewport) return
    reconciledItemsRef.current = items
    reconciledLengthRef.current = items?.length ?? 0
    if (initialPosition === "end") viewport.scrollTop = virtualRowsRef.current.totalSize
    else if (initialPosition === "start") viewport.scrollTop = 0
    else {
      const anchors = readTurnsRef.current().anchors
      const latest = anchors[anchors.length - 1]
      if (latest) {
        virtualRowsRef.current.scrollToIndex(latest.index, { align: "start" })
        const peek = Math.max(0, host.previousContextPeekRef.current)
        if (peek > 0) viewport.scrollTop = Math.max(0, viewport.scrollTop - peek)
      } else {
        viewport.scrollTop = virtualRowsRef.current.totalSize
      }
    }
    host.syncAtBottom(viewport)
    rememberAnchor()
    host.scheduleStateUpdate()
  }

  function computeScrollState(viewport: HTMLDivElement, commitDirection: boolean): MessageScrollerScrollState {
    const scrollTop = viewport.scrollTop
    const direction = host.readDirection(scrollTop, commitDirection)
    const threshold = Math.max(0, host.bottomThresholdRef.current)
    const totalSize = virtualRowsRef.current.totalSize
    const { anchors, anchorByIndex } = readTurnsRef.current()
    const list = itemsRef.current
    const getMessageId = getItemMessageIdRef.current
    let startingInView: MessageScrollerTurn | null = null
    let lastIntersecting: MessageScrollerTurn | null = null
    let anchoredTurn: MessageScrollerTurn | null = null
    let visibleMessageId: string | null = null
    let topIndex = -1
    for (const entry of virtualRowsRef.current.items) {
      const top = entry.start - scrollTop
      const bottom = top + entry.size
      if (top <= 2) topIndex = entry.index
      const turn = anchorByIndex.get(entry.index)
      if (turn) {
        if (!startingInView && top >= -2 && top < viewport.clientHeight) startingInView = turn
        if (bottom > 0 && top < viewport.clientHeight) lastIntersecting = turn
        if (top <= 2) anchoredTurn = turn
      }
      if (visibleMessageId === null && bottom > 0 && top < viewport.clientHeight) {
        const item = list?.[entry.index]
        visibleMessageId = item !== undefined ? getMessageId?.(item, entry.index) ?? null : null
      }
    }
    const visibleTurn = startingInView ?? lastIntersecting
    if (!anchoredTurn) {
      // 顶部所属的轮次可能早已滚出挂载范围。
      let low = 0, high = anchors.length
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        if (anchors[mid].index <= topIndex) low = mid + 1
        else high = mid
      }
      anchoredTurn = anchors[low - 1]?.turn ?? visibleTurn
    }
    const atStart = scrollTop <= 1
    const atEnd = totalSize - scrollTop - viewport.clientHeight <= threshold
    return {
      atStart,
      atEnd,
      canScrollUp: !atStart,
      canScrollDown: !atEnd,
      direction,
      visibleTurn,
      anchoredTurn,
      visibleMessageId,
      scrollTop,
      scrollHeight: totalSize,
      clientHeight: viewport.clientHeight,
    }
  }

  // Index-first lookup, then delegate the offset to the virtualizer's own scrollToIndex instead of
  // a DOM element. Return shape and ok/reason contract match the DOM mode.
  async function scrollToIndexCommand(index: number, scrollOptions: MessageScrollerScrollOptions | undefined, target: string, turn?: MessageScrollerTurn) {
    const viewport = host.viewportRef.current
    if (!viewport) return host.finishCommand({ ok: false, reason: "not-mounted", target, align: scrollOptions?.align })
    const align = scrollOptions?.align ?? "start"
    const behavior = resolveScrollBehavior(scrollOptions?.behavior)
    const token = host.beginProgrammaticScroll()
    host.setFollowing(false)
    virtualRowsRef.current.scrollToIndex(index, { align: align === "nearest" ? "auto" : align, behavior })
    try {
      await waitForScrollEnd(viewport, behavior)
    } finally {
      host.endProgrammaticScroll(token)
    }
    rememberAnchor()
    publish(viewport)
    return host.finishCommand({ ok: true, target, align, behavior, top: viewport.scrollTop, turn })
  }

  async function scrollToMessage(id: string | number, scrollOptions?: MessageScrollerScrollOptions) {
    if (!host.viewportRef.current) return host.finishCommand({ ok: false, reason: "not-mounted", target: String(id), align: scrollOptions?.align })
    const index = readTurnsRef.current().messageIndex.get(String(id))
    if (index === undefined) return host.finishCommand({ ok: false, reason: "not-found", target: String(id), align: scrollOptions?.align })
    return scrollToIndexCommand(index, scrollOptions, String(id))
  }

  async function scrollToTurn(target: string | number, scrollOptions?: MessageScrollerScrollOptions) {
    if (!host.viewportRef.current) return host.finishCommand({ ok: false, reason: "not-mounted", target: String(target), align: scrollOptions?.align })
    const anchors = readTurnsRef.current().anchors
    if (anchors.length === 0) return host.finishCommand({ ok: false, reason: "no-anchor", target: String(target), align: scrollOptions?.align })
    const anchor = typeof target === "number"
      ? anchors[target]
      : anchors.find(entry => entry.turn.id === target || entry.turn.messageId === target)
    if (!anchor) return host.finishCommand({ ok: false, reason: "not-found", target: String(target), align: scrollOptions?.align })
    return scrollToIndexCommand(anchor.index, scrollOptions, anchor.turn.id, anchor.turn)
  }

  async function scrollToLatestAnchor(scrollOptions?: MessageScrollerScrollOptions) {
    if (!host.viewportRef.current) return host.finishCommand({ ok: false, reason: "not-mounted", target: "latest-anchor" })
    const anchors = readTurnsRef.current().anchors
    const anchor = anchors[anchors.length - 1]
    if (!anchor) return host.finishCommand({ ok: false, reason: "no-anchor", target: "latest-anchor" })
    return scrollToIndexCommand(anchor.index, { align: "start", ...scrollOptions }, anchor.turn.id, anchor.turn)
  }

  // Mount and resize contract of the DOM mode's effect, driven by virtualizer measurements.
  React.useLayoutEffect(() => {
    if (!itemsMode) return
    const viewport = host.viewportRef.current, content = host.contentRef.current
    if (!viewport || !content) return
    if (!initialRef.current) {
      initialRef.current = true
      positionInitial()
    } else {
      applyCommit()
    }
    const observer = new ResizeObserver(() => applyResize())
    observer.observe(content)
    observer.observe(viewport)
    host.scheduleStateUpdate()
    return () => observer.disconnect()
    // Re-runs only for the positioning contract; every later commit is handled by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsMode, bottomThreshold, initialPosition])

  // Runs after every commit (new/measured items, follow toggles).
  React.useLayoutEffect(() => {
    if (!itemsMode) return
    applyCommit()
  })

  return {
    virtualRows,
    rememberAnchor,
    computeScrollState,
    getTotalSize: () => virtualRowsRef.current.totalSize,
    commands: { scrollToMessage, scrollToTurn, scrollToLatestAnchor },
  }
}

export { useMessageScrollerItems }
export type { ItemsHost }
