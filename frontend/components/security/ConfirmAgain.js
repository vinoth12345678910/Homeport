import { useEffect, useRef, useState } from 'react'
import { ErrorAlert } from '@/components/shell/parts'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import api from '@/lib/api'

const TEXT = {
  code: { label: 'Code from your authenticator app', type: 'text', autoComplete: 'one-time-code', hint: 'Lost your phone? A backup code works too.' },
  password: { label: 'Your password', type: 'password', autoComplete: 'current-password', hint: 'Turn on phone codes in Settings to confirm with your phone instead.' },
}

/** Mounted once. When the server wants a dangerous action confirmed, api.js opens this and repeats the request afterwards. */
export default function ConfirmAgain() {
  const [method, setMethod] = useState(null)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const answer = useRef(null)

  useEffect(() => {
    api.onConfirm = (wanted) => new Promise((resolve) => {
      answer.current = resolve
      setValue(''); setError(''); setMethod(wanted)
    })
    return () => { api.onConfirm = null }
  }, [])

  const close = (token) => { setMethod(null); answer.current?.(token); answer.current = null }
  const submit = async (e) => {
    e.preventDefault(); e.stopPropagation()
    setBusy(true); setError('')
    try { close((await api.confirm(method, value)).token) } catch (err) { setError(err.message); setValue('') } finally { setBusy(false) }
  }

  const text = TEXT[method] || TEXT.password
  return (
    <Dialog open={!!method} onOpenChange={open => { if (!open) close(null) }}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Confirm it is you</DialogTitle>
            <DialogDescription>This action can do damage, so Homeport checks again.</DialogDescription>
          </DialogHeader>
          <ErrorAlert className="mb-0">{error}</ErrorAlert>
          <div className="grid gap-2">
            <Label htmlFor="confirm-again">{text.label}</Label>
            <Input id="confirm-again" autoFocus required type={text.type} autoComplete={text.autoComplete} value={value} onChange={e => setValue(e.target.value)} />
            <p className="text-xs text-muted-foreground">{text.hint}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Confirm</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
