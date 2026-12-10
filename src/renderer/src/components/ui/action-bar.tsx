import * as React from "react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Input } from "@/components/ui/input"
import { RangeInput } from "@/components/ui/slider"
import { Progress } from "@/components/ui/progress"

type ActionBarTheme = "charcoal" | "dark" | "light"
type TimecodeFormat = "hh:mm:ss:ff" | "mm:ss:ff"

/** Format a frame count as drop-free timecode. Frame rate is rounded to a whole number. */
function formatTimecode(
  frames: number,
  frameRate = 25,
  format: TimecodeFormat = "hh:mm:ss:ff",
): string {
  const fps = Math.max(1, Math.round(frameRate))
  const totalFrames = Math.max(0, Math.floor(frames))
  const parts = [
    Math.floor(totalFrames / fps / 3600),
    Math.floor(totalFrames / fps / 60) % 60,
    Math.floor(totalFrames / fps) % 60,
    totalFrames % fps,
  ]
  const visible = format === "mm:ss:ff" ? [Math.floor(totalFrames / fps / 60), ...parts.slice(2)] : parts

  return visible.map((part) => String(part).padStart(2, "0")).join(":")
}

/** Transport band. Button groups are composed with ActionBarGroup. */
function ActionBar({
  theme,
  className,
  style,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { theme?: ActionBarTheme }) {
  // 未传 theme 时跟随应用主题：--action-auto-* 在暗色下为同调石墨材质（明度与 charcoal 相当），浅色下为浅色栏材质。
  const surface =
    theme === "dark"
      ? "var(--action-dark-surface)"
      : theme === "light"
        ? "var(--action-light-surface)"
        : theme == null
          ? "var(--action-auto-surface)"
          : "var(--action-surface)"
  return (
    <div
      data-slot="action-bar"
      data-theme={theme ?? "auto"}
      className={cn(
        "gan-no-drag flex min-w-0 flex-wrap items-center justify-between gap-x-7 gap-y-3 px-(--space-2xl) py-3.5 select-none shadow-[0_1px_2px_rgb(0_0_0/32%)]",
        theme && (theme === "light" ? "gan-surface-light" : "gan-surface-dark"),
        className,
      )}
      style={
        {
          background: surface,
          color:
            theme === "light"
              ? "var(--action-light-foreground)"
              : theme == null
                ? "var(--action-auto-foreground)"
                : "var(--action-foreground)",
          ...style,
        } as React.CSSProperties
      }
      {...props}
    />
  )
}
function ActionBarGroup({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <ButtonGroup data-action-bar-group="" className={cn("gan-no-drag shrink-0 rounded-lg", className)} {...props} />
}

function ActionBarButton({
  size = "icon",
  plain,
  variant = plain ? "ghost" : "default",
  active,
  activeTint,
  style,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      data-action-bar-button=""
      size={size}
      variant={variant}
      active={active}
      style={active && activeTint ? { background: activeTint, color: "white", ...style } : style}
      {...props}
    />
  )
}

function ActionBarSeparator({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="action-bar-separator"
      aria-hidden
      className={cn(
        "mx-1 h-5 w-0 shrink-0 border-s border-black/25",
        className,
      )}
      {...props}
    />
  )
}
function ActionBarWell({
  maxWidth = 320,
  className,
  style,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { maxWidth?: number }) {
  return (
    <div
      data-slot="action-bar-well"
      data-max-width={maxWidth}
      className={cn(
        "min-w-0 max-w-full rounded-lg bg-well px-2.5 py-2 text-center text-foreground shadow-well",
        className,
      )}
      style={{ maxWidth: `min(${maxWidth}px, 100%)`, ...style }}
      {...props}
    />
  )
}
function TransportWell({
  frames,
  frameRate = 25,
  duration,
  onSeek,
  detail,
  format = "hh:mm:ss:ff",
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, "onSeek"> & {
  frames: number
  frameRate?: number
  duration?: number
  onSeek?: (frames: number) => void
  detail?: React.ReactNode
  format?: TimecodeFormat
}) {
  const fps = Math.max(1, Math.round(frameRate))
  const limit = Math.max(0, Math.floor(duration ?? Math.max(frames, fps * 60)))
  const safeFrames = Math.max(0, Math.min(limit, Math.floor(frames)))
  const timecode = formatTimecode(safeFrames, fps, format)
  return (
    <ActionBarWell
      data-well="transport"
      className={cn("w-[210px] shrink-0", className)}
      {...props}
    >
      <div className="text-micro leading-[13.5px] font-medium text-muted-foreground">Timecode</div>
      <output
        aria-label="Timecode"
        aria-live="off"
        className="block font-mono text-readout leading-[27.5px] tracking-normal text-foreground"
      >
        {timecode}
      </output>
      <div className="text-micro leading-[13.5px] font-medium text-muted-foreground tabular-nums">
        {detail ?? `${frameRate} fps`}
      </div>
      {onSeek && (
        <RangeInput
          aria-label="Seek position"
          aria-valuetext={timecode}
          max={limit}
          step={1}
          value={safeFrames}
          onValueChange={onSeek}
          className="mt-1 w-full"
        />
      )}
    </ActionBarWell>
  )
}
function MusicWell({
  bars,
  beats,
  tempo,
  meter = "4/4",
  onTempoChange,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  bars: number
  beats: number
  tempo: number
  meter?: string
  onTempoChange?: (tempo: number) => void
}) {
  const [tempoDraft, setTempoDraft] = React.useState(String(tempo))

  React.useEffect(() => setTempoDraft(String(tempo)), [tempo])

  return (
    <ActionBarWell
      data-well="music"
      className={cn(
        "flex w-[228px] shrink-0 items-center justify-evenly gap-4 [&>div]:min-w-0",
        className,
      )}
      {...props}
    >
      <div>
        <div className="text-micro text-muted-foreground">POSITION</div>
        <output aria-label="Musical position" aria-live="off" className="text-base tabular-nums">
          {String(bars).padStart(3, "0")} · {beats}
        </output>
      </div>
      <span className="h-7 w-0 border-s border-line" />
      <div>
        <div className="text-micro text-muted-foreground">TEMPO</div>
        {onTempoChange ? (
          <Input
            aria-label="Tempo"
            type="number"
            min={20}
            max={300}
            value={tempoDraft}
            onChange={(e) => {
              const draft = e.target.value
              setTempoDraft(draft)
              const value = Number(draft)
              if (draft.trim() && Number.isFinite(value) && value >= 20 && value <= 300) {
                onTempoChange(value)
              }
            }}
            onBlur={() => setTempoDraft(String(tempo))}
            className="w-16 text-center tabular-nums"
          />
        ) : (
          <output className="text-base tabular-nums">{tempo}</output>
        )}
      </div>
      <div>
        <div className="text-micro text-muted-foreground">METER</div>
        <output className="text-base tabular-nums">{meter}</output>
      </div>
    </ActionBarWell>
  )
}
function TaskWell({
  label,
  progress,
  detail,
  onCancel,
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, "onCancel"> & {
  label: React.ReactNode
  progress: number
  detail?: React.ReactNode
  onCancel?: () => void
}) {
  const clamped = Math.max(0, Math.min(1, progress))
  return (
    <ActionBarWell data-well="task" className={cn("w-[280px] text-left", className)} {...props}>
      <div className="flex items-center justify-between gap-3 text-small">
        <span className="truncate">{label}</span>
        {onCancel && (
          <Button variant="ghost" size="icon-xs"
            aria-label="Cancel task"
            onClick={onCancel}
          >
            ×
          </Button>
        )}
      </div>
      <Progress
        aria-label={typeof label === "string" ? label : "Task progress"}
        value={clamped}
        max={1}
        className="my-1 w-full"
      />
      <div className="text-micro text-muted-foreground tabular-nums">{detail ?? `${Math.round(clamped * 100)}%`}</div>
    </ActionBarWell>
  )
}
function ActionBarSlider({ className, ...props }: React.ComponentProps<typeof RangeInput>) {
  return <RangeInput data-slot="action-bar-slider" className={cn("w-[120px]", className)} {...props} />
}

export {
  ActionBar,
  ActionBarButton,
  ActionBarGroup,
  ActionBarSeparator,
  ActionBarWell,
  ActionBarSlider,
  TransportWell,
  MusicWell,
  TaskWell,
  formatTimecode,
}
export type { ActionBarTheme, TimecodeFormat }
