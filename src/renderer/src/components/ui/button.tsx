import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"
import { wrapPressableContent } from "@/lib/pressable"

const buttonBase =
  "gan-no-drag gan-pressable relative inline-flex shrink-0 cursor-default select-none items-center justify-center overflow-hidden whitespace-nowrap rounded-lg font-[inherit] font-normal outline-none disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0"
const primaryFill =
  "bg-primary-fill text-primary-foreground font-medium shadow-[inset_0_1px_0_rgb(255_255_255/16%),0_1px_2px_rgb(0_0_0/12%)] hover:not-aria-disabled:brightness-105 enabled:active:shadow-[inset_0_1px_2px_rgb(0_0_0/30%)] enabled:data-pressed:shadow-[inset_0_1px_2px_rgb(0_0_0/30%)]"
const standardMedium = "h-(--size-control-md) gap-(--space-sm) px-(--space-2xl) has-[>svg,>[data-slot=pressable-content]>svg]:px-(--space-xl)"
const standardButtonVariants = cva(
  buttonBase +
    " border-0 text-xs leading-[18px] transition-none disabled:opacity-(--state-disabled-opacity) aria-disabled:opacity-(--state-disabled-opacity) [&_svg:not([class*='size-'])]:size-4 shadow-[inset_0_0_0_0.5px_rgb(0_0_0/20%)] enabled:active:shadow-[inset_0_0_0_100px_var(--state-pressed-overlay)] aria-invalid:shadow-[inset_0_0_0_1px_var(--button-invalid)]",
  {
    variants: {
      variant: {
        default: "bg-white/15 text-foreground",
        primary: primaryFill,
        outline: "bg-(--button-standard-outline) text-foreground enabled:hover:not-data-active:bg-(--state-hover-control) enabled:active:not-data-active:bg-(--state-pressed) enabled:data-pressed:not-data-active:bg-(--state-pressed) enabled:active:shadow-[inset_0_0_0_0.5px_rgb(0_0_0/20%)]",
        secondary: "bg-[var(--button-standard-secondary)] text-white",
        ghost: "bg-transparent text-foreground shadow-none enabled:hover:not-data-active:bg-(--state-hover-control) enabled:active:not-data-active:bg-(--state-pressed) enabled:data-pressed:not-data-active:bg-(--state-pressed) enabled:active:shadow-none",
        destructive: "bg-[var(--button-standard-destructive)] text-white",
        link: "bg-transparent text-[var(--button-standard-link)] shadow-none underline-offset-4 hover:underline enabled:active:shadow-[inset_0_0_0_100px_rgb(255_255_255/8%)]",
      },
      size: {
        xs: "h-(--size-control-xs) gap-(--space-xs) px-(--space-md) text-small leading-[16.5px] has-[>svg,>[data-slot=pressable-content]>svg]:px-(--space-sm) [&_svg:not([class*='size-'])]:size-3",
        sm: "h-(--size-control-sm) gap-(--space-sm) px-(--space-xl) has-[>svg,>[data-slot=pressable-content]>svg]:px-(--space-lg)",
        default: standardMedium,
        md: standardMedium,
        lg: "h-(--size-control-lg) gap-(--space-sm) px-(--space-3xl) has-[>svg,>[data-slot=pressable-content]>svg]:px-(--space-2xl)",
        "icon-xs": "size-(--size-control-xs) p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-(--size-control-sm) p-0",
        icon: "size-(--size-control-md) p-0",
        "icon-lg": "size-(--size-control-lg)",
      },
      active: {
        true: "data-active:bg-[var(--control-selection)] data-active:text-white data-active:shadow-sunken",
        false: "",
      },
    },
    defaultVariants: { variant: "default", size: "default", active: false },
  },
)

type ButtonAppearance = "standard"
type ButtonVariantOptions = VariantProps<typeof standardButtonVariants> & {
  appearance?: ButtonAppearance
  className?: string
}

function buttonVariants({ className, ...options }: ButtonVariantOptions = {}) {
  return cn(standardButtonVariants(options), className)
}

type ButtonProps = React.ComponentProps<"button"> &
  ButtonVariantOptions & {
    asChild?: boolean
    activeTint?: string
    backgroundTint?: string
    plain?: boolean
    fullWidth?: boolean
    hoverEffect?: boolean
  }

function preventActivation(event: React.SyntheticEvent) {
  event.preventDefault()
  event.stopPropagation()
}

function Button({
  appearance: _appearance,
  variant: requestedVariant,
  size: requestedSize,
  active,
  activeTint,
  backgroundTint,
  plain = false,
  fullWidth = false,
  hoverEffect = false,
  asChild = false,
  className,
  style,
  disabled = false,
  type,
  "aria-pressed": ariaPressed,
  "aria-disabled": ariaDisabled,
  tabIndex,
  onClickCapture,
  onAuxClickCapture,
  onKeyDownCapture,
  onPointerDown,
  onPointerCancel,
  onPointerLeave,
  onKeyDown,
  onKeyUp,
  onBlur,
  onClick,
  children,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button"
  const selected = active ?? (ariaPressed === true || ariaPressed === "true")
  const blocked = disabled || ariaDisabled === true || ariaDisabled === "true"
  const variant = requestedVariant ?? "default"
  const size = requestedSize ?? "default"
  // Keep the pressed paint through mouse-up so a controlled active toggle lands
  // on the same frame as the release instead of flashing back to the idle fill.
  const [pressed, setPressed] = React.useState(false)
  const fill = selected
    ? activeTint && `color-mix(in srgb, ${activeTint} 80%, #000)`
    : backgroundTint
  // Slot gives child props priority, so normalize disabled child semantics first.
  const content =
    asChild && blocked && React.isValidElement<React.HTMLAttributes<HTMLElement>>(children)
      ? React.cloneElement(children, {
          "aria-disabled": true,
          tabIndex: -1,
          onClickCapture: preventActivation,
          onAuxClickCapture: preventActivation,
          onKeyDownCapture: (event) => {
            if (event.key === "Enter" || event.key === " ") preventActivation(event)
            else children.props.onKeyDownCapture?.(event)
          },
        })
      : children
  return (
    <Comp
      {...props}
      type={asChild ? type : (type ?? "button")}
      disabled={asChild ? undefined : blocked}
      aria-disabled={blocked || undefined}
      aria-pressed={active == null ? ariaPressed : active}
      tabIndex={asChild && blocked ? -1 : tabIndex}
      data-slot="button"
      data-appearance="standard"
      data-variant={variant}
      data-size={size}
      data-active={selected || undefined}
      data-pressed={pressed || undefined}
      className={cn(
        buttonVariants({ variant, size, active: selected }),
        plain && "rounded-none",
        fullWidth && "w-full",
        hoverEffect && !blocked && "hover:brightness-[1.025]",
        className,
      )}
      style={fill ? { background: fill, ...style } : style}
      onClickCapture={(event) => {
        if (blocked) {
          preventActivation(event)
          return
        }
        onClickCapture?.(event)
      }}
      onAuxClickCapture={(event) => {
        if (blocked) preventActivation(event)
        else onAuxClickCapture?.(event)
      }}
      onKeyDownCapture={(event) => {
        if (blocked && (event.key === "Enter" || event.key === " ")) preventActivation(event)
        else onKeyDownCapture?.(event)
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        if (!event.defaultPrevented && !blocked && event.button === 0) setPressed(true)
      }}
      onPointerCancel={(event) => {
        setPressed(false)
        onPointerCancel?.(event)
      }}
      onPointerLeave={(event) => {
        setPressed(false)
        onPointerLeave?.(event)
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        const activates = event.key === "Enter" || (!asChild && event.key === " ")
        if (!event.defaultPrevented && !blocked && activates) setPressed(true)
      }}
      onKeyUp={(event) => {
        onKeyUp?.(event)
        if (event.defaultPrevented) setPressed(false)
      }}
      onBlur={(event) => {
        setPressed(false)
        onBlur?.(event)
      }}
      onClick={(event) => {
        try {
          onClick?.(event)
        } finally {
          setPressed(false)
        }
      }}
    >
      {wrapPressableContent(content, asChild)}
    </Comp>
  )
}

export { Button, buttonVariants }
export type { ButtonProps, ButtonAppearance }
