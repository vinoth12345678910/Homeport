// Sign-up page for an invite link. PUBLIC: the link is the credential.
//   GET  /invites/:token   -> what the invite is for (role, organization) or 404 if used / expired / revoked
//   POST /auth/register    -> { username, email, password, invite } creates the account with the invite's role
import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import Head from 'next/head'
import api from '../../lib/api'
import { useAuth } from '../../lib/AuthContext'
import { formatDate } from '../../lib/utils'

const ROLE_TEXT = {
  owner: 'an Owner: full control of everything',
  developer: 'a Developer: you can deploy and manage the apps you are given',
  viewer: 'a Viewer: you can look at the apps you are given',
}

export default function InvitePage() {
  const router = useRouter()
  const token = router.isReady ? router.query.token : null
  const { register } = useAuth()
  const [info, setInfo] = useState(null)
  const [state, setState] = useState('loading') // loading | ready | invalid | error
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
      const ok = await register(form.username.trim(), form.email.trim(), form.password, token)
      if (ok) router.push('/dashboard')
      else setError('Sign-up failed.')
    } catch (err) {
      setError(err.message || 'Sign-up failed.')
    } finally { setBusy(false) }
  }

  return (
    <>
      <Head>
        <title>Join — Sentinel</title>
        <meta name="robots" content="noindex" />
        {/* This page does not use Layout, which is what normally loads the dashboard styles */}
        <link rel="stylesheet" href={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/styles/globals.css`} />
      </Head>
      <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 'var(--space-4, 24px)' }}>
        <div className="card" style={{ maxWidth: 440, width: '100%' }}>
          <div className="card-body" style={{ display: 'grid', gap: 'var(--space-3, 16px)' }}>
            <h2 style={{ margin: 0 }}>{info ? `Join ${info.org_name}` : 'Join your team'}</h2>

            {state === 'loading' && <p className="text-muted">Checking your invite…</p>}
            {state === 'invalid' && <p>This invite is invalid, already used or has expired. Ask your owner for a new link.</p>}
            {state === 'error' && <p style={{ color: 'var(--danger, #c0392b)' }}>The invite could not be checked. Try again in a moment.</p>}

            {state === 'ready' && info && (
              <form onSubmit={submit} style={{ display: 'grid', gap: 'var(--space-3, 16px)' }}>
                <p className="text-sm" style={{ margin: 0 }}>
                  You were invited as {ROLE_TEXT[info.role] || info.role}.{info.team ? ` You will join the team ${info.team}.` : ''}
                  <span className="text-muted"> The link works until {formatDate(info.expires_at)}.</span>
                </p>
                <div className="form-group">
                  <label className="form-label" htmlFor="u">Username</label>
                  <input id="u" className="form-input" autoComplete="username" value={form.username} onChange={set('username')} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="e">Email</label>
                  <input id="e" className="form-input" type="email" autoComplete="email" value={form.email} onChange={set('email')} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="p">Password</label>
                  <input id="p" className="form-input" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="c">Repeat password</label>
                  <input id="c" className="form-input" type="password" autoComplete="new-password" value={form.confirm} onChange={set('confirm')} />
                </div>
                {error && <p className="text-sm" style={{ color: 'var(--danger, #c0392b)', margin: 0 }}>{error}</p>}
                <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Creating your account…' : 'Create account and join'}</button>
              </form>
            )}
          </div>
        </div>
      </main>
    </>
  )
}
