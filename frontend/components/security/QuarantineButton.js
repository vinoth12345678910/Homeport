import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { ShieldAlert, Download } from 'lucide-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ErrorAlert } from '@/components/shell/parts'
import api from '@/lib/api'
import { formatDate } from '@/lib/utils'

export default function QuarantineButton({ repoName, quarantined, onChange }) {
  const controlled = quarantined !== undefined
  const [status, setStatus] = useState(controlled ? { quarantined } : null)
  const [open, setOpen] = useState(false)
  const [releasing, setReleasing] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = () => api.getQuarantine(repoName).then(setStatus).catch(e => setError(e.message))
  useEffect(() => { if (repoName) load() }, [repoName])
  useEffect(() => { if (controlled) setStatus(s => ({ ...(s || {}), quarantined })) }, [quarantined])

  const done = async (text) => { toast.success(text); await load(); if (onChange) onChange() }

  const quarantine = async () => {
    setBusy(true); setError('')
    try {
      const r = await api.quarantineApp(repoName, reason.trim())
      setOpen(false); setReason('')
      await done(r.contained ? 'App quarantined. Evidence was saved.' : 'Evidence saved, but the app could not be contained. Check the server.')
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const release = async () => {
    setBusy(true); setError('')
    try { await api.releaseQuarantine(repoName); await done('App released') } catch (e) { setError(e.message) } finally { setBusy(false); setReleasing(false) }
  }
  const evidence = async () => { try { await api.downloadQuarantineEvidence(repoName) } catch (e) { setError(e.message) } }

  const isQ = !!status?.quarantined

  return (
    <Card>
      <CardHeader>
        <CardTitle>Incident response</CardTitle>
        <CardDescription>If you think this app is compromised, freeze it. Sentinel saves evidence first, then pauses it and cuts its network.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {isQ && (
          <Alert variant="destructive">
            <ShieldAlert />
            <AlertTitle>Quarantined{status.since ? ` since ${formatDate(status.since)}` : ''}{status.by ? ` by ${status.by}` : ''}</AlertTitle>
            <AlertDescription>
              {status.reason && <p>Reason: {status.reason}</p>}
              <p>The app is paused and cut off from the network.{status.contained === false ? ' It could not be fully contained: check the server.' : ''}</p>
            </AlertDescription>
          </Alert>
        )}
        <ErrorAlert className="mb-0">{error}</ErrorAlert>
      </CardContent>
      <CardFooter className="gap-2">
        {isQ ? (
          <>
            <Button variant="outline" onClick={evidence}><Download /> Download evidence</Button>
            <Button onClick={() => setReleasing(true)} disabled={busy}>Release</Button>
          </>
        ) : <Button variant="destructive" onClick={() => setOpen(true)} disabled={!status}><ShieldAlert /> Quarantine</Button>}
      </CardFooter>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Quarantine {repoName}?</DialogTitle>
            <DialogDescription>The app goes offline: it is paused and disconnected until you release it. Logs, processes and file changes are saved first.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="q-reason">Reason (optional)</Label>
            <Input id="q-reason" maxLength={200} value={reason} onChange={e => setReason(e.target.value)} placeholder="Unknown process found" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="destructive" onClick={quarantine} disabled={busy}>{busy ? 'Quarantining…' : 'Quarantine now'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={releasing} onOpenChange={setReleasing}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Release {repoName}?</AlertDialogTitle>
            <AlertDialogDescription>It is reconnected to the network and resumed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={release}>Release</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}
