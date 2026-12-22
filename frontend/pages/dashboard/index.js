import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import {
  Plus, Boxes, HeartPulse, Siren, Rocket, ShieldCheck, ArrowRight, ExternalLink, Activity, CircleCheck, TriangleAlert,
  GitCommitHorizontal, Globe,
} from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import { PageHeader, PageLoading, ErrorAlert, RoleBadge, StatusBadge, Empty, utc, Github } from '@/components/shell/parts'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { describe } from '@/lib/activity'
import { formatDate, timeAgo } from '@/lib/utils'
import { useGuard, useAuth } from '@/lib/AuthContext'

const UP = ['up', 'running', 'healthy']
const RESULT = { denied: ['danger', 'denied'], failed: ['warning', 'failed'] }
function Stat({ icon: Icon, label, value, note, tone, href }) {
  const body = (
    <Card className={cn('h-full gap-2 py-5', href && 'transition-colors hover:bg-hover')}>
      <CardHeader className="px-5">
        <CardDescription className="flex items-center gap-2 whitespace-nowrap"><Icon className={cn('size-4 shrink-0', tone)} /> {label}</CardDescription>
        <CardTitle className="font-display text-3xl font-semibold tabular-nums">{value ?? '—'}</CardTitle>
      </CardHeader>
      {note && <CardContent className="truncate px-5 text-xs text-muted-foreground">{note}</CardContent>}
    </Card>
  )
  return href ? <Link href={href} className="block h-full">{body}</Link> : body
}

function AppCard({ a }) {
  return (
    <div className="relative flex flex-col gap-3 rounded-sm border bg-card p-4 transition-colors hover:bg-hover">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Link href={`/dashboard/apps/${encodeURIComponent(a.name)}`} className="block truncate font-medium after:absolute after:inset-0">{a.name}</Link>
          <div className="truncate text-xs text-muted-foreground">{a.domain || 'No domain yet'}</div>
        </div>
        <StatusBadge status={a.status} />
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1 font-mono"><GitCommitHorizontal className="size-3.5" />{a.commit || '—'}</span>
        <span className="font-mono">{a.version}</span>
        <span className="capitalize">{a.strategy}</span>
        <span className="stamp ml-auto">{a.last_deploy_at ? timeAgo(a.last_deploy_at) : 'never'}</span>
      </div>
      {a.public_url && (
        <a href={a.public_url} target="_blank" rel="noopener noreferrer"
          className="relative z-10 inline-flex items-center gap-1 self-start text-xs font-medium text-accent-foreground hover:underline"><Globe className="size-3.5" /> Open public URL <ExternalLink className="size-3" /></a>
      )}
    </div>
  )
}

export default function DashboardPage() {
  const { user, loading: authLoading } = useGuard()
  const { can, role } = useAuth()
  const router = useRouter()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (authLoading || !user) return undefined
    const load = () => api.getOverview().then(d => { setData(d); setError('') }).catch(e => setError(e.message))
    load()
    const id = setInterval(load, 15000)
    return () => clearInterval(id)
  }, [user, authLoading])

  if (!data) return <AppShell title="Dashboard">{error ? <ErrorAlert>{error}</ErrorAlert> : <PageLoading />}</AppShell>

  const c = data.cards
  const canCreate = can('app.create')
  const r = data.role || role
  const apps = [...data.apps].sort((x, y) => Number(UP.includes(x.status)) - Number(UP.includes(y.status)))
  const up = data.apps.filter(a => UP.includes(a.status)).length
  const attention = data.apps.length - up
  const headline = data.apps.length === 0 ? 'No apps yet' : attention === 0 ? 'All apps are up' : `${attention} app${attention > 1 ? 's need' : ' needs'} attention`
  const summary = data.apps.length === 0 ? 'Import one from GitHub to get started.'
    : attention === 0 ? 'Nothing needs you right now.'
      : `${up} of ${data.apps.length} up, ${c.incidents_24h} crash${c.incidents_24h === 1 ? '' : 'es'} in the last day.`

  return (
    <AppShell title="Dashboard">
      <PageHeader
        title={headline}
        description={<>
          <span className="mb-1 flex flex-wrap items-center gap-x-2">{user?.username} · {data.org ? data.org.name : 'Your workspace'} <RoleBadge role={r} /></span>
          <span>{summary}</span>
        </>}
        actions={<>
          {can('node.view') && <Button variant="outline" asChild><Link href="/dashboard/monitoring"><Activity /> Monitoring</Link></Button>}
          {canCreate && <Button onClick={() => router.push('/dashboard/import')}><Plus /> New app</Button>}
        </>}
      />

      <div className={cn('mb-6 grid grid-cols-2 gap-3 sm:gap-4', c.security_score !== null ? 'lg:grid-cols-5' : 'lg:grid-cols-4')}>
        <Stat icon={Boxes} label="Apps" value={c.apps} note="View all" href="/dashboard/apps" />
        <Stat icon={HeartPulse} label="Healthy" value={`${c.healthy}/${c.apps}`} note={c.apps && c.healthy < c.apps ? `${c.apps - c.healthy} need attention` : 'All up'}
          tone={c.apps && c.healthy < c.apps ? 'text-warning' : 'text-success'} />
        <Stat icon={Siren} label="Crashes, 24h" value={c.incidents_24h} note="Real crashes, not drills" tone={c.incidents_24h ? 'text-destructive' : undefined} />
        <Stat icon={Rocket} label="Deploys today" value={c.deploys_today} note="Across every app" />
        {c.security_score !== null && (
          <Stat icon={ShieldCheck} label="Security" value={c.security_score} note="Out of 100 · open audit" href="/admin/audit-scan"
            tone={c.security_score >= 80 ? 'text-success' : c.security_score >= 60 ? 'text-warning' : 'text-destructive'} />
        )}
      </div>

      <div className="mb-3 flex items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Apps</h2>
          <p className="text-sm text-muted-foreground">{attention ? 'The ones that need attention come first.' : 'Click one for deployments, logs and settings.'}</p>
        </div>
        {data.apps.length > 0 && <Button variant="ghost" size="sm" asChild><Link href="/dashboard/apps">View all <ArrowRight /></Link></Button>}
      </div>
      {data.apps.length === 0 ? (
        <Card className="mb-6">
          <Empty icon={Boxes} title="No apps yet"
            action={canCreate ? <Button onClick={() => router.push('/dashboard/import')}><Github /> Import from GitHub</Button> : null}>
            {canCreate ? 'Import a repository from GitHub and Homeport builds, checks and deploys it.' : 'Ask the owner of your organization for access to an app.'}
          </Empty>
        </Card>
      ) : (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {apps.slice(0, 6).map(a => <AppCard key={a.name} a={a} />)}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            {can('trail.view') && <CardAction><Button variant="ghost" size="sm" asChild><Link href="/admin/trail">All activity <ArrowRight /></Link></Button></CardAction>}
          </CardHeader>
          <CardContent>
            {data.activity.length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : (
              <ol className="divide-y divide-border-subtle">
                {data.activity.slice(0, 7).map(e => (
                  <li key={e.id} className="flex items-baseline gap-3 py-2 first:pt-0 last:pb-0">
                    <span className="min-w-0 flex-1 truncate text-sm">
                      <span className="font-medium">{e.user}</span>{' '}
                      <span className="text-muted-foreground">{describe(e.action) ? describe(e.action).replace(/^./, ch => ch.toLowerCase()) : e.action}</span>
                      {e.app && <span className="font-medium"> · {e.app}</span>}
                    </span>
                    {RESULT[e.result] && <Badge variant={RESULT[e.result][0]}>{RESULT[e.result][1]}</Badge>}
                    <span className="stamp shrink-0 text-muted-foreground">{timeAgo(utc(e.time))}</span>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Crashes, last 24h</CardTitle>
            <CardDescription>Caught by Homeport, with how it recovered.</CardDescription>
          </CardHeader>
          <CardContent>
            {data.incidents.length === 0 ? (
              <p className="flex items-center gap-2 text-sm"><CircleCheck className="size-4 shrink-0 text-success" /> No crashes in the last 24 hours. New ones show up here.</p>
            ) : (
              <ul className="divide-y">
                {data.incidents.map(i => (
                  <li key={i.id}>
                    <Link href={`/dashboard/apps/${encodeURIComponent(i.app)}/autopsy?id=${encodeURIComponent(i.id)}`}
                      className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-hover">
                      <TriangleAlert className="size-4 text-destructive" />
                      <span className="font-medium">{i.app}</span>
                      <Badge variant="danger">{String(i.reason).replace('_', ' ')}</Badge>
                      {i.drill && <Badge variant="secondary">drill</Badge>}
                      <span className="flex-1 truncate text-xs text-muted-foreground">rollback: {i.rollback}</span>
                      <span className="shrink-0 stamp text-muted-foreground">{formatDate(i.at)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}
