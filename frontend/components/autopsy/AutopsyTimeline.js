// Flight Recorder: the crash autopsy. Data: GET /autopsies/:id
// { id, deployment_id, repo_name, detected_at, reason, exit_code, oom_killed, drill, log_tail[], metrics,
//   commit: { bad, good, changed_files[], diff_stat }, rolled_back_to, rollback_status, alert_sent,
//   suggestions[], ai_root_cause }
import { useState } from 'react'
import { Siren, GitCompareArrows, Undo2, BellRing, Sparkles } from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LogBox } from '@/components/shell/parts'
import FixSuggestions from './FixSuggestions'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { formatDate } from '@/lib/utils'

const REASON = {
  oom: 'Ran out of memory',
  exit_code: 'Exited unexpectedly',
  restart_loop: 'Kept restarting',
  health_fail: 'Stopped answering health checks',
}
const ROLLBACK = {
  success: ['success', 'Rolled back automatically'],
  failed: ['danger', 'Automatic rollback failed'],
  pending: ['warning', 'Rollback in progress'],
  none: ['secondary', 'No rollback was possible'],
}

function Step({ icon: Icon, tone, title, children, last }) {
  return (
    <li className="relative flex gap-4 pb-6 last:pb-0">
      {!last && <span className="absolute top-9 bottom-0 left-[17px] w-px bg-border" aria-hidden />}
      <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', tone)}><Icon className="size-4" /></span>
      <div className="min-w-0 flex-1 pt-1.5">
        <div className="font-medium">{title}</div>
        <div className="mt-1 grid gap-1 text-sm">{children}</div>
      </div>
    </li>
  )
}

export default function AutopsyTimeline({ autopsy, onChange }) {
  const [explaining, setExplaining] = useState(false)
  const [explainError, setExplainError] = useState('')
  if (!autopsy) return null

  const commit = autopsy.commit || {}
  const files = Array.isArray(commit.changed_files) ? commit.changed_files : []
  const metrics = autopsy.metrics || {}
  const logs = Array.isArray(autopsy.log_tail) ? autopsy.log_tail : []
  const [rbVariant, rbText] = ROLLBACK[autopsy.rollback_status] || ROLLBACK.none

  const explain = async () => {
    setExplaining(true); setExplainError('')
    try {
      const res = await api.explainAutopsy(autopsy.id)
      if (onChange) onChange(res && res.id ? res : { ...autopsy, ai_root_cause: res?.ai_root_cause || res?.summary })
    } catch (e) { setExplainError(e.message) } finally { setExplaining(false) }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <div className="grid grid-cols-2 gap-3 lg:col-span-5 lg:grid-cols-4">
        {[
          ['Cause', <Badge key="c" variant="danger">{REASON[autopsy.reason] || autopsy.reason || 'unknown'}</Badge>],
          ['Exit code', autopsy.exit_code != null ? `${autopsy.exit_code}${autopsy.oom_killed ? ' (out of memory)' : ''}` : autopsy.oom_killed ? 'out of memory' : '—'],
          ['CPU / memory before', `${Math.round(metrics.cpu_percent || 0)}% / ${Math.round(metrics.mem_percent || 0)}%`],
          ['Recovery', <Badge key="r" variant={rbVariant}>{autopsy.rollback_status || 'none'}</Badge>],
          ...(autopsy.rollback_reason ? [['Why no rollback', autopsy.rollback_reason]] : []),
        ].map(([label, value]) => (
          <Card key={label} className="gap-1.5 py-4">
            <CardHeader className="px-4">
              <CardDescription>{label}</CardDescription>
              <CardTitle className="truncate text-base font-semibold tabular-nums">{value}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>
      <div className="grid content-start gap-6 lg:col-span-3">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">{autopsy.repo_name}{autopsy.drill && <Badge variant="info">drill</Badge>}</CardTitle>
            <CardDescription>{autopsy.detected_at ? formatDate(autopsy.detected_at) : ''}{autopsy.deployment_id ? ` · deployment ${autopsy.deployment_id}` : ''}</CardDescription>
          </CardHeader>
          <CardContent>
            <ol>
              <Step icon={Siren} tone="bg-destructive/10 text-destructive" title={REASON[autopsy.reason] || 'Crash detected'}>
                <span className="text-muted-foreground">
                  {autopsy.exit_code != null ? `Exit code ${autopsy.exit_code}` : ''}{autopsy.oom_killed ? ' · killed for going over its 512 MB memory limit' : ''}
                </span>
                {(metrics.cpu_percent != null || metrics.mem_percent != null) && (
                  <span>Just before: CPU {Math.round(metrics.cpu_percent || 0)}%, memory {Math.round(metrics.mem_percent || 0)}% of its limit.</span>
                )}
              </Step>
              <Step icon={GitCompareArrows} tone="bg-accent text-accent-foreground" title="What changed">
                {commit.bad ? (
                  <>
                    <span><code className="font-mono">{String(commit.good || 'previous').slice(0, 7)}</code> → <code className="font-mono">{String(commit.bad).slice(0, 7)}</code>{files.length ? `, ${files.length} file(s) changed` : ''}</span>
                    {files.slice(0, 12).map(f => <code key={f} className="font-mono text-xs text-muted-foreground">{f}</code>)}
                    {files.length > 12 && <span className="text-xs text-muted-foreground">and {files.length - 12} more</span>}
                    {commit.diff_stat && <pre className="mt-1 overflow-auto rounded-md border bg-muted/40 p-2.5 font-mono text-xs">{commit.diff_stat}</pre>}
                  </>
                ) : <span className="text-muted-foreground">No commit information was recorded.</span>}
              </Step>
              <Step icon={Undo2} tone={rbVariant === 'success' ? 'bg-success-soft text-success' : 'bg-secondary text-foreground'} title="Recovery">
                <span><Badge variant={rbVariant}>{rbText}</Badge>{autopsy.rolled_back_to ? <span className="ml-2 text-muted-foreground">to <code className="font-mono text-xs">{autopsy.rolled_back_to}</code></span> : null}</span>
              </Step>
              <Step icon={BellRing} tone="bg-secondary text-foreground" title="Alert" last>
                <span className="text-muted-foreground">{autopsy.alert_sent ? 'Your team was alerted, with a link to this autopsy and a 24h rollback link.' : 'No alert was sent. Add Slack or Discord in the app\'s Settings → Alerts to get crash alerts.'}</span>
              </Step>
            </ol>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Last {logs.length} log lines before the crash</CardTitle><CardDescription>Secrets are masked.</CardDescription></CardHeader>
          <CardContent><LogBox lines={logs} empty="No logs were captured." /></CardContent>
        </Card>
      </div>

      <div className="grid content-start gap-6 lg:col-span-2">
        <FixSuggestions repoName={autopsy.repo_name} suggestions={autopsy.suggestions} />
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Sparkles className="size-4 text-primary" /> Root cause</CardTitle>
            <CardDescription>{autopsy.ai_root_cause ? 'AI-generated: please verify.' : 'Optional. Set AI_ROOT_CAUSE=1 and ANTHROPIC_API_KEY on the server for a plain-English summary. Crash data leaves your server when used.'}</CardDescription>
            {!autopsy.ai_root_cause && !autopsy.drill && (
              <CardAction><Button variant="outline" size="sm" onClick={explain} disabled={explaining}>{explaining ? 'Asking…' : 'Explain with AI'}</Button></CardAction>
            )}
          </CardHeader>
          {(autopsy.ai_root_cause || explainError) && (
            <CardContent>
              {autopsy.ai_root_cause ? <p className="text-sm whitespace-pre-wrap">{autopsy.ai_root_cause}</p> : <p className="text-sm text-destructive">{explainError}</p>}
            </CardContent>
          )}
        </Card>
      </div>
    </div>
  )
}
