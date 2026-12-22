import { useState } from 'react'
import Link from 'next/link'
import { CircleX, Lightbulb } from 'lucide-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import InlineConfirm from '@/components/shell/InlineConfirm'
import api from '@/lib/api'

function Action({ repoName, action }) {
  const [state, setState] = useState({ msg: '', err: false })
  if (!action) return null

  if (action.type === 'open_env_page') {
    const key = action.key ? `&key=${encodeURIComponent(action.key)}` : ''
    return <Button variant="outline" size="sm" className="justify-self-start" asChild><Link href={`/dashboard/apps/${encodeURIComponent(repoName)}?tab=settings&section=env${key}`}>{action.label || 'Open environment variables'}</Link></Button>
  }
  if (action.type === 'set_container_port') {
    const apply = async () => {
      setState({ msg: '', err: false })
      try { await api.updateAppConfig(repoName, { container_port: action.port }); setState({ msg: `Port set to ${action.port}. Deploy again to apply it.`, err: false }) }
      catch (e) { setState({ msg: e.message, err: true }) }
    }
    return (
      <div className="flex flex-wrap items-center gap-2">
        <InlineConfirm variant="outline" label={action.label || `Set container port to ${action.port}`} confirmLabel="Set port" busyLabel="Setting…" onConfirm={apply}
          question={`Set the container port to ${action.port}? It takes effect on the next deploy of ${repoName}.`} />
        {state.msg && <p className="flex items-center gap-1.5 text-xs">{state.err && <CircleX className="size-3.5 text-destructive" />} {state.msg}</p>}
      </div>
    )
  }
  if (action.type === 'raise_memory_limit') {
    return <p className="text-xs text-muted-foreground">{action.label}: the limit is {action.current_limit_mb} MB, try {action.suggested_limit_mb} MB (set by the server administrator).</p>
  }
  return action.label ? <p className="text-xs text-muted-foreground">{action.label}</p> : null
}

const SURFACE = 'border-destructive-border bg-destructive-soft'

export default function FixSuggestions({ repoName, suggestions }) {
  const list = Array.isArray(suggestions) ? suggestions : []
  const title = <CardTitle className="flex items-center gap-2"><Lightbulb className="size-4 text-destructive" /> Likely cause and fix</CardTitle>
  if (list.length === 0) {
    return (
      <Card className={SURFACE}>
        <CardHeader>
          {title}
          <CardDescription>None of the 6 failure playbooks matched this crash: out of memory, port mismatch, database unreachable, missing variable, missing module, permission denied. The captured log lines below have the details.</CardDescription>
        </CardHeader>
      </Card>
    )
  }
  return (
    <Card className={SURFACE}>
      <CardHeader>{title}</CardHeader>
      <CardContent>
        <ul className="divide-y divide-destructive-border">
          {list.map((s, i) => (
            <li key={s.id || i} className="grid gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2"><span className="font-medium">{s.title}</span><Badge variant="secondary">likely</Badge></div>
              <p className="text-sm text-muted-foreground">{s.explanation}</p>
              <Action repoName={repoName} action={s.action} />
            </li>
          ))}
        </ul>
      </CardContent>
      <CardFooter className="text-xs text-muted-foreground">These are pattern matches on the crash and its logs. Check them before you act.</CardFooter>
    </Card>
  )
}
