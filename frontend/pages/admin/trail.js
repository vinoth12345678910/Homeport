import { useState, useEffect, useCallback, Fragment } from 'react'
import { Download, Search, ShieldCheck, ShieldAlert, ShieldOff, ChevronRight, SlidersHorizontal, Check, X, CircleAlert } from 'lucide-react'
import AdminLayout from '@/components/shell/AppShell'
import { PageHeader, PageLoading, NoAccess, ErrorAlert, when, utc } from '@/components/shell/parts'
import { timeAgo } from '@/lib/utils'
import { describe } from '@/lib/activity'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { useAuth, useGuard } from '@/lib/AuthContext'

const PAGE = 50
const RESULT = { success: ['Allowed', 'success', Check], denied: ['Denied', 'danger', X], failed: ['Failed', 'warning', CircleAlert] }

const ip = (v) => (!v ? '—' : v === '::1' || v === '127.0.0.1' || v === '::ffff:127.0.0.1' ? 'this computer' : v)
const client = (ua = '') => {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /curl|node|axios/i.test(ua) ? 'Script / CLI' : 'Unknown client'
  const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}
const EMPTY = { user: '', app: '', result: '', action: '', ip: '', from: '', to: '' }
const ALL = '__all'

function Integrity() {
  const [res, setRes] = useState(null)
  useEffect(() => { api.verifyAuditLog().then(setRes).catch(() => setRes(null)) }, [])
  if (!res) return null
  let icon = ShieldCheck; let text = `Log intact · ${res.checked} checked`; let tip = 'No entry was edited or removed from the middle of the log.'; let bad = false
  if (res.enabled === false) { icon = ShieldOff; text = 'Tamper check: off'; tip = 'Set AUDIT_CHAIN=1 on the server so any edited or deleted entry is detected.' }
  else if (!res.intact) { icon = ShieldAlert; bad = true; text = res.first_broken_id != null ? `Tampered at #${res.first_broken_id}` : 'Entries missing'; tip = res.reason || 'The log does not match its hash chain.' }
  const Icon = icon
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant={bad ? 'danger' : res.enabled === false ? 'secondary' : 'success'} className="h-9 cursor-help gap-1.5 px-3"><Icon /> {text}</Badge>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{tip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

function FilterSelect({ value, onChange, placeholder, options }) {
  return (
    <Select value={value || ALL} onValueChange={v => onChange(v === ALL ? '' : v)}>
      <SelectTrigger className="w-full sm:w-40"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{placeholder}</SelectItem>
        {options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export default function AdminTrailPage() {
  const { user, loading: authLoading } = useGuard()
  const { can, access } = useAuth()
  const [data, setData] = useState(null)
  const [offset, setOffset] = useState(0)
  const [text, setText] = useState({ action: '', ip: '' })
  const [filters, setFilters] = useState(EMPTY)
  const [open, setOpen] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [more, setMore] = useState(false)

  const allowed = can('trail.view')

  const load = useCallback((off, f) => {
    setError('')
    api.getTrail({ ...f, limit: PAGE, offset: off })
      .then(d => setData(d && Array.isArray(d.entries) ? d : { entries: [], total: 0, choices: {} }))
      .catch(e => { setData(d => d || { entries: [], total: 0, choices: {} }); setError(e.message) })
  }, [])

  useEffect(() => { if (allowed) load(offset, filters) }, [allowed, offset, filters, load])

  if (authLoading || (user && !access)) return <AdminLayout title="Activity"><PageLoading /></AdminLayout>
  if (!allowed) return <AdminLayout title="Activity"><NoAccess title="Only owners can see the activity log" /></AdminLayout>
  if (data === null) return <AdminLayout title="Activity"><PageLoading /></AdminLayout>

  const { entries, total, choices = {} } = data
  const last = Math.min(offset + entries.length, total)
  const active = Object.values(filters).some(Boolean)
  const setFilter = (k) => (v) => { setOffset(0); setOpen(null); setFilters(f => ({ ...f, [k]: v })) }
  const applyText = (e) => { e.preventDefault(); setOffset(0); setOpen(null); setFilters(f => ({ ...f, ...text })) }
  const clear = () => { setText({ action: '', ip: '' }); setOffset(0); setOpen(null); setFilters(EMPTY) }
  const download = async (format) => {
    setBusy(true); setError('')
    try { await api.exportTrail(filters, format) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <AdminLayout title="Activity">
      <PageHeader
        title="Activity"
        description="Every change and every refused request: who, what, which app, from which IP."
        actions={<>
          <Integrity />
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" disabled={busy}><Download /> Export</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => download('csv')}>CSV</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => download('json')}>JSON</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>}
      />

      <form onSubmit={applyText} className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search action, press Enter" value={text.action} maxLength={100}
            onChange={e => setText(t => ({ ...t, action: e.target.value }))} />
        </div>
        <FilterSelect value={filters.user} onChange={setFilter('user')} placeholder="Anyone" options={(choices.users || []).map(u => [u, u])} />
        <FilterSelect value={filters.app} onChange={setFilter('app')} placeholder="Any app" options={(choices.apps || []).map(a => [a, a])} />
        <FilterSelect value={filters.result} onChange={setFilter('result')} placeholder="Any result"
          options={[['success', 'Allowed'], ['denied', 'Denied'], ['failed', 'Failed']]} />
        <Button type="button" variant={more || filters.ip || filters.from || filters.to ? 'secondary' : 'ghost'} onClick={() => setMore(v => !v)}><SlidersHorizontal /> More filters</Button>
        {(more || filters.ip || filters.from || filters.to) && (
          <div className="flex w-full flex-wrap items-center gap-2">
            <Input className="w-full font-mono sm:w-40" placeholder="IP address" value={text.ip} maxLength={64}
              onChange={e => setText(t => ({ ...t, ip: e.target.value }))} />
            <span className="text-sm text-muted-foreground">From</span>
            <Input type="date" className="w-full sm:w-40" aria-label="From (UTC)" value={filters.from} onChange={e => setFilter('from')(e.target.value)} />
            <span className="text-sm text-muted-foreground">to</span>
            <Input type="date" className="w-full sm:w-40" aria-label="To (UTC)" value={filters.to} onChange={e => setFilter('to')(e.target.value)} />
          </div>
        )}
        <button type="submit" className="sr-only">Search</button>
        {active && <Button type="button" variant="ghost" onClick={clear}>Clear</Button>}
      </form>

      <ErrorAlert>{error}</ErrorAlert>

      <Card className="gap-0 py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8 pl-4" />
              <TableHead>Who</TableHead>
              <TableHead>What</TableHead>
              <TableHead className="hidden md:table-cell">App</TableHead>
              <TableHead>Result</TableHead>
              <TableHead className="hidden lg:table-cell">From</TableHead>
              <TableHead className="pr-6 text-right">When</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.length === 0 && (
              <TableRow><TableCell colSpan={7} className="h-24 text-center text-muted-foreground">{active ? 'Nothing matches these filters.' : 'Nothing recorded yet.'}</TableCell></TableRow>
            )}
            {entries.map(e => {
              const [label, variant, Icon] = RESULT[e.result] || [e.result, 'secondary', CircleAlert]
              const isOpen = open === e.id
              const sentence = describe(e.action)
              return (
                <Fragment key={e.id}>
                  <TableRow className={cn('cursor-pointer', isOpen && 'bg-muted/40')} onClick={() => setOpen(isOpen ? null : e.id)} aria-expanded={isOpen}>
                    <TableCell className="pl-4"><ChevronRight className={cn('size-4 text-muted-foreground transition-transform', isOpen && 'rotate-90')} /></TableCell>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground uppercase">{String(e.user || '?').slice(0, 1)}</span>
                        <span className="font-medium">{e.user}</span>
                      </span>
                    </TableCell>
                    <TableCell className="max-w-[22rem]">
                      <div className="truncate">{sentence || <span className="font-mono text-xs">{e.action}</span>}</div>
                      {sentence && <div className="truncate font-mono text-[11px] text-muted-foreground">{e.action}</div>}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">{e.app || <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell><Badge variant={variant} className="gap-1"><Icon className="size-3" /> {label}</Badge></TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">{ip(e.ip)}</TableCell>
                    <TableCell className="pr-6 text-right whitespace-nowrap text-muted-foreground" title={when(e.time)}>{timeAgo(utc(e.time))}</TableCell>
                  </TableRow>
                  {isOpen && (
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableCell colSpan={7} className="px-6 pt-1 pb-4 whitespace-normal">
                        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
                          {[
                            ['When', when(e.time)],
                            ['Entry', `#${e.id}`],
                            ['IP address', <span key="ip" className="font-mono text-xs">{e.ip || '—'}</span>],
                            e.user_agent && ['Client', <span key="ua" title={e.user_agent}>{client(e.user_agent)}</span>],
                            ...Object.entries(e.details || {}).filter(([k]) => k !== 'user_agent').map(([k, v]) => [
                              k.replace(/_/g, ' '),
                              <span key={k} className="font-mono text-xs break-words">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>,
                            ]),
                          ].filter(Boolean).map(([k, v]) => (
                            <div key={k} className="min-w-0">
                              <dt className="text-xs text-muted-foreground capitalize">{k}</dt>
                              <dd className="mt-0.5 min-w-0">{v}</dd>
                            </div>
                          ))}
                        </dl>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </Card>

      {entries.length > 0 && (
        <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
          <span>Showing {offset + 1}–{last} of {total}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(offset - PAGE, 0))}>Newer</Button>
            <Button variant="outline" size="sm" disabled={last >= total} onClick={() => setOffset(offset + PAGE)}>Older</Button>
          </div>
        </div>
      )}
    </AdminLayout>
  )
}
