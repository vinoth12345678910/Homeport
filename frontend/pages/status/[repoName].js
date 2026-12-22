import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import { CircleCheck, CircleX, TriangleAlert } from 'lucide-react'
import PublicPage from '@/components/shell/PublicPage'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { cn } from '@/lib/cn'
import api from '../../lib/api'
import { formatDate } from '../../lib/utils'

const LABEL = {
  up: { text: 'All systems operational', icon: CircleCheck, tone: 'text-success' },
  degraded: { text: 'Recovered from a recent problem', icon: TriangleAlert, tone: 'text-warning' },
  down: { text: 'Currently having problems', icon: CircleX, tone: 'text-destructive' },
}
const DEPLOY = { succeeded: 'Deployed', failed: 'Failed', rolled_back: 'Rolled back', in_progress: 'In progress', unknown: 'Unknown' }

function Section({ title, empty, children }) {
  return (
    <Card className="gap-4">
      <CardHeader><h2 className="text-lg font-semibold">{title}</h2></CardHeader>
      <CardContent className="text-sm">{children.length === 0 ? <p className="text-muted-foreground">{empty}</p> : <ul className="divide-y">{children}</ul>}</CardContent>
    </Card>
  )
}

export default function PublicStatusPage() {
  const router = useRouter()
  const repo = router.isReady ? (typeof router.query.repoName === 'string' ? router.query.repoName : '') : ''
  const [data, setData] = useState(null)
  const [state, setState] = useState('loading')

  useEffect(() => {
    if (!router.isReady || !repo) return
    api.getPublicStatus(repo)
      .then(d => { setData(d); setState('ok') })
      .catch(e => setState(e.status === 404 ? 'private' : 'error'))
  }, [router.isReady, repo])

  const label = data ? LABEL[data.status] || LABEL.up : null

  return (
    <PublicPage title={repo ? `${repo} status` : 'Status'}>
      <h1 className="text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{repo || 'Status'}</h1>

      {state === 'loading' && <p className="text-muted-foreground">Loading…</p>}
      {state === 'private' && <p>There is no public status page for this app.</p>}
      {state === 'error' && <p>The status could not be loaded. Try again in a moment.</p>}

      {state === 'ok' && data && (
        <>
          <Card>
            <CardContent className="grid gap-1">
              <strong className="flex items-center gap-2 text-xl font-semibold"><label.icon className={cn('size-5 shrink-0', label.tone)} /> {label.text}</strong>
              <p className="text-sm text-muted-foreground">
                {data.incidents_30d} incident(s) in the last 30 days · updated <span className="stamp">{formatDate(data.generated_at)}</span>
              </p>
            </CardContent>
          </Card>

          <Section title="Recent incidents" empty="No incidents recorded.">
            {data.incidents.map((i, n) => (
              <li key={n} className="grid gap-1 py-2.5 first:pt-0 last:pb-0">
                <span>{i.summary} {i.recovered ? 'It was recovered automatically.' : 'It needed attention.'}</span>
                <span className="stamp text-muted-foreground">{formatDate(i.at)}</span>
              </li>
            ))}
          </Section>

          <Section title="Recent deployments" empty="No deployments yet.">
            {data.recent_deployments.map((d, n) => (
              <li key={n} className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                <span>{DEPLOY[d.state] || d.state}</span>
                <span className="stamp text-muted-foreground">{formatDate(d.at)}</span>
              </li>
            ))}
          </Section>
          <p className="text-xs text-muted-foreground">This page shows incidents Homeport recorded. It does not measure uptime percentage.</p>
        </>
      )}
    </PublicPage>
  )
}
