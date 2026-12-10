// Adapted from shadcn/ui's MIT legacy Toast registry; backed by Radix Toast.
// The manager layer below keeps the Radix primitives as the single toast engine.
import * as React from "react"
import { Toast as ToastPrimitive } from "radix-ui"
import { X } from "lucide-react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const DEFAULT_TOAST_DURATION_MS = 4000

function ToastProvider({ duration = DEFAULT_TOAST_DURATION_MS, ...props }: React.ComponentProps<typeof ToastPrimitive.Provider>) {
  return <ToastPrimitive.Provider duration={duration} {...props} />
}

// 底色保持不透明；标题混入正文色，让深浅背景上的小字号保持可读。
const errorVariant = "border-destructive/40 bg-[color-mix(in_srgb,var(--destructive)_12%,var(--muted))] text-[color-mix(in_srgb,var(--destructive)_75%,var(--foreground))]"
const toastVariants = cva(
  "group pointer-events-auto relative flex min-h-14 w-full items-center justify-between gap-3 overflow-hidden rounded-xl border border-(--elevation-overlay-border) bg-muted px-4 py-2.5 pe-[52px] text-xs text-foreground shadow-overlay outline-none transition-[transform,opacity] duration-(--motion-standard-in) ease-(--motion-ease) data-closed:duration-(--motion-standard-out) data-closed:ease-(--motion-ease-exit) data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x,0px)] data-[swipe=move]:translate-y-[var(--radix-toast-swipe-move-y,0px)] data-[swipe=move]:transition-none data-[swipe=cancel]:translate-x-0 data-[swipe=cancel]:translate-y-0 data-[swipe=end]:translate-x-[var(--radix-toast-swipe-end-x,0px)] data-[swipe=end]:translate-y-[var(--radix-toast-swipe-end-y,0px)] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 motion-reduce:animate-none motion-reduce:transition-none",
  {
    variants: {
      variant: {
        default: "",
        success: "border-success/40 bg-[color-mix(in_srgb,var(--success)_12%,var(--muted))] text-[color-mix(in_srgb,var(--success)_75%,var(--foreground))]",
        error: errorVariant,
        warning: "border-warning/40 bg-[color-mix(in_srgb,var(--warning)_12%,var(--muted))] text-[color-mix(in_srgb,var(--warning)_75%,var(--foreground))]",
        info: "border-info/40 bg-[color-mix(in_srgb,var(--info)_12%,var(--muted))] text-[color-mix(in_srgb,var(--info)_75%,var(--foreground))]",
        destructive: errorVariant,
      },
    },
    defaultVariants: { variant: "default" },
  },
)

const toastPositions = {
  "top-left": "top-3 left-4",
  "top-center": "top-3 left-1/2 -translate-x-1/2",
  "top-right": "top-3 right-4",
  "bottom-left": "bottom-3 left-4",
  "bottom-center": "bottom-3 left-1/2 -translate-x-1/2",
  "bottom-right": "bottom-3 right-4",
} as const

type ToastPosition = keyof typeof toastPositions

function ToastViewport({ className, position = "top-right", ...props }: React.ComponentProps<typeof ToastPrimitive.Viewport> & {
  /** 通知区在窗口中的位置。 */
  position?: ToastPosition
}) {
  return <ToastPrimitive.Viewport data-slot="toast-viewport" data-position={position} className={cn("fixed z-[100] flex max-h-screen w-96 max-w-[calc(100vw-40px)] list-none flex-col gap-2 outline-none", toastPositions[position], className)} {...props} />
}
function Toast({ className, variant = "default", ...props }: React.ComponentProps<typeof ToastPrimitive.Root> & VariantProps<typeof toastVariants>) {
  return <ToastPrimitive.Root data-slot="toast" data-variant={variant} className={cn(toastVariants({ variant }), className)} {...props} />
}
function ToastTitle({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Title>) {
  return <ToastPrimitive.Title data-slot="toast-title" className={cn("text-xs leading-[18px] font-semibold", className)} {...props} />
}
function ToastDescription({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Description>) {
  return <ToastPrimitive.Description data-slot="toast-description" className={cn("text-small leading-4 text-muted-foreground", className)} {...props} />
}
function ToastAction({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Action>) {
  return <ToastPrimitive.Action data-slot="toast-action" className={cn("inline-flex h-(--size-control-sm) shrink-0 cursor-default select-none items-center justify-center rounded-md bg-secondary px-(--space-md) text-xs font-medium text-secondary-foreground shadow-raised enabled:hover:not-active:brightness-95 enabled:active:shadow-sunken dark:enabled:hover:not-active:brightness-110 dark:enabled:active:brightness-90 disabled:pointer-events-none disabled:opacity-(--state-disabled-opacity)", className)} {...props} />
}
function ToastClose({ className, closeLabel = "关闭通知", children, ...props }: React.ComponentProps<typeof ToastPrimitive.Close> & {
  /** 关闭按钮的可访问名称。 */
  closeLabel?: string
}) {
  return <ToastPrimitive.Close data-slot="toast-close" aria-label={closeLabel} className={cn("absolute top-1/2 end-4 -translate-y-1/2 inline-flex size-5 cursor-default items-center justify-center rounded-sm text-muted-foreground hover:bg-(--state-hover-control) hover:text-foreground", className)} {...props}>{children ?? <X className="size-3" />}</ToastPrimitive.Close>
}
type ToastProps = React.ComponentProps<typeof Toast>
type ToastActionElement = React.ReactElement<React.ComponentProps<typeof ToastAction>>

type ToastId = string
type ToastVariant = NonNullable<VariantProps<typeof toastVariants>["variant"]>

interface ToastActionOptions {
  /** 通知中的动作文案。 */
  label: React.ReactNode
  /** 供屏幕阅读器播报的替代动作说明；纯文本 label 可省略。 */
  altText?: string
  onClick?: React.MouseEventHandler<HTMLButtonElement>
}

/** `toast()` / `update()` 接受的单条通知描述。 */
interface ToastManagerOptions {
  /** 同一 id 会替换已有通知内容；省略时自动生成。 */
  id?: ToastId
  title: React.ReactNode
  description?: React.ReactNode
  variant?: ToastVariant
  /** 可视前缀图标；Promise loading → success/error 时可替换。 */
  icon?: React.ReactNode
  /** 毫秒；Infinity 表示需要手动关闭。 */
  duration?: number
  type?: "foreground" | "background"
  action?: ToastActionOptions
  className?: string
  /** 通知因关闭、自动过期、滑除或动作而离开时调用一次。 */
  onDismiss?: () => void
}

interface ToastManagerRecord extends ToastManagerOptions {
  id: ToastId
  open: boolean
  paused: boolean
  createdAt: number
}

interface ToastPromiseOptions<T> {
  /** 复用同一通知 id 才能在 loading → success/error 间更新。 */
  id?: ToastId
  loading: ToastManagerOptions
  success: ToastManagerOptions | ((value: T) => ToastManagerOptions)
  error: ToastManagerOptions | ((error: unknown) => ToastManagerOptions)
}

interface ToastManager {
  /** 创建通知；传入已存在的 id 会替换内容并重新打开。 */
  toast: (options: ToastManagerOptions) => ToastId
  /** 按 id 局部更新标题、说明、图标、动作等；不会重新打开已关闭通知。 */
  update: (id: ToastId, options: Partial<Omit<ToastManagerOptions, "id">>) => void
  /** 关闭一条或全部通知；关闭后仍保留约 200ms 以播放退出动画。 */
  dismiss: (id?: ToastId) => void
  /** 以 loading 开始，等待 task 后在同一 id 上切换为 success 或 error。 */
  promise: <T>(task: Promise<T> | (() => Promise<T>), options: ToastPromiseOptions<T>) => Promise<T>
  /** 当前队列快照，含暂停状态，可用于状态读数。 */
  toasts: readonly ToastManagerRecord[]
}

/** Promise 状态切换时完整替换可选字段，避免 loading 的图标/动作残留。 */
function transitionPatch(options: ToastManagerOptions, fallbackDuration: number): Partial<Omit<ToastManagerOptions, "id">> {
  return {
    title: options.title,
    description: options.description,
    variant: options.variant ?? "default",
    icon: options.icon,
    duration: options.duration ?? fallbackDuration,
    type: options.type,
    action: options.action,
    className: options.className,
    onDismiss: options.onDismiss,
  }
}

const ToastManagerContext = React.createContext<ToastManager | null>(null)
const EXIT_ANIMATION_MS = 220

function ToastCountdown({ id, duration, paused, onElapsed }: {
  /** 到期时关闭的通知。 */
  id: ToastId
  /** 倒计时总时长，单位为毫秒。 */
  duration: number
  /** 通知区是否暂停计时。 */
  paused: boolean
  /** 倒计时结束时调用。 */
  onElapsed: (id: ToastId) => void
}) {
  const ringRef = React.useRef<SVGCircleElement>(null)
  const animationRef = React.useRef<Animation>(null)

  React.useLayoutEffect(() => {
    if (!ringRef.current) return
    const animation = ringRef.current.animate(
      [{ strokeDashoffset: "0" }, { strokeDashoffset: "100" }],
      { duration, fill: "forwards" },
    )
    animationRef.current = animation
    return () => {
      animation.cancel()
      animationRef.current = null
    }
  }, [duration])

  React.useLayoutEffect(() => {
    const animation = animationRef.current
    if (!animation) return
    if (paused) {
      if (animation.playState === "running") animation.pause()
      return
    }
    if (animation.playState === "paused") animation.play()

    // 后台标签页可能延迟派发动画结束事件，按圆环剩余时间安排关闭。
    const remaining = duration - Number(animation.currentTime ?? 0)
    const finish = () => {
      window.clearTimeout(timer)
      animation.onfinish = null
      onElapsed(id)
    }
    const timer = remaining <= 2_147_483_647 ? window.setTimeout(finish, Math.max(0, remaining)) : undefined
    animation.onfinish = finish
    return () => {
      window.clearTimeout(timer)
      animation.onfinish = null
    }
  }, [duration, id, onElapsed, paused])

  return <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" className="pointer-events-none size-4 shrink-0 text-primary group-data-[variant=success]:text-success group-data-[variant=error]:text-destructive group-data-[variant=destructive]:text-destructive group-data-[variant=warning]:text-warning group-data-[variant=info]:text-info motion-reduce:invisible">
    <circle cx="8" cy="8" r="6" opacity="0.22" />
    <circle ref={ringRef} data-slot="toast-countdown" cx="8" cy="8" r="6" pathLength="100" strokeDasharray="100 100" strokeLinecap="round" transform="rotate(-90 8 8)" />
  </svg>
}

interface ToastManagerProviderProps {
  children?: React.ReactNode
  /** 未显式传 duration 的通知使用此默认值（ms）。 */
  duration?: number
  /** 通知区在窗口中的位置，默认右上角。 */
  position?: ToastPosition
  swipeDirection?: React.ComponentProps<typeof ToastPrimitive.Provider>["swipeDirection"]
  swipeThreshold?: number
  label?: string
  /** 通知关闭按钮的可访问名称。 */
  closeLabel?: string
  /** 动作无文本标签且未提供 altText 时的读屏提示。 */
  actionLabel?: string
  hotkey?: string[]
  viewportClassName?: string
}

function ToastManagerProvider({
  children,
  duration = DEFAULT_TOAST_DURATION_MS,
  position = "top-right",
  swipeDirection = "right",
  swipeThreshold = 50,
  label,
  closeLabel = "关闭通知",
  actionLabel = "执行通知操作",
  hotkey = ["F8"],
  viewportClassName,
}: ToastManagerProviderProps) {
  const accessibleLabel = label ?? `Notifications (${hotkey.join(" / ")})`
  const [records, setRecords] = React.useState<ToastManagerRecord[]>([])
  const recordsRef = React.useRef<ToastManagerRecord[]>([])
  const mountedRef = React.useRef(true)
  const counterRef = React.useRef(0)
  const viewportRef = React.useRef<HTMLOListElement>(null)
  const pausedRef = React.useRef(false)
  const removalTimersRef = React.useRef(new Set<number>())
  const pendingTasksRef = React.useRef(new Map<ToastId, symbol>())

  const commit = React.useCallback((next: ToastManagerRecord[]) => {
    recordsRef.current = next
    if (mountedRef.current) setRecords(next)
  }, [])

  const nextId = React.useCallback(() => {
    let id: ToastId
    do {
      counterRef.current += 1
      id = `toast-${counterRef.current}`
    } while (recordsRef.current.some((record) => record.id === id))
    return id
  }, [])

  const dismiss = React.useCallback((id?: ToastId) => {
    const closing = new Set<ToastManagerRecord>()
    const next = recordsRef.current.map((record) => {
      if (!record.open || (id !== undefined && record.id !== id)) return record
      const closed = { ...record, open: false, paused: false }
      pendingTasksRef.current.delete(record.id)
      closing.add(closed)
      return closed
    })
    if (!closing.size) return
    if (next.every((record) => !record.open)) {
      pausedRef.current = false
      const viewport = viewportRef.current
      if (viewport && !viewport.querySelector('[data-slot="toast"][data-state="open"]:not([data-toast-id])')) {
        // Radix 在通知区为空时移除外层的失焦监听，需在清空前恢复计时。
        viewport.parentElement?.dispatchEvent(new FocusEvent("focusout"))
      }
    }
    commit(next)
    // 一批通知共用退出计时器。复用同一 id 的新通知有自己的记录，不随旧记录移除。
    const timer = window.setTimeout(() => {
      removalTimersRef.current.delete(timer)
      commit(recordsRef.current.filter((record) => !closing.has(record)))
    }, EXIT_ANIMATION_MS)
    removalTimersRef.current.add(timer)
    for (const record of closing) record.onDismiss?.()
  }, [commit])

  const setPaused = React.useCallback((paused: boolean) => {
    if (pausedRef.current === paused || !recordsRef.current.some((record) => record.open)) return
    pausedRef.current = paused
    commit(recordsRef.current.map((record) => record.open ? { ...record, paused } : record))
  }, [commit])

  React.useEffect(() => {
    const viewport = viewportRef.current
    const view = viewport?.ownerDocument.defaultView
    if (!viewport || !view) return
    const doc = viewport.ownerDocument
    const viewportEvents = ["pointermove", "pointerleave", "focusin", "focusout"] as const

    // 倒计时只在活动页面的通知区被悬停或聚焦时暂停。
    const syncPaused = (event: Event) => {
      const focusTarget = event.type === "focusout" ? (event as FocusEvent).relatedTarget : doc.activeElement
      const focused = focusTarget instanceof Node && viewport.contains(focusTarget)
      const hovered = event.type !== "pointerleave" && viewport.matches(":hover")
      setPaused(doc.visibilityState === "visible" && doc.hasFocus() && (hovered || focused))
    }

    const onWindowBlur = () => setPaused(false)
    viewportEvents.forEach((type) => viewport.addEventListener(type, syncPaused))
    view.addEventListener("focus", syncPaused)
    view.addEventListener("blur", onWindowBlur)
    doc.addEventListener("visibilitychange", syncPaused)
    return () => {
      viewportEvents.forEach((type) => viewport.removeEventListener(type, syncPaused))
      view.removeEventListener("focus", syncPaused)
      view.removeEventListener("blur", onWindowBlur)
      doc.removeEventListener("visibilitychange", syncPaused)
    }
  }, [setPaused])

  const toast = React.useCallback((options: ToastManagerOptions): ToastId => {
    const id = options.id ?? nextId()
    pendingTasksRef.current.delete(id)
    const existing = recordsRef.current.find((record) => record.id === id)
    const paused = pausedRef.current
    if (existing) {
      // 复用同一编号会替换整条通知，局部修改使用 update。
      commit(recordsRef.current.map((record) => record.id === id
        ? { ...options, id, open: true, paused, createdAt: record.createdAt }
        : record))
    } else {
      commit([...recordsRef.current, { ...options, id, open: true, paused, createdAt: Date.now() }])
    }
    return id
  }, [commit, nextId])

  const update = React.useCallback((id: ToastId, options: Partial<Omit<ToastManagerOptions, "id">>) => {
    const record = recordsRef.current.find((item) => item.id === id)
    if (!record || !record.open) return
    commit(recordsRef.current.map((item) => item.id === id ? { ...item, ...options, id } : item))
  }, [commit])

  const promise = React.useCallback(<T,>(task: Promise<T> | (() => Promise<T>), options: ToastPromiseOptions<T>): Promise<T> => {
    const id = options.id ?? nextId()
    const loading = options.loading
    toast({ ...loading, id, duration: loading.duration ?? Infinity })
    const taskKey = Symbol()
    pendingTasksRef.current.set(id, taskKey)

    function finish(result: ToastManagerOptions) {
      if (pendingTasksRef.current.get(id) !== taskKey) return
      pendingTasksRef.current.delete(id)
      update(id, transitionPatch(result, duration))
    }

    let pending: Promise<T>
    try {
      pending = Promise.resolve(typeof task === "function" ? task() : task)
    } catch (error) {
      pending = Promise.reject(error)
    }
    pending.then(
      (value) => {
        finish(typeof options.success === "function" ? options.success(value) : options.success)
      },
      (error: unknown) => {
        finish(typeof options.error === "function" ? options.error(error) : options.error)
      },
    )
    return pending
  }, [duration, nextId, toast, update])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      removalTimersRef.current.forEach((timer) => window.clearTimeout(timer))
      removalTimersRef.current.clear()
      pendingTasksRef.current.clear()
    }
  }, [])

  const manager = React.useMemo<ToastManager>(() => ({
    toast,
    update,
    dismiss,
    promise,
    toasts: records,
  }), [dismiss, promise, records, toast, update])

  return <ToastProvider duration={duration} swipeDirection={swipeDirection} swipeThreshold={swipeThreshold}>
    <ToastManagerContext.Provider value={manager}>
      {children}
      {records.map((record) => {
        const lifetime = record.duration || duration
        const countdown = Number.isFinite(lifetime) && lifetime > 0
        return <Toast
          key={record.id}
          open={record.open}
          duration={countdown ? Infinity : record.duration}
          type={record.type}
          variant={record.variant}
          className={record.className}
          data-toast-id={record.id}
          data-paused={record.paused ? "true" : "false"}
          onOpenChange={(open) => { if (!open) dismiss(record.id) }}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            {record.icon && <span aria-hidden="true" data-slot="toast-icon" className="mt-px shrink-0 opacity-80 [&_svg]:size-4">{record.icon}</span>}
            <div className="min-w-0 space-y-0.5">
              <ToastTitle>{record.title}</ToastTitle>
              {record.description != null && record.description !== "" && <ToastDescription>{record.description}</ToastDescription>}
            </div>
          </div>
          {record.action && <ToastAction
            altText={record.action.altText ?? (typeof record.action.label === "string" ? record.action.label : actionLabel)}
            onClick={record.action.onClick}
          >{record.action.label}</ToastAction>}
          {record.open && countdown && <ToastCountdown id={record.id} duration={lifetime} paused={record.paused} onElapsed={dismiss} />}
          <ToastClose closeLabel={closeLabel} />
        </Toast>
      })}
      <ToastViewport ref={viewportRef} label={accessibleLabel} hotkey={hotkey} position={position} className={viewportClassName} />
    </ToastManagerContext.Provider>
  </ToastProvider>
}

function useToastManager() {
  const context = React.useContext(ToastManagerContext)
  if (!context) throw new Error("useToastManager 必须在 <ToastManagerProvider> 内使用")
  return context
}

export { ToastProvider, ToastViewport, Toast, ToastTitle, ToastDescription, ToastAction, ToastClose, ToastManagerProvider, useToastManager }
export type {
  ToastProps,
  ToastActionElement,
  ToastId,
  ToastPosition,
  ToastVariant,
  ToastActionOptions,
  ToastManagerOptions,
  ToastManagerRecord,
  ToastPromiseOptions,
  ToastManager,
  ToastManagerProviderProps,
}
