import { useEffect, useState } from 'react'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { Check, X } from 'lucide-react'
import { ErrorAlert } from '@/components/shell/parts'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import api from '@/lib/api'
import { useGuard } from '@/lib/AuthContext'

const DONE = { allowed: 'You can close this page. Your terminal is signed in.', denied: 'You can close this page. The terminal was refused.' }

/** `homeport login` opens this page: the person compares the code with the one in their terminal and allows it. */
export default function CliPage() {
  const { user } = useGuard()
  const router = useRouter()
  const code = typeof router.query.code === 'string' ? router.query.code : ''
  const [request, setRequest] = useState(null)
  const [done, setDone] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!user || !code) return
    api.describeCliLogin(code).then(setRequest).catch(e => setError(e.message))
  }, [user, code])

  const answer = async (allow) => {
    try { await api.answerCliLogin(code, allow); setDone(allow ? 'allowed' : 'denied') } catch (e) { setError(e.message); setRequest(null) }
  }

  if (!user) return null
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <Head><title>Sign in a terminal · Homeport</title></Head>
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{done ? 'Done' : 'Sign in a terminal?'}</CardTitle>
          <CardDescription>{done ? DONE[done] : `It will be able to do everything ${user.username} can.`}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <ErrorAlert className="mb-0">{error || (router.isReady && !code ? 'Run homeport login in your terminal to get here.' : '')}</ErrorAlert>
          {request && !done && (
            <>
              <p className="text-center font-mono text-2xl tracking-widest" data-testid="cli-code">{code}</p>
              <p className="text-sm">Computer <span className="font-mono">{request.device}</span>, address <span className="font-mono">{request.ip}</span>.</p>
              <p className="text-sm text-muted-foreground">Allow it only if you just ran <span className="font-mono">homeport login</span> yourself and your terminal shows this same code. If somebody sent you this link, press Deny.</p>
            </>
          )}
        </CardContent>
        {request && !done && (
          <CardFooter className="justify-end gap-2">
            <Button variant="outline" onClick={() => answer(false)}><X /> Deny</Button>
            <Button onClick={() => answer(true)}><Check /> Allow</Button>
          </CardFooter>
        )}
      </Card>
    </main>
  )
}
