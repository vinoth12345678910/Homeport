import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import { toast } from 'sonner'
import Link from 'next/link'
import { Lock, Search, SquarePen, Rocket, ArrowRight } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import { PageHeader, PageLoading, ErrorAlert, StatusBadge, Empty, LogBox, Github } from '@/components/shell/parts'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import EnvEditor from '@/components/env/EnvEditor'
import api from '@/lib/api'
import { mergeVars, toEnvObject } from '@/lib/envFile'
import { useGuard, useAuth } from '@/lib/AuthContext'

const crumbs = [{ label: 'Apps', href: '/dashboard/apps' }]
const FIELDS = [
  { id: 'name', label: 'App name', placeholder: 'my-app' },
  { id: 'root_dir', label: 'Folder (if the app is not at the top of the repository)', placeholder: 'frontend' },
  { id: 'branch', label: 'Branch', placeholder: 'main' },
  { id: 'port', label: 'Container port', placeholder: '3000' },
  { id: 'health_path', label: 'Health check path', placeholder: '/health' },
]
const DEFAULTS = { name: '', root_dir: '', branch: 'main', port: '3000', health_path: '/health' }
const isFinalState = (s) => Boolean(s) && (['SUCCESS', 'ROLLED_BACK', 'REJECTED', 'AWAITING_APPROVAL', 'CANCELLED'].includes(s) || s.startsWith('FAILED'))

export default function ImportPage() {
  useGuard()
  const { refreshAccess } = useAuth()
  const router = useRouter()
  const [repos, setRepos] = useState(null)
  const [notConnected, setNotConnected] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [repo, setRepo] = useState(null)
  const [config, setConfig] = useState(DEFAULTS)
  const [env, setEnv] = useState([])
  const [template, setTemplate] = useState(null)
  const [deploying, setDeploying] = useState(null)

  useEffect(() => {
    api.getGithubRepos()
      .then(d => setRepos(Array.isArray(d) ? d : []))
      .catch(e => { if (e.status === 412 || e.status === 401) setNotConnected(true); else setError(e.message || 'Could not list repositories'); setRepos([]) })
  }, [])

  // The names from the repository's .env.example, again when the branch or the folder is changed
  useEffect(() => {
    if (!repo) return undefined
    let current = true
    const wait = setTimeout(() => {
      api.getEnvTemplate(repo.full_name, config.branch.trim(), config.root_dir.trim()).then(t => {
        if (!current || !t) return
        setTemplate(t.file)
        setEnv(rows => mergeVars(rows, t.keys.map(key => ({ key, value: '' }))))
      }).catch(() => {})
    }, 400)
    return () => { current = false; clearTimeout(wait) }
  }, [repo, config.branch, config.root_dir])

  useEffect(() => {
    if (!deploying?.id || isFinalState(deploying.status)) return undefined
    const t = setInterval(async () => {
      try {
        const d = await api.getDeployment(deploying.id)
        if (!d) return
        setDeploying(x => {
          const status = d.state || d.status || x.status
          const log = isFinalState(status) && !isFinalState(x.status) ? [...x.log, `Deployment ${status}${d.failure_reason ? `: ${d.failure_reason}` : ''}`] : x.log
          return { ...x, status, log }
        })
      } catch {}
    }, 3000)
    return () => clearInterval(t)
  }, [deploying?.id, deploying?.status])

  const deploy = async (e) => {
    e.preventDefault()
    const r = repo
    const name = config.name.trim() || r.name
    setRepo(null); setError('')
    setDeploying({ repo: r, name, id: null, status: 'importing', log: ['Importing app…'] })
    try {
      const res = await api.importGithubRepo({
        repo_name: name,
        root_dir: config.root_dir.trim() || undefined,
        repo_url: r.url,
        branch: config.branch.trim() || 'main',
        container_port: parseInt(config.port, 10) || 3000,
        health_path: config.health_path.trim() || '/health',
        env: toEnvObject(env),
      })
      refreshAccess()
      const id = res?.app?.deployment_id
      const hook = res?.webhook
      if (hook && !hook.registered && hook.message) toast.message('Pushes will not deploy by themselves yet', { description: hook.message, duration: 12000 })
      if (res?.pending_approval) toast.message('Waiting for an owner', { description: 'The first production deploy needs an owner\'s approval.' })
      setDeploying(x => ({ ...x, id, status: id ? 'deploying' : 'SUCCESS', log: [...x.log, `Imported ${name}.`, id ? 'Building and deploying…' : 'Deployment started.'] }))
    } catch (err) { setError(err.message || 'Could not deploy'); setDeploying(null) }
  }

  if (!repos) return <AppShell title="Import from GitHub" crumbs={crumbs}><PageLoading /></AppShell>

  const configure = (r, name) => { setConfig({ ...DEFAULTS, name, branch: r.default_branch || 'main' }); setEnv([]); setTemplate(null); setRepo(r) }
  const q = search.toLowerCase()
  const filtered = q ? repos.filter(r => r.full_name.toLowerCase().includes(q) || (r.language || '').toLowerCase().includes(q)) : repos
  const appHref = (name) => `/dashboard/apps/${encodeURIComponent(name || '')}`

  return (
    <AppShell title="Import from GitHub" crumbs={crumbs}>
      <PageHeader title="Import from GitHub" description="Pick a repository to deploy."
        actions={<Button variant="outline" asChild><Link href="/dashboard/create"><SquarePen /> Manual setup</Link></Button>} />
      <ErrorAlert>{error}</ErrorAlert>

      {deploying ? (
        <Card>
          <CardHeader>
            <CardTitle>Deploying {deploying.repo.full_name}</CardTitle>
            <CardAction><StatusBadge status={deploying.status} /></CardAction>
          </CardHeader>
          <CardContent className="grid gap-4">
            <LogBox lines={deploying.log} />
            {isFinalState(deploying.status) && (
              <div><Button onClick={() => router.push(appHref(deploying.name))}>Open app <ArrowRight /></Button></div>
            )}
          </CardContent>
        </Card>
      ) : notConnected ? (
        <Card>
          <Empty icon={Github} title="Connect GitHub first"
            action={<Button asChild><Link href="/dashboard/settings"><Github /> Connect GitHub</Link></Button>}>
            Homeport needs access to your repositories to import them. Or use <Link href="/dashboard/create" className="font-medium text-accent-foreground hover:underline">manual setup</Link>.
          </Empty>
        </Card>
      ) : (
        <>
          <div className="relative mb-4 max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="bg-card pl-8" placeholder="Search repositories" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <Card className="gap-0 py-0">
            {filtered.length === 0 ? (
              <Empty icon={Github} title={search ? 'No repository matches' : 'No repositories found'} />
            ) : (
              <ul className="divide-y">
                {filtered.map(r => (
                  <li key={r.full_name} className="flex items-center gap-4 px-6 py-4">
                    <Github className="size-5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{r.full_name}</span>
                        {r.private && <Badge variant="secondary" icon={Lock}>private</Badge>}
                        {r.language && <Badge variant="outline">{r.language}</Badge>}
                      </div>
                      {r.description && <div className="truncate text-xs text-muted-foreground">{r.description}</div>}
                    </div>
                    {r.registered
                      ? (
                        <div className="flex gap-2">
                          <Button variant="ghost" size="sm" onClick={() => configure(r, '')}>Add another folder</Button>
                          <Button variant="outline" size="sm" asChild><Link href={appHref(r.apps?.[0] || r.name)}>Open</Link></Button>
                        </div>
                      )
                      : <Button size="sm" onClick={() => configure(r, r.name)}><Rocket /> Deploy</Button>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}

      <Dialog open={!!repo} onOpenChange={o => { if (!o) setRepo(null) }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          <form onSubmit={deploy} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Deploy {repo?.full_name}</DialogTitle>
              <DialogDescription>Homeport builds the Dockerfile in the repository, or in the folder you name.</DialogDescription>
            </DialogHeader>
            {FIELDS.map(x => (
              <div key={x.id} className="grid gap-2">
                <Label htmlFor={`cfg-${x.id}`}>{x.label}</Label>
                <Input id={`cfg-${x.id}`} className={x.mono ? 'font-mono' : undefined} placeholder={x.placeholder}
                  value={config[x.id]} onChange={e => setConfig(c => ({ ...c, [x.id]: e.target.value }))} />
              </div>
            ))}
            <fieldset className="grid min-w-0 gap-2">
              <legend className="mb-2 text-sm font-medium">Environment variables</legend>
              <EnvEditor rows={env} onChange={setEnv} note={template ? `Names filled in from ${template}. Type the values.` : ''} />
            </fieldset>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRepo(null)}>Cancel</Button>
              <Button type="submit"><Rocket /> Deploy</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </AppShell>
  )
}
