import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import Head from 'next/head'
import { ArrowRight } from 'lucide-react'
import { useAuth } from '../lib/AuthContext'
import api from '../lib/api'
import { Logo, LogoMark, Wordmark } from '@/components/brand/Logo'
import ThemeToggle from '@/components/shell/ThemeToggle'
import { ErrorAlert } from '@/components/shell/parts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

function Field({ id, label, ...props }) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} className="h-10" {...props} />
    </div>
  )
}

export default function LoginPage() {
  const [tab, setTab] = useState('login')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [code, setCode] = useState('')
  const [askCode, setAskCode] = useState(false) // the password was right; this account also wants a code from the phone
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const { login, register } = useAuth()
  const router = useRouter()
  const [signupOpen, setSignupOpen] = useState(false)
  const [firstUser, setFirstUser] = useState(false)
  const [setupCode, setSetupCode] = useState('')
  const [central, setCentral] = useState(false)
  useEffect(() => {
    api.getCentralPublic().then(c => setCentral(!!(c && c.linked))).catch(() => {})
    const m = new URLSearchParams(window.location.search).get('central')
    if (m) setError(m)
  }, [])
  useEffect(() => {
    api.getSignupStatus().then(s => {
      setSignupOpen(!!s?.open)
      if (s?.first_user) { setFirstUser(true); setTab('register') }
    }).catch(() => {})
  }, [])

  const enter = () => {
    const { next } = router.query
    router.push(typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/dashboard')
  }

  const handleLogin = async (e) => {
    e.preventDefault()
    setError('')
    if (!username || !password) { setError('Please fill in all fields.'); return }
    if (askCode && !code.trim()) { setError('Enter the code from your phone.'); return }
    setLoading(true)
    try {
      const ok = await login(username, password, askCode ? code : undefined)
      if (ok === 'code') setAskCode(true)
      else if (ok) enter()
      else setError('Invalid credentials.')
    } catch (err) {
      setError(err.message || 'Login failed.')
      setCode('')
    } finally { setLoading(false) }
  }

  const handleRegister = async (e) => {
    e.preventDefault()
    setError('')
    if (firstUser && !setupCode.trim()) { setError('Enter the setup code of this server.'); return }
    if (!username || !email || !password || !confirm) { setError('Please fill in all fields.'); return }
    if (password !== confirm) { setError('Passwords do not match.'); return }
    if (password.length < 8) { setError('Password must be at least 8 characters.'); return }
    setLoading(true)
    try {
      const ok = await register(username, email, password, firstUser ? { setupCode } : {})
      if (ok) enter()
      else setError('Registration failed.')
    } catch (err) {
      setError(err.message || 'Registration failed.')
    } finally { setLoading(false) }
  }

  const isLogin = tab === 'login'
  const switchTab = (next) => { setTab(next); setError(''); setAskCode(false); setCode('') }
  const startOver = () => { setAskCode(false); setCode(''); setPassword(''); setError('') }
  const [heading, hint] = firstUser && !isLogin ? ['Set up Homeport', 'Create the owner account of this new server.'] : !isLogin ? ['Create account', 'One account for every app on your server.']
    : askCode ? ['Check your phone', 'Type the 6-digit code from your authenticator app. Lost your phone? Use a backup code.']
      : ['Sign in', 'Your apps, deploys and logs are inside.']

  return (
    <>
      <Head><title>{`${isLogin ? 'Sign in' : 'Create account'} · Homeport`}</title></Head>
      <div className="grid min-h-svh lg:grid-cols-2">
        <aside className="dark hidden flex-col items-center justify-center gap-8 border-r bg-brand-navy p-12 text-brand-ink lg:flex">
          <LogoMark className="size-72" />
          <Wordmark className="text-6xl" />
          <p className="text-muted-foreground">Deploys that run on your own server.</p>
        </aside>

        <div className="ledger-grid flex flex-col">
          <header className="flex items-center justify-between p-4 md:p-6">
            <span className="lg:invisible"><Logo /></span>
            <ThemeToggle />
          </header>

          <main className="grid flex-1 place-items-center px-4 pb-16">
            <div className="grid w-full max-w-md gap-6 rounded-sm border bg-card p-6 md:p-8">
              {signupOpen && !firstUser && <Tabs value={tab} onValueChange={switchTab}>
                <TabsList className="w-full">
                  <TabsTrigger value="login">Sign in</TabsTrigger>
                  <TabsTrigger value="register">Create account</TabsTrigger>
                </TabsList>
              </Tabs>}

              <div className="grid gap-1">
                <h1 className="text-3xl font-semibold tracking-tight">{heading}</h1>
                <p className="text-sm text-muted-foreground">{hint}</p>
              </div>

              <ErrorAlert className="mb-0">{error}</ErrorAlert>

              <form key={askCode ? 'code' : tab} onSubmit={isLogin ? handleLogin : handleRegister} className="grid gap-4">
                {isLogin && askCode ? (
                  <Field id="code" label="Code" type="text" autoComplete="one-time-code" autoFocus maxLength={16} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} />
                ) : (
                  <>
                    {!isLogin && firstUser && (
                      <div className="grid gap-2">
                        <Field id="setup-code" label="Setup code" type="text" autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} />
                        <p className="text-xs text-muted-foreground">The server prints it when it starts. With Docker: <code className="font-mono">docker logs homeport</code>. Or run <code className="font-mono">homeport setup</code> instead of this page.</p>
                      </div>
                    )}
                    <Field id="username" label="Username" type="text" autoComplete="username" placeholder={isLogin ? 'Your username' : 'Choose a username'} value={username} onChange={(e) => setUsername(e.target.value)} />
                    {!isLogin && <Field id="email" label="Email" type="email" autoComplete="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />}
                    <Field id="password" label="Password" type="password" autoComplete={isLogin ? 'current-password' : 'new-password'} placeholder={isLogin ? 'Your password' : 'At least 8 characters'} value={password} onChange={(e) => setPassword(e.target.value)} />
                    {!isLogin && <Field id="confirm" label="Confirm password" type="password" autoComplete="new-password" placeholder="Type it again" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
                  </>
                )}
                <Button type="submit" size="lg" disabled={loading}>
                  {loading ? (isLogin ? 'Signing in…' : 'Creating account…') : (isLogin ? 'Sign in' : 'Create account')}
                  {!loading && <ArrowRight />}
                </Button>
                {isLogin && askCode && <Button type="button" variant="ghost" onClick={startOver}>Use another account</Button>}
              </form>

              {isLogin && !askCode && central && (
                <Button variant="outline" size="lg" asChild><a href={api.centralStartUrl()}>Sign in with your Homeport account</a></Button>
              )}
            </div>
          </main>
        </div>
      </div>
    </>
  )
}
