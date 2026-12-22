import { clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const twMerge = extendTailwindMerge({ extend: { classGroups: { 'font-size': ['stamp'] } } })

export function cn(...inputs) {
  return twMerge(clsx(inputs))
}
