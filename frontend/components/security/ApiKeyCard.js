import { useState } from 'react'
import { toast } from 'sonner'
import { CircleCheck, Copy, KeyRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import InlineConfirm from '@/components/shell/InlineConfirm'
import api from '@/lib/api'
import { formatDate } from '@/lib/utils'

/** One key per person, for scripts. The server shows a new one only once. */
export default function ApiKeyCard({ status, onChanged }) {
  const [newKey, setNewKey] = useState(null)
  const [busy, setBusy] = useState(false)
  const active = !!status?.active

  const run = async (action) => {
    setBusy(true)
    try { await action(); onChanged() } catch (err) { toast.error(err.message) } finally { setBusy(false) }
  }
  const create = () => run(async () => setNewKey((await api.createApiKey()).api_key))
  const remove = () => run(async () => { await api.deleteApiKey(); toast.success('API key deleted') })
  const copy = async () => {
    try { await navigator.clipboard.writeText(newKey); toast.success('Copied') } catch { toast.error('Could not copy. Select the key and copy it yourself.') }
  }

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><KeyRound className="size-4" /> API key</CardTitle>
        <CardDescription>For your own scripts. It can do your daily work, but not the actions that ask you to confirm, like deleting an app or inviting people. Changing your password or turning on phone codes deletes it.</CardDescription>
      </CardHeader>
      <CardContent className="text-sm">
        {active
          ? <span className="inline-flex flex-wrap items-center gap-1.5"><CircleCheck className="size-4 text-success" /> Active{status.created_at && <span className="text-muted-foreground">since <span className="stamp">{formatDate(status.created_at)}</span></span>}</span>
          : <p className="text-muted-foreground">You have no API key.</p>}
      </CardContent>
      <CardFooter className="flex-wrap gap-2 border-t">
        {active ? (
          <>
            <InlineConfirm label="Replace" question="The key you have now stops working." confirmLabel="Replace key" busyLabel="Replacing…" variant="outline" onConfirm={create} disabled={busy} />
            <InlineConfirm label="Delete" question="Scripts that use this key stop working." confirmLabel="Delete key" busyLabel="Deleting…" variant="outline" onConfirm={remove} disabled={busy} />
          </>
        ) : <Button variant="outline" onClick={create} disabled={busy}>Create a key</Button>}
      </CardFooter>

      {/* Shown once: only the button closes it */}
      <Dialog open={!!newKey}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Your new API key</DialogTitle>
            <DialogDescription>Save it now. It is not shown again.</DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input readOnly value={newKey || ''} aria-label="API key" className="font-mono" onFocus={e => e.target.select()} />
            <Button type="button" variant="outline" onClick={copy}><Copy /> Copy</Button>
          </div>
          <p className="text-xs text-muted-foreground">Send it as <code className="font-mono">x-api-key</code>, or set <code className="font-mono">HOMEPORT_API_KEY</code> for the homeport command.</p>
          <DialogFooter><Button type="button" onClick={() => setNewKey(null)}>I saved it</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
