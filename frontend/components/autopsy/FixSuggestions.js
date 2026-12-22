import { useState } from 'react'
import Link from 'next/link'
import { Lightbulb } from 'lucide-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import api from '@/lib/api'

function Action({ repoName, action }) {
  const [state, setState] = useState({ busy: false, msg: '', err: false })
  const [confirm, setConfirm] = useState(false)
  if (!action) return null

  if (action.type === 'open_env_page') {
    const key = action.key ? `&key=${encodeURIComponent(action.key)}` : ''
    return <Button variant="outline" size="sm" asChild><Link href={`/dashboard/apps/${encodeURIComponent(repoName)}?tab=settings&section=env${key}`}>{action.label || 'Open environment variables'}</Link></Button>
  }
  if (action.type === 'set_container_port') {
    const apply = async () => {
      setState({ busy: true, msg: '', err: false })
      try { await api.updateAppConfig(repoName, { container_port: action.port }); setState({ busy: false, msg: `Port set to ${action.port}. Deploy again to apply it.`, err: false }) }
      catch (e) { setState({ busy: false, msg: e.message, err: true }) }
    }
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={state.busy} onClick={() => setConfirm(true)}>{action.label || `Set container port to ${action.port}`}</Button>
        {state.msg && <span className={state.err ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{state.msg}</span>}
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Set the container port to {action.port}?</AlertDialogTitle>
              <AlertDialogDescription>It takes effect on the next deploy of {repoName}.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={apply}>Set port</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    )
  }
  if (action.type === 'raise_memory_limit') {
    return <p className="text-xs text-muted-foreground">{action.label}: the limit is {action.current_limit_mb} MB, try {action.suggested_limit_mb} MB (set by the server administrator).</p>
  }
  return action.label ? <p className="text-xs text-muted-foreground">{action.label}</p> : null
}

export default function FixSuggestions({ repoName, suggestions }) {
  const list = Array.isArray(suggestions) ? suggestions : []
  const title = <CardTitle className="flex items-center gap-2"><Lightbulb className="size-4 text-primary" /> Likely cause and fix</CardTitle>
  if (list.length === 0) {
    return (
      <Card>
        <CardHeader>
          {title}
          <CardDescription>None of the 6 failure playbooks matched this crash: out of memory, port mismatch, database unreachable, missing variable, missing module, permission denied. The captured log lines below have the details.</CardDescription>
        </CardHeader>
      </Card>
    )
  }
  return (
    <Card>
      <CardHeader>{title}</CardHeader>
      <CardContent>
        <ul className="divide-y">
          {list.map((s, i) => (
            <li key={s.id || i} className="grid gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2"><span className="font-medium">{s.title}</span><Badge variant="warning">likely</Badge></div>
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
