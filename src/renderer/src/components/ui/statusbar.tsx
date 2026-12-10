import * as React from "react"
import { cn } from "@/lib/utils"

/** Tone of the optional 6px status dot. The adjacent text still owns the meaning. */
type StatusBarTone = "online" | "busy" | "away" | "offline" | "error"

// 状态灯取语义状态色；颜色由 text-* 给到 bg-current，以同色半透明外圈勾出边界。
const toneDotClass: Record<StatusBarTone, string> = {
  online: "text-success",
  busy: "text-info",
  away: "text-warning",
  offline: "text-dim-foreground",
  error: "text-destructive",
}

type StatusBarItemProps = React.ComponentProps<"div"> & {
  /** Slightly brighter text for the current selection, playhead or aggregate state. */
  emphasis?: boolean
  /** Decorative 6px state dot rendered before the label. */
  status?: StatusBarTone
}

/**
 * 标准密度下状态栏高 25px。子项可用 `ms-auto` 将后续内容推到末端，
 * 也可通过 `left` 和 `right` 分别放置两端的内容。
 */
function StatusBar({
  left,
  right,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { left?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div
      data-slot="statusbar"
      className={cn(
        "flex h-(--size-statusbar) shrink-0 select-none items-center gap-(--space-wide) overflow-hidden border-t border-line bg-background px-(--space-lg) text-small leading-[16.5px] font-medium text-[var(--statusbar-foreground)] [&_svg]:size-3 [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      {left != null && <div className="flex min-w-0 items-center gap-(--space-wide)">{left}</div>}
      {children}
      {right != null && <div className="ms-auto flex min-w-0 items-center gap-(--space-wide)">{right}</div>}
    </div>
  )
}

function StatusBarItem({
  emphasis = false,
  status,
  className,
  children,
  ...props
}: StatusBarItemProps) {
  return (
    <div
      data-slot="statusbar-item"
      data-status={status}
      className={cn(
        "flex min-w-0 items-center gap-(--space-sm) truncate whitespace-nowrap tabular-nums",
        emphasis && "font-semibold text-[var(--statusbar-emphasis)]",
        className,
      )}
      {...props}
    >
      {status != null && (
        <span
          data-slot="statusbar-status"
          aria-hidden="true"
          className={cn(
            "size-[6px] shrink-0 rounded-full bg-current ring-2 ring-current/15",
            toneDotClass[status],
          )}
        />
      )}
      {typeof children === "string" ? (
        <span className="min-w-0 truncate" title={props.title ?? children}>{children}</span>
      ) : children}
    </div>
  )
}

export { StatusBar, StatusBarItem }
export type { StatusBarItemProps, StatusBarTone }
