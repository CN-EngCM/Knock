import * as React from "react"
import { useOverlayDensity } from "@/hooks/use-overlay-density"
import { cn } from "@/lib/utils"
import { Tooltip as TooltipPrimitive } from "radix-ui"

function TooltipProvider({
  delayDuration = 400,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 4,
  children,
  ref,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  const overlayRef = useOverlayDensity(ref, { hover: true })
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 inline-flex w-fit max-w-[min(var(--container-xs),var(--radix-tooltip-content-available-width))] wrap-anywhere origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-lg border border-(--elevation-overlay-border) bg-popover px-2 py-[5px] text-small leading-[1.4] font-medium text-balance text-popover-foreground shadow-overlay data-[state=delayed-open]:duration-(--motion-quick-in) data-closed:duration-(--motion-quick-out) data-[state=delayed-open]:ease-(--motion-ease) data-closed:ease-(--motion-ease-exit) data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-closed:animate-out data-closed:fade-out-0 motion-reduce:animate-none",
          className
        )}
        {...props}
        ref={overlayRef}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
