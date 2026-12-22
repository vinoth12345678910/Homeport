import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { motion } from 'framer-motion'
import { ArrowUpRight, ArrowDown, Check, Copy, Sparkles } from 'lucide-react'
import FlightDeck from './FlightDeck'
import { useCrash } from './Chaos'
import Globe from './Globe'
import { Logo, RepoLauncher, SectionHead, Reveal, ease } from './kit'

const NAV = [
  { href: '#flight-path', label: 'How it works' },
  { href: '#guard', label: 'Guard' },
  { href: '#recorder', label: 'Recorder' },
  { href: '#architecture', label: 'Architecture' },
  { href: '#security', label: 'Security' },
  { href: '#cli', label: 'CLI' },
]

export function Nav() {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 40)
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  return (
    <header className="fixed top-3 md:top-4 inset-x-0 z-50 px-3 md:px-5 pointer-events-none">
      <div
        className={`pointer-events-auto mx-auto flex items-center justify-between gap-4 rounded-full bg-ink/90 backdrop-blur-md border-2 pl-3 pr-1.5 h-[58px] transition-all duration-500 ${
          scrolled ? 'max-w-[980px] border-paper/15 shadow-[0_18px_50px_-20px_rgba(0,0,0,0.6)]' : 'max-w-[1320px] border-transparent'
        }`}
      >
        <Link href="/" aria-label="Sentinel home">
          <Logo dark />
        </Link>
        <nav className="hidden lg:flex items-center gap-0.5">
          {NAV.map((n) => (
            <a
              key={n.href}
              href={n.href}
              className="whitespace-nowrap px-3.5 py-2 rounded-full text-[14px] font-medium text-paper/70 hover:bg-paper hover:text-ink transition-colors"
            >
              {n.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1">
          <Link href="/login" className="hidden sm:inline-flex whitespace-nowrap px-4 py-2 text-[14px] font-semibold text-paper/80 hover:text-signal transition-colors">
            Sign in
          </Link>
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-signal text-white px-4 py-2.5 text-[14px] font-semibold hover:bg-paper hover:text-ink transition-colors"
          >
            Start deploying <ArrowUpRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    </header>
  )
}


function useKinetic(rootRef) {
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    if (window.matchMedia('(hover: none)').matches) return
    const letters = Array.from(root.querySelectorAll('[data-k]'))
    const state = letters.map(() => 800)
    const mouse = { x: -9999, y: -9999 }
    let raf = 0
    const onMove = (e) => {
      mouse.x = e.clientX
      mouse.y = e.clientY
    }
    const onLeave = () => {
      mouse.x = -9999
      mouse.y = -9999
    }
    const tick = () => {
      raf = requestAnimationFrame(tick)
      for (let i = 0; i < letters.length; i++) {
        const r = letters[i].getBoundingClientRect()
        const d = Math.hypot(r.left + r.width / 2 - mouse.x, r.top + r.height / 2 - mouse.y)
        const target = d < 220 ? 800 - (1 - d / 220) * 600 : 800
        const next = state[i] + (target - state[i]) * 0.18
        if (Math.abs(next - state[i]) > 0.5) {
          state[i] = next
          letters[i].style.fontWeight = Math.round(next)
        }
      }
    }
    raf = requestAnimationFrame(tick)
    window.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('pointerleave', onLeave)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerleave', onLeave)
    }
  }, [rootRef])
}

function useLoop(ms, n) {
  const [i, setI] = useState(0)
  useEffect(() => { const id = setInterval(() => setI((x) => (x + 1) % n), ms); return () => clearInterval(id) }, [ms, n])
  return i
}

function Letters({ text }) {
  return Array.from(text).map((ch, k) => (
    <span key={k} data-k className="inline-block" style={{ fontWeight: 800 }}>{ch === ' ' ? ' ' : ch}</span>
  ))
}

const GLYPHS = '!<>-_\\/[]{}=+*^?#01ABCDEFX'
function Scramble({ text, delay = 0 }) {
  const [out, setOut] = useState(text)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined
    let frame = 0; let raf = 0; let start = 0
    const total = 38
    const run = (now) => {
      if (!start) start = now
      if (now - start < delay) { raf = requestAnimationFrame(run); return }
      frame++
      setOut(Array.from(text).map((ch, i) => (ch === ' ' || frame > (i / text.length) * total + 8 ? ch : GLYPHS[Math.floor(Math.random() * GLYPHS.length)])).join(''))
      if (frame < total + 10) raf = requestAnimationFrame(run)
    }
    raf = requestAnimationFrame(run)
    return () => cancelAnimationFrame(raf)
  }, [text, delay])
  return <span aria-label={text}>{out}</span>
}

function Counter({ value, label, tone }) {
  return (
    <div className="rounded-xl border border-paper/10 bg-black/40 backdrop-blur-md px-3.5 py-2.5 text-left">
      <motion.div key={value} initial={{ scale: 1.25, color: '#fff' }} animate={{ scale: 1 }} transition={{ duration: 0.35 }}
        className={`font-display text-2xl font-extrabold tabular-nums leading-none origin-left ${tone}`}>{value}</motion.div>
      <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-paper/50">{label}</div>
    </div>
  )
}

function GlobeStage() {
  const [stats, setStats] = useState({ deploys: 128, blocked: 9, recovered: 14 })
  return (
    <div className="relative">
      <Globe className="aspect-square w-full" onStats={setStats} />
      <div className="pointer-events-none absolute top-2 left-0 right-0 flex flex-wrap justify-center lg:justify-end gap-2">
        <Counter value={stats.deploys} label="deploys shipped" tone="text-paper" />
        <Counter value={stats.blocked} label="secrets blocked" tone="text-signal" />
        <Counter value={stats.recovered} label="crashes recovered" tone="text-go" />
      </div>
      <div className="pointer-events-none absolute bottom-3 left-0 right-0 flex justify-center">
        <span className="inline-flex items-center gap-2 rounded-full border border-paper/15 bg-black/50 backdrop-blur px-3.5 py-1.5 font-mono text-[11.5px] text-paper/75">
          <span className="relative flex w-2 h-2"><span className="absolute inset-0 rounded-full bg-signal animate-ping" /><span className="relative w-2 h-2 rounded-full bg-signal" /></span>
          live · click a server to crash it · drag to spin
        </span>
      </div>
    </div>
  )
}

function CliChip() {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText('npx sentinel-cloud up'); setCopied(true); setTimeout(() => setCopied(false), 1600) } catch {}
  }
  return (
    <button type="button" onClick={copy} aria-label="Copy npx sentinel-cloud up"
      className="inline-flex items-center gap-2 rounded-full border border-paper/20 bg-paper/5 px-4 py-2 font-mono text-[13px] text-paper/80 hover:border-paper/60 hover:text-paper transition-colors">
      <span className="text-signal">$</span> npx sentinel-cloud up
      {copied ? <Check className="w-3.5 h-3.5 text-go" /> : <Copy className="w-3.5 h-3.5 opacity-60" />}
    </button>
  )
}

export function Hero() {
  const titleRef = useRef(null)
  useKinetic(titleRef)
  const { trigger, phase } = useCrash()
  const busy = phase === 'down' || phase === 'recover'
  return (
    <section className="relative text-paper overflow-hidden bg-[#0b0b0a]">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <motion.div className="absolute -top-40 -left-40 w-[720px] h-[720px] rounded-full bg-[radial-gradient(circle,rgba(255,79,0,0.45),transparent_60%)] blur-3xl"
          animate={{ x: [0, 160, 40, 0], y: [0, 80, 200, 0] }} transition={{ duration: 22, repeat: Infinity, ease: 'easeInOut' }} />
        <motion.div className="absolute top-20 right-[-200px] w-[640px] h-[640px] rounded-full bg-[radial-gradient(circle,rgba(212,53,28,0.35),transparent_60%)] blur-3xl"
          animate={{ x: [0, -140, -40, 0], y: [0, 120, -40, 0] }} transition={{ duration: 26, repeat: Infinity, ease: 'easeInOut' }} />
        <motion.div className="absolute bottom-[-260px] left-1/3 w-[700px] h-[500px] rounded-full bg-[radial-gradient(circle,rgba(255,170,60,0.22),transparent_60%)] blur-3xl"
          animate={{ x: [0, 120, -80, 0] }} transition={{ duration: 18, repeat: Infinity, ease: 'easeInOut' }} />
      </div>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-50" style={{ backgroundImage: 'radial-gradient(1px 1px at 20% 30%, #fff, transparent), radial-gradient(1px 1px at 70% 20%, #fff, transparent), radial-gradient(1px 1px at 40% 80%, #fff, transparent), radial-gradient(1.5px 1.5px at 85% 65%, #fff, transparent), radial-gradient(1px 1px at 10% 70%, #fff, transparent), radial-gradient(1px 1px at 55% 45%, #fff, transparent)', backgroundSize: '420px 420px' }} />
      <div className="relative z-10 max-w-[1320px] mx-auto px-5 md:px-8 pt-[116px] md:pt-[136px] pb-16 md:pb-24 grid lg:grid-cols-[1fr_1.05fr] gap-12 lg:gap-8 items-center">
        <div className="text-center lg:text-left">
          <motion.a href="#cli" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease }}
            className="group inline-flex items-center gap-2 rounded-full border border-paper/20 bg-paper/5 backdrop-blur py-1 pl-1 pr-3 text-[13px] text-paper/80 hover:border-signal hover:text-paper transition-colors">
            <span className="inline-flex items-center gap-1 rounded-full bg-signal px-2 py-0.5 text-[11px] font-bold text-white"><Sparkles className="w-3 h-3" /> New</span>
            Deploy from your terminal with the CLI
            <ArrowUpRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </motion.a>

          <h1 ref={titleRef} className="mt-7 font-display font-extrabold tracking-[-0.055em] leading-[0.88] text-[clamp(3rem,6.6vw,6.4rem)]">
            {[['Push code.', 'text-paper'], ['Break things.', 'text-paper/30', true], ['Land safely.', 'text-signal drop-shadow-[0_0_40px_rgba(255,79,0,0.55)]', false, true]].map(([t, cls, strike, scramble], i) => (
              <span key={t} className="block overflow-hidden pb-[0.06em]">
                <motion.span className={`relative inline-block ${cls}`} initial={{ y: '105%' }} animate={{ y: 0 }} transition={{ duration: 0.9, delay: 0.1 + i * 0.12, ease }}>
                  {scramble ? <Scramble text={t} delay={700} /> : <Letters text={t} />}
                  {strike && <motion.span aria-hidden="true" className="absolute left-[-2%] right-[-2%] top-1/2 h-[0.08em] bg-signal origin-left rounded-full"
                    initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.5, delay: 1, ease }} />}
                </motion.span>
              </span>
            ))}
          </h1>

          <motion.p initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.45, ease }}
            className="mt-7 max-w-xl mx-auto lg:mx-0 text-[17px] md:text-[19px] leading-[1.5] text-paper/65">
            Paste a GitHub link and get a live HTTPS URL on your own server. When a release crashes, Sentinel{' '}
            <span className="text-paper">records why</span>, <span className="text-paper">rolls back</span> and <span className="text-paper">tells your team</span>.
          </motion.p>

          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.6, ease }}
            className="mt-8 flex flex-col items-center lg:items-start gap-4">
            <div className="w-full max-w-xl"><RepoLauncher dark /></div>
            <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 text-[13px] text-paper/45">
              <CliChip />
              <button type="button" onClick={trigger} disabled={busy}
                className="group inline-flex items-center gap-2 rounded-full border border-signal/50 bg-signal/10 px-4 py-2 font-mono text-[13px] font-bold text-signal hover:bg-signal hover:text-white transition-colors disabled:opacity-50">
                <span className="relative flex w-2 h-2"><span className="absolute inset-0 rounded-full bg-signal animate-ping" /><span className="relative w-2 h-2 rounded-full bg-signal group-hover:bg-white" /></span>
                {busy ? 'Breaking…' : 'Break this page'}
              </button>
            </div>
          </motion.div>
        </div>

        <motion.div initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 1, delay: 0.5, ease }}
          className="w-full max-w-[640px] mx-auto">
          <GlobeStage />
        </motion.div>
      </div>

      <a href="#live" className="relative z-10 flex justify-center pb-8 label-mono !text-[10px] text-paper/40 hover:text-paper transition-colors">
        <span className="inline-flex items-center gap-2"><ArrowDown className="w-3.5 h-3.5 animate-bounce" /> See the whole flight</span>
      </a>
    </section>
  )
}


const EVENTS = [
  ['●', 'storefront v42 live · https'],
  ['■', 'Guard blocked an AWS key in config/prod.js'],
  ['✕', 'api v18 exit 137 OOMKilled'],
  ['↺', 'api rolled back to v17'],
  ['●', 'autopsy aut_7f3c saved'],
  ['●', 'alert sent → #ops'],
  ['▲', 'Dockerfile runs as root · warning'],
  ['●', 'preview pr-112 live'],
  ['●', 'TLS certificate issued · docs.acme.dev'],
]

function Tape({ tone, reverse, className }) {
  const row = [...EVENTS, ...EVENTS]
  const skin = tone === 'signal' ? 'bg-signal text-ink border-ink' : 'bg-paper text-ink border-ink'
  return (
    <div className={`absolute -left-[5%] -right-[5%] border-y-[3px] py-3.5 overflow-hidden ${skin} ${className}`}>
      <div className={`flex w-max ${reverse ? 'animate-[marquee_44s_linear_infinite_reverse]' : 'animate-marquee'}`}>
        {row.map(([icon, text], i) => (
          <span key={i} className="flex items-center gap-3 px-6 font-mono text-[14px] font-semibold uppercase tracking-wide whitespace-nowrap">
            <span>{icon}</span>
            <span>{text}</span>
            <span className="opacity-40 pl-6">✦</span>
          </span>
        ))}
      </div>
    </div>
  )
}

export function Ticker() {
  return (
    <div className="relative h-[150px] md:h-[170px] bg-paper overflow-hidden" aria-label="Example events">
      <div className="absolute inset-x-0 top-0 h-1/2 bg-ink" />
      <Tape tone="paper" reverse className="top-1/2 -translate-y-1/2 rotate-[3deg]" />
      <Tape tone="signal" className="top-1/2 -translate-y-1/2 -rotate-[2.5deg] shadow-[0_10px_30px_-10px_rgba(0,0,0,0.5)]" />
    </div>
  )
}


export function Live() {
  return (
    <section id="live" className="relative py-24 md:py-32 bg-paper paper-grid scroll-mt-24">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 grid lg:grid-cols-[0.85fr_1.15fr] gap-14 lg:gap-20 items-center">
        <div>
          <SectionHead
            code="§ 01"
            label="Live feed"
            title={<>One flight. Push, crash, <span className="text-signal">recover.</span></>}
            kicker="This deck simulates one Sentinel release on loop: a clean deploy, a bad push that runs out of memory, and the rollback that follows without anyone touching a keyboard."
          />
          <Reveal delay={0.15}>
            <div className="mt-10 grid grid-cols-3 border-2 border-ink rounded-2xl overflow-hidden bg-card shadow-hard-sm">
              {[
                ['3', 'health checks before traffic'],
                ['0', 'humans paged to roll back'],
                ['1', 'VPS is all it needs'],
              ].map(([n, l], i) => (
                <div key={l} className={`p-4 ${i < 2 ? 'border-r-2 border-ink' : ''}`}>
                  <div className="font-display text-[44px] font-extrabold tracking-[-0.05em] leading-none">{n}</div>
                  <div className="mt-2 text-[12.5px] leading-snug text-ink-2">{l}</div>
                </div>
              ))}
            </div>
          </Reveal>
        </div>
        <motion.div
          initial={{ opacity: 0, y: 60, rotate: 3 }}
          whileInView={{ opacity: 1, y: 0, rotate: 0 }}
          viewport={{ once: true, margin: '-100px' }}
          transition={{ duration: 0.9, ease }}
          className="min-w-0"
        >
          <FlightDeck />
        </motion.div>
      </div>
    </section>
  )
}
