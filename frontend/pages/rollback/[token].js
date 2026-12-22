import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import Head from 'next/head'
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
    <>
      <Head>
        <title>Roll back — Sentinel</title>
        <meta name="robots" content="noindex" />
        <link rel="stylesheet" href={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/styles/globals.css`} />
      </Head>
      <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 'var(--space-4, 24px)' }}>
        <div className="card" style={{ maxWidth: 480, width: '100%' }}>
          <div className="card-body" style={{ display: 'grid', gap: 'var(--space-3, 16px)' }}>
            <h2 style={{ margin: 0 }}>Roll back with one click</h2>

            {state === 'loading' && <p className="text-muted">Checking the link…</p>}
            {state === 'invalid' && <p>This link is invalid or has expired. Open the app in Sentinel to roll back from the Versions tab.</p>}
            {state === 'error' && <p style={{ color: 'var(--danger, #c0392b)' }}>{message || 'Something went wrong.'}</p>}

            {(state === 'ready' || state === 'working' || (state === 'error' && info)) && info && (
              <>
                <div style={{ display: 'grid', gap: 4 }}>
                  <div><span className="text-muted">App:</span> <strong>{info.repo_name}</strong></div>
                  <div><span className="text-muted">Restore version:</span> <code>{(info.commit_hash || info.target_deployment || '').slice(0, 7)}</code></div>
                  {info.deployed_at && <div><span className="text-muted">Deployed:</span> {formatDate(info.deployed_at)}</div>}
                  <div className="text-xs text-muted">Link valid until {formatDate(info.expires_at)}</div>
                </div>
                {info.already_active && <p className="text-sm">This version is already live. There is nothing to roll back.</p>}
                {info.image_available === false && <p className="text-sm" style={{ color: 'var(--danger, #c0392b)' }}>The image for this version was cleaned up, so it cannot be restored.</p>}
                <p className="text-sm text-muted">The version that is live now will be replaced. This takes effect right away.</p>
                <button className="btn btn-danger" onClick={rollback}
                  disabled={state === 'working' || info.already_active || info.image_available === false}>
                  {state === 'working' ? 'Rolling back…' : 'Roll back now'}
                </button>
              </>
            )}

            {state === 'done' && <p>{message}. Check the app in a minute to confirm it is healthy.</p>}
          </div>
        </div>
      </main>
    </>
  )
}
