import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import Head from 'next/head'
import PublicPage from '@/components/shell/PublicPage'
import { ErrorAlert } from '@/components/shell/parts'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import api from '../../lib/api'
import { useAuth } from '../../lib/AuthContext'
import { formatDate } from '../../lib/utils'

const ROLE_TEXT = {
  owner: 'an Owner: full control of everything',
  developer: 'a Developer: you can deploy and manage the apps you are given',
  viewer: 'a Viewer: you can look at the apps you are given',
}

const FIELDS = [
  ['username', 'Username', 'text', 'username'],
  ['email', 'Email', 'email', 'email'],
  ['password', 'Password', 'password', 'new-password'],
  ['confirm', 'Repeat password', 'password', 'new-password'],
]

export default function InvitePage() {
  const router = useRouter()
  const token = router.isReady ? router.query.token : null
  const { register } = useAuth()
  const [info, setInfo] = useState(null)
  const [state, setState] = useState('loading')
  const [form, setForm] = useState({ username: '', email: '', password: '', confirm: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!router.isReady || !token) return
    api.describeInvite(token)
      .then(d => { setInfo(d); setState('ready') })
      .catch(e => setState(e.status === 404 ? 'invalid' : 'error'))
  }, [router.isReady, token])

  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!form.username.trim() || !form.email.trim() || !form.password) { setError('Please fill in all fields.'); return }
    if (form.password.length < 8) { setError('Password must be at least 8 characters.'); return }
    if (form.password !== form.confirm) { setError('Passwords do not match.'); return }
    setBusy(true)
    try {
      const ok = await register(form.username.trim(), form.email.trim(), form.password, { invite: token })
      if (ok) router.push('/dashboard')
      else setError('Sign-up failed.')
    } catch (err) {
      setError(err.message || 'Sign-up failed.')
    } finally { setBusy(false) }
  }

  return (
    <PublicPage title="Join">
      <Head><meta name="robots" content="noindex" /></Head>
      <Card>
        <CardHeader><h1 className="text-2xl font-semibold tracking-tight">{info ? `Join ${info.org_name}` : 'Join your team'}</h1></CardHeader>
        <CardContent className="grid gap-4 text-sm">
          {state === 'loading' && <p className="text-muted-foreground">Checking your invite…</p>}
          {state === 'invalid' && <p>This invite is invalid, already used or has expired. Ask your owner for a new link.</p>}
          {state === 'error' && <ErrorAlert className="mb-0">The invite could not be checked. Try again in a moment.</ErrorAlert>}

          {state === 'ready' && info && (
            <form onSubmit={submit} className="grid gap-4">
              <p>
                You were invited as {ROLE_TEXT[info.role] || info.role}.{info.team ? ` You will join the team ${info.team}.` : ''}
                <span className="text-muted-foreground"> The link works until <span className="stamp">{formatDate(info.expires_at)}</span>.</span>
              </p>
              {FIELDS.map(([key, label, type, autoComplete]) => (
                <div key={key} className="grid gap-2">
                  <Label htmlFor={key}>{label}</Label>
                  <Input id={key} type={type} autoComplete={autoComplete} value={form[key]} onChange={set(key)} />
                </div>
              ))}
              <ErrorAlert className="mb-0">{error}</ErrorAlert>
              <Button type="submit" disabled={busy}>{busy ? 'Creating your account…' : 'Create account and join'}</Button>
            </form>
          )}
        </CardContent>
      </Card>
    </PublicPage>
  )
}
