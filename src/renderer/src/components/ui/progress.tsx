import * as React from "react"
import { Progress as ProgressPrimitive } from "radix-ui"
import { cn } from "@/lib/utils"

function Progress({ className, value = null, max = 100, ...props }: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  const limit = Number.isFinite(max) && max > 0 ? max : 100
  const amount = typeof value === "number" && Number.isFinite(value) ? Math.min(limit, Math.max(0, value)) : null
  return (
    <ProgressPrimitive.Root {...props} data-slot="progress" value={amount} max={limit}
      className={cn("relative h-1 w-full overflow-hidden rounded-full bg-(--control-selection) dark:bg-well", className)}>
      <ProgressPrimitive.Indicator data-slot="progress-indicator"
        className={cn("h-full rounded-[inherit] bg-primary transition-[width] duration-(--motion-standard-in) ease-(--motion-ease) motion-reduce:transition-none", amount === null && "animate-pulse bg-[repeating-linear-gradient(115deg,transparent_0_6px,var(--control-selection)_6px_10px)] motion-reduce:animate-none")}
        style={{ width: amount === null ? "100%" : (amount / limit * 100) + "%" }} />
    </ProgressPrimitive.Root>
  )
}
export { Progress }
