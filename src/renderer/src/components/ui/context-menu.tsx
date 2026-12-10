"use client"

import * as React from "react"
import { useOverlayDensity } from "@/hooks/use-overlay-density"
import { cn } from "@/lib/utils"
import { menuLabels } from "@/lib/menu-label"
import { useShortcutText } from "@/lib/shortcut"
import { ContextMenu as ContextMenuPrimitive } from "radix-ui"
import { CheckIcon, ChevronRightIcon, MinusIcon } from "lucide-react"

function ContextMenu({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />
}

function ContextMenuTrigger({
  className,
  onKeyDown,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      className={cn("select-none", className)}
      onKeyDown={event => {
        onKeyDown?.(event)
        if (event.defaultPrevented) return
        // Radix opens on contextmenu only. Mirror the platform gesture for
        // keyboard users: Shift+F10 and the dedicated context-menu key.
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
        const trigger = event.currentTarget
        const rect = trigger.getBoundingClientRect()
        trigger.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
          })
        )
        event.preventDefault()
      }}
      {...props}
    />
  )
}

function ContextMenuGroup({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Group>) {
  return (
    <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />
  )
}

function ContextMenuPortal({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Portal>) {
  return (
    <ContextMenuPrimitive.Portal data-slot="context-menu-portal" {...props} />
  )
}

function ContextMenuArrow({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Arrow>) {
  return (
    <ContextMenuPrimitive.Arrow
      data-slot="context-menu-arrow"
      className={cn("fill-popover stroke-border", className)}
      {...props}
    />
  )
}

function ContextMenuItemIndicator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.ItemIndicator>) {
  return (
    <ContextMenuPrimitive.ItemIndicator
      data-slot="context-menu-item-indicator"
      className={cn("flex items-center justify-center", className)}
      {...props}
    />
  )
}

function ContextMenuSub({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Sub>) {
  return <ContextMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />
}

function ContextMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.RadioGroup>) {
  return (
    <ContextMenuPrimitive.RadioGroup
      data-slot="context-menu-radio-group"
      {...props}
    />
  )
}

function ContextMenuContent({
  className,
  collisionPadding = 8,
  ref,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  const overlayRef = useOverlayDensity(ref)
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        data-slot="context-menu-content"
        collisionPadding={collisionPadding}
        className={cn("z-50 max-h-(--radix-context-menu-content-available-height) max-w-(--radix-context-menu-content-available-width) overscroll-contain min-w-[min(9rem,var(--radix-context-menu-content-available-width))] origin-(--radix-context-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1 text-xs text-popover-foreground shadow-overlay ring-1 ring-(--elevation-overlay-border) data-open:duration-(--motion-quick-in) data-closed:duration-(--motion-quick-out) motion-reduce:animate-none motion-reduce:transition-none data-open:ease-(--motion-ease) data-closed:ease-(--motion-ease-exit) data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0", className )}
        {...props}
        ref={overlayRef}
      />
    </ContextMenuPrimitive.Portal>
  )
}

function ContextMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
  inset?: boolean
  variant?: "default" | "destructive"
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "group/context-menu-item relative flex cursor-default items-center gap-(--space-sm) rounded-md h-(--size-item-lg) px-(--space-md) py-1.5 text-start text-xs outline-hidden select-none data-highlighted:bg-(--menu-highlight) data-highlighted:text-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:ps-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:bg-destructive/10 data-[variant=destructive]:data-highlighted:text-destructive dark:data-[variant=destructive]:data-highlighted:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-(--state-disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive",
        className
      )}
      {...props}
    >
      {props.asChild ? props.children : menuLabels(props.children)}
    </ContextMenuPrimitive.Item>
  )
}

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger> & {
  inset?: boolean
}) {
  return (
    <ContextMenuPrimitive.SubTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex cursor-default items-center gap-(--space-sm) rounded-md h-(--size-item-lg) px-(--space-md) py-1.5 text-start text-xs outline-hidden select-none data-highlighted:bg-(--menu-highlight) data-highlighted:text-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:ps-7 data-open:bg-(--menu-highlight) data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {menuLabels(children)}
      <ChevronRightIcon className="ms-auto rtl:-scale-x-100" />
    </ContextMenuPrimitive.SubTrigger>
  )
}

function ContextMenuSubContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  ref,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  const overlayRef = useOverlayDensity(ref)
  return (
    <ContextMenuPrimitive.SubContent
      data-slot="context-menu-sub-content"
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn("z-50 gan-menu-sub-content [--menu-min-width:8rem] max-h-(--radix-context-menu-content-available-height) origin-(--radix-context-menu-content-transform-origin) overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl bg-popover p-1 text-xs text-popover-foreground shadow-overlay ring-1 ring-(--elevation-overlay-border) data-open:duration-(--motion-quick-in) data-closed:duration-(--motion-quick-out) motion-reduce:animate-none motion-reduce:transition-none data-open:ease-(--motion-ease) data-closed:ease-(--motion-ease-exit) data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0", props.avoidCollisions === false && "translate-none", className)}
      {...props}
      ref={overlayRef}
    />
  )
}

function ContextMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.CheckboxItem> & {
  inset?: boolean
}) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-(--space-sm) rounded-md h-(--size-item-lg) py-1.5 pe-8 ps-(--space-md) text-start text-xs outline-hidden select-none data-highlighted:bg-(--menu-highlight) data-highlighted:text-foreground focus:**:text-accent-foreground data-inset:ps-7 data-disabled:pointer-events-none data-disabled:opacity-(--state-disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      checked={checked}
      {...props}
    >
      <span className="pointer-events-none absolute end-2 flex items-center justify-center" data-slot="context-menu-checkbox-item-indicator">
        <ContextMenuItemIndicator>
          {checked === "indeterminate" ? <MinusIcon /> : <CheckIcon />}
        </ContextMenuItemIndicator>
      </span>
      {menuLabels(children)}
    </ContextMenuPrimitive.CheckboxItem>
  )
}

function ContextMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.RadioItem> & {
  inset?: boolean
}) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-(--space-sm) rounded-md h-(--size-item-lg) py-1.5 pe-8 ps-(--space-md) text-start text-xs outline-hidden select-none data-highlighted:bg-(--menu-highlight) data-highlighted:text-foreground focus:**:text-accent-foreground data-inset:ps-7 data-disabled:pointer-events-none data-disabled:opacity-(--state-disabled-opacity) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <span className="pointer-events-none absolute end-2 flex items-center justify-center" data-slot="context-menu-radio-item-indicator">
        <ContextMenuItemIndicator>
          <CheckIcon />
        </ContextMenuItemIndicator>
      </span>
      {menuLabels(children)}
    </ContextMenuPrimitive.RadioItem>
  )
}

function ContextMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Label> & {
  inset?: boolean
}) {
  return (
    <ContextMenuPrimitive.Label
      data-slot="context-menu-label"
      data-inset={inset}
      className={cn(
        "h-(--size-item-lg) px-(--space-md) py-1.5 text-start text-xs font-medium text-muted-foreground data-inset:ps-7",
        className
      )}
      {...props}
    />
  )
}

function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn("-mx-1 my-1 h-0 border-t border-border", className)}
      {...props}
    />
  )
}

function ContextMenuShortcut({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  const text = useShortcutText(children)
  return (
    <span
      data-slot="context-menu-shortcut"
      className={cn(
        "ms-auto shrink-0 whitespace-nowrap text-xs tracking-widest text-muted-foreground group-focus/context-menu-item:text-accent-foreground",
        className
      )}
      {...props}
    >
      {text}
    </span>
  )
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuArrow,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuItemIndicator,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
}
