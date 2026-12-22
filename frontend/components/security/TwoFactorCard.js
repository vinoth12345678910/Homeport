// Phone-code sign-in for your own account, in Settings. API: POST /auth/2fa/setup, /auth/2fa/enable, /auth/2fa/disable.
import { useState } from 'react'
import { toast } from 'sonner'
import { QRCodeSVG } from 'qrcode.react'
import { CircleCheck, Copy, Download, Smartphone } from 'lucide-react'
import { ErrorAlert } from '@/components/shell/parts'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import api from '@/lib/api'

const TEXT = {
  password: ['Turn on phone codes', 'First, your password.', 'Continue'],
  scan: ['Scan this with your phone', 'Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password …), add an account and scan the picture. Then type the 6-digit code it shows.', 'Turn on'],
  backup: ['Save your backup codes', 'Each one signs you in once if you lose your phone. They are not shown again.', 'I saved them'],
  off: ['Turn off phone codes?', 'Your password alone will open your account again. Enter it with a code from your phone, or a backup code.', 'Turn off'],
}

function Text({ id, label, ...props }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...props} onChange={e => props.onChange(e.target.value)} />
    </div>
  )
}

export default function TwoFactorCard({ status, onChanged }) {
  const [step, setStep] = useState(null) // null = closed, else a key of TEXT
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [key, setKey] = useState(null)
  const [backup, setBackup] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const on = !!status?.enabled

  const open = (first) => { setPassword(''); setCode(''); setKey(null); setBackup([]); setError(''); setStep(first) }
  const close = () => { open(null); onChanged() }

  const next = {
    password: async () => { setKey(await api.setupTwoFactor(password)); setStep('scan') },
    scan: async () => { const done = await api.enableTwoFactor(code); setBackup(done.backup_codes); setStep('backup'); if (done.api_key_deleted) toast.message('Your API key was deleted', { description: 'Create a new one in Settings.' }) },
    backup: async () => { close(); toast.success('Phone codes are on', { description: 'Every other device was signed out.' }) },
    off: async () => { await api.disableTwoFactor(password, code); close(); toast.success('Phone codes are off') },
  }
  const submit = async (e) => {
    e.preventDefault(); setError(''); setBusy(true)
    try { await next[step]() } catch (err) { setError(err.message); setCode('') } finally { setBusy(false) }
  }

  const copy = async (text) => { try { await navigator.clipboard.writeText(text); toast.success('Copied') } catch { toast.error('Could not copy. Select the text and copy it yourself.') } }
  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([`Homeport backup codes (each works once)\n\n${backup.join('\n')}\n`], { type: 'text/plain' }))
    a.download = 'homeport-backup-codes.txt'; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }

  const [title, description, action] = TEXT[step] || TEXT.password
  const incomplete = { password: !password, scan: !code, off: !password || !code }[step]

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Smartphone className="size-4" /> Phone codes</CardTitle>
        <CardDescription>After your password, sign-in also asks for a 6-digit code from an app on your phone. Someone who learns your password still cannot get in.</CardDescription>
      </CardHeader>
      <CardContent>
        {on ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="inline-flex items-center gap-1.5 "><CircleCheck className="size-4 text-success" /> On</span>
            <span className="text-muted-foreground">
              {status.backup_codes_left} backup {status.backup_codes_left === 1 ? 'code' : 'codes'} left.{status.backup_codes_left < 3 && ' Turn phone codes off and on again to get new ones.'}
            </span>
          </div>
        ) : <p className="text-sm text-muted-foreground">Off. Your password alone opens your account.</p>}
      </CardContent>
      <CardFooter className="border-t">
        <Button variant="outline" onClick={() => open(on ? 'off' : 'password')}>{on ? 'Turn off' : 'Turn on'}</Button>
      </CardFooter>

      {/* The backup codes are shown once: only the button closes that step */}
      <Dialog open={!!step} onOpenChange={o => { if (!o && step !== 'backup') open(null) }}>
        <DialogContent className="max-h-dvh overflow-y-auto" showCloseButton={step !== 'backup'}>
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <ErrorAlert className="mb-0">{error}</ErrorAlert>
            {step === 'scan' && key && (
              <div className="grid justify-items-center gap-3">
                <div className="rounded-lg border bg-white p-3"><QRCodeSVG value={key.uri} size={176} title="QR code for your authenticator app" /></div>
                <p className="text-center text-xs text-muted-foreground">Cannot scan it? Type this key into the app:</p>
                <button type="button" onClick={() => copy(key.secret)} className="flex cursor-pointer items-center gap-2 font-mono text-xs break-all" aria-label="Copy the key">
                  {key.secret.match(/.{4}/g).join(' ')} <Copy className="size-3.5 shrink-0" />
                </button>
              </div>
            )}
            {step === 'backup' && (
              <>
                <ul className="grid grid-cols-2 gap-2 rounded-lg border bg-muted p-4 text-center font-mono text-sm">{backup.map(c => <li key={c}>{c}</li>)}</ul>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => copy(backup.join('\n'))}><Copy /> Copy</Button>
                  <Button type="button" variant="outline" size="sm" onClick={download}><Download /> Download</Button>
                </div>
              </>
            )}
            {(step === 'password' || step === 'off') && <Text id="tf-password" label="Password" type="password" autoComplete="current-password" autoFocus value={password} onChange={setPassword} />}
            {(step === 'scan' || step === 'off') && <Text id="tf-code" label={step === 'off' ? 'Code' : '6-digit code'} autoComplete="one-time-code" autoFocus={step === 'scan'} maxLength={16} value={code} onChange={setCode} />}
            <DialogFooter>
              {step !== 'backup' && <Button type="button" variant="outline" onClick={() => open(null)}>Cancel</Button>}
              <Button type="submit" disabled={busy || incomplete}>{busy ? 'One moment…' : action}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
