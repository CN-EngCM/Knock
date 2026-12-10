import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

const badgeVariants = cva(
  "group/badge inline-flex w-fit shrink-0 cursor-default select-none items-center justify-center gap-1 overflow-hidden tabular-nums rounded-md border border-transparent px-1.5 py-px text-caption leading-[13.333px] font-medium whitespace-nowrap outline-none aria-invalid:border-destructive [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-primary-fill text-primary-foreground [a]:hover:brightness-105",
        secondary:
          "bg-[var(--avatar-background,var(--secondary))] text-foreground [a]:hover:brightness-110",
        destructive:
          "bg-(--button-standard-destructive) text-white [a]:hover:brightness-105",
        // 状态语义：低饱和底 + 语义文字 + 同色细边，深浅外观共用；只换色相，不换尺寸。
        success:
          "border-[color-mix(in_srgb,var(--success)_34%,transparent)] bg-[color-mix(in_srgb,var(--success)_14%,transparent)] text-[color:color-mix(in_srgb,var(--success)_75%,var(--foreground))] [a]:hover:brightness-105",
        warning:
          "border-[color-mix(in_srgb,var(--warning)_34%,transparent)] bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] text-[color:color-mix(in_srgb,var(--warning)_75%,var(--foreground))] [a]:hover:brightness-105",
        danger:
          "border-[color-mix(in_srgb,var(--destructive)_34%,transparent)] bg-[color-mix(in_srgb,var(--destructive)_14%,transparent)] text-[color:color-mix(in_srgb,var(--destructive)_75%,var(--foreground))] [a]:hover:brightness-105",
        info:
          "border-[color-mix(in_srgb,var(--info)_34%,transparent)] bg-[color-mix(in_srgb,var(--info)_14%,transparent)] text-[color:color-mix(in_srgb,var(--info)_75%,var(--foreground))] [a]:hover:brightness-105",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "[a]:hover:bg-muted [a]:hover:text-muted-foreground dark:[a]:hover:bg-muted/50",
        link: "text-[var(--button-standard-link)] underline-offset-4 [a]:hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
