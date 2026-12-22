import { forwardRef } from 'react'
import {
  AlertCircle, CircleCheck, CircleMinus, CircleX, Clock3, LoaderCircle, Lock, ShieldAlert, TriangleAlert, Undo2,
} from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/cn'
import { formatDate } from '@/lib/utils'

export function PageHeader({ title, description, actions }) {
  return (
    <div className="relative isolate -mt-4 mb-6 flex flex-col gap-4 py-6 md:-mt-8 sm:flex-row sm:items-start sm:justify-between">
      <div aria-hidden="true" className="ledger-grid absolute inset-y-0 left-1/2 -z-10 w-screen -translate-x-1/2 border-b" />
      <div className="min-w-0 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
        {description && <div className="max-w-2xl text-sm text-muted-foreground">{description}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export function PageLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <div className="grid gap-4 sm:grid-cols-3"><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
      <Skeleton className="h-48 w-full" />
    </div>
  )
}

export function NoAccess({ title }) {
  return (
    <Alert className="max-w-lg">
      <Lock />
      <AlertTitle>{title || 'You do not have access to this'}</AlertTitle>
      <AlertDescription>Ask the owner of your organization to change your role.</AlertDescription>
    </Alert>
  )
}

export function ErrorAlert({ children, className }) {
  if (!children) return null
  return (
    <Alert variant="destructive" className={cn('mb-4', className)}>
      <AlertCircle />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

export function Empty({ icon: Icon, title, children, action }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {Icon && <div className="mb-1 flex size-11 items-center justify-center rounded-sm border bg-accent text-accent-foreground"><Icon className="size-5" /></div>}
      {title && <p className="font-medium">{title}</p>}
      {children && <div className="max-w-sm text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

const ROLE = { owner: 'Owner', developer: 'Developer', viewer: 'Viewer' }
export function RoleBadge({ role }) {
  if (!role) return null
  return <Badge variant="secondary">{ROLE[role] || role}</Badge>
}

const GOOD = ['up', 'healthy', 'running', 'active', 'deployed', 'success', 'promoted', 'recovered', 'passed']
const WAITING = ['awaiting_approval', 'queued', 'pending']
const BUSY = ['rolling out', 'deploying', 'started', 'cloned', 'built', 'verifying', 'rollback_started', 'rolling_back', 'building', 'promoting', 'starting', 'provisioning', 'ssl_provisioning', 'importing']
const BAD = ['rejected', 'down', 'failed', 'error', 'crashed', 'crashing', 'aborted', 'not_recovered', 'blocked']

function statusLook(status) {
  if (GOOD.includes(status)) return ['success', CircleCheck]
  if (WAITING.includes(status)) return ['warning', Clock3]
  if (BUSY.includes(status)) return ['warning', LoaderCircle]
  if (status === 'degraded') return ['warning', TriangleAlert]
  if (status === 'rolled_back') return ['warning', Undo2]
  if (status === 'quarantined') return ['danger', ShieldAlert]
  if (BAD.includes(status) || status.startsWith('failed')) return ['danger', CircleX]
  return ['secondary', CircleMinus]
}

export function StatusBadge({ status, children }) {
  const value = String(status || 'unknown').toLowerCase()
  const [variant, icon] = statusLook(value)
  return <Badge variant={variant} icon={icon}>{children || value.replace(/_/g, ' ')}</Badge>
}

const LOG_LINE = /^\[(\d{4}-\d\d-\d\dT[^\]]+)\]\s+\[(\w+)\]\s+(?:\[[^\]]*\]\s+)?(.*)$/
function LogLine({ text }) {
  const m = LOG_LINE.exec(String(text))
  if (!m) return <div className="break-words whitespace-pre-wrap">{text}</div>
  const t = new Date(m[1])
  const level = m[2].toUpperCase()
  const bad = level === 'ERROR' || level === 'FATAL'
  return (
    <div className={cn('flex gap-3', bad && 'text-destructive', level === 'WARN' && 'text-warning')}>
      <span className="shrink-0 text-muted-foreground tabular-nums" title={m[1]}>{isNaN(t) ? m[1] : t.toLocaleTimeString([], { hour12: false })}</span>
      <span className="min-w-0 break-words whitespace-pre-wrap">{m[3]}</span>
    </div>
  )
}

export const LogBox = forwardRef(function LogBox({ lines, empty = 'Waiting for output…', className, children }, ref) {
  return (
    <div ref={ref} className={cn('dark max-h-[28rem] overflow-auto rounded-sm border border-log-border bg-log p-4 font-mono text-xs leading-relaxed text-foreground', className)}>
      {children || ((!lines || lines.length === 0)
        ? <span className="text-muted-foreground">{empty}</span>
        : lines.map((l, i) => <LogLine key={i} text={l} />))}
    </div>
  )
})

export function when(t) {
  if (!t) return ''
  return formatDate(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${String(t).replace(' ', 'T')}Z`)
}
export const utc = (t) => (t && !/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? `${String(t).replace(' ', 'T')}Z` : t)

export function Github(props) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
      <path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.3 4.7 18.3 5 18.3 5c.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.1 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3" />
    </svg>
  )
}
