import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { ShieldAlert, Download } from 'lucide-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ErrorAlert } from '@/components/shell/parts'
import InlineConfirm from '@/components/shell/InlineConfirm'
import api from '@/lib/api'
import { formatDate } from '@/lib/utils'

export default function QuarantineButton({ repoName, quarantined, onChange }) {
  const controlled = quarantined !== undefined
  const [status, setStatus] = useState(controlled ? { quarantined } : null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')

  const load = () => api.getQuarantine(repoName).then(setStatus).catch(e => setError(e.message))
  useEffect(() => { if (repoName) load() }, [repoName])
  useEffect(() => { if (controlled) setStatus(s => ({ ...(s || {}), quarantined })) }, [quarantined])

  const done = async (text) => { toast.success(text); await load(); if (onChange) onChange() }

  const quarantine = async () => {
    setError('')
    try {
      const r = await api.quarantineApp(repoName, reason.trim())
      setReason('')
      await done(r.contained ? 'App quarantined. Evidence was saved.' : 'Evidence saved, but the app could not be contained. Check the server.')
    } catch (e) { setError(e.message) }
  }
  const release = async () => {
    setError('')
    try { await api.releaseQuarantine(repoName); await done('App released') } catch (e) { setError(e.message) }
  }
  const evidence = async () => { try { await api.downloadQuarantineEvidence(repoName) } catch (e) { setError(e.message) } }

  const isQ = !!status?.quarantined

  return (
    <Card className="border-destructive-border bg-destructive-soft">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ShieldAlert className="size-4 text-destructive" /> Incident response</CardTitle>
        <CardDescription>If you think this app is compromised, freeze it. Homeport saves evidence first, then pauses it and cuts its network.</CardDescription>
      </CardHeader>
      {(isQ || error) && (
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
      )}
      <CardFooter className="flex-wrap gap-2">
        {isQ ? (
          <>
            <Button size="sm" variant="outline" onClick={evidence}><Download /> Download evidence</Button>
            <InlineConfirm key="release" variant="outline" label="Release" confirmLabel="Release now" busyLabel="Releasing…" onConfirm={release}
              question={`Release ${repoName}? It is reconnected to the network and resumed.`} />
          </>
        ) : (
          <InlineConfirm key="quarantine" icon={ShieldAlert} label="Quarantine" confirmLabel="Quarantine now" busyLabel="Quarantining…" disabled={!status} onConfirm={quarantine}
            question={`Quarantine ${repoName}? The app goes offline: it is paused and disconnected until you release it. Logs, processes and file changes are saved first.`}>
            <div className="grid gap-2">
              <Label htmlFor="q-reason">Reason (optional)</Label>
              <Input id="q-reason" maxLength={200} value={reason} onChange={e => setReason(e.target.value)} placeholder="Unknown process found" />
            </div>
          </InlineConfirm>
        )}
      </CardFooter>
    </Card>
  )
}
