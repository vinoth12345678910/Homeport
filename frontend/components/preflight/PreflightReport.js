import { useState, useEffect } from 'react'
import { ScanSearch, ShieldCheck, Plus } from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import AiReviewCard from './AiReviewCard'
import api from '@/lib/api'
import { useAuth } from '@/lib/AuthContext'
import { formatDate } from '@/lib/utils'

const DOCKERFILE_RULES = new Set(['no-dockerfile', 'root-user', 'pipe-to-shell', 'remote-add', 'insecure-download', 'copy-env-file', 'chmod-777', 'unpinned-base-image'])
const TILE = { blocked: ['danger', 'blocked'], warn: ['warning', 'warning'], off: ['secondary', 'not enabled'], clean: ['success', 'clean'] }

function CheckTile({ label, status, detail }) {
  const [variant, text] = TILE[status]
  return (
    <div className="grid gap-1 rounded-lg border bg-muted p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <Badge variant={variant}>{text}</Badge>
      </div>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </div>
  )
}

function Finding({ f, kind, onAddVariable }) {
  return (
    <li className="grid gap-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={kind === 'blocking' ? 'danger' : 'warning'}>{kind === 'blocking' ? 'blocking' : 'warning'}</Badge>
        <code className="font-mono text-xs">{f.rule}</code>
        {f.file && <span className="font-mono text-xs text-muted-foreground">{f.file}{f.line ? `:${f.line}` : ''}</span>}
      </div>
      <p className="text-sm">{f.message || (f.package ? `${f.package}@${f.version} has known vulnerabilities` : '')}</p>
      {Array.isArray(f.advisories) && f.advisories.length > 0 && (
        <ul className="ml-4 list-disc text-xs text-muted-foreground">
          {f.advisories.map((a, i) => <li key={a.id || i}>{a.id} {a.severity ? `(${a.severity})` : ''}{a.fixed ? `, fixed in ${a.fixed}` : ''}</li>)}
        </ul>
      )}
      {f.rule === 'missing-env-var' && f.name && onAddVariable && (
        <div><Button variant="outline" size="sm" onClick={() => onAddVariable(f.name)}><Plus /> Add {f.name}</Button></div>
      )}
    </li>
  )
}

export default function PreflightReport({ repoName, deploymentId, onAddVariable }) {
  const { can } = useAuth()
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(!!deploymentId)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!deploymentId) { setLoading(false); return }
    setLoading(true)
    api.getPreflight(repoName, deploymentId)
      .then(r => { setReport(r); setError('') })
      .catch(e => { setReport(null); setError(e.status === 404 ? '' : e.message) })
      .finally(() => setLoading(false))
  }, [repoName, deploymentId])

  const dryRun = async () => {
    setRunning(true); setError('')
    try { setReport(await api.runPreflight(repoName)) } catch (e) { setError(e.message) } finally { setRunning(false) }
  }

  const blocking = report?.blocking || []
  const warnings = report?.warnings || []
  const deps = report?.dependencies
  const drift = report?.env_drift
  const all = [...blocking.map(f => ({ ...f, kind: 'blocking' })), ...warnings.map(f => ({ ...f, kind: 'warning' }))]
  const secretHits = all.filter(f => !DOCKERFILE_RULES.has(f.rule) && f.rule !== 'missing-env-var' && !String(f.rule || '').startsWith('cve'))
  const dockerHits = all.filter(f => DOCKERFILE_RULES.has(f.rule))
  const statusOf = (hits) => (hits.some(h => h.kind === 'blocking') ? 'blocked' : hits.length ? 'warn' : 'clean')
  const tiles = report ? [
    ['Secrets', statusOf(secretHits), secretHits.length ? `${secretHits.length} possible secret(s) found` : 'No leaked keys or tokens'],
    ['Dockerfile', statusOf(dockerHits), dockerHits.length ? `${dockerHits.length} risky line(s)` : 'Non-root user, safe instructions'],
    ['Dependency CVEs', !deps ? 'off' : deps.vulnerable > 0 ? (blocking.some(f => f.advisories) ? 'blocked' : 'warn') : 'clean',
      !deps ? 'Set GUARD_CVE=1 to check against OSV' : `${deps.checked} packages checked, ${deps.vulnerable} vulnerable`],
    ['Missing variables', !drift ? 'off' : drift.missing?.length ? 'warn' : 'clean',
      !drift ? 'Set GUARD_ENV_DRIFT=1 to check' : drift.missing?.length ? `${drift.missing.length} variable(s) the code reads are not set` : 'Every variable the code reads is set'],
  ] : [
    ['Secrets', 'off', 'AWS, GitHub, Stripe, JWT and private keys'],
    ['Dockerfile', 'off', 'USER root, curl | sh, COPY .env, chmod 777'],
    ['Dependency CVEs', 'off', 'Lockfile checked against OSV (GUARD_CVE=1)'],
    ['Missing variables', 'off', 'process.env reads with no value (GUARD_ENV_DRIFT=1)'],
  ]

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Pre-flight Guard
            {report && <Badge variant={report.passed ? 'success' : 'danger'}>{report.passed ? 'passed' : 'blocked'}</Badge>}
            {report?.mode && <Badge variant="secondary">{report.mode} mode</Badge>}
          </CardTitle>
          <CardDescription>
            {report
              ? <>{report.scanned_files} files scanned{report.truncated ? ' (stopped at the limit)' : ''}{report.generated_at && <> · <span className="stamp">{formatDate(report.generated_at)}</span></>}</>
              : 'Checks for leaked secrets, risky Dockerfile lines, vulnerable dependencies and missing variables before a deploy.'}
          </CardDescription>
          {can('app.deploy', repoName) && (
            <CardAction><Button size="sm" onClick={dryRun} disabled={running}><ScanSearch /> {running ? 'Scanning…' : 'Scan current source'}</Button></CardAction>
          )}
        </CardHeader>
        <CardContent className="grid gap-4">
          {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : (
            <>
              {error && <p className="text-sm text-destructive">{error}</p>}
              {!report && <p className="text-sm text-muted-foreground">No saved report for the latest deployment yet. Press <strong>Scan current source</strong> to run these four checks now:</p>}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {tiles.map(([label, status, detail]) => <CheckTile key={label} label={label} status={status} detail={detail} />)}
              </div>
              {report && (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Badge variant={blocking.length ? 'danger' : 'secondary'}>{blocking.length} blocking</Badge>
                    <Badge variant={warnings.length ? 'warning' : 'secondary'}>{warnings.length} warning{warnings.length === 1 ? '' : 's'}</Badge>
                  </div>
                  {report.mode === 'warn' && blocking.length > 0 && (
                    <p className="text-xs text-muted-foreground">Warn mode: these would stop the deploy with <code className="font-mono">GUARD_MODE=block</code>, but it was allowed.</p>
                  )}
                  {blocking.length === 0 && warnings.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-lg bg-success-soft px-4 py-3 text-sm text-success"><ShieldCheck className="size-4" /> Every enabled check passed with nothing found.</div>
                  ) : (
                    <ul className="divide-y">
                      {blocking.map((f, i) => <Finding key={`b${i}`} f={f} kind="blocking" onAddVariable={onAddVariable} />)}
                      {warnings.map((f, i) => <Finding key={`w${i}`} f={f} kind="warning" onAddVariable={onAddVariable} />)}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>
      {report?.ai_review && <AiReviewCard review={report.ai_review} />}
    </div>
  )
}
