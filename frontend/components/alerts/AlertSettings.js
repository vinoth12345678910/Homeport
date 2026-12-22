import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { Send, CircleHelp, Copy, ExternalLink } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { ErrorAlert } from '@/components/shell/parts'
import api from '@/lib/api'
import { useAuth } from '@/lib/AuthContext'

const EVENT_LABELS = {
  crash: 'The app crashes (with the autopsy and a 24h rollback link)',
  rolled_back: 'A deployment is rolled back',
  deploy_failed: 'A deployment fails or Pre-flight Guard blocks it',
  quarantine: 'The app is quarantined',
}

export default function AlertSettings({ repoName }) {
  const { can } = useAuth()
  const canManage = can('app.manage', repoName)
  const [form, setForm] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [guide, setGuide] = useState(false)

  useEffect(() => {
    if (!repoName) return
    api.getAlertSettings(repoName)
      .then(s => setForm({
        slack_url: s.slack_url || '', discord_url: s.discord_url || '',
        enabled_events: s.enabled_events || [], status_page_public: !!s.status_page_public,
        available_events: s.available_events || Object.keys(EVENT_LABELS),
      }))
      .catch(e => setError(e.message))
  }, [repoName])

  if (!form) return <Card><CardContent>{error ? <ErrorAlert className="mb-0">{error}</ErrorAlert> : <span className="text-sm text-muted-foreground">Loading…</span>}</CardContent></Card>

  const set = (patch) => setForm(f => ({ ...f, ...patch }))
  const toggleEvent = (e) => set({ enabled_events: form.enabled_events.includes(e) ? form.enabled_events.filter(x => x !== e) : [...form.enabled_events, e] })

  const save = async () => {
    setBusy('save'); setError('')
    try {
      const s = await api.saveAlertSettings(repoName, {
        slack_url: form.slack_url, discord_url: form.discord_url,
        enabled_events: form.enabled_events, status_page_public: form.status_page_public,
      })
      set({ slack_url: s.slack_url, discord_url: s.discord_url, enabled_events: s.enabled_events, status_page_public: s.status_page_public })
      toast.success('Alert settings saved')
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }

  const test = async () => {
    setBusy('test'); setError('')
    try { const r = await api.sendTestAlert(repoName); toast.success(`Test sent to ${r.channels.join(' and ')}`) }
    catch (e) { setError(e.message) } finally { setBusy('') }
  }

  const statusHref = `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/status/${encodeURIComponent(repoName)}`
  const copyStatusLink = async () => {
    try { await navigator.clipboard.writeText(`${window.location.origin}${statusHref}`); toast.success('Status page link copied') }
    catch { toast.message('Status page link', { description: `${window.location.origin}${statusHref}` }) }
  }
  const hasSlack = Boolean(form.slack_url && form.slack_url.trim())
  const hasDiscord = Boolean(form.discord_url && form.discord_url.trim())

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="flex flex-wrap gap-x-6 gap-y-2 lg:col-span-2">
        <Badge variant={hasSlack ? 'success' : 'secondary'}>Slack: {hasSlack ? 'connected' : 'not set'}</Badge>
        <Badge variant={hasDiscord ? 'success' : 'secondary'}>Discord: {hasDiscord ? 'connected' : 'not set'}</Badge>
        <Badge variant={form.status_page_public ? 'success' : 'secondary'}>Status page: {form.status_page_public ? 'public' : 'private'}</Badge>
        <Badge variant="secondary">{form.enabled_events.length} of {form.available_events.length} events on</Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Where to send alerts</CardTitle>
          <CardDescription>Leave a field empty to remove that channel. Saved URLs are hidden for safety.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Button variant="link" size="sm" className="h-auto justify-self-start px-0!" onClick={() => setGuide(g => !g)}><CircleHelp /> {guide ? 'Hide the guide' : 'How do I get a webhook URL?'}</Button>
          {guide && (
            <div className="grid gap-2 rounded-lg border bg-muted p-3 text-xs leading-relaxed">
              <p><strong>Discord:</strong> open the channel settings (gear icon) → Integrations → Webhooks → New Webhook → Copy Webhook URL, and paste it below.</p>
              <p><strong>Slack:</strong> go to <code className="font-mono">api.slack.com/apps</code> → Create App → Incoming Webhooks → Add New Webhook to Workspace, and copy the <code className="font-mono">hooks.slack.com/services/…</code> URL.</p>
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="slack">Slack webhook URL</Label>
            <Input id="slack" autoComplete="off" className="font-mono text-xs" placeholder="https://hooks.slack.com/services/…" value={form.slack_url} disabled={!canManage} onChange={e => set({ slack_url: e.target.value })} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="discord">Discord webhook URL</Label>
            <Input id="discord" autoComplete="off" className="font-mono text-xs" placeholder="https://discord.com/api/webhooks/…" value={form.discord_url} disabled={!canManage} onChange={e => set({ discord_url: e.target.value })} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>When to send them</CardTitle>
          <CardDescription>Crash alerts include the autopsy and a one-click rollback link that works for 24 hours.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {form.available_events.map(e => (
            <label key={e} className="flex items-center gap-3 text-sm">
              <Checkbox checked={form.enabled_events.includes(e)} disabled={!canManage} onCheckedChange={() => toggleEvent(e)} />
              {EVENT_LABELS[e] || e}
            </label>
          ))}
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardContent className="flex items-start gap-4">
          <Switch id="status-page" checked={form.status_page_public} disabled={!canManage} onCheckedChange={v => set({ status_page_public: v })} />
          <div className="grid gap-1">
            <Label htmlFor="status-page">Public status page</Label>
            <p className="text-sm text-muted-foreground">
              Anyone with the link sees whether the app is up and a short list of recent incidents. Never logs, variables or commits.
            </p>
            {form.status_page_public && (
              <div className="mt-1 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" asChild><a href={statusHref} target="_blank" rel="noreferrer"><ExternalLink /> Open status page</a></Button>
                <Button variant="ghost" size="sm" onClick={copyStatusLink}><Copy /> Copy link</Button>
              </div>
            )}
          </div>
        </CardContent>
        <CardFooter className="flex-wrap gap-2 border-t">
          {canManage ? (
            <>
              <Button onClick={save} disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save'}</Button>
              <Button variant="outline" onClick={test} disabled={!!busy || (!hasSlack && !hasDiscord)} title={!hasSlack && !hasDiscord ? 'Add a Slack or Discord URL first' : undefined}><Send /> {busy === 'test' ? 'Sending…' : 'Send test alert'}</Button>
            </>
          ) : <span className="text-sm text-muted-foreground">You can see these settings but not change them.</span>}
          {error && <span className="text-sm text-destructive">{error}</span>}
        </CardFooter>
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>What a crash alert looks like</CardTitle>
          <CardDescription>An example. Real alerts use this app's own details.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-1 rounded-lg border border-destructive-border bg-destructive-soft p-4 text-sm">
            <strong>[Homeport] {repoName} crashed (out of memory, exit 137)</strong>
            <span className="text-muted-foreground">Changed files: index.js · Rolled back to the previous working version automatically</span>
            <span className="text-muted-foreground">Likely cause: used more than its 512 MB memory limit</span>
            <span>Autopsy: <code className="font-mono text-xs">/sentinel/dashboard/apps/{repoName}/autopsy?id=…</code></span>
            <span>One-click rollback (24h): <code className="font-mono text-xs">/sentinel/rollback/&lt;signed-token&gt;</code></span>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
