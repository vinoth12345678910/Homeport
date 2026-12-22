import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import Head from 'next/head'
import PublicPage from '@/components/shell/PublicPage'
import { ErrorAlert } from '@/components/shell/parts'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import api from '../../lib/api'
import { formatDate } from '../../lib/utils'

export default function RollbackLinkPage() {
  const router = useRouter()
  const token = router.isReady ? router.query.token : null
  const [info, setInfo] = useState(null)
  const [state, setState] = useState('loading')
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!router.isReady || !token) return
    api.describeRollbackLink(token)
      .then(d => { setInfo(d); setState('ready') })
      .catch(e => { setState(e.status === 404 ? 'invalid' : 'error'); setMessage(e.message) })
  }, [router.isReady, token])

  const rollback = async () => {
    setState('working')
    try {
      const r = await api.performRollbackLink(token)
      setMessage(r.message || 'Rollback initiated'); setState('done')
    } catch (e) { setMessage(e.message); setState('error') }
  }

  return (
    <PublicPage title="Roll back">
      <Head><meta name="robots" content="noindex" /></Head>
      <Card>
        <CardHeader><h1 className="text-2xl font-semibold tracking-tight">Roll back with one click</h1></CardHeader>
        <CardContent className="grid gap-4 text-sm">
          {state === 'loading' && <p className="text-muted-foreground">Checking the link…</p>}
          {state === 'invalid' && <p>This link is invalid or has expired. Open the app in Homeport to roll back from the Deployments tab.</p>}
          {state === 'error' && <ErrorAlert className="mb-0">{message || 'Something went wrong.'}</ErrorAlert>}

          {(state === 'ready' || state === 'working' || (state === 'error' && info)) && info && (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
                <dt className="text-muted-foreground">App</dt><dd className="font-medium">{info.repo_name}</dd>
                <dt className="text-muted-foreground">Restore version</dt><dd><code>{(info.commit_hash || info.target_deployment || '').slice(0, 7)}</code></dd>
                {info.deployed_at && <><dt className="text-muted-foreground">Deployed</dt><dd className="stamp self-center">{formatDate(info.deployed_at)}</dd></>}
                <dt className="text-muted-foreground">Link valid until</dt><dd className="stamp self-center">{formatDate(info.expires_at)}</dd>
              </dl>
              {info.already_active && <p>This version is already live. There is nothing to roll back.</p>}
              {info.image_available === false && <ErrorAlert className="mb-0">The image for this version was cleaned up, so it cannot be restored.</ErrorAlert>}
              <p className="text-muted-foreground">The version that is live now will be replaced. This takes effect right away.</p>
              <Button variant="destructive" onClick={rollback} disabled={state === 'working' || info.already_active || info.image_available === false}>
                {state === 'working' ? 'Rolling back…' : 'Roll back now'}
              </Button>
            </>
          )}

          {state === 'done' && <p>{message}. Check the app in a minute to confirm it is healthy.</p>}
        </CardContent>
      </Card>
    </PublicPage>
  )
}
