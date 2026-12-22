import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { RotateCw, TriangleAlert } from 'lucide-react'
import AdminLayout from '@/components/shell/AppShell'
import { PageHeader, PageLoading, NoAccess, ErrorAlert } from '@/components/shell/parts'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import api from '@/lib/api'
import { useAuth, useGuard } from '@/lib/AuthContext'
import { formatDate } from '@/lib/utils'

const ORIGIN = { env: 'ENCRYPTION_KEY', 'master.key': 'Old key file', generated: 'Generated', rotation: 'Rotation' }

export default function AdminKeysPage() {
  const { user, loading: authLoading } = useGuard()
  const { can, access } = useAuth()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const allowed = can('keys.manage')

  const load = useCallback(() => {
    api.getKeys().then(d => { setData(d); setError('') }).catch(e => { setError(e.message); setData(d => d || { keys: [] }) })
  }, [])
  useEffect(() => { if (allowed) load() }, [allowed, load])

  const rotate = async () => {
    setBusy(true); setError('')
    try {
      const r = await api.rotateKeys()
      const n = r.rewrapped + r.migrated
      toast.success(`Rotated to v${r.to_version}`, { description: `${n} secret${n === 1 ? '' : 's'} re-locked${r.failed ? `, ${r.failed} could not be read and were left as they were` : ''}.` })
      load()
    } catch (e) { setError(e.message) } finally { setBusy(false); setConfirm(false) }
  }

  if (authLoading || (user && !access)) return <AdminLayout title="Keys"><PageLoading /></AdminLayout>
  if (!allowed) return <AdminLayout title="Keys"><NoAccess title="Only owners can manage keys" /></AdminLayout>
  if (!data) return <AdminLayout title="Keys"><PageLoading /></AdminLayout>

  return (
    <AdminLayout title="Keys">
      <PageHeader
        title="Keys"
        description="Every secret has its own data key, locked by a master key. Rotating the master key re-locks the data keys; secrets and apps are not touched."
        actions={<Button onClick={() => setConfirm(true)} disabled={busy}><RotateCw /> Rotate master key</Button>}
      />
      <ErrorAlert>{error}</ErrorAlert>

      {data.rotation_due && (
        <Alert variant="destructive" className="mb-6">
          <TriangleAlert />
          <AlertTitle>Rotation due</AlertTitle>
          <AlertDescription>The active key is {data.active_age_days} days old (rotate every {data.rotate_after_days}). It takes a second and nothing needs a redeploy.</AlertDescription>
        </Alert>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Card className="gap-1"><CardHeader><CardDescription>Active key</CardDescription><CardTitle className="text-2xl">v{data.active_version}</CardTitle></CardHeader></Card>
        <Card className="gap-1"><CardHeader><CardDescription>Secrets protected</CardDescription><CardTitle className="text-2xl tabular-nums">{data.secrets_total}</CardTitle></CardHeader></Card>
        <Card className="gap-1"><CardHeader><CardDescription>Key age</CardDescription><CardTitle className="text-2xl tabular-nums">{data.active_age_days ?? '—'} days</CardTitle></CardHeader></Card>
      </div>

      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-6">Version</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Source</TableHead>
              <TableHead className="text-right">Secrets</TableHead>
              <TableHead className="pr-6">Last used</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.keys.map(k => (
              <TableRow key={k.version}>
                <TableCell className="pl-6 font-mono font-medium">v{k.version}</TableCell>
                <TableCell>{k.active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Retired</Badge>}</TableCell>
                <TableCell className="stamp text-muted-foreground">{formatDate(k.created_at)}</TableCell>
                <TableCell className="text-muted-foreground">{ORIGIN[k.origin] || k.origin}</TableCell>
                <TableCell className="text-right tabular-nums">{k.secrets}</TableCell>
                <TableCell className="pr-6 stamp text-muted-foreground">{k.last_used_at ? formatDate(k.last_used_at) : '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <div className="mt-4 space-y-1 text-sm text-muted-foreground">
        {data.legacy_secrets > 0 && <p>{data.legacy_secrets} secret{data.legacy_secrets === 1 ? ' is' : 's are'} in the old one-key format. Rotating moves them to one data key per secret.</p>}
        {data.env_key_still_needed && <p>Key v1 comes from <code className="font-mono">ENCRYPTION_KEY</code>. Keep that variable set until no secret uses v1.</p>}
        <p>Key material is never shown or sent by the API. Back up <code className="font-mono">data/keyring.json</code>: without it, stored secrets cannot be read.</p>
      </div>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate the master key?</AlertDialogTitle>
            <AlertDialogDescription>Key v{data.active_version + 1} becomes active and every secret's data key is re-locked with it. Apps keep running. The old key is kept as retired.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={e => { e.preventDefault(); rotate() }} disabled={busy}>{busy ? 'Rotating…' : 'Rotate now'}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminLayout>
  )
}
