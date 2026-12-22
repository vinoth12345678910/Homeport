import { useState, useEffect, useCallback, useRef } from 'react'
import { Download, Search, Radio, TriangleAlert, ChevronDown, ArrowDown } from 'lucide-react'
import AdminLayout from '@/components/shell/AppShell'
import { PageHeader, PageLoading, NoAccess, ErrorAlert } from '@/components/shell/parts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { useAuth, useGuard } from '@/lib/AuthContext'

const SOURCES = [['', 'All'], ['sentinel', 'Sentinel'], ['pipeline', 'Pipeline'], ['nginx', 'nginx'], ['docker', 'Docker'], ['container', 'Containers'], ['process', 'Process']]
const LEVEL = { error: 'bg-[#FF8A75]/15 text-[#FF8A75]', warn: 'bg-[#F2C46D]/15 text-[#F2C46D]', info: 'text-[#8F8B80]' }
const SOURCE_TONE = { pipeline: 'text-[#7FB8FF]', nginx: 'text-[#9BE3A5]', docker: 'text-[#C9A7FF]', container: 'text-[#FFB27F]', sentinel: 'text-[#E8E4DA]', process: 'text-[#E8E4DA]' }
const PREFIX = /^\[\d{4}-\d\d-\d\dT[^\]]+\]\s+\[\w+\]\s+(?:\[[^\]]*\]\s+)?/
const why = (reason = '') => (/docker\.sock|docker API|daemon/i.test(reason) ? 'Docker is not running'
  : /not found|ENOENT/i.test(reason) ? 'log file not found on this machine' : reason)
const EMPTY = { source: '', level: '', app: '', q: '' }
const ALL = '__all'
const time = (iso) => {
  const d = new Date(iso)
  if (isNaN(d)) return iso
  const t = d.toLocaleTimeString([], { hour12: false })
  return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString([], { day: '2-digit', month: 'short' })} ${t}`
}

export default function NodeLogsPage() {
  const { user, loading: authLoading } = useGuard()
  const { can, access } = useAuth()
  const allowed = can('node.view')
  const [summary, setSummary] = useState(null)
  const [lines, setLines] = useState(null)
  const [q, setQ] = useState('')
  const [filters, setFilters] = useState(EMPTY)
  const [live, setLive] = useState(false)
  const [more, setMore] = useState(true)
  const [error, setError] = useState('')
  const [showWhy, setShowWhy] = useState(false)
  const box = useRef(null)
  const linesRef = useRef([])
  linesRef.current = lines || []

  const scrollDown = () => setTimeout(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight }, 0)

  const load = useCallback((f) => {
    setError('')
    Promise.all([api.getNodeLogs({ ...f, limit: 300 }), api.getNodeLogSummary()])
      .then(([d, s]) => { const l = (d.lines || []).slice().reverse(); setLines(l); setMore(l.length >= 300); setSummary(s); scrollDown() })
      .catch(e => { setError(e.message); setLines(l => l || []) })
  }, [])
  useEffect(() => { if (allowed) load(filters) }, [allowed, filters, load])

  useEffect(() => {
    if (!live || !allowed) return undefined
    let stop = false
    const tick = async () => {
      try {
        await api.collectNodeLogs()
        const last = linesRef.current.length ? linesRef.current[linesRef.current.length - 1].id : 0
        const d = await api.getNodeLogs({ ...filters, after_id: last, limit: 500 })
        if (!stop && d.lines && d.lines.length) { setLines(l => [...(l || []), ...d.lines].slice(-2000)); scrollDown() }
      } catch (e) { if (!stop) setError(e.message) }
    }
    tick()
    const id = setInterval(tick, 4000)
    return () => { stop = true; clearInterval(id) }
  }, [live, allowed, filters])

  const older = async () => {
    if (!lines || !lines.length) return
    const d = await api.getNodeLogs({ ...filters, before_id: lines[0].id, limit: 300 }).catch(e => { setError(e.message); return { lines: [] } })
    const l = (d.lines || []).slice().reverse()
    setMore(l.length >= 300)
    setLines(cur => [...l, ...(cur || [])])
  }

  if (authLoading || (user && !access)) return <AdminLayout title="Server logs"><PageLoading /></AdminLayout>
  if (!allowed) return <AdminLayout title="Server logs"><NoAccess title="Only owners can see the server's logs" /></AdminLayout>
  if (!lines) return <AdminLayout title="Server logs"><PageLoading /></AdminLayout>

  const setFilter = (k) => (v) => setFilters(f => ({ ...f, [k]: v }))
  const download = () => api.download('/nodelogs/download', filters, 'sentinel-node-logs.log').catch(e => setError(e.message))
  const src = summary ? summary.sources : {}
  const count = (id) => { const c = src[id]; return c ? c.error + c.warn + c.info : 0 }
  const errors = (id) => (src[id] ? src[id].error : 0)
  const active = Object.values(filters).some(Boolean)
  const unread = summary?.last_run?.status ? Object.entries(summary.last_run.status).filter(([, s]) => !s.ok) : []

  return (
    <AdminLayout title="Server logs">
      <PageHeader
        title="Server logs"
        description={`Sentinel, deploy pipelines, nginx, Docker and your app containers, in one place. Secrets are masked. Kept ${summary ? summary.retention_days : '—'} days.`}
        actions={<>
          <Button variant={live ? 'default' : 'outline'} onClick={() => setLive(v => !v)} aria-pressed={live}>
            <Radio className={cn(live && 'animate-pulse')} /> {live ? 'Live' : 'Live tail'}
          </Button>
          <Button variant="outline" onClick={download}><Download /> Download</Button>
        </>}
      />

      <Tabs value={filters.source || ALL} onValueChange={v => setFilter('source')(v === ALL ? '' : v)} className="mb-3">
        <TabsList className="h-auto flex-wrap">
          {SOURCES.map(([id, label]) => (
            <TabsTrigger key={id || ALL} value={id || ALL} className="gap-1.5">
              {label}
              {id && <span className="text-xs text-muted-foreground tabular-nums">{count(id)}</span>}
              {id && errors(id) > 0 && <span className="size-1.5 rounded-full bg-destructive" aria-label={`${errors(id)} errors`} />}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <form onSubmit={e => { e.preventDefault(); setFilter('q')(q.trim()) }} className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search, e.g. 502 or oom, press Enter" value={q} maxLength={200} onChange={e => setQ(e.target.value)} />
        </div>
        <Select value={filters.level || ALL} onValueChange={v => setFilter('level')(v === ALL ? '' : v)}>
          <SelectTrigger className="w-full sm:w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any level</SelectItem>
            <SelectItem value="error">Errors</SelectItem>
            <SelectItem value="warn">Warnings</SelectItem>
            <SelectItem value="info">Info</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filters.app || ALL} onValueChange={v => setFilter('app')(v === ALL ? '' : v)}>
          <SelectTrigger className="w-full sm:w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any app</SelectItem>
            {(summary?.apps || []).map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}
          </SelectContent>
        </Select>
        <button type="submit" className="sr-only">Search</button>
        {active && <Button type="button" variant="ghost" onClick={() => { setQ(''); setFilters(EMPTY) }}>Clear</Button>}
      </form>

      <ErrorAlert>{error}</ErrorAlert>
      {unread.length > 0 && (
        <div className="mb-4 rounded-lg border border-warning/30 bg-warning-soft px-4 py-2.5 text-sm">
          <button type="button" onClick={() => setShowWhy(v => !v)} className="flex w-full items-center gap-2 text-left">
            <TriangleAlert className="size-4 shrink-0 text-warning" />
            <span className="flex-1">
              <span className="font-medium">{unread.length} source{unread.length === 1 ? '' : 's'} not available: </span>
              <span className="text-muted-foreground">{[...new Set(unread.map(([, st]) => why(st.reason)))].join(' · ')}</span>
            </span>
            <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', showWhy && 'rotate-180')} />
          </button>
          {showWhy && (
            <ul className="mt-2 grid gap-1 border-t border-warning/20 pt-2 text-xs">
              {unread.map(([k, st]) => (
                <li key={k} className="grid gap-0.5 sm:grid-cols-[8rem_1fr]">
                  <span className="font-medium">{k.replace('_', ' ')}</span>
                  <span className="break-words font-mono text-muted-foreground">{st.reason}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border bg-[#121210] shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2 text-xs text-[#8F8B80]">
          <span>{lines.length} line{lines.length === 1 ? '' : 's'}{active ? ' matching your filters' : ''}</span>
          <span className="flex items-center gap-3">
            {live && <span className="flex items-center gap-1.5 text-[#9BE3A5]"><span className="size-1.5 animate-pulse rounded-full bg-[#9BE3A5]" /> following</span>}
            <button type="button" onClick={scrollDown} className="flex items-center gap-1 hover:text-white"><ArrowDown className="size-3.5" /> Latest</button>
          </span>
        </div>
        <div ref={box} role="log" aria-live={live ? 'polite' : 'off'}
          className="h-[62vh] min-h-80 overflow-auto py-2 font-mono text-xs leading-relaxed text-[#E8E4DA]">
          {more && lines.length > 0 && (
            <div className="px-4 pb-2"><button type="button" onClick={older} className="rounded-md border border-white/15 px-2.5 py-1 text-[#8F8B80] hover:text-white">Load older lines</button></div>
          )}
          {lines.length === 0 && <p className="px-4 text-[#8F8B80]">No lines yet{active ? ' for these filters' : ''}. Lines are collected every 15 seconds.</p>}
          {lines.map(l => (
            <div key={l.id} className={cn('grid grid-cols-[5.5rem_3.25rem_minmax(0,9rem)_1fr] items-baseline gap-3 px-4 py-0.5 hover:bg-white/5',
              l.level === 'error' && 'bg-[#FF8A75]/[0.06]')}>
              <span className="text-[#8F8B80] tabular-nums" title={l.at}>{time(l.at)}</span>
              <span className={cn('rounded px-1 text-center text-[10px] font-semibold uppercase', LEVEL[l.level])}>{l.level}</span>
              <span className={cn('truncate', SOURCE_TONE[l.source] || 'text-[#E8E4DA]')} title={`${l.source}${l.app ? `/${l.app}` : ''}`}>
                {l.source}{l.app ? <span className="text-[#8F8B80]">/{l.app}</span> : ''}
              </span>
              <span className={cn('min-w-0 break-words whitespace-pre-wrap', l.level === 'error' && 'text-[#FF8A75]')}>{String(l.message).replace(PREFIX, '')}</span>
            </div>
          ))}
        </div>
      </div>
    </AdminLayout>
  )
}
