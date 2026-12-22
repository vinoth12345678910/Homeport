import { useState, useEffect } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import AdminLayout from '@/components/shell/AppShell'
import { PageHeader, PageLoading, NoAccess, ErrorAlert } from '@/components/shell/parts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/cn'
import api from '@/lib/api'
import { useGuard, useAuth } from '@/lib/AuthContext'
import { formatDate } from '@/lib/utils'

function Stat({ href, title, value, note, bad }) {
  return (
    <Link href={href} className="group">
      <Card className="h-full gap-2 transition-colors group-hover:bg-hover">
        <CardHeader>
          <CardDescription className="flex items-center justify-between">
            {title}
            <ArrowRight className="size-4 opacity-0 transition-opacity group-hover:opacity-100" />
          </CardDescription>
          <CardTitle className={cn('font-display text-3xl font-semibold tabular-nums', bad && 'text-destructive')}>{value}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">{note}</CardContent>
      </Card>
    </Link>
  )
}

export default function AdminOverviewPage() {
  const { user, loading: authLoading } = useGuard()
  const { can, access } = useAuth()
  const allowed = can('trail.view')
  const [data, setData] = useState(null)
  const [health, setHealth] = useState({})
  const [error, setError] = useState('')

  useEffect(() => {
    if (!allowed) return
    Promise.all([api.getAdminOverview(), api.getHealth().catch(() => ({}))])
      .then(([d, h]) => { setData(d); setHealth(h || {}) })
      .catch(e => setError(e.message))
  }, [allowed])

  if (authLoading || (user && !access)) return <AdminLayout title="Overview"><PageLoading /></AdminLayout>
  if (!allowed) return <AdminLayout title="Overview"><NoAccess title="Only owners can open the admin console" /></AdminLayout>
  if (!data) return <AdminLayout title="Overview">{error ? <ErrorAlert>{error}</ErrorAlert> : <PageLoading />}</AdminLayout>

  const m = data.members; const k = data.keys; const s = data.security_scan
  const serverOk = (health.status || '').toLowerCase() === 'ok' || (health.status || '').toLowerCase() === 'healthy'
  const tunnels = data.tunnels.public_apps

  return (
    <AdminLayout title="Overview">
      <PageHeader
        title={data.org ? data.org.name : 'Overview'}
        description={`${data.apps} app${data.apps === 1 ? '' : 's'} on this server`}
        actions={<Badge variant={serverOk ? 'success' : 'danger'}>Server {health.status || 'unknown'}</Badge>}
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Stat href="/admin/audit-scan" title="Security score" value={s ? s.score : '—'} bad={s && s.score < 60}
          note={s ? `${s.fail} failed, ${s.warn} warnings · ${formatDate(s.at)}` : 'No scan yet'} />
        <Stat href="/admin/members" title="Members" value={m.total}
          note={`${m.by_role.owner || 0} owner · ${m.by_role.developer || 0} developer · ${m.by_role.viewer || 0} viewer${m.invites_pending ? ` · ${m.invites_pending} invite${m.invites_pending === 1 ? '' : 's'} waiting` : ''}`} />
        <Stat href="/admin/trail" title="Activity, last 24h" value={data.trail.total_24h} bad={data.trail.denied_24h > 0}
          note={data.trail.denied_24h ? `${data.trail.denied_24h} refused request${data.trail.denied_24h === 1 ? '' : 's'}` : 'No refused requests'} />
        <Stat href="/admin/nodelogs" title="Server errors, last 24h" value={data.node_logs ? data.node_logs.errors_24h : '—'} bad={data.node_logs && data.node_logs.errors_24h > 0}
          note={data.node_logs && data.node_logs.last_run ? `Collected ${formatDate(data.node_logs.last_run)}` : 'Collector has not run yet'} />
        <Stat href="/admin/keys" title="Master key" value={k ? `v${k.active_version}` : '—'} bad={k && k.rotation_due}
          note={k ? `${k.age_days} days old${k.rotation_due ? ', rotation due' : ''} · ${k.secrets} secrets` : 'Keyring not readable'} />
        <Stat href="/dashboard/apps" title="Public apps" value={tunnels.length}
          note={tunnels.length ? tunnels.join(', ') : 'No app is public through a tunnel'} />
      </div>

      {s && s.top && s.top.length > 0 && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Needs fixing</CardTitle>
            <CardDescription>From the last security audit</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {s.top.map((x, i) => (
                <li key={i} className="flex items-center justify-between gap-4 py-2">
                  <span>{x.title}{x.app && <span className="text-muted-foreground"> · {x.app}</span>}</span>
                </li>
              ))}
            </ul>
            <Link href="/admin/audit-scan" className="mt-3 inline-flex items-center gap-1 text-sm font-medium hover:underline">
              Open security audit <ArrowRight className="size-4" />
            </Link>
          </CardContent>
        </Card>
      )}
    </AdminLayout>
  )
}
