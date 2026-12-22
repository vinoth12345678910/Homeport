import { useState } from 'react'
import { useRouter } from 'next/router'
import { Rocket } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import { PageHeader, ErrorAlert } from '@/components/shell/parts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import EnvEditor from '@/components/env/EnvEditor'
import api from '@/lib/api'
import { toEnvObject } from '@/lib/envFile'
import { useGuard, useAuth } from '@/lib/AuthContext'

const crumbs = [{ label: 'Apps', href: '/dashboard/apps' }]

function Field({ id, label, hint, ...props }) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...props} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

export default function CreatePage() {
  useGuard()
  const { refreshAccess } = useAuth()
  const router = useRouter()
  const [f, setF] = useState({ name: '', repo: '', branch: '', folder: '', port: '3000', health: '/health' })
  const [env, setEnv] = useState([{ key: '', value: '' }])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }))

  const create = async (e) => {
    e.preventDefault()
    setError('')
    if (!f.name.trim()) return setError('Give the app a name.')
    if (!f.repo.trim()) return setError('Add the GitHub repository URL.')
    setBusy(true)
    try {
      const vars = toEnvObject(env)
      const name = f.name.trim()
      await api.importGithubRepo({
        repo_name: name,
        repo_url: f.repo.trim().replace(/\/$/, ''),
        root_dir: f.folder.trim() || undefined,
        branch: f.branch.trim() || undefined, // empty: the repository's default branch
        container_port: parseInt(f.port, 10) || 3000,
        health_path: f.health.trim() || '/health',
        env: Object.keys(vars).length ? vars : undefined,
      })
      await refreshAccess()
      router.push(`/dashboard/apps/${encodeURIComponent(name)}`)
    } catch (err) { setError(err.message || 'Could not create the app.') } finally { setBusy(false) }
  }

  return (
    <AppShell title="Manual setup" crumbs={crumbs}>
      <PageHeader title="New app" description="Point Homeport at a repository. It builds, checks and deploys it." />
      <form onSubmit={create} className="grid max-w-3xl gap-6">
        <ErrorAlert className="mb-0">{error}</ErrorAlert>
        <Card>
          <CardHeader>
            <CardTitle>Source</CardTitle>
            <CardDescription>Where the code lives.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field id="name" label="App name" placeholder="my-app" value={f.name} onChange={set('name')} />
            <Field id="branch" label="Branch" placeholder="main" value={f.branch} onChange={set('branch')} />
            <div className="sm:col-span-2"><Field id="repo" label="GitHub repository URL" placeholder="https://github.com/you/repo" value={f.repo} onChange={set('repo')} /></div>
            <div className="sm:col-span-2"><Field id="folder" label="Folder (optional)" placeholder="frontend" value={f.folder} onChange={set('folder')} hint="Only if the app's Dockerfile is in a folder. One repository can hold several apps, one per folder." /></div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Build and run</CardTitle>
            <CardDescription>Homeport builds the Dockerfile in the repository.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field id="port" label="Container port" placeholder="3000" inputMode="numeric" value={f.port} onChange={set('port')} />
            <Field id="health" label="Health check path" placeholder="/health" value={f.health} onChange={set('health')} hint="Homeport calls this to know the app is up." />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Environment variables</CardTitle>
            <CardDescription>Stored encrypted. You can change them later on the app&apos;s Environment tab. Names starting with VITE_, NEXT_PUBLIC_ or REACT_APP_ are also given to the build and end up in your public pages, so never put a secret in one.</CardDescription>
          </CardHeader>
          <CardContent><EnvEditor rows={env} onChange={setEnv} /></CardContent>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => router.push('/dashboard/apps')}>Cancel</Button>
          <Button type="submit" disabled={busy}><Rocket /> {busy ? 'Creating…' : 'Create and deploy'}</Button>
        </div>
      </form>
    </AppShell>
  )
}
