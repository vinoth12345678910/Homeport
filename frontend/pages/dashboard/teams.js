// Teams: groups of people who reach the same apps. Owners change them; everyone else sees the teams they are in.
// Data: GET/POST /teams, GET/DELETE /teams/:id, POST/DELETE /teams/:id/members and /teams/:id/apps.
import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Plus, Trash2, Users, X } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import { PageHeader, PageLoading, Empty, ErrorAlert, RoleBadge } from '@/components/shell/parts'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import api from '@/lib/api'
import { useAuth, useGuard } from '@/lib/AuthContext'

const summary = ({ members, apps }) => `${members.length} ${members.length === 1 ? 'person' : 'people'}, ${apps.length} ${apps.length === 1 ? 'app' : 'apps'}`

// One column of a team (its people, or its apps): the list, and for owners a remove button and a menu to add one more.
function TeamList({ title, empty, rows, options, addLabel, noOptions, canManage, busy, onAdd, onRemove }) {
  return (
    <div className="grid content-start gap-3">
      <h3 className="text-sm font-medium">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
        <ul className="divide-y rounded-md border">
          {rows.map(r => (
            <li key={r.id} className="flex min-h-11 items-center gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate">{r.label}</span>
              {r.badge}
              {canManage && (
                <Button variant="ghost" size="icon" className="size-8" disabled={busy} onClick={() => onRemove(r.id)} aria-label={`Remove ${r.name}`}><X /></Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (options.length === 0 ? <p className="text-xs text-muted-foreground">{noOptions}</p> : (
        <Select value="" onValueChange={onAdd} disabled={busy}>
          <SelectTrigger className="w-full" aria-label={addLabel}><SelectValue placeholder={addLabel} /></SelectTrigger>
          <SelectContent>{options.map(o => <SelectItem key={o.id} value={String(o.id)}>{o.name}</SelectItem>)}</SelectContent>
        </Select>
      ))}
    </div>
  )
}

function TeamCard({ team, people, apps, canManage, onChanged, onDelete }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = async (fn) => {
    setBusy(true); setError('')
    try { await fn(); await onChanged() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const inTeam = new Set(team.members.map(m => m.id))

  return (
    <Card>
      <CardHeader>
        <CardTitle>{team.name}</CardTitle>
        <CardDescription>{team.description || summary(team)}</CardDescription>
        {canManage && (
          <CardAction><Button variant="ghost" size="icon" onClick={onDelete} aria-label={`Delete team ${team.name}`}><Trash2 /></Button></CardAction>
        )}
      </CardHeader>
      <CardContent className="grid gap-6">
        <ErrorAlert>{error}</ErrorAlert>
        <div className="grid gap-6 md:grid-cols-2">
          <TeamList title="People" empty="Nobody yet." canManage={canManage} busy={busy} addLabel="Add a person"
            noOptions="Everyone is in this team. Invite more people from Admin, Members."
            rows={team.members.map(m => ({ id: m.id, name: m.username, label: m.username, badge: <RoleBadge role={m.role} /> }))}
            options={people.filter(p => !inTeam.has(p.id)).map(p => ({ id: p.id, name: p.username }))}
            onAdd={id => act(() => api.addTeamMember(team.id, { user_id: Number(id) }))}
            onRemove={id => act(() => api.removeTeamMember(team.id, id))} />
          <TeamList title="Apps they reach" empty="No apps yet, so this team gives no access." canManage={canManage} busy={busy} addLabel="Add an app"
            noOptions={apps.length ? 'Every app is in this team.' : 'There are no apps yet.'}
            rows={team.apps.map(a => ({ id: a, name: a, label: <Link href={`/dashboard/apps/${encodeURIComponent(a)}`} className="hover:underline">{a}</Link> }))}
            options={apps.filter(a => !team.apps.includes(a)).map(a => ({ id: a, name: a }))}
            onAdd={a => act(() => api.addTeamApp(team.id, a))}
            onRemove={a => act(() => api.removeTeamApp(team.id, a))} />
        </div>
      </CardContent>
    </Card>
  )
}

export default function TeamsPage() {
  useGuard()
  const { can, user } = useAuth()
  const canManage = can('members.manage')
  const [teams, setTeams] = useState(null)
  const [people, setPeople] = useState([])
  const [apps, setApps] = useState([])
  const [error, setError] = useState('')
  const [listError, setListError] = useState('') // people or apps for the menus could not be loaded
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(null)

  const load = useCallback(() => api.listTeams()
    .then(list => Promise.all((Array.isArray(list) ? list : []).map(t => api.getTeam(t.id))))
    .then(full => { setTeams(full); setError('') })
    .catch(e => { setTeams(t => t || []); setError(e.message) }), [])
  const reload = id => api.getTeam(id).then(full => setTeams(ts => ts.map(t => (t.id === id ? full : t))))
  useEffect(() => { if (user) load() }, [user, load])
  useEffect(() => {
    if (!canManage) return
    api.listMembers().then(m => setPeople(Array.isArray(m) ? m : [])).catch(e => setListError(e.message))
    api.listApps().then(a => setApps(Array.isArray(a) ? a.map(x => x.repo_name || x.name).filter(Boolean) : [])).catch(e => setListError(e.message))
  }, [canManage])

  const create = async (e) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try { await api.createTeam({ name: name.trim() }); toast.success('Team created', { description: 'Now add people and apps to it.' }); setName(''); setOpen(false); load() }
    catch (err) { toast.error(err.message) } finally { setBusy(false) }
  }
  const remove = async () => {
    const t = deleting
    setDeleting(null)
    try { await api.deleteTeam(t.id); toast.success(`${t.name} was deleted`); load() } catch (e) { toast.error(e.message) }
  }

  if (!teams) return <AppShell title="Teams"><PageLoading /></AppShell>

  const newTeam = canManage ? <Button onClick={() => setOpen(true)}><Plus /> New team</Button> : null
  return (
    <AppShell title="Teams">
      <PageHeader title="Teams" description="Everyone in a team can reach the team's apps. What they can do there depends on their role." actions={newTeam} />
      <ErrorAlert>{error || listError}</ErrorAlert>
      {teams.length === 0 ? (
        <Card className="py-0">
          <Empty icon={Users} title={canManage ? 'No teams yet' : 'You are not in a team'}>
            {canManage ? 'Create one, then add people and apps.' : 'An owner can add you to one.'}
          </Empty>
        </Card>
      ) : (
        <div className="grid gap-6">
          {teams.map(t => <TeamCard key={t.id} team={t} people={people} apps={apps} canManage={canManage} onChanged={() => reload(t.id)} onDelete={() => setDeleting(t)} />)}
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form onSubmit={create} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>New team</DialogTitle>
              <DialogDescription>Give the team a name. You add its people and apps next.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <Label htmlFor="team-name">Name</Label>
              <Input id="team-name" autoFocus maxLength={100} value={name} onChange={e => setName(e.target.value)} placeholder="Platform" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create team'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={o => { if (!o) setDeleting(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>Its people lose the apps they reach only through this team. The people and the apps stay.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Delete team</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  )
}
