import * as React from "react"
import { Search } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ButtonGroup } from "@/components/ui/button-group"

export interface ScopebarOption {
  value: string
  label?: React.ReactNode
  icon?: React.ReactNode
  disabled?: boolean
}
function Toolbar({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="toolbar"
      role="toolbar"
      className={cn(
        "gan-drag relative flex h-(--size-toolbar) min-w-0 items-center gap-(--space-sm) overflow-x-auto border-b border-[var(--bar-bottom-line)] bg-[image:var(--toolbar-surface)] px-(--space-lg) select-none shadow-flat",
        className,
      )}
      {...props}
    />
  )
}
function ToolbarGroup({
  segmented = false,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { segmented?: boolean }) {
  if (segmented) {
    return <ButtonGroup data-toolbar-group="" className={cn("gan-no-drag shrink-0", className)} {...props} />
  }
  return <div data-slot="toolbar-group" data-toolbar-group="" className={cn("gan-no-drag inline-flex shrink-0 items-center gap-(--space-sm)", className)} {...props} />
}
function ToolbarSeparator({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="toolbar-separator"
      aria-hidden
      className={cn(
        "h-(--size-control-sm) w-0 shrink-0 border-s border-[var(--toolbar-separator)]",
        className,
      )}
      {...props}
    />
  )
}
function ToolbarButton({ size = "sm", ...props }: React.ComponentProps<typeof Button>) {
  return <Button size={size} {...props} />
}
function ToolbarSearch({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label data-slot="toolbar-search" className={cn("gan-no-drag relative flex w-36 shrink-0 items-center", className)}>
      <Search aria-hidden className="pointer-events-none absolute start-2 z-1 size-[13px] text-muted-foreground" />
      <Input type="search" aria-label={props["aria-label"] ?? "Search"} placeholder="Search" className="ps-7" {...props} />
    </label>
  )
}
function Scope({
  active, className, ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return <Button data-scope="" size="xs" variant="ghost" active={active} className={cn("h-(--size-scope-item)", className)} {...props} />
}
function Scopebar({
  options,
  value,
  onValueChange,
  label,
  children,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> & {
  options?: ScopebarOption[]
  value?: string
  onValueChange?: (value: string) => void
  label?: React.ReactNode
}) {
  return (
    <div
      data-slot="scopebar"
      role="group"
      className={cn(
        "gan-no-drag flex h-(--size-scope-row) min-w-0 items-center gap-[3px] overflow-x-auto border-b border-[var(--bar-bottom-line)] bg-panel px-(--space-lg) select-none",
        className,
      )}
      {...props}
    >
      {label != null && (
        <>
          <span className="me-[9px] shrink-0 text-small font-medium text-muted-foreground">{label}</span>
          <ToolbarSeparator className="me-2 h-3.5" />
        </>
      )}
      {options?.map((option) => (
        <Scope
          key={option.value}
          active={option.value === value}
          disabled={option.disabled}
          onClick={() => onValueChange?.(option.value)}
        >
          {option.icon}
          {option.label}
        </Scope>
      ))}
      {children}
    </div>
  )
}
export { Toolbar, ToolbarGroup, ToolbarSeparator, ToolbarButton, ToolbarSearch, Scopebar, Scope }
