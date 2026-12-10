import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Tabs as TabsPrimitive } from "radix-ui"
import { cn } from "@/lib/utils"

function Tabs({ className, orientation = "horizontal", ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" orientation={orientation} className={cn("group/tabs flex gap-2 data-[orientation=horizontal]:flex-col", className)} {...props} />
}
const tabsListVariants = cva("group/tabs-list relative isolate inline-flex w-fit items-center rounded-md p-[3px] text-xs text-muted-foreground group-data-[orientation=horizontal]/tabs:h-(--size-tabs-well) group-data-[orientation=vertical]/tabs:flex-col before:pointer-events-none before:absolute before:top-0 before:left-0 before:z-0 before:h-(--tabs-indicator-height) before:w-(--tabs-indicator-width) before:translate-x-(--tabs-indicator-x) before:translate-y-(--tabs-indicator-y) before:content-none data-indicator-ready:before:content-[''] before:transition-[translate,width,height] before:duration-(--motion-standard-in) before:ease-(--motion-ease) data-[indicator-motion=off]:before:transition-none motion-reduce:before:transition-none", { variants: { variant: { default: "bg-[var(--well)] shadow-well before:rounded-sm before:bg-white before:shadow-raised dark:before:bg-white/18", line: "gap-1 rounded-none bg-transparent p-0 before:rounded-full before:bg-primary" } }, defaultVariants: { variant: "default" } })

interface TabsIndicator {
  /** 选中标记相对标签列表左边缘的位置。 */
  x: number
  /** 选中标记相对标签列表上边缘的位置。 */
  y: number
  /** 选中标记的宽度。 */
  width: number
  /** 选中标记的高度。 */
  height: number
}

function TabsList({ className, variant = "default", style, ref, onPointerDownCapture, onKeyDownCapture, onBlurCapture, ...props }: React.ComponentProps<typeof TabsPrimitive.List> & VariantProps<typeof tabsListVariants>) {
  const listRef = React.useRef<HTMLDivElement>(null)
  const [indicator, setIndicator] = React.useState<TabsIndicator | null>(null)
  const [keyboardInteraction, setKeyboardInteraction] = React.useState(false)
  React.useImperativeHandle(ref, () => listRef.current!, [])

  React.useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return

    /** 更新共用标记的位置和尺寸；连续切换由 CSS 从当前位置继续过渡。 */
    const update = () => {
      const active = list.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-state="active"]')
      if (!active || !active.getClientRects().length) {
        setIndicator(null)
        return
      }
      // 使用未受祖先缩放影响的布局尺寸，让指示块与标签共用坐标。
      const tabHeight = active.offsetHeight
      const height = variant === "line" ? 2 : tabHeight
      const next = {
        x: active.offsetLeft,
        y: active.offsetTop + tabHeight - height,
        width: active.offsetWidth,
        height,
      }
      setIndicator(current => current && current.x === next.x && current.y === next.y && current.width === next.width && current.height === next.height ? current : next)
    }
    const resizeObserver = new ResizeObserver(update)
    /** 观察列表和各标签的尺寸变化。 */
    const observeSizes = () => {
      resizeObserver.disconnect()
      resizeObserver.observe(list)
      list.querySelectorAll('[data-slot="tabs-trigger"]').forEach(trigger => resizeObserver.observe(trigger))
    }
    const mutationObserver = new MutationObserver(() => {
      observeSizes()
      update()
    })
    mutationObserver.observe(list, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-state", "data-orientation", "dir"] })
    const root = list.closest('[data-slot="tabs"]')
    if (root) mutationObserver.observe(root, { attributes: true, attributeFilter: ["dir", "data-orientation"] })
    observeSizes()
    update()
    return () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
    }
  }, [variant])

  return <TabsPrimitive.List ref={listRef} data-slot="tabs-list" data-variant={variant} data-indicator-ready={indicator ? "" : undefined} data-indicator-motion={keyboardInteraction ? "off" : "on"} className={cn(tabsListVariants({ variant }), className)} style={{
    "--tabs-indicator-x": `${indicator?.x ?? 0}px`,
    "--tabs-indicator-y": `${indicator?.y ?? 0}px`,
    "--tabs-indicator-width": `${indicator?.width ?? 0}px`,
    "--tabs-indicator-height": `${indicator?.height ?? 0}px`,
    ...style,
  } as React.CSSProperties} onPointerDownCapture={event => {
    onPointerDownCapture?.(event)
    if (!event.defaultPrevented) setKeyboardInteraction(false)
  }} onKeyDownCapture={event => {
    onKeyDownCapture?.(event)
    if (!event.defaultPrevented) setKeyboardInteraction(true)
  }} onBlurCapture={event => {
    onBlurCapture?.(event)
    if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardInteraction(false)
  }} {...props} />
}
function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return <TabsPrimitive.Trigger data-slot="tabs-trigger" className={cn(
    "relative z-10 inline-flex h-(--size-tabs-item) cursor-default select-none items-center justify-center gap-(--space-sm) whitespace-nowrap rounded-sm px-(--space-md) text-xs font-medium text-muted-foreground disabled:opacity-(--state-disabled-opacity) data-[state=active]:text-foreground [&_svg]:size-3.5",
    "group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start",
    "group-data-[variant=line]/tabs-list:rounded-none",
    className,
  )} {...props} />
}
// forceMount keeps inactive panels mounted, so hide them by state instead of leaving every panel visible.
function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot="tabs-content" className={cn("min-w-0 flex-1 text-xs data-[state=inactive]:hidden", className)} {...props} />
}
export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
