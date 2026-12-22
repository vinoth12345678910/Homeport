// Settings > Domains of one app: its automatic address and custom domains. A custom domain only starts working after
// its owner is proven with a DNS TXT record. Data: GET/POST/DELETE /apps/:app/domains, POST .../:domain/verify.
import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { Globe, Trash2, ShieldCheck, Copy } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Empty, ErrorAlert } from '@/components/shell/parts'
import api from '@/lib/api'
import { useAuth } from '@/lib/AuthContext'

function Record({ type, name, value }) {
  const copy = async () => { try { await navigator.clipboard.writeText(value); toast.success('Copied') } catch { toast.message(value) } }
  return (
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md bg-muted/60 px-3 py-2 font-mono text-xs">
      <span className="font-semibold">{type}</span>
      <span className="min-w-0 break-all"><span className="text-muted-foreground">{name}</span>{' '}{value}</span>
      <Button variant="ghost" size="icon" className="size-7" onClick={copy} aria-label={`Copy ${name}`}><Copy /></Button>
    </div>
  )
}

// Change the name in front of the base domain. The server refuses a taken or invalid name; its message is shown here.
function AddressDialog({ repoName, domain, baseDomain, onClose, onChanged }) {
  const [name, setName] = useState(domain && domain.endsWith(`.${baseDomain}`) ? domain.slice(0, -(baseDomain.length + 1)) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const own = repoName.toLowerCase()
  const next = `${name.trim().toLowerCase()}.${baseDomain}`

  const save = async (subdomain) => {
    setBusy(true); setError('')
    try { const app = await api.setSubdomain(repoName, subdomain); toast.success(`The address is now ${app.domain}`); if (app.dns_error) toast.warning('It does not reach Sentinel yet', { description: app.dns_error, duration: 15000 }); onClose(); onChanged() }
    catch (e) { setError(e.message); setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent>
        <form className="grid gap-4" onSubmit={e => { e.preventDefault(); save(name.trim()) }}>
          <DialogHeader>
            <DialogTitle>{domain ? 'Change address' : 'Choose an address'}</DialogTitle>
            <DialogDescription>
              {domain ? <><span className="font-mono">{domain}</span> stops working as soon as you save. Links to it will break.</> : 'Pick a name no other app uses.'}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="subdomain">New address</Label>
            <div className="flex items-center gap-2 font-mono text-sm">
              <Input id="subdomain" autoFocus maxLength={63} value={name} onChange={e => setName(e.target.value)} />
              <span className="shrink-0 text-muted-foreground">.{baseDomain}</span>
            </div>
          </div>
          <ErrorAlert>{error}</ErrorAlert>
          <DialogFooter>
            {domain && domain !== `${own}.${baseDomain}` && <Button type="button" variant="ghost" disabled={busy} onClick={() => save(null)}>Reset to {own}</Button>}
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim() || next === domain}>{busy ? 'Saving…' : 'Save address'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function AppDomains({ repoName, onChanged }) {
  const { can, mode } = useAuth()
  const canEdit = can('app.manage', repoName)
  const ownsNames = canEdit && (mode !== 'team' || can('app.deploy.production', repoName)) // in a team, live names are the owners' to change
  const [list, setList] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [baseDomain, setBaseDomain] = useState('')
  const [renaming, setRenaming] = useState(false)
  useEffect(() => { api.getDomainSettings().then(s => setBaseDomain(s.base_domain || '')).catch(() => {}) }, [])
  const load = useCallback(() => api.listCustomDomains(repoName).then(custom =>
    api.getApp(repoName).then(a => setList([...(a && a.domain ? [{ domain: a.domain, kind: 'automatic', verified: true }] : []), ...(Array.isArray(custom) ? custom : [])]))
  ).catch(e => { setList([]); setError(e.message) }), [repoName])
  useEffect(() => { load() }, [load])

  const automatic = (list || []).find(d => d.kind === 'automatic')

  const act = async (key, fn, ok) => {
    setBusy(key); setError('')
    try { await fn(); if (ok) toast.success(ok); await load() } catch (e) { setError(e.message) } finally { setBusy('') }
  }

  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-4">
        <CardTitle>Domains</CardTitle>
        <CardDescription>
          The automatic address comes from your base domain (Admin, Domain). You can add more: {baseDomain ? <>your main domain <span className="font-mono">{baseDomain}</span>, </> : ''}another name under it, or a different domain (publish the DNS record shown below to prove it is yours, then verify).
        </CardDescription>
      </CardHeader>
      {canEdit && (
        <form onSubmit={e => { e.preventDefault(); act('add', async () => { await api.addDomain(repoName, name.trim()); setName('') }, 'Domain added') }}
          className="flex flex-wrap gap-2 border-b px-6 pb-4">
          <Input className="min-w-0 flex-1 font-mono sm:max-w-sm" placeholder="shop.example.com" value={name} onChange={e => setName(e.target.value)} aria-label="Custom domain" />
          <Button type="submit" disabled={!!busy || !name.trim()}>{busy === 'add' ? 'Adding…' : 'Add domain'}</Button>
        </form>
      )}
      {list && !automatic && ownsNames && baseDomain && (
        <div className="flex flex-wrap items-center gap-3 border-b px-6 py-4 text-sm">
          <span className="min-w-0 flex-1 text-muted-foreground">This app has no address under {baseDomain}. It gets one on its next deploy, unless another app already uses its name.</span>
          <Button variant="outline" size="sm" onClick={() => setRenaming(true)}>Choose an address</Button>
        </div>
      )}
      <ErrorAlert className="mx-6 mt-4">{error}</ErrorAlert>
      {list === null ? <CardContent className="py-6 text-sm text-muted-foreground">Loading…</CardContent>
        : list.length === 0 ? <Empty icon={Globe} title="No domain yet">{baseDomain ? 'Add your own above.' : 'Set a base domain in Admin, Domain, or add your own above.'}</Empty>
          : (
            <ul className="divide-y">
              {list.map(d => (
                <li key={d.domain} className="grid gap-3 px-6 py-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <code className="min-w-0 flex-1 truncate font-mono text-sm font-medium">{d.domain}</code>
                    {d.kind === 'automatic' ? <Badge variant="info">automatic</Badge> : d.dns_error ? <Badge variant="warning">needs a DNS change</Badge> : d.verified ? <Badge variant="success">verified</Badge> : <Badge variant="warning">waiting for DNS</Badge>}
                    {d.kind === 'automatic' && ownsNames && baseDomain && (
                      <Button variant="outline" size="sm" disabled={!!busy} onClick={() => setRenaming(true)}>Change</Button>
                    )}
                    {d.kind === 'custom' && !d.verified && canEdit && (
                      <Button size="sm" disabled={!!busy} onClick={() => act(`v:${d.domain}`, () => api.verifyDomain(repoName, d.domain), `${d.domain} verified`)}><ShieldCheck /> Verify</Button>
                    )}
                    {d.kind === 'custom' && (d.verified ? ownsNames : canEdit) && (
                      <Button variant="ghost" size="icon" className="size-8" disabled={!!busy} onClick={() => act(`r:${d.domain}`, () => api.removeDomain(repoName, d.domain), 'Domain removed')} aria-label={`Remove ${d.domain}`}><Trash2 /></Button>
                    )}
                  </div>
                  {d.dns_error && (
                    <div className="flex flex-wrap items-center gap-3 rounded-md bg-muted/60 px-3 py-2 text-xs">
                      <span className="min-w-0 flex-1">{d.dns_error}</span>
                      {ownsNames && <Button variant="outline" size="sm" disabled={!!busy} onClick={() => act(`d:${d.domain}`, () => api.verifyDomain(repoName, d.domain))}>{busy === `d:${d.domain}` ? 'Trying…' : 'Try again'}</Button>}
                    </div>
                  )}
                  {d.kind === 'custom' && !d.verified && d.challenge && (
                    <div className="grid gap-2 text-xs text-muted-foreground">
                      <span>1. Publish this record at your DNS provider:</span>
                      <Record type={d.challenge.type} name={d.challenge.name} value={d.challenge.value} />
                      {d.points_to && (<><span>2. Point the domain at Sentinel:</span><Record type={d.points_to.type} name={d.domain} value={d.points_to.value} /></>)}
                      <span>3. Wait a minute, then press Verify. Nothing is routed until then.</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
      {renaming && <AddressDialog repoName={repoName} domain={automatic ? automatic.domain : null} baseDomain={baseDomain} onClose={() => setRenaming(false)} onChanged={() => { load(); if (onChanged) onChanged() }} />}
    </Card>
  )
}
