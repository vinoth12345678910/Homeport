import { cn } from "@/lib/cn"

function Skeleton({
  className,
  ...props
}) {
  return (
    <div
      data-slot="skeleton"
      className={cn("rounded-sm bg-secondary", className)}
      {...props}
    />
  )
}

export { Skeleton }
