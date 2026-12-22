import Link from 'next/link'
import { useState, useEffect, useRef } from 'react'
import { motion, useInView } from 'framer-motion'
import { Check, Minus, FileCode2, Plug, HeartPulse, UserX, ArrowUpRight, Copy } from 'lucide-react'
import { Reveal, SectionHead, RepoLauncher, Logo, ease } from './kit'
import { NamedCompare } from './Story'


const ROWS = [
  ['A release crashes', 'A red status badge and raw logs', 'An autopsy: reason, exit code, logs, memory, and the diff that caused it'],
  ['Getting back up', 'Find the last good build and redeploy by hand', 'Automatic rollback, plus a one-click rollback link in the alert'],
  ['A secret gets committed', 'It ships, then you rotate keys in a panic', 'Blocked before the build, and blanked out of the logs'],
  ['Shipping a new version', 'Hope the new container comes up', 'Traffic moves only after 3 health checks pass'],
  ['Is recovery really working?', 'You find out during the real outage', 'Run a drill: Sentinel kills the app on purpose and times the comeback'],
  ['Telling users it is down', 'Build and host a status page yourself', 'A public status page per app, behind one switch'],
  ['Where it runs', 'Their cloud, priced per seat', 'Your own VPS, no per-seat pricing'],
]

export function Compare() {
  return (
    <section id="compare" className="relative py-28 md:py-40 bg-paper">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8">
        <SectionHead
          code="§ 07"
          label="Why Sentinel"
          title={<>Others tell you it broke. Sentinel tells you <span className="underline decoration-signal decoration-[6px] underline-offset-[10px]">why</span>, and fixes it.</>}
        />
        <Reveal delay={0.1}>
          <div className="mt-16 panel overflow-hidden">
            <div className="hidden md:grid grid-cols-[0.8fr_1fr_1.2fr] border-b-2 border-ink">
              <div className="px-6 py-4 label-mono text-mute">When…</div>
              <div className="px-6 py-4 label-mono text-mute border-l-2 border-ink">A typical hosting platform</div>
              <div className="px-6 py-4 label-mono font-bold text-white bg-signal border-l-2 border-ink">Sentinel</div>
            </div>
            {ROWS.map(([when, them, us], i) => (
              <motion.div
                key={when}
                initial={{ opacity: 0 }}
                whileInView={{ opacity: 1 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, delay: i * 0.06 }}
                className={`grid md:grid-cols-[0.8fr_1fr_1.2fr] ${i < ROWS.length - 1 ? 'border-b-2 border-ink' : ''}`}
              >
                <div className="px-6 pt-5 md:py-5 font-display text-[20px] font-bold tracking-[-0.02em]">{when}</div>
                <div className="px-6 py-3 md:py-5 md:border-l-2 border-ink flex items-start gap-3 text-[15px] text-ink-2">
                  <Minus className="w-4 h-4 mt-1 shrink-0 text-mute" /> {them}
                </div>
                <div className="px-6 pb-5 md:py-5 md:border-l-2 border-ink flex items-start gap-3 text-[15px] font-medium bg-signal/[0.06]">
                  <span className="mt-0.5 grid place-items-center w-5 h-5 rounded-full bg-ink text-paper shrink-0"><Check className="w-3 h-3" strokeWidth={3} /></span>
                  {us}
                </div>
              </motion.div>
            ))}
          </div>
        </Reveal>
        <NamedCompare />
      </div>
    </section>
  )
}


const SCENES = {
  up: {
    label: 'Start Sentinel', cmd: 'npx sentinel-cloud up',
    lines: [
      [500, 'dim', 'Generating secrets (JWT, encryption key, webhook secret)…'],
      [600, 'ok', 'Created Docker volumes sentinel-data and sentinel-repos'],
      [700, 'bar', 'Pulling sentinel image'],
      [900, 'ok', 'Container sentinel started'],
      [500, 'ok', 'Health check /health → 200'],
      [300, 'url', 'Sentinel is running on http://localhost:3000'],
      [200, 'dim', 'Next: sentinel signup  (the first user becomes the owner)'],
    ],
  },
  deploy: {
    label: 'Deploy a repo', cmd: 'sentinel deploy github.com/you/shop --public',
    lines: [
      [400, 'out', 'Registered app shop (port 4000 → 3000, health /health)'],
      [500, 'dim', 'Cloning you/shop (main) · a41f2c9 "New checkout flow"'],
      [700, 'ok', 'Pre-flight Guard: 0 secrets · Dockerfile OK · 0 vulnerable packages'],
      [400, 'bar', 'docker build -t shop:a41f2c9 .'],
      [900, 'ok', 'Image built in 38.2s'],
      [500, 'out', 'Starting green next to blue…'],
      [600, 'ok', 'Health check 1/3 → 200 · 2/3 → 200 · 3/3 → 200'],
      [400, 'ok', 'Traffic switched to the new version. Zero downtime.'],
      [500, 'url', 'Live at https://quiet-otter-lake.trycloudflare.com'],
    ],
  },
  logs: {
    label: 'Tail logs', cmd: 'sentinel logs shop -f',
    lines: [
      [300, 'dim', 'Following shop · secrets are masked'],
      [400, 'out', '12:04:01  GET /api/products 200 14ms'],
      [500, 'out', '12:04:02  POST /api/cart 201 22ms'],
      [450, 'out', '12:04:02  connecting to DATABASE_URL=[redacted]'],
      [500, 'warn', '12:04:03  slow query: 840ms SELECT * FROM orders'],
      [400, 'out', '12:04:04  GET /api/checkout 200 31ms'],
    ],
  },
  crash: {
    label: 'Crash + rollback', cmd: 'sentinel autopsies shop',
    lines: [
      [400, 'err', 'aut_7f3c  shop@b71e02  exit 137 · OOMKilled · 2 min ago'],
      [500, 'out', 'Cause: used more than its 512 MB memory limit'],
      [400, 'out', 'Changed: + await catalog.preloadAll()'],
      [500, 'ok', 'Rolled back to a41f2c9 automatically in 4.1s'],
      [400, 'ok', 'Alert sent to #ops with the autopsy and a 24h rollback link'],
      [600, 'dim', 'Likely fix (playbook "Out of memory"): raise the limit or load less at start'],
    ],
  },
}
const ORDER = ['up', 'deploy', 'logs', 'crash']
const TONE = { out: 'text-paper/85', ok: 'text-paper/85', warn: 'text-warn', err: 'text-signal', dim: 'text-paper/45', url: 'text-paper font-bold', bar: 'text-paper/85' }
const MORE = ['sentinel apps', 'sentinel env shop set KEY=value', 'sentinel tunnel shop on', 'sentinel rollback shop', 'sentinel down']

function TerminalDemo() {
  const ref = useRef(null)
  const inView = useInView(ref, { once: true, margin: '-120px' })
  const [scene, setScene] = useState('deploy')
  const [typed, setTyped] = useState('')
  const [shown, setShown] = useState(0)
  const [auto, setAuto] = useState(true)
  const [run, setRun] = useState(0)
  const body = useRef(null)
  const s = SCENES[scene]

  useEffect(() => {
    if (!inView) return undefined
    let cancelled = false
    const timers = []
    const later = (fn, ms) => timers.push(setTimeout(() => { if (!cancelled) fn() }, ms))
    setTyped(''); setShown(0)
    let t = 250
    for (let i = 1; i <= s.cmd.length; i++) { later(() => setTyped(s.cmd.slice(0, i)), t); t += 28 + Math.random() * 30 }
    t += 250
    s.lines.forEach(([delay], i) => { t += delay; later(() => setShown(i + 1), t) })
    if (auto) later(() => setScene(ORDER[(ORDER.indexOf(scene) + 1) % ORDER.length]), t + 2600)
    return () => { cancelled = true; timers.forEach(clearTimeout) }
  }, [scene, run, inView])

  useEffect(() => { if (body.current) body.current.scrollTop = body.current.scrollHeight }, [shown, typed])

  const pick = (id) => { setAuto(false); if (id === scene) setRun(n => n + 1); else setScene(id) }
  const typing = typed.length < s.cmd.length
  const done = shown >= s.lines.length

  return (
    <div ref={ref} className="rounded-2xl border-2 border-ink bg-ink text-paper overflow-hidden shadow-[8px_8px_0_0_#FF4F00]">
      <div className="flex items-center gap-2 px-5 py-3 border-b border-paper/15">
        <span className="w-3 h-3 rounded-full bg-signal" /><span className="w-3 h-3 rounded-full bg-warn" /><span className="w-3 h-3 rounded-full bg-go" />
        <span className="ml-3 label-mono text-paper/60">~/projects · zsh</span>
        <span className="ml-auto label-mono text-paper/40">{auto ? 'demo · auto-playing' : 'demo'}</span>
      </div>
      <div className="flex flex-wrap gap-1.5 px-4 pt-4">
        {ORDER.map((id) => (
          <button key={id} type="button" onClick={() => pick(id)}
            className={`rounded-full border px-3 py-1 font-mono text-[11px] font-bold transition-colors ${scene === id ? 'border-signal bg-signal text-white' : 'border-paper/20 text-paper/70 hover:border-paper/50 hover:text-paper'}`}>
            {SCENES[id].label}
          </button>
        ))}
      </div>
      <div ref={body} className="h-[340px] overflow-y-auto p-5 font-mono text-[13px] leading-relaxed">
        <div><span className="text-signal">$</span> {typed}{typing && <span className="inline-block w-2 h-4 bg-signal animate-blink align-middle ml-0.5" />}</div>
        <div className="mt-2 grid gap-1">
          {s.lines.slice(0, shown).map(([, kind, text], i) => (
            <motion.div key={`${scene}-${run}-${i}`} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25 }} className={TONE[kind]}>
              {kind === 'ok' && <span className="text-go">✓ </span>}
              {kind === 'warn' && <span>▲ </span>}
              {kind === 'err' && <span>✕ </span>}
              {kind === 'url' && <span className="text-go">● </span>}
              {kind === 'bar' ? (
                <span className="inline-flex items-center gap-3">{text}
                  <span className="relative inline-block h-2 w-32 overflow-hidden rounded-full bg-paper/15 align-middle">
                    <motion.span initial={{ width: '0%' }} animate={{ width: '100%' }} transition={{ duration: 0.8, ease }} className="absolute inset-y-0 left-0 bg-signal" />
                  </span>
                </span>
              ) : kind === 'url' ? <span className="underline decoration-signal decoration-2 underline-offset-4">{text}</span> : text}
            </motion.div>
          ))}
        </div>
        {!typing && done && <div className="mt-3"><span className="text-signal">$</span> <span className="inline-block w-2 h-4 bg-signal animate-blink align-middle" /></div>}
      </div>
    </div>
  )
}

export function FromTerminal() {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText('npx sentinel-cloud up'); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch {}
  }
  return (
    <section id="cli" className="relative py-28 md:py-40 bg-paper">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 grid lg:grid-cols-[0.85fr_1.15fr] gap-16 items-center">
        <div>
          <SectionHead
            code="§ 11"
            label="From your terminal"
            title={<>One command to start. <span className="text-signal">One to ship.</span></>}
            kicker="The sentinel-cloud CLI starts Sentinel in Docker with its data kept in volumes, then deploys any GitHub repo, tails logs, sets secrets and rolls back without opening the dashboard. Try it: pick a command on the right."
          />
          <Reveal delay={0.15}>
            <button type="button" onClick={copy} className="mt-10 inline-flex items-center gap-3 rounded-xl border-2 border-ink bg-card px-5 py-3.5 font-mono text-[15px] font-bold hover:bg-paper-2 transition-colors">
              <span className="text-signal">$</span> npx sentinel-cloud up
              <span className="ml-2 inline-flex items-center gap-1.5 label-mono text-mute">{copied ? <><Check className="w-3.5 h-3.5" /> copied</> : <><Copy className="w-3.5 h-3.5" /> copy</>}</span>
            </button>
            <div className="mt-6 flex flex-wrap gap-2">
              {MORE.map((c) => <code key={c} className="rounded-lg border border-line bg-card px-2.5 py-1 font-mono text-[12px] text-ink-2">{c}</code>)}
            </div>
          </Reveal>
        </div>
        <Reveal delay={0.1}>
          <TerminalDemo />
        </Reveal>
      </div>
    </section>
  )
}


const ITEMS = [
  { icon: FileCode2, t: 'A Dockerfile', d: 'At the root of the repo. Sentinel builds it on every push.' },
  { icon: Plug, t: 'A port', d: 'Your app listens on the port you set (default 3000). Sentinel maps it for you.' },
  { icon: HeartPulse, t: 'A health check', d: 'GET /health, or a path you choose, returns 200. Three passes before traffic moves.' },
  { icon: UserX, t: 'No root user', d: 'Containers run as uid 1000 with no-new-privileges and capabilities dropped.' },
]

export function Checklist() {
  return (
    <section id="checklist" className="relative py-28 md:py-40 bg-paper-2 border-y-2 border-ink">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 grid lg:grid-cols-[0.9fr_1.1fr] gap-16 items-start">
        <div className="lg:sticky lg:top-28">
          <SectionHead
            code="§ 12"
            label="Pre-flight checklist"
            title={<>Four boxes to tick. Then you&apos;re cleared.</>}
            kicker="That's everything your app needs to fly on Sentinel. No config files, no YAML, no buildpacks to learn."
          />
        </div>
        <div className="panel overflow-hidden">
          <div className="flex items-center justify-between px-6 py-3 border-b-2 border-ink bg-ink text-paper">
            <span className="label-mono font-bold">Checklist · your-app</span>
            <span className="label-mono text-paper/60">4 / 4</span>
          </div>
          {ITEMS.map((it, i) => (
            <div key={it.t} className={`flex items-start gap-5 px-6 py-6 ${i < ITEMS.length - 1 ? 'border-b-2 border-dashed border-line' : ''}`}>
              <motion.span
                initial={{ backgroundColor: 'rgba(0,0,0,0)', scale: 0.8 }}
                whileInView={{ backgroundColor: '#13804A', scale: 1 }}
                viewport={{ once: true, margin: '-60px' }}
                transition={{ delay: 0.2 + i * 0.25, duration: 0.3, ease }}
                className="mt-1 grid place-items-center w-8 h-8 rounded-lg border-2 border-ink shrink-0"
              >
                <motion.span
                  initial={{ opacity: 0, scale: 0 }}
                  whileInView={{ opacity: 1, scale: 1 }}
                  viewport={{ once: true, margin: '-60px' }}
                  transition={{ delay: 0.35 + i * 0.25, type: 'spring', stiffness: 400, damping: 14 }}
                >
                  <Check className="w-4 h-4 text-white" strokeWidth={3.5} />
                </motion.span>
              </motion.span>
              <div className="flex-1">
                <div className="flex items-center gap-3">
                  <it.icon className="w-5 h-5 text-signal" strokeWidth={2} />
                  <h3 className="font-display text-[24px] font-bold tracking-[-0.02em]">{it.t}</h3>
                </div>
                <p className="mt-1.5 text-[15.5px] leading-relaxed text-ink-2">{it.d}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}


export function FinalCTA() {
  return (
    <section className="relative ink-grid text-paper overflow-hidden">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 pt-28 md:pt-40 pb-20">
        <Reveal>
          <div className="label-mono text-paper/50">Tower to all apps</div>
        </Reveal>
        <h2 className="mt-6 font-display font-extrabold tracking-[-0.06em] leading-[0.85] text-[clamp(3.6rem,13vw,12.5rem)]">
          <Reveal as="span" className="block">Cleared for</Reveal>
          <Reveal as="span" delay={0.08} className="block text-signal">takeoff.</Reveal>
        </h2>
        <div className="mt-14 grid md:grid-cols-[1.2fr_1fr] gap-10 items-end">
          <Reveal delay={0.15}>
            <RepoLauncher dark />
          </Reveal>
          <Reveal delay={0.2} className="md:justify-self-end">
            <Link href="/login" className="inline-flex items-center gap-2 text-[17px] font-semibold text-paper hover:text-signal transition-colors">
              Sign in to your dashboard <ArrowUpRight className="w-5 h-5" />
            </Link>
          </Reveal>
        </div>
      </div>

      <div className="relative border-t-2 border-paper/15 overflow-hidden">
        <div aria-hidden="true" className="select-none font-display font-extrabold tracking-[-0.07em] leading-[0.78] text-[24vw] text-paper/[0.06] text-center translate-y-[12%]">
          sentinel
        </div>
      </div>
    </section>
  )
}

export function Footer() {
  return (
    <footer className="bg-ink text-paper border-t-2 border-paper/15">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 py-8 flex flex-col md:flex-row gap-6 items-start md:items-center justify-between">
        <Logo dark />
        <div className="flex flex-wrap gap-x-8 gap-y-2 text-[14px] text-paper/60">
          <a href="#flight-path" className="hover:text-paper">How it works</a>
          <a href="#recorder" className="hover:text-paper">Flight Recorder</a>
          <a href="#checklist" className="hover:text-paper">Requirements</a>
          <Link href="/login" className="hover:text-paper">Sign in</Link>
        </div>
        <div className="label-mono !text-[10px] text-paper/40">Self-hosted · built on Docker + nginx</div>
      </div>
    </footer>
  )
}
