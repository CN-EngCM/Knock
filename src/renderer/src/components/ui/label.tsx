"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Label as LabelPrimitive } from "radix-ui"

function Label({
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        "cursor-default flex min-w-0 items-center gap-2 wrap-anywhere text-xs leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-(--state-disabled-opacity) peer-disabled:cursor-default peer-disabled:opacity-(--state-disabled-opacity)",
        className
      )}
      {...props}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented || !(event.currentTarget instanceof HTMLLabelElement)) return
        const control = event.currentTarget.control
        if (control?.getAttribute("role") !== "combobox") return
        // 标签只负责聚焦选择框，避免浏览器转发点击后展开下拉；内部交互元素保留默认行为。
        if (event.target instanceof Element && event.target.closest("a,button,input,select,textarea,[contenteditable]")) return
        event.preventDefault()
        if (!control.matches(':disabled, [aria-disabled="true"]')) control.focus({ preventScroll: true })
      }}
    />
  )
}

export { Label }
