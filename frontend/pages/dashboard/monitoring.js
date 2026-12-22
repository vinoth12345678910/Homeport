import { useState, useEffect, useCallback, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import {
  RefreshCw, Cpu, MemoryStick, HardDrive, CircleCheck, TriangleAlert, CircleX, LoaderCircle, Container, Boxes, Siren,
} from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import { PageLoading, StatusBadge, Empty } from '@/components/shell/parts'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { useGuard } from '@/lib/AuthContext'
import { formatDate, timeAgo } from '@/lib/utils'

const EVERY = 10000
const HISTORY = 60
const UP = ['up', 'running', 'healthy']

const level = (p) => (p >= 90 ? ['critical', 'text-destructive', '#FF6A4D', '[&>[data-slot=progress-indicator]]:bg-destructive', CircleX]
  : p >= 75 ? ['high', 'text-warning', '#E0A030', '[&>[data-slot=progress-indicator]]:bg-warning', TriangleAlert]
    : ['normal', 'text-success', '#3DBE7A', '[&>[data-slot=progress-indicator]]:bg-success', CircleCheck])

const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`
const duration = (s) => {
  s = Math.floor(Number(s) || 0)
  const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

function Gauge({ icon: Icon, label, percent, sub }) {
  const [word, , ring] = level(percent)
  const r = 34; const c = 2 * Math.PI * r
  return (
    <div className="flex flex-col items-center gap-1.5 text-center">
      <div className="relative size-24">
        <svg viewBox="0 0 80 80" className="absolute inset-0 -rotate-90" role="img" aria-label={`${label} ${Math.round(percent)} percent, ${word}`}>
          <circle cx="40" cy="40" r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="6" />
          <circle cx="40" cy="40" r={r} fill="none" stroke={ring} strokeWidth="6" strokeLinecap="round"
            strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(100, percent) / 100)} className="transition-all duration-700" />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-display text-xl font-bold text-white tabular-nums">{Math.round(percent)}%</span>
          <Icon className="size-3.5 text-white/40" />
        </div>
      </div>
      <div className="text-sm font-medium text-white">{label}</div>
      <div className="text-[11px] text-white/50">{sub}</div>
      <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase" style={{ color: ring, background: `${ring}22` }}>{word}</span>
    </div>
  )
}

function HistoryChart({ label, icon: Icon, points, unit = '%' }) {
  const [hover, setHover] = useState(null)
  const W = 400; const H = 110
  const pts = points.length === 1 ? [points[0], { ...points[0] }] : points
  const n = pts.length
  if (!n) return null
  const x = (i) => (i / (n - 1)) * W
  const y = (v) => H - 4 - (Math.min(100, Math.max(0, v)) / 100) * (H - 8)
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')
  const h = hover != null ? pts[hover] : null
  const latest = points[points.length - 1]
  const [word, text] = level(latest.v)
  const span = points.length > 1 ? Math.round((points[points.length - 1].t - points[0].t) / 60000) : 0
  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium"><Icon className="size-4 text-muted-foreground" /> {label}</span>
        <span className="text-sm"><span className="font-semibold tabular-nums">{latest.v.toFixed(1)}{unit}</span> <span className={cn('text-xs', text)}>{word}</span></span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-28 w-full" role="img" aria-label={`${label} over the last ${points.length} readings`}
          onMouseLeave={() => setHover(null)}
          onMouseMove={e => { const r = e.currentTarget.getBoundingClientRect(); setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))))) }}>
          {[25, 50, 75].map(g => <line key={g} x1="0" x2={W} y1={y(g)} y2={y(g)} className="stroke-border" strokeDasharray={g === 75 ? '4 4' : undefined} vectorEffect="non-scaling-stroke" />)}
          <path d={`${d} L${W},${H} L0,${H} Z`} className="fill-primary/10" />
          <path d={d} className="stroke-primary" fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          {h && <line x1={x(hover)} x2={x(hover)} y1="0" y2={H} className="stroke-foreground/30" vectorEffect="non-scaling-stroke" />}
        </svg>
        {h && (
          <div className="pointer-events-none absolute -top-2 rounded-md border bg-card px-2 py-1 text-xs shadow-sm"
            style={{ left: `clamp(0px, calc(${(hover / (n - 1)) * 100}% - 3rem), calc(100% - 6rem))` }}>
            <span className="font-medium tabular-nums">{h.v.toFixed(1)}{unit}</span> <span className="text-muted-foreground">{new Date(h.t).toLocaleTimeString([], { hour12: false })}</span>
          </div>
        )}
      </div>
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>{points.length > 1 ? `${span ? `${span} min` : 'moments'} ago` : 'first reading'}</span>
        <span>dashed line = 75%, high</span>
        <span>now</span>
      </div>
    </div>
  )
}

export default function MonitoringPage() {
  const { user, loading: authLoading } = useGuard()
  const router = useRouter()
  const [server, setServer] = useState(null)
  const [serverError, setServerError] = useState('')
  const [info, setInfo] = useState({})
  const [overview, setOverview] = useState(null)
  const [updated, setUpdated] = useState(null)
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState({ cpu: [], mem: [] })
  const [, tick] = useState(0)
  const loading = useRef(false)

  const load = useCallback(async () => {
    if (loading.current) return
    loading.current = true; setBusy(true)
    const [s, h, o] = await Promise.all([
      api.getServerMetrics().then(r => { setServerError(''); return r }).catch(e => { setServerError(e.message); return null }),
      api.getHealth().catch(() => ({})),
      api.getOverview().catch(() => null),
    ])
    if (s) {
      setServer(s)
      const t = Date.now()
      setHistory(prev => ({
        cpu: [...prev.cpu, { t, v: s.system.cpu.usage_percent }].slice(-HISTORY),
        mem: [...prev.mem, { t, v: s.system.memory.usage_percent }].slice(-HISTORY),
      }))
    }
    setInfo(h || {}); if (o) setOverview(o)
    setUpdated(Date.now()); setBusy(false); loading.current = false
  }, [])

  useEffect(() => {
    if (authLoading || !user) return undefined
    load()
    const id = setInterval(load, EVERY)
    const t = setInterval(() => tick(n => n + 1), 1000)
    return () => { clearInterval(id); clearInterval(t) }
  }, [user, authLoading, load])

  if (!updated) return <AppShell title="Monitoring"><PageLoading /></AppShell>

  const apps = overview?.apps || []
  const up = apps.filter(a => UP.includes(a.status)).length
  const attention = apps.filter(a => !UP.includes(a.status))
  const incidents = overview?.incidents || []
  const sys = server?.system
  const deps = server?.deployments
  const rate = deps && deps.success + deps.failed > 0 ? Math.round((deps.success / (deps.success + deps.failed)) * 100) : null
  const containers = server?.containers || []
  const ago = Math.max(0, Math.round((Date.now() - updated) / 1000))
  const disk = server?.disk?.use_percent || 0

  const hot = sys ? [['Memory', sys.memory.usage_percent], ['CPU', sys.cpu.usage_percent], ['Disk', disk]].filter(([, v]) => v >= 90) : []
  const down = attention.filter(a => a.status === 'down' || String(a.status).startsWith('fail'))
  const [headline, tone, Icon] = down.length ? [`${down.length} app${down.length > 1 ? 's are' : ' is'} down`, 'text-[#FF6A4D]', CircleX]
    : attention.length ? [`${attention.length} app${attention.length > 1 ? 's need' : ' needs'} attention`, 'text-[#E0A030]', TriangleAlert]
      : hot.length ? [`${hot.map(([k]) => k).join(' and ')} ${hot.length > 1 ? 'are' : 'is'} running hot`, 'text-[#E0A030]', TriangleAlert]
        : ['All systems normal', 'text-[#3DBE7A]', CircleCheck]

  return (
    <AppShell title="Monitoring">
      <section className="relative mb-6 overflow-hidden rounded-2xl bg-[#121210] p-6 text-white shadow-lg md:p-8">
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{ backgroundImage: 'linear-gradient(white 1px, transparent 1px), linear-gradient(90deg, white 1px, transparent 1px)', backgroundSize: '28px 28px' }} />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-20 size-80 rounded-full bg-primary/25 blur-3xl" />
        <div className="relative flex flex-wrap items-center gap-8">
          <div className="min-w-[16rem] flex-1">
            <div className="mb-3 flex items-center gap-2 text-xs text-white/60">
              <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-[#3DBE7A] opacity-70" /><span className="relative inline-flex size-2 rounded-full bg-[#3DBE7A]" /></span>
              Live · updated {ago < 2 ? 'just now' : `${ago}s ago`} · every 10 s
            </div>
            <h1 className={cn('flex items-center gap-3 font-display text-3xl font-bold tracking-tight md:text-4xl', tone)}><Icon className="size-8 shrink-0" /> {headline}</h1>
            <div className="mt-4 flex flex-wrap gap-2 text-sm">
              {[[`${up}/${apps.length}`, 'apps up'], [incidents.length, 'crashes, 24h'], [deps?.running ?? 0, 'deploys running'], [containers.length, 'containers']].map(([v, l]) => (
                <span key={l} className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5"><strong className="tabular-nums">{v}</strong> <span className="text-white/60">{l}</span></span>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-white/50">
              <span>{info.environment || 'server'}{info.version ? ` · Sentinel ${info.version}` : ''}{sys ? ` · machine up ${duration(sys.uptime)}` : ''}</span>
              <Button size="sm" variant="outline" className="border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white" onClick={load} disabled={busy}>
                <RefreshCw className={cn(busy && 'animate-spin')} /> Refresh
              </Button>
            </div>
          </div>
          {sys ? (
            <div className="flex flex-wrap justify-center gap-6">
              <Gauge icon={Cpu} label="CPU" percent={sys.cpu.usage_percent} sub={`load ${(sys.load?.[0] ?? 0).toFixed(2)}`} />
              <Gauge icon={MemoryStick} label="Memory" percent={sys.memory.usage_percent} sub={`${gb(sys.memory.used)} / ${gb(sys.memory.total)}`} />
              <Gauge icon={HardDrive} label="Disk" percent={disk} sub={server.disk?.total_kb ? `${gb(server.disk.available_kb * 1024)} free` : 'not available'} />
            </div>
          ) : (
            <p className="max-w-xs text-sm text-white/60">{serverError || 'Server metrics are not available.'} Only some roles can see them.</p>
          )}
        </div>
      </section>

      {sys && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Since you opened this page</CardTitle>
            <CardDescription>One reading every 10 seconds, up to the last 10 minutes. Hover for exact values.</CardDescription>
            <CardAction className="hidden text-right text-xs text-muted-foreground sm:block">
              Load {['1', '5', '15'].map((m, i) => <span key={m} className="ml-2"><strong className="text-foreground tabular-nums">{(sys.load?.[i] ?? 0).toFixed(2)}</strong> {m}m</span>)}
            </CardAction>
          </CardHeader>
          <CardContent className="grid gap-8 md:grid-cols-2">
            <HistoryChart label="CPU" icon={Cpu} points={history.cpu} />
            <HistoryChart label="Memory" icon={MemoryStick} points={history.mem} />
          </CardContent>
        </Card>
      )}

      <div className="mb-6 grid gap-6 lg:grid-cols-5">
        <Card className="gap-0 pb-0 lg:col-span-3">
          <CardHeader className="border-b pb-4">
            <CardTitle>Apps</CardTitle>
            <CardDescription>{attention.length ? 'The ones that need attention come first.' : 'Everything you have access to.'}</CardDescription>
            <CardAction><Badge variant={attention.length ? 'warning' : 'success'}>{up} of {apps.length} up</Badge></CardAction>
          </CardHeader>
          {apps.length === 0 ? <Empty icon={Boxes} title="No apps yet">Import one from GitHub to start monitoring it.</Empty> : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">App</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden sm:table-cell">Live</TableHead>
                  <TableHead className="pr-6 text-right">Last deploy</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...attention, ...apps.filter(a => UP.includes(a.status))].map(a => (
                  <TableRow key={a.name} className="cursor-pointer" onClick={() => router.push(`/dashboard/apps/${encodeURIComponent(a.name)}`)}>
                    <TableCell className="pl-6 font-medium">{a.name}</TableCell>
                    <TableCell><StatusBadge status={a.status} /></TableCell>
                    <TableCell className="hidden font-mono text-xs text-muted-foreground sm:table-cell">{a.commit || '—'}</TableCell>
                    <TableCell className="pr-6 text-right text-muted-foreground">
                      {a.last_deploy_at ? timeAgo(a.last_deploy_at) : '—'}
                      {a.last_deploy_state && a.last_deploy_state !== 'SUCCESS' && (
                        <div className="text-xs">{a.status === 'deploying' ? 'in progress' : String(a.last_deploy_state).toLowerCase().replace(/_/g, ' ')}</div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Crashes, last 24h</CardTitle>
            <CardDescription>Caught by Sentinel, with how it recovered.</CardDescription>
          </CardHeader>
          <CardContent>
            {incidents.length === 0 ? (
              <div className="flex items-center gap-3 rounded-xl bg-success-soft px-4 py-5 text-success">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-success/15"><CircleCheck className="size-5" /></span>
                <div>
                  <div className="font-medium">No crashes. All quiet.</div>
                  <div className="text-sm text-success/80">The black box is recording.</div>
                </div>
              </div>
            ) : (
              <ul className="divide-y">
                {incidents.map(i => (
                  <li key={i.id}>
                    <Link href={`/dashboard/apps/${encodeURIComponent(i.app)}/autopsy?id=${encodeURIComponent(i.id)}`} className="-mx-2 flex items-center gap-2 rounded-md px-2 py-2.5 hover:bg-muted">
                      <Siren className="size-4 text-destructive" />
                      <span className="font-medium">{i.app}</span>
                      <Badge variant="danger">{String(i.reason).replace('_', ' ')}</Badge>
                      <span className="flex-1" />
                      <span className="text-xs text-muted-foreground">{formatDate(i.at)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {sys && (
        <div className="grid gap-6 lg:grid-cols-5">
          <Card className="gap-0 pb-0 lg:col-span-3">
            <CardHeader className="border-b pb-4">
              <CardTitle>Containers</CardTitle>
              <CardDescription>What each running container uses right now.</CardDescription>
              <CardAction><Badge variant="secondary">{containers.length} running</Badge></CardAction>
            </CardHeader>
            {containers.length === 0 ? (
              <Empty icon={Container} title="No containers running">
                Either nothing is deployed yet, or Docker is not running on this server. Start Docker (Docker Desktop on a Mac), then deploy an app.
              </Empty>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Container</TableHead>
                    <TableHead className="w-40">CPU</TableHead>
                    <TableHead className="w-40">Memory</TableHead>
                    <TableHead className="hidden pr-6 text-right md:table-cell">Network in / out</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...containers].sort((a, b) => b.cpu_percent - a.cpu_percent).map(c => (
                    <TableRow key={c.name}>
                      <TableCell className="max-w-[14rem] truncate pl-6 font-mono text-xs">{c.name}</TableCell>
                      {[c.cpu_percent, c.mem_percent].map((p, i) => (
                        <TableCell key={i}>
                          <div className="flex items-center gap-2">
                            <Progress value={Math.min(100, p)} className={cn('h-1.5 w-16 bg-secondary', level(p)[3])} />
                            <span className="text-xs tabular-nums">{p.toFixed(1)}%</span>
                          </div>
                          {i === 1 && <div className="mt-0.5 text-[11px] text-muted-foreground">{c.mem_usage}</div>}
                        </TableCell>
                      ))}
                      <TableCell className="hidden pr-6 text-right font-mono text-xs text-muted-foreground md:table-cell">{c.net_io || '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Deployments</CardTitle>
              <CardDescription>All time, on this server.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <div className="flex items-baseline gap-2">
                <span className={cn('font-display text-4xl font-bold tabular-nums', rate == null ? '' : rate >= 90 ? 'text-success' : rate >= 70 ? 'text-warning' : 'text-destructive')}>{rate != null ? `${rate}%` : '—'}</span>
                <span className="text-sm text-muted-foreground">succeeded</span>
              </div>
              {rate != null && (
                <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={`${deps.success} succeeded, ${deps.failed} failed`}>
                  <span className="rounded-l-full bg-success" style={{ width: `${rate}%` }} />
                  <span className="rounded-r-full bg-destructive" style={{ width: `${100 - rate}%` }} />
                </div>
              )}
              <dl className="grid grid-cols-2 gap-3">
                {[[CircleCheck, 'Succeeded', deps.success, 'text-success'], [CircleX, 'Failed', deps.failed, 'text-destructive'],
                  [LoaderCircle, 'Running', deps.running, 'text-warning'], [Boxes, 'Apps', server.apps?.total ?? apps.length, 'text-muted-foreground']].map(([I, l, v, c]) => (
                  <div key={l} className="rounded-xl border bg-muted/30 px-3 py-2.5">
                    <dt className="flex items-center gap-1.5 text-xs text-muted-foreground"><I className={cn('size-3.5', c)} /> {l}</dt>
                    <dd className="mt-0.5 font-display text-2xl font-bold tabular-nums">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">Alerts are set per app, in the app&apos;s Settings → Alerts.</p>
            </CardContent>
          </Card>
        </div>
      )}
    </AppShell>
  )
}
