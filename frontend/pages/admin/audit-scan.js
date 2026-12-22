import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { ScanSearch, ChevronDown, CircleX, TriangleAlert, CircleCheck, Copy, ShieldCheck, CircleMinus } from 'lucide-react'
import AdminLayout from '@/components/shell/AppShell'
import { PageHeader, PageLoading, NoAccess, ErrorAlert, Empty } from '@/components/shell/parts'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { useAuth, useGuard } from '@/lib/AuthContext'
import { formatDate, timeAgo } from '@/lib/utils'

const SEV_ORDER = { high: 0, medium: 1, low: 2 }
const SEV = { high: ['High', 'danger'], medium: ['Medium', 'warning'], low: ['Low', 'secondary'] }
const band = (s) => (s >= 80 ? ['Good', 'text-success', 'stroke-success'] : s >= 60 ? ['Needs work', 'text-warning', 'stroke-warning'] : ['At risk', 'text-destructive', 'stroke-destructive'])

function ScoreRing({ score }) {
  const r = 42; const c = 2 * Math.PI * r
  const [, , stroke] = band(score)
  return (
    <svg viewBox="0 0 100 100" className="size-28 shrink-0 -rotate-90" role="img" aria-label={`Score ${score} out of 100`}>
      <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" className="stroke-secondary" />
      <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" strokeLinecap="round" className={cn('transition-all duration-700', stroke)}
        strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} />
    </svg>
  )
}

function Fix({ text }) {
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast.success('Fix copied') } catch { toast.message('Fix', { description: text }) }
  }
  return (
    <div className="mt-2 flex items-start gap-2 rounded-lg border bg-muted/50 px-3 py-2">
      <span className="pt-0.5 text-xs font-semibold text-muted-foreground uppercase">Fix</span>
      <code className="min-w-0 flex-1 font-mono text-xs leading-relaxed break-words">{text}</code>
      <Button variant="ghost" size="icon" className="size-7 shrink-0" onClick={copy} aria-label="Copy the fix"><Copy className="size-3.5" /></Button>
    </div>
  )
}

function Problem({ r }) {
  const fail = r.status === 'fail'
  const [sev, sevVariant] = SEV[r.severity] || [r.severity, 'secondary']
  const Icon = fail ? CircleX : TriangleAlert
  return (
    <li className="flex gap-3 px-6 py-4">
      <Icon className={cn('mt-0.5 size-5 shrink-0', fail ? 'text-destructive' : 'text-warning')} aria-label={fail ? 'Failed' : 'Warning'} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{r.title}</span>
          <Badge variant={sevVariant}>{sev}</Badge>
          <Badge variant="secondary">{r.category}</Badge>
          {r.app && <Badge variant="outline" className="font-mono">{r.app}</Badge>}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{r.detail}</p>
        {r.fix && <Fix text={r.fix} />}
      </div>
    </li>
  )
}

export default function AuditScanPage() {
  const { user, loading: authLoading } = useGuard()
  const { can, access } = useAuth()
  const allowed = can('node.view')
  const [scan, setScan] = useState(undefined)
  const [hist, setHist] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showPassed, setShowPassed] = useState(false)

  const load = useCallback(() => Promise.all([api.getLatestScan(), api.getScanHistory()])
    .then(([l, h]) => { setScan(l); setHist(Array.isArray(h) ? h : []) })
    .catch(e => { setScan(null); setError(e.message) }), [])
  useEffect(() => { if (allowed) load() }, [allowed, load])

  const run = async () => {
    setBusy(true); setError('')
    try {
      const s = await api.runScan()
      setScan(s); setHist(await api.getScanHistory())
      toast.success(`Scan finished: ${s.score}/100`, { description: s.counts.fail ? `${s.counts.fail} check(s) failed.` : 'Nothing failed.' })
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  if (authLoading || (user && !access)) return <AdminLayout title="Security audit"><PageLoading /></AdminLayout>
  if (!allowed) return <AdminLayout title="Security audit"><NoAccess title="Only owners can run the security audit" /></AdminLayout>
  if (scan === undefined) return <AdminLayout title="Security audit"><PageLoading /></AdminLayout>

  const header = (
    <PageHeader title="Security audit" description="Checks this server and every app against a security checklist. Read-only: it never changes anything."
      actions={<Button onClick={run} disabled={busy}><ScanSearch className={cn(busy && 'animate-pulse')} /> {busy ? 'Scanning…' : 'Scan now'}</Button>} />
  )
  if (!scan) {
    return (
      <AdminLayout title="Security audit">{header}
        <ErrorAlert>{error}</ErrorAlert>
        <Card><Empty icon={ShieldCheck} title="No scan yet" action={<Button onClick={run} disabled={busy}><ScanSearch /> Run the first scan</Button>}>It takes a few seconds and gives you a score out of 100 with a fix for every miss.</Empty></Card>
      </AdminLayout>
    )
  }

  const bySeverity = (a, b) => (a.status === b.status ? 0 : a.status === 'fail' ? -1 : 1) || (SEV_ORDER[a.severity] ?? 3) - (SEV_ORDER[b.severity] ?? 3)
  const problems = scan.results.filter(r => r.status === 'fail' || r.status === 'warn').sort(bySeverity)
  const rest = scan.results.filter(r => r.status === 'pass' || r.status === 'skip')
  const prev = hist.length > 1 ? hist[1].score : null
  const diff = prev != null ? scan.score - prev : null
  const [word, tone] = band(scan.score)
  const recent = hist.slice(0, 5)

  return (
    <AdminLayout title="Security audit">
      {header}
      <ErrorAlert>{error}</ErrorAlert>

      <div className="mb-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardContent className="flex flex-wrap items-center gap-6">
            <div className="relative">
              <ScoreRing score={scan.score} />
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className={cn('font-display text-3xl font-bold tabular-nums', tone)}>{scan.score}</span>
                <span className="text-xs text-muted-foreground">of 100</span>
              </div>
            </div>
            <div className="grid min-w-0 flex-1 gap-3">
              <div>
                <div className={cn('font-display text-xl font-semibold', tone)}>{word}</div>
                <p className="text-sm text-muted-foreground">
                  Scanned {timeAgo(scan.at)}{scan.run_by ? ` by ${scan.run_by}` : ''}
                  {diff != null && diff !== 0 && <> · <span className={diff > 0 ? 'text-success' : 'text-destructive'}>{diff > 0 ? '+' : ''}{diff}</span> since the last scan</>}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-lg border bg-destructive/5 px-3 py-1.5 text-sm"><CircleX className="size-4 text-destructive" /><strong className="tabular-nums">{scan.counts.fail}</strong> failed</span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border bg-warning-soft px-3 py-1.5 text-sm"><TriangleAlert className="size-4 text-warning" /><strong className="tabular-nums">{scan.counts.warn}</strong> warnings</span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border bg-success-soft px-3 py-1.5 text-sm"><CircleCheck className="size-4 text-success" /><strong className="tabular-nums">{scan.counts.pass}</strong> passed</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent scans</CardTitle>
            <CardDescription>{hist.length} kept on this server</CardDescription>
          </CardHeader>
          <CardContent>
            {recent.length < 2 ? <p className="text-sm text-muted-foreground">Run another scan later to see the trend.</p> : (
              <ul className="grid gap-1.5">
                {recent.map((h, i) => {
                  const [, t] = band(h.score)
                  return (
                    <li key={`${h.at}-${i}`} className="flex items-center gap-3 text-sm">
                      <span className={cn('w-8 font-semibold tabular-nums', t)}>{h.score}</span>
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                        <span className={cn('block h-full rounded-full', h.score >= 80 ? 'bg-success' : h.score >= 60 ? 'bg-warning' : 'bg-destructive')} style={{ width: `${h.score}%` }} />
                      </span>
                      <span className="w-24 text-right text-xs text-muted-foreground" title={formatDate(h.at)}>{timeAgo(h.at)}</span>
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="gap-0 pb-0">
        <CardHeader className="border-b pb-4">
          <CardTitle>To fix</CardTitle>
          <CardDescription>Failed checks first, then warnings, most serious first. Each one says exactly what to change.</CardDescription>
          {problems.length > 0 && <CardAction><Badge variant="secondary">{problems.length}</Badge></CardAction>}
        </CardHeader>
        {problems.length
          ? <ul className="divide-y">{problems.map((r, i) => <Problem key={`${r.id}-${r.app || ''}-${i}`} r={r} />)}</ul>
          : <Empty icon={ShieldCheck} title="Nothing to fix">Every check passed. Scan again after you change the server or add apps.</Empty>}
      </Card>

      {rest.length > 0 && (
        <Card className="mt-6 gap-0 py-0">
          <button type="button" onClick={() => setShowPassed(v => !v)} className="flex items-center gap-2 px-6 py-4 text-left text-sm font-medium hover:bg-muted/40">
            <ChevronDown className={cn('size-4 text-muted-foreground transition-transform', showPassed && 'rotate-180')} />
            Passed and skipped checks <span className="text-muted-foreground">({rest.length})</span>
          </button>
          {showPassed && (
            <ul className="divide-y border-t">
              {rest.map((r, i) => (
                <li key={`${r.id}-${r.app || ''}-${i}`} className="flex items-center gap-3 px-6 py-2.5 text-sm">
                  {r.status === 'pass' ? <CircleCheck className="size-4 shrink-0 text-success" aria-label="Passed" /> : <CircleMinus className="size-4 shrink-0 text-muted-foreground" aria-label="Skipped" />}
                  <span className="min-w-0 flex-1 truncate">{r.title}{r.app && <span className="text-muted-foreground"> · {r.app}</span>}</span>
                  <span className="hidden text-xs text-muted-foreground sm:block">{r.status === 'skip' ? r.detail : r.category}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </AdminLayout>
  )
}
