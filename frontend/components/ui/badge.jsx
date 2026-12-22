import * as React from "react"
import { cva } from "class-variance-authority";
import { cn } from "@/lib/cn"
import { CircleCheckIcon, CircleXIcon, InfoIcon, TriangleAlertIcon } from "lucide-react"

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center gap-1.5 font-sans text-xs font-medium tracking-normal whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3.5 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "text-foreground [&>svg]:text-success",
        success: "text-foreground [&>svg]:text-success",
        info: "text-foreground [&>svg]:text-success",
        warning: "text-foreground [&>svg]:text-warning",
        danger: "text-foreground [&>svg]:text-destructive",
        secondary: "text-muted-foreground",
        outline: "font-mono text-muted-foreground",
        tag: "rounded-sm border border-input bg-background px-1.5 py-0.5 font-mono text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const ICONS = { success: CircleCheckIcon, info: InfoIcon, warning: TriangleAlertIcon, danger: CircleXIcon }

function Badge({
  className,
  variant = "default",
  icon: Icon = ICONS[variant],
  children,
  ...props
}) {
  return (
    <span
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    >
      {Icon && <Icon aria-hidden="true" />}
      {children}
    </span>
  )
}

export { Badge, badgeVariants }
