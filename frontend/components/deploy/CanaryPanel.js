import { useState, useEffect, useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { TriangleAlert, ArrowLeftRight, Container } from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorAlert } from '@/components/shell/parts'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { useAuth } from '@/lib/AuthContext'
import { formatDate } from '@/lib/utils'

const STRATEGIES = [
  ['standard', 'Standard', 'The new version replaces the running one once it is healthy.'],
  ['canary', 'Canary', 'The new version starts with a small share of traffic and grows step by step. If it fails its health checks it is removed and the old version keeps serving.'],
  ['bluegreen', 'Blue-green', 'The new version (green) starts next to the running one (blue) and takes all traffic at once. Blue stays warm, so switching back is instant.'],
]
const PRESETS = [
  { id: 'careful', label: 'Careful: 5% → 25% → 50% → 100%', steps: [5, 25, 50, 100] },
  { id: 'standard', label: 'Standard: 10% → 50% → 100%', steps: [10, 50, 100] },
  { id: 'quick', label: 'Quick: 25% → 100%', steps: [25, 100] },
  { id: 'single', label: 'Health check only: 100% at once', steps: [100] },
]
const STEP_SECONDS = [[30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes']]
const ERROR_LIMITS = [[0.01, '1%'], [0.05, '5%'], [0.1, '10%'], [0.2, '20%']]
const HOLD_SECONDS = [[60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [3600, '1 hour'], [14400, '4 hours']]
const ACTIVE = ['running', 'promoting', 'promote_failed']
const OUTCOME = { promoted: ['success', 'promoted'], aborted: ['danger', 'aborted'], promote_failed: ['danger', 'promotion failed'], promoting: ['warning', 'promoting'], running: ['info', 'running'] }

const presetOf = (steps) => (PRESETS.find(p => JSON.stringify(p.steps) === JSON.stringify(steps)) || {}).id || 'custom'
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
const Outcome = ({ status }) => { const [v, l] = OUTCOME[status] || OUTCOME.running; return <Badge variant={v}>{l}</Badge> }

function Choice({ id, label, hint, value, options, disabled, onChange, format }) {
  const opts = options.some(([v]) => v === value) ? options : [[value, format(value)], ...options]
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={String(value)} onValueChange={v => onChange(Number(v))} disabled={disabled}>
        <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>{opts.map(([v, l]) => <SelectItem key={v} value={String(v)}>{l}</SelectItem>)}</SelectContent>
      </Select>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function SplitBar({ weight }) {
  const w = Math.max(0, Math.min(100, weight || 0))
  return (
    <div className="grid gap-1.5">
      <div className="flex h-4 gap-px overflow-hidden rounded-sm" role="img" aria-label={`${100 - w}% old version, ${w}% new version`}>
        <div className="bg-success transition-[width] duration-500" style={{ width: `${100 - w}%` }} />
        <div className="bg-destructive transition-[width] duration-500" style={{ width: `${w}%` }} />
      </div>
      <div className="flex justify-between gap-4 text-xs">
        <span className="flex items-center gap-1.5"><Container className="size-3.5 text-success" /> Old version <span className="stamp">{100 - w}%</span></span>
        <span className="flex items-center gap-1.5"><Container className="size-3.5 text-destructive" /> New version <span className="stamp">{w}%</span></span>
      </div>
    </div>
  )
}

function BlueGreen({ cur }) {
  const box = (name, label, port, serving) => (
    <div className={cn('flex-1 rounded-sm border p-4', serving && 'border-success bg-success-soft')}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">{name}</span>
        {serving ? <Badge variant="success">serving 100%</Badge> : <Badge variant="secondary">warm, no traffic</Badge>}
      </div>
      <div className="mt-1 text-sm text-foreground">{label}</div>
      <div className="font-mono text-xs text-muted-foreground">port {port}</div>
    </div>
  )
  return (
    <div className="flex flex-col gap-3 sm:flex-row">
      {box('Blue', 'Old version (was running)', cur.stable.port, cur.serving === 'blue')}
      {box('Green', 'New version (this deployment)', cur.canary.port, cur.serving === 'green')}
    </div>
  )
}

function Probe({ label, probe }) {
  const w = probe.window
  return (
    <div className="text-sm">
      <span className="font-medium">{label}</span>{' '}
      {w.probes === 0 ? <span className="text-muted-foreground">no checks yet in this step</span>
        : <span>{w.probes - w.failed} of {w.probes} health checks passed{w.failed ? ` (${Math.round(w.error_rate * 100)}% failed)` : ''}</span>}
    </div>
  )
}

export default function CanaryPanel({ repoName, part = 'all' }) {
  const { can } = useAuth()
  const canManage = can('app.manage', repoName)
  const canDeploy = can('app.deploy', repoName)

  const [data, setData] = useState(null)
  const [form, setForm] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [reason, setReason] = useState('')
  const [left, setLeft] = useState(null)
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty

  const load = useCallback(() => {
    if (!repoName) return Promise.resolve()
    return api.getCanary(repoName)
      .then(d => {
        setData(d)
        if (!dirtyRef.current) setForm({ ...d.strategy })
        setLeft(d.current && d.current.seconds_to_next_step != null ? d.current.seconds_to_next_step : null)
      })
      .catch(e => setError(e.message))
  }, [repoName])
  useEffect(() => { load() }, [load])

  const active = data && data.current && ACTIVE.includes(data.current.status)
  useEffect(() => {
    if (!active) return undefined
    const poll = setInterval(load, 3000)
    const tick = setInterval(() => setLeft(l => (l == null ? l : Math.max(0, l - 1))), 1000)
    return () => { clearInterval(poll); clearInterval(tick) }
  }, [active, load])

  if ((!data || !form) && part === 'rollouts') return null
  if (!data || !form) return <Card><CardContent>{error ? <ErrorAlert className="mb-0">{error}</ErrorAlert> : <span className="text-sm text-muted-foreground">Loading…</span>}</CardContent></Card>

  const cur = data.current
  const ready = data.ready || { ok: false }
  const setF = (patch) => { setForm(f => ({ ...f, ...patch })); setDirty(true); setError('') }

  const save = async () => {
    setBusy('save'); setError('')
    try {
      await api.setStrategy(repoName, {
        strategy: form.strategy, steps: form.steps, step_seconds: form.step_seconds, max_error_rate: form.max_error_rate,
        bluegreen_hold_seconds: form.bluegreen_hold_seconds,
      })
      setDirty(false)
      await load()
      toast.success('Strategy saved', {
        description: form.strategy === 'canary' ? 'The next deployment starts as a canary.'
          : form.strategy === 'bluegreen' ? 'The next deployment starts as green next to the running (blue) version.'
            : 'Deployments replace the running version directly.',
      })
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }

  const act = async (kind) => {
    setBusy(kind); setError('')
    try {
      if (kind === 'promote') await api.promoteCanary(repoName)
      else if (kind === 'blue' || kind === 'green') await api.switchBlueGreen(repoName, kind)
      else await api.abortCanary(repoName, reason.trim() || undefined)
      setConfirm(null); setReason('')
      await load()
    } catch (e) { setError(e.message); setConfirm(null) } finally { setBusy('') }
  }

  const history = (data.history || []).filter(h => !cur || h.id !== cur.id)
  const notReady = !ready.ok && form.strategy !== 'standard'

  return (
    <>
      {part !== 'rollouts' && <Card>
        <CardHeader>
          <CardTitle>Deploy strategy</CardTitle>
          <CardDescription>How a new version takes over from the running one.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6">
          <RadioGroup value={form.strategy} onValueChange={v => setF({ strategy: v })} disabled={!canManage} className="grid gap-3 md:grid-cols-3">
            {STRATEGIES.map(([id, name, help]) => (
              <Label key={id} htmlFor={`s-${id}`}
                className={cn('flex cursor-pointer flex-col items-start gap-2 rounded-lg border p-4 font-normal transition-colors hover:bg-hover',
                  form.strategy === id && 'border-success bg-accent')}>
                <span className="flex items-center gap-2 font-medium"><RadioGroupItem value={id} id={`s-${id}`} /> {name}</span>
                <span className="text-xs leading-relaxed text-muted-foreground">{help}</span>
              </Label>
            ))}
          </RadioGroup>

          {form.strategy === 'canary' && (
            <div className="grid gap-4 md:grid-cols-3">
              <div className="grid gap-2">
                <Label htmlFor="c-steps">Traffic steps</Label>
                <Select value={presetOf(form.steps)} disabled={!canManage} onValueChange={v => { const p = PRESETS.find(x => x.id === v); if (p) setF({ steps: p.steps }) }}>
                  <SelectTrigger id="c-steps" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {presetOf(form.steps) === 'custom' && <SelectItem value="custom">Custom: {form.steps.join('% → ')}%</SelectItem>}
                    {PRESETS.map(p => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Choice id="c-secs" label="Each step must stay healthy for" value={form.step_seconds} options={STEP_SECONDS}
                disabled={!canManage} onChange={v => setF({ step_seconds: v })} format={v => `${v} seconds`} />
              <Choice id="c-err" label="Abort if health checks fail more than" value={form.max_error_rate} options={ERROR_LIMITS}
                disabled={!canManage} onChange={v => setF({ max_error_rate: v })} format={v => `${Math.round(v * 1000) / 10}%`}
                hint="It also aborts after 3 failed checks in a row, or if the new version stops." />
            </div>
          )}

          {form.strategy === 'bluegreen' && (
            <div className="max-w-sm">
              <Choice id="bg-hold" label="Keep blue warm for" value={form.bluegreen_hold_seconds} options={HOLD_SECONDS}
                disabled={!canManage} onChange={v => setF({ bluegreen_hold_seconds: v })} format={v => `${v} seconds`}
                hint="After that, if green stayed healthy, it becomes the running version and blue is removed." />
            </div>
          )}

          {notReady && (
            <Alert variant="warning">
              <TriangleAlert />
              <AlertDescription>This strategy cannot run for this app yet, so deployments stay standard until it can. {ready.reason}</AlertDescription>
            </Alert>
          )}
          <ErrorAlert className="mb-0">{error}</ErrorAlert>
        </CardContent>
        <CardFooter className="border-t">
          {canManage
            ? <Button onClick={save} disabled={!dirty || busy === 'save'}>{busy === 'save' ? 'Saving…' : 'Save strategy'}</Button>
            : <span className="text-sm text-muted-foreground">You can see the strategy but not change it.</span>}
        </CardFooter>
      </Card>}

      {part !== 'strategy' && cur && (
        <Card>
          <CardHeader>
            <CardTitle>Latest rollout</CardTitle>
            <CardDescription>{cur.note}</CardDescription>
            <CardAction><Outcome status={cur.status} /></CardAction>
          </CardHeader>
          <CardContent className="grid gap-4">
            {cur.mode === 'bluegreen' && ACTIVE.includes(cur.status)
              ? <BlueGreen cur={cur} />
              : <SplitBar weight={ACTIVE.includes(cur.status) ? cur.weight : (cur.status === 'promoted' ? 100 : 0)} />}

            {cur.status === 'running' && cur.mode === 'bluegreen' && (
              <p className="text-sm">
                {cur.serving === 'green'
                  ? <>Green is serving. {left != null ? <>Blue stays warm for <strong>{mmss(left)}</strong> more; then green becomes final if it stays healthy.</> : 'Waiting for health checks.'}</>
                  : 'Traffic is back on blue. Green keeps running so you can switch to it again, or abort to remove it.'}
              </p>
            )}
            {cur.status === 'running' && cur.mode !== 'bluegreen' && (
              <p className="text-sm">Step <strong>{cur.step_index + 1}</strong> of {cur.steps.length} ({cur.steps.join('% → ')}%) · {left != null ? <>next step in <strong>{mmss(left)}</strong> if it stays healthy</> : 'waiting'}</p>
            )}
            {cur.status === 'promoting' && <p className="text-sm">Promoting: all traffic is on the new version while the old container is replaced. No downtime.</p>}
            {(cur.status === 'aborted' || cur.status === 'promote_failed') && cur.abort_reason && <p className="text-sm text-destructive">{cur.abort_reason}</p>}
            {cur.status === 'promoted' && <p className="text-sm">The new version is now the running version.</p>}

            {ACTIVE.includes(cur.status) && (
              <div className="grid gap-1 rounded-lg bg-muted p-3">
                <Probe label={cur.mode === 'bluegreen' ? 'Green (new):' : 'New version:'} probe={cur.canary} />
                <Probe label={cur.mode === 'bluegreen' ? 'Blue (old):' : 'Old version:'} probe={cur.stable} />
              </div>
            )}

            {ACTIVE.includes(cur.status) && cur.status !== 'promoting' && (canDeploy ? (
              <div className="flex flex-wrap gap-2">
                {cur.mode === 'bluegreen' && cur.status === 'running' && (
                  <Button variant="outline" onClick={() => act(cur.serving === 'green' ? 'blue' : 'green')} disabled={!!busy}>
                    <ArrowLeftRight /> {busy === 'blue' || busy === 'green' ? 'Switching…' : cur.serving === 'green' ? 'Switch back to blue' : 'Switch to green'}
                  </Button>
                )}
                <Button onClick={() => setConfirm('promote')} disabled={!!busy}>{cur.status === 'promote_failed' ? 'Promote again' : cur.mode === 'bluegreen' ? 'Make green final now' : 'Promote now'}</Button>
                {cur.status === 'running' && <Button variant="destructive" onClick={() => setConfirm('abort')} disabled={!!busy}>Abort</Button>}
              </div>
            ) : <p className="text-xs text-muted-foreground">Only people who can deploy this app can promote or abort.</p>)}

            {cur.events && cur.events.length > 0 && (
              <div className="grid gap-1.5">
                <div className="text-sm font-medium">What happened</div>
                <ol className="grid gap-1 border-l pl-4">
                  {cur.events.slice().reverse().map((e, i) => (
                    <li key={i} className="text-xs"><span className="stamp mr-2 text-muted-foreground">{formatDate(e.at)}</span>{e.message}</li>
                  ))}
                </ol>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {part !== 'strategy' && history.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Earlier rollouts</CardTitle></CardHeader>
          <CardContent>
            <ul className="divide-y">
              {history.map(h => (
                <li key={h.id} className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                  <Outcome status={h.status} />
                  <span className="font-mono text-xs">{(h.deployment_id || '').replace(`deploy-${repoName}-`, '')}</span>
                  <span className="flex-1 truncate text-xs text-muted-foreground">{h.abort_reason || `${(h.steps || []).join('% → ')}%`}</span>
                  <span className="stamp text-muted-foreground">{h.finished_at ? formatDate(h.finished_at) : ''}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!confirm} onOpenChange={o => { if (!o) setConfirm(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm === 'promote' ? 'Promote the new version?' : 'Abort this rollout?'}</DialogTitle>
            <DialogDescription>
              {confirm === 'promote'
                ? 'All traffic moves to the new version, then the running container is replaced by it. No downtime; the remaining steps are skipped.'
                : 'The new version is removed and the old version keeps serving everything. This deployment is marked as failed.'}
            </DialogDescription>
          </DialogHeader>
          {confirm === 'abort' && (
            <div className="grid gap-2">
              <Label htmlFor="abort-reason">Reason (optional)</Label>
              <Input id="abort-reason" maxLength={200} value={reason} onChange={e => setReason(e.target.value)} placeholder="Errors in the logs" />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant={confirm === 'abort' ? 'destructive' : 'default'} onClick={() => act(confirm)} disabled={!!busy}>
              {busy ? 'Working…' : confirm === 'promote' ? 'Promote' : 'Abort rollout'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
