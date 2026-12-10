import * as React from "react"
import { cn } from "@/lib/utils"
import { Slider as SliderPrimitive } from "radix-ui"

function snapControlValue(value: number, min: number, max: number, step: number) {
  const increment = step > 0 ? step : 1
  return Number(
    Math.max(min, Math.min(max, min + Math.round((value - min) / increment) * increment)).toFixed(
      10,
    ),
  )
}

function controlKeyValue(key: string, value: number, min: number, max: number, step: number) {
  if (key === "Home") return min

  if (key === "End") return max

  if (key === "ArrowUp" || key === "ArrowRight") return value + step

  if (key === "ArrowDown" || key === "ArrowLeft") return value - step

  if (key === "PageUp") return value + step * 10

  if (key === "PageDown") return value - step * 10

  return null
}

/** Editable readout shared by the inspector fader and rotary control. */
function ControlValue({
  value,
  onValueChange,
  onValueCommit,
  min,
  max,
  step,
  precision = 2,
  disabled,
  label,
  width = 68,
  format,
  accentColor,
}: {
  value: number
  onValueChange: (value: number) => void
  onValueCommit?: (value: number) => void
  min: number
  max: number
  step: number
  precision?: number
  disabled?: boolean
  label: string
  width?: React.CSSProperties["width"]
  format?: (value: number) => string
  accentColor?: string
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState("")
  const inputRef = React.useRef<HTMLInputElement>(null)

  const drag = React.useRef<{
    y: number
    value: number
    moved: boolean
    last: number
  } | null>(null)

  const readoutRef = React.useRef<HTMLSpanElement>(null)
  const restoreReadout = React.useRef(false)
  const finished = React.useRef(false)

  React.useLayoutEffect(() => {
    const input = inputRef.current
    if (editing && input) {
      input.select()
      // 弹层在 document 捕获阶段处理 Esc，先为当前输入框保留这次取消操作。
      const view = input.ownerDocument.defaultView
      const preventLayerDismiss = (event: KeyboardEvent) => {
        if (event.key === "Escape" && event.target === input && !event.isComposing) event.preventDefault()
      }
      view?.addEventListener("keydown", preventLayerDismiss, true)
      return () => view?.removeEventListener("keydown", preventLayerDismiss, true)
    }
    if (restoreReadout.current) {
      restoreReadout.current = false
      readoutRef.current?.focus({ preventScroll: true })
    }
  }, [editing])

  const commitDraft = () => {
    if (finished.current) return

    finished.current = true

    const parsed = Number(draft)

    if (draft.trim() && Number.isFinite(parsed)) {
      const next = snapControlValue(parsed, min, max, step)
      onValueChange(next)
      onValueCommit?.(next)
    }

    setEditing(false)
  }

  return (
    <span
      className="group/value relative inline-flex h-[22px] shrink-0 items-center text-small font-medium tabular-nums"
      style={{
        width,
      }}
    >
      {!disabled && !editing && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-(--motion-quick-out) ease-(--motion-ease) group-hover/control:duration-(--motion-quick-in) group-focus-within/control:duration-(--motion-quick-in) group-hover/control:opacity-100 group-focus-within/control:opacity-100"
          style={{
            color: accentColor ?? "var(--control-chevron)",
          }}
        >
          <svg
            className="absolute -top-px left-1/2 -translate-x-1/2"
            width="11"
            height="4"
            viewBox="0 0 11 4"
          >
            <path
              d="m1 3 4.5-2L10 3"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </svg>
          <svg
            className="absolute -bottom-px left-1/2 -translate-x-1/2"
            width="11"
            height="4"
            viewBox="0 0 11 4"
          >
            <path
              d="m1 1 4.5 2L10 1"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </svg>
        </span>
      )}
      {editing ? (
        <input
          ref={inputRef}
          type="number"
          aria-label={`${label} value`}
          min={min}
          max={max}
          step={step}
          value={draft}
          disabled={disabled}
          className="h-[22px] w-full min-w-0 appearance-none rounded-[3px] border border-primary bg-input px-1 text-center text-small leading-4 text-foreground outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault()
              e.stopPropagation()
              restoreReadout.current = true
              if (e.key === "Enter") return commitDraft()
              finished.current = true
              setEditing(false)
            }
          }}
        />
      ) : (
        <span
          ref={readoutRef}
          role="spinbutton"
          data-slot="control-value"
          tabIndex={disabled ? -1 : 0}
          aria-label={`${label} value`}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={format?.(value)}
          aria-disabled={disabled || undefined}
          title="拖拽调整；Shift 5 倍速度，Alt 1/5 速度；点击输入"
          className="block w-full touch-none select-none rounded-[3px] px-px py-0.5 text-center text-small leading-4 font-medium text-foreground/90 tabular-nums outline-none"
          onPointerDown={(e) => {
            if (disabled || e.button !== 0) return

            e.currentTarget.setPointerCapture(e.pointerId)

            drag.current = {
              y: e.clientY,
              value,
              moved: false,
              last: value,
            }
          }}
          onPointerMove={(e) => {
            const current = drag.current

            if (!current || disabled) return

            const dy = current.y - e.clientY

            if (Math.abs(dy) > 2) current.moved = true

            if (current.moved) {
              current.last = snapControlValue(
                current.value + ((dy * (max - min)) / 150) * (e.shiftKey ? 5 : e.altKey ? 0.2 : 1),
                min,
                max,
                step,
              )
              onValueChange(current.last)
            }
          }}
          onPointerUp={() => {
            if (!drag.current || disabled) return

            const current = drag.current
            drag.current = null

            if (current.moved) onValueCommit?.(current.last)
            else {
              finished.current = false
              setDraft(String(value))
              setEditing(true)
            }
          }}
          onLostPointerCapture={() => {
            drag.current = null
          }}
          onKeyDown={(e) => {
            if (disabled) return

            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault()
              finished.current = false
              setDraft(String(value))
              setEditing(true)
              return
            }

            const next = controlKeyValue(e.key, value, min, max, step)

            if (next != null) {
              e.preventDefault()
              const result = snapControlValue(next, min, max, step)
              onValueChange(result)
              onValueCommit?.(result)
            }
          }}
        >
          {format ? format(value) : value.toFixed(precision)}
        </span>
      )}
    </span>
  )
}

type DesktopSliderProps = Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> & {
  appearance?: "desktop"
  value: number
  onValueChange: (value: number) => void
  onValueCommit?: (value: number) => void
  min?: number
  max?: number
  step?: number
  size?: "sm" | "default" | "lg"
  thumb?: "pointer" | "round"
  track?: "default" | "hue" | "saturation" | "luminance" | (string & {})
  levels?: {
    left: number
    right: number
  }
  showValue?: boolean
  showTrack?: boolean
  precision?: number
  valueWidth?: React.CSSProperties["width"]
  resetValue?: number
  label?: string
  accentColor?: string
  disabled?: boolean
}

/** Inspector fader, independently implemented from the public interactive preview. */
function DesktopSlider({
  appearance = "desktop",
  value,
  onValueChange,
  onValueCommit,
  min = 0,
  max = 100,
  step = 1,
  size = "default",
  thumb = "pointer",
  track = "default",
  levels,
  showValue = true,
  showTrack = true,
  precision = 2,
  valueWidth = 68,
  resetValue = (min + max) / 2,
  label,
  accentColor,
  disabled = false,
  className,
  style,
  ...props
}: DesktopSliderProps) {
  const railRef = React.useRef<HTMLDivElement>(null)

  const drag = React.useRef<{
    x: number
    value: number
    last: number
  } | null>(null)

  const [dragging, setDragging] = React.useState(false)
  const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0
  const name = label ?? props["aria-label"] ?? "Slider"
  const round = thumb === "round"

  const backgrounds: Record<string, string> = {
    hue: "var(--slider-hue)",
    saturation: "var(--slider-saturation)",
    luminance: "var(--slider-luminance)",
  }

  const background =
    track === "default"
      ? round
        ? "var(--input)"
        : "color-mix(in srgb, var(--muted-foreground) 82%, transparent)"
      : (backgrounds[track] ?? track)

  const change = (raw: number) => {
    const next = snapControlValue(raw, min, max, step)
    onValueChange(next)

    if (drag.current) drag.current.last = next

    return next
  }

  return (
    <div
      {...props}
      data-slot="slider"
      data-appearance={appearance}
      data-thumb={thumb}
      data-dragging={dragging || undefined}
      data-disabled={disabled || undefined}
      className={cn(
        "group/control flex w-full min-w-0 cursor-default select-none items-center gap-2",
        disabled && "opacity-(--state-disabled-opacity)",
        className,
      )}
      style={style}
    >
      {showTrack && (
        <div
          ref={railRef}
          role="slider"
          aria-label={name}
          aria-orientation="horizontal"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-disabled={disabled || undefined}
          tabIndex={disabled ? -1 : 0}
          className={cn(
            "relative flex-1 touch-none rounded-sm outline-none",
            round ? "min-w-[60px]" : "min-w-6",
            size === "sm" ? "h-5" : size === "lg" ? "h-7" : "h-[22px]",
          )}
          onPointerDown={(e) => {
            if (disabled || e.button !== 0) return

            e.currentTarget.focus()
            e.currentTarget.setPointerCapture(e.pointerId)
            const rect = e.currentTarget.getBoundingClientRect()
            const inset = round ? 11 : 4.5
            const next = change(
              min +
                ((e.clientX - rect.left - inset) / Math.max(1, rect.width - inset * 2)) *
                  (max - min),
            )

            drag.current = {
              x: e.clientX,
              value: next,
              last: next,
            }

            setDragging(true)
          }}
          onPointerMove={(e) => {
            if (!drag.current || disabled) return

            const width = railRef.current?.getBoundingClientRect().width ?? 1

            change(
              drag.current.value +
                ((e.clientX - drag.current.x) / Math.max(1, width - (round ? 22 : 9))) *
                  (max - min) *
                  (e.shiftKey ? 5 : e.altKey ? 0.2 : 1),
            )
          }}
          onPointerUp={() => {
            if (drag.current) onValueCommit?.(drag.current.last)

            drag.current = null
            setDragging(false)
          }}
          onLostPointerCapture={() => {
            drag.current = null
            setDragging(false)
          }}
          onDoubleClick={() => {
            if (!disabled) {
              const next = change(resetValue)
              onValueCommit?.(next)
            }
          }}
          onKeyDown={(e) => {
            if (disabled) return

            const next = controlKeyValue(e.key, value, min, max, step)

            if (next != null) {
              e.preventDefault()
              const changed = change(next)
              onValueCommit?.(changed)
            }
          }}
        >
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute top-1/2 -translate-y-1/2 overflow-hidden",
              round
                ? "inset-x-0 h-[22px] rounded-full shadow-well"
                : "inset-x-0.5 h-0.5 rounded-full shadow-[0_1px_0_#ffffff0d]",
            )}
            style={{
              background,
            }}
          >
            {round && levels && (
              <span className="absolute inset-x-[10px] inset-y-[5px] flex flex-col justify-between">
                <span
                  className="h-1 bg-[var(--meter-green)]"
                  style={{
                    width: `${Math.max(0, Math.min(1, levels.left)) * 100}%`,
                  }}
                />
                <span
                  className="h-1 bg-[var(--meter-green)]"
                  style={{
                    width: `${Math.max(0, Math.min(1, levels.right)) * 100}%`,
                  }}
                />
              </span>
            )}
          </span>
          {round ? (
            <span
              aria-hidden
              className="pointer-events-none absolute top-1/2 size-[19px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[linear-gradient(var(--slider-thumb-top),var(--slider-thumb-bottom))] shadow-raised"
              style={{
                left: `calc(11px + (100% - 22px) * ${ratio})`,
              }}
            />
          ) : (
            <svg
              aria-hidden
              viewBox="0 0 9 11"
              className="pointer-events-none absolute top-1/2 h-[11px] w-[9px] -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `calc(4.5px + (100% - 9px) * ${ratio})`,
              }}
            >
              <polygon
                points="0.5,0.5 8.5,0.5 8.5,7.5 4.5,10.5 0.5,7.5"
                fill="var(--slider-pointer)"
                stroke="var(--slider-pointer-border)"
                strokeWidth="0.5"
              />
            </svg>
          )}
        </div>
      )}
      {showValue && (
        <ControlValue
          {...{
            value,
            onValueChange,
            onValueCommit,
            min,
            max,
            step,
            precision,
            disabled,
            accentColor,
          }}
          label={name}
          width={valueWidth}
        />
      )}
    </div>
  )
}

type StandardSliderProps = Omit<
  React.ComponentProps<typeof SliderPrimitive.Root>,
  "children" | "asChild"
> & {
  appearance: "standard"
  label?: string
  /** Accessible name for each thumb, in value order. */
  thumbLabels?: string[]
}

type SliderProps = DesktopSliderProps | StandardSliderProps

/** General-purpose range control, using Radix for multi-thumb and direction semantics. */
function StandardSlider({
  appearance,
  value,
  defaultValue,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  orientation = "horizontal",
  disabled = false,
  label,
  thumbLabels,
  className,
  "aria-label": ariaLabel,
  ...props
}: StandardSliderProps) {
  // Radix's uncontrolled keyboard commit runs inside a state updater. Own that
  // state here so consumer callbacks always run from an event, including in StrictMode.
  const [internalValue, setInternalValue] = React.useState(() => defaultValue ?? [min])
  const values = value ?? internalValue
  const name = label ?? ariaLabel ?? "Slider"

  return (
    <SliderPrimitive.Root
      {...props}
      value={values}
      onValueChange={(next) => {
        if (value === undefined) setInternalValue(next)
        onValueChange?.(next)
      }}
      min={min}
      max={max}
      step={step}
      orientation={orientation}
      disabled={disabled}
      aria-label={name}
      aria-disabled={disabled}
      data-slot="slider"
      data-appearance={appearance}
      className={cn(
        "gan-no-drag relative flex w-full touch-none select-none items-center data-disabled:opacity-(--state-disabled-opacity)",
        orientation === "vertical" ? "h-44 flex-col" : "h-[22px]",
        className,
      )}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className={cn(
          "relative grow overflow-hidden rounded-full bg-input shadow-[inset_0_1px_1px_rgb(0_0_0/9%),0_0.5px_0_rgb(255_255_255/7%)] dark:shadow-[inset_0_1px_1px_rgb(0_0_0/26.7%),0_0.5px_0_rgb(255_255_255/7%)]",
          orientation === "vertical" ? "h-full w-[3px]" : "h-[3px] w-full",
        )}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn("absolute bg-primary", orientation === "vertical" ? "w-full" : "h-full")}
        />
      </SliderPrimitive.Track>
      {values.map((_, index) => (
        <SliderPrimitive.Thumb
          key={index}
          data-slot="slider-thumb"
          aria-label={thumbLabels?.[index] ?? (values.length === 1 ? name : `${name} ${index + 1}`)}
          className="block size-3 shrink-0 cursor-default rounded-full border-0 bg-[var(--slider-standard-thumb)] shadow-raised outline-none motion-safe:transition-transform motion-safe:duration-(--motion-quick-in) motion-safe:ease-(--motion-ease) motion-safe:not-data-disabled:hover:scale-110 motion-safe:not-data-disabled:active:scale-125"
        />
      ))}
    </SliderPrimitive.Root>
  )
}

/** 栏内的原生单值滑条，保留表单属性、方向键及可取消的双击复位。 */
function RangeInput({
  value, onValueChange, min = 0, max = 1, step = 0.01, resetValue,
  tint = "var(--primary)", format, className, style, onDoubleClick, ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max" | "step"> & {
  /** 当前数值。 */
  value: number
  /** 数值变化时接收范围内的新值。 */
  onValueChange: (value: number) => void
  /** 最小值。 */
  min?: number
  /** 最大值。 */
  max?: number
  /** 步进。 */
  step?: number
  /** 双击时恢复的数值。 */
  resetValue?: number
  /** 已填充轨道的颜色。 */
  tint?: string
  /** 返回读屏器播报的数值文本。 */
  format?: (value: number) => string
}) {
  const clamp = (next: number) => Math.max(min, Math.min(max, next))
  const current = clamp(value)
  const percent = max > min ? (current - min) / (max - min) * 100 : 0
  return <input
    {...props}
    type="range"
    min={min}
    max={max}
    step={step}
    value={current}
    aria-label={props["aria-label"] ?? "Value"}
    aria-valuetext={format?.(current) ?? props["aria-valuetext"]}
    onChange={event => onValueChange(clamp(event.currentTarget.valueAsNumber))}
    onDoubleClick={event => {
      onDoubleClick?.(event)
      if (!event.defaultPrevented && !props.disabled && resetValue != null) onValueChange(clamp(resetValue))
    }}
    className={cn("gan-range-input gan-no-drag h-(--size-control-sm) min-w-0 cursor-default appearance-none rounded-full disabled:opacity-(--state-disabled-opacity)", className)}
    style={{ background: `linear-gradient(var(--bar-fill-direction, to right), ${tint} ${percent}%, var(--input) ${percent}%) center / 100% 3px no-repeat`, ...style }}
  />
}

function Slider(props: SliderProps) {
  return props.appearance === "standard" ? (
    <StandardSlider {...props} />
  ) : (
    <DesktopSlider {...props} />
  )
}

export { Slider, RangeInput, ControlValue, snapControlValue, controlKeyValue }
export type { SliderProps, DesktopSliderProps, StandardSliderProps }
