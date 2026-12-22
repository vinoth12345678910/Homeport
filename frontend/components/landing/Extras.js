import { useEffect, useRef, useState } from 'react'
import {
  motion,
  useScroll,
  useSpring,
  useVelocity,
  useTransform,
  useMotionValue,
  useAnimationFrame,
  useReducedMotion,
  useInView,
} from 'framer-motion'
import { Users, KeyRound, ScrollText, Terminal, ShieldCheck, GitBranch, Globe, RotateCw, Activity, FlaskConical, Radio } from 'lucide-react'
import { SectionHead, Reveal, ease } from './kit'

export function ScrollProgress() {
  const { scrollYProgress } = useScroll()
  const scaleX = useSpring(scrollYProgress, { stiffness: 140, damping: 28, mass: 0.3 })
  return (
    <motion.div
      aria-hidden="true"
      className="fixed top-0 left-0 right-0 h-[3px] bg-signal origin-left z-[60] pointer-events-none"
      style={{ scaleX }}
    />
  )
}

export function CursorRadar() {
  const reduce = useReducedMotion()
  const [on, setOn] = useState(false)
  const [lock, setLock] = useState(false)
  const [down, setDown] = useState(false)
  const x = useMotionValue(-100)
  const y = useMotionValue(-100)
  const sx = useSpring(x, { stiffness: 500, damping: 40, mass: 0.4 })
  const sy = useSpring(y, { stiffness: 500, damping: 40, mass: 0.4 })

  useEffect(() => {
    if (reduce || !window.matchMedia('(pointer: fine)').matches) return
    setOn(true)
    const move = (e) => {
      x.set(e.clientX)
      y.set(e.clientY)
      setLock(!!e.target.closest?.('a, button, input, [role="button"]'))
    }
    const press = () => setDown(true)
    const release = () => setDown(false)
    window.addEventListener('pointermove', move, { passive: true })
    window.addEventListener('pointerdown', press)
    window.addEventListener('pointerup', release)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerdown', press)
      window.removeEventListener('pointerup', release)
    }
  }, [reduce, x, y])

  if (!on) return null
  const size = lock ? 54 : 30
  return (
    <>
      <motion.div
        aria-hidden="true"
        className="fixed top-0 left-0 z-[70] pointer-events-none rounded-full"
        style={{ x: sx, y: sy, translateX: '-50%', translateY: '-50%' }}
        animate={{
          width: down ? size * 0.7 : size,
          height: down ? size * 0.7 : size,
          borderColor: lock ? '#FF4F00' : 'rgba(18,18,16,0.55)',
          backgroundColor: lock ? 'rgba(255,79,0,0.10)' : 'rgba(255,79,0,0)',
        }}
        transition={{ duration: 0.25, ease }}
      >
        <span className="absolute inset-0 rounded-full border-2" style={{ borderColor: 'inherit' }} />
        {lock && <span className="absolute inset-0 rounded-full animate-radar-fast" style={{ background: 'conic-gradient(from 0deg, transparent 0deg, transparent 290deg, rgba(255,79,0,0.6) 360deg)' }} />}
      </motion.div>
      <motion.div
        aria-hidden="true"
        className="fixed top-0 left-0 z-[71] pointer-events-none w-1.5 h-1.5 rounded-full bg-signal"
        style={{ x, y, translateX: '-50%', translateY: '-50%' }}
      />
    </>
  )
}

const wrap = (min, max, v) => {
  const r = max - min
  return ((((v - min) % r) + r) % r) + min
}

function VelocityRow({ words, baseVelocity, outline = false }) {
  const reduce = useReducedMotion()
  const baseX = useMotionValue(0)
  const { scrollY } = useScroll()
  const velocity = useVelocity(scrollY)
  const smooth = useSpring(velocity, { damping: 50, stiffness: 400 })
  const factor = useTransform(smooth, [0, 1000], [0, 5], { clamp: false })
  const skew = useTransform(smooth, [-2000, 0, 2000], [12, 0, -12])
  const x = useTransform(baseX, (v) => `${wrap(-25, 0, v)}%`)
  const dir = useRef(1)

  useAnimationFrame((_, delta) => {
    if (reduce) return
    let move = dir.current * baseVelocity * (delta / 1000)
    const f = factor.get()
    if (f < 0) dir.current = -1
    else if (f > 0) dir.current = 1
    move += dir.current * move * f
    baseX.set(baseX.get() + move)
  })

  const line = (
    <span className="flex items-center shrink-0">
      {words.map((w, i) => (
        <span key={i} className="flex items-center">
          <span
            className={`px-6 md:px-10 font-display font-extrabold tracking-[-0.05em] uppercase text-[clamp(3rem,11vw,9.5rem)] leading-none ${outline ? 'text-transparent' : 'text-ink'}`}
            style={outline ? { WebkitTextStroke: '2px #121210' } : undefined}
          >
            {w}
          </span>
          <span className="text-signal text-[clamp(2rem,6vw,5rem)] leading-none">✦</span>
        </span>
      ))}
    </span>
  )

  return (
    <div className="overflow-hidden whitespace-nowrap flex">
      <motion.div className="flex" style={{ x, skewX: skew }}>
        {line}{line}{line}{line}
      </motion.div>
    </div>
  )
}

export function VelocityMarquee() {
  return (
    <section aria-label="Ship it, guard it, record it, roll it back" className="py-16 md:py-24 border-y-2 border-ink bg-paper-2 select-none">
      <VelocityRow words={['Ship it', 'Guard it', 'Record it', 'Roll it back']} baseVelocity={-3} />
      <div className="h-2 md:h-4" />
      <VelocityRow words={['Zero pages', 'Zero YAML', 'Zero downtime', 'One server']} baseVelocity={3} outline />
    </section>
  )
}

function TiltCard({ children, className = '', dark = false }) {
  const reduce = useReducedMotion()
  const ref = useRef(null)
  const rx = useSpring(0, { stiffness: 200, damping: 18 })
  const ry = useSpring(0, { stiffness: 200, damping: 18 })
  const [spot, setSpot] = useState({ x: 50, y: 50, on: false })

  const move = (e) => {
    if (reduce) return
    const r = ref.current.getBoundingClientRect()
    const px = (e.clientX - r.left) / r.width
    const py = (e.clientY - r.top) / r.height
    ry.set((px - 0.5) * 14)
    rx.set(-(py - 0.5) * 14)
    setSpot({ x: px * 100, y: py * 100, on: true })
  }
  const leave = () => {
    rx.set(0)
    ry.set(0)
    setSpot((s) => ({ ...s, on: false }))
  }

  return (
    <div style={{ perspective: 900 }} className="h-full">
      <motion.div
        ref={ref}
        onPointerMove={move}
        onPointerLeave={leave}
        style={{ rotateX: rx, rotateY: ry, transformStyle: 'preserve-3d' }}
        className={`relative h-full rounded-2xl border-2 border-ink p-6 overflow-hidden ${dark ? 'bg-ink text-paper shadow-[6px_6px_0_0_#FF4F00]' : 'bg-card text-ink shadow-hard'} ${className}`}
      >
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none transition-opacity duration-300"
          style={{
            opacity: spot.on ? 1 : 0,
            background: `radial-gradient(260px circle at ${spot.x}% ${spot.y}%, rgba(255,79,0,${dark ? 0.28 : 0.16}), transparent 70%)`,
          }}
        />
        <div className="relative" style={{ transform: 'translateZ(30px)' }}>{children}</div>
      </motion.div>
    </div>
  )
}

function CardHead({ icon: Icon, aws, name, dark }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className={`grid place-items-center w-11 h-11 rounded-xl border-2 ${dark ? 'border-paper/60 bg-paper/10' : 'border-ink bg-paper'}`}>
        <Icon className="w-5 h-5" />
      </span>
      <span className={`label-mono text-[10px] px-2 py-1 rounded-md ${dark ? 'bg-paper/10 text-paper/70' : 'bg-paper-2 text-mute'}`}>
        like AWS {aws}
      </span>
    </div>
  )
}

const useTick = (ms, active = true) => {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setN((v) => v + 1), ms)
    return () => clearInterval(t)
  }, [ms, active])
  return n
}

function RolesDemo() {
  const n = useTick(1400)
  const people = ['F', 'M', 'R', 'T', 'A', 'K']
  const roles = [
    ['owner', 'bg-signal text-white'],
    ['developer', 'bg-ink text-paper'],
    ['viewer', 'bg-paper-2 text-ink'],
  ]
  return (
    <div className="mt-6 grid grid-cols-3 gap-2">
      {people.map((p, i) => {
        const [role, cls] = i === 0 ? roles[0] : roles[1 + ((i + n) % 2)]
        return (
          <div key={p} className="flex items-center gap-2 rounded-lg border border-line bg-paper px-2 py-1.5">
            <span className="grid place-items-center w-6 h-6 rounded-full bg-ink text-paper text-[11px] font-bold">{p}</span>
            <motion.span key={role} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={`text-[10px] font-mono px-1.5 rounded ${cls}`}>
              {role}
            </motion.span>
          </div>
        )
      })}
    </div>
  )
}

function KeysDemo() {
  const n = useTick(2600)
  return (
    <div className="mt-6 flex items-center gap-4">
      <motion.span
        key={n}
        initial={{ rotate: 0 }}
        animate={{ rotate: 360 }}
        transition={{ duration: 0.9, ease }}
        className="grid place-items-center w-14 h-14 rounded-full border-2 border-dashed border-signal text-signal"
      >
        <RotateCw className="w-6 h-6" />
      </motion.span>
      <div className="font-mono text-sm">
        <div className="text-paper/60">master key</div>
        <motion.div key={`v${n}`} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} className="text-2xl font-bold">
          v{n + 1}
        </motion.div>
        <div className="text-paper/60 text-xs">data keys re-wrapped · 0 secrets lost</div>
      </div>
    </div>
  )
}

const TRAIL = [
  ['maria', 'app.deploy', 'api', 'ok'],
  ['tom', 'app.env.read', 'api', 'denied'],
  ['raj', 'app.rollback', 'web', 'ok'],
  ['you', 'members.invite', '—', 'ok'],
  ['tom', 'app.deploy', 'web', 'denied'],
  ['maria', 'key.rotate', '—', 'ok'],
]

function TrailDemo() {
  const n = useTick(1500)
  const rows = [0, 1, 2, 3].map((i) => TRAIL[(n + i) % TRAIL.length])
  return (
    <div className="mt-6 rounded-lg border border-line bg-paper overflow-hidden font-mono text-[11px]">
      {rows.map(([who, what, app, res], i) => (
        <motion.div
          key={`${n}-${i}`}
          initial={i === 0 ? { opacity: 0, backgroundColor: 'rgba(255,79,0,0.2)' } : false}
          animate={{ opacity: 1, backgroundColor: 'rgba(255,79,0,0)' }}
          transition={{ duration: 0.8 }}
          className="grid grid-cols-[3.5rem_1fr_2.5rem_3.5rem] gap-2 px-3 py-1.5 border-b border-line last:border-0"
        >
          <span className="font-bold">{who}</span>
          <span className="truncate text-ink-2">{what}</span>
          <span className="text-mute">{app}</span>
          <span className={res === 'ok' ? 'text-go' : 'text-signal font-bold'}>{res}</span>
        </motion.div>
      ))}
    </div>
  )
}

const LOGS = [
  ['info', 'pipeline', 'build api@a41f2c ok in 38s'],
  ['warn', 'nginx', 'upstream web slow: 840ms'],
  ['info', 'docker', 'container api-green started'],
  ['error', 'app:worker', 'ECONNRESET redis:6379'],
  ['info', 'sentinel', 'health check api ok (200)'],
  ['info', 'docker', 'container api-blue stopped'],
]

function LogsDemo() {
  const n = useTick(900)
  const lines = [0, 1, 2, 3, 4].map((i) => LOGS[(n + i) % LOGS.length])
  const tone = { info: 'text-paper/60', warn: 'text-warn', error: 'text-signal' }
  return (
    <div className="mt-6 rounded-lg bg-black/40 border border-paper/15 p-3 font-mono text-[11px] leading-relaxed h-[124px] overflow-hidden">
      {lines.map(([lvl, src, msg], i) => (
        <motion.div key={`${n}-${i}`} initial={i === 4 ? { opacity: 0, x: -8 } : false} animate={{ opacity: 1, x: 0 }} className="truncate">
          <span className={tone[lvl]}>{lvl.padEnd(5, ' ')}</span> <span className="text-sky-300">{src}</span> <span className="text-paper/85">{msg}</span>
        </motion.div>
      ))}
      <span className="inline-block w-2 h-3 bg-signal animate-blink align-middle" />
    </div>
  )
}

function AuditDemo() {
  const ref = useRef(null)
  const inView = useInView(ref, { once: false, margin: '-60px' })
  const n = useTick(4200, inView)
  const target = [64, 82, 91][n % 3]
  const r = 34
  const c = 2 * Math.PI * r
  return (
    <div ref={ref} className="mt-6 flex items-center gap-5">
      <svg width="88" height="88" viewBox="0 0 88 88" className="-rotate-90 shrink-0">
        <circle cx="44" cy="44" r={r} fill="none" stroke="#D8D1BF" strokeWidth="8" />
        <motion.circle
          cx="44" cy="44" r={r} fill="none" stroke={target > 85 ? '#13804A' : '#FF4F00'} strokeWidth="8" strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: inView ? c * (1 - target / 100) : c }}
          transition={{ duration: 1.4, ease }}
        />
      </svg>
      <div>
        <div className="font-display text-4xl font-extrabold tracking-tight">{target}<span className="text-mute text-lg">/100</span></div>
        <div className="mt-1 text-xs font-mono text-ink-2">{target > 85 ? '✓ fixes applied, rescan clean' : '✗ 2 apps run as root · see fix'}</div>
      </div>
    </div>
  )
}

function SplitDemo() {
  const n = useTick(1800)
  const steps = [0, 10, 50, 100]
  const green = steps[n % steps.length]
  return (
    <div className="mt-6">
      <div className="flex h-9 rounded-lg border-2 border-ink overflow-hidden font-mono text-[11px] font-bold">
        <motion.div animate={{ width: `${100 - green}%` }} transition={{ duration: 0.8, ease }} className="bg-sky text-white grid place-items-center overflow-hidden whitespace-nowrap">
          {100 - green > 8 && `blue ${100 - green}%`}
        </motion.div>
        <motion.div animate={{ width: `${green}%` }} transition={{ duration: 0.8, ease }} className="bg-go text-white grid place-items-center overflow-hidden whitespace-nowrap">
          {green > 8 && `green ${green}%`}
        </motion.div>
      </div>
      <div className="mt-2 flex justify-between font-mono text-[10px] text-mute">
        {steps.map((s) => (
          <span key={s} className={s === green ? 'text-ink font-bold' : ''}>{s}%</span>
        ))}
      </div>
    </div>
  )
}

function TunnelDemo() {
  const n = useTick(3000)
  const subs = ['quiet-otter-lake', 'brave-cedar-mint', 'amber-fox-ridge']
  return (
    <div className="mt-6 flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="relative inline-flex w-12 h-7 rounded-full bg-go border-2 border-ink">
          <motion.span layout className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-white border-2 border-ink" />
        </span>
        <span className="font-mono text-xs text-ink-2">public URL on · no open ports</span>
      </div>
      <motion.div key={n} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="rounded-lg border border-line bg-paper px-3 py-2 font-mono text-[12px] truncate">
        https://<span className="text-signal font-bold">{subs[n % subs.length]}</span>.trycloudflare.com
      </motion.div>
    </div>
  )
}

function MetricsDemo() {
  const n = useTick(1600)
  const rows = [['cpu', [18, 34, 27, 61, 22][n % 5]], ['memory', [52, 55, 58, 54, 57][n % 5]], ['disk', 41]]
  return (
    <div className="mt-6 grid gap-2.5 font-mono text-[11px]">
      {rows.map(([label, v]) => (
        <div key={label} className="grid grid-cols-[4rem_1fr_2.5rem] items-center gap-3">
          <span className="text-paper/60">{label}</span>
          <span className="h-2 rounded-full bg-paper/15 overflow-hidden">
            <motion.span animate={{ width: `${v}%` }} transition={{ duration: 0.8, ease }} className={`block h-full rounded-full ${v > 60 ? 'bg-warn' : 'bg-go'}`} />
          </span>
          <span className="text-right text-paper/85">{v}%</span>
        </div>
      ))}
      <div className="mt-1 text-paper/60">4 containers · 1 deploy running</div>
    </div>
  )
}

function DrillDemo() {
  const n = useTick(1100)
  const steps = ['kill api container', 'crash detected', 'rolled back', 'healthy again']
  const at = n % (steps.length + 2)
  return (
    <div className="mt-6 grid gap-1.5 font-mono text-[11px]">
      {steps.map((st, i) => (
        <div key={st} className={`flex items-center gap-2 ${i < at ? 'text-ink' : 'text-mute'}`}>
          <span className={`grid place-items-center w-4 h-4 rounded-full border-2 ${i < at ? 'border-go bg-go' : 'border-line'}`} />
          {st}
        </div>
      ))}
      <div className="mt-1 text-ink-2">recovered in <span className="font-bold text-ink">{at >= steps.length ? '4.1s' : '…'}</span></div>
    </div>
  )
}

function StatusDemo() {
  const n = useTick(2400)
  const bars = Array.from({ length: 24 }, (_, i) => (i === 17 && n % 2 ? 'bg-warn' : 'bg-go'))
  return (
    <div className="mt-6 grid gap-2">
      <div className="flex items-center gap-2 font-mono text-xs"><span className="w-2.5 h-2.5 rounded-full bg-go" /> storefront · all systems up</div>
      <div className="flex gap-[3px]">
        {bars.map((c, i) => <span key={i} className={`h-7 flex-1 rounded-sm ${c}`} />)}
      </div>
      <div className="flex justify-between font-mono text-[10px] text-mute"><span>24h ago</span><span>now</span></div>
    </div>
  )
}

const CARDS = [
  { icon: Users, aws: 'IAM', name: 'Roles & invites', text: 'Owner, Developer, Viewer. One invite link each. Viewers never see a secret.', Demo: RolesDemo, span: 'md:col-span-2' },
  { icon: KeyRound, aws: 'KMS', name: 'Key manager', text: 'Envelope encryption: a data key per secret, wrapped by a master key you can rotate.', Demo: KeysDemo, dark: true },
  { icon: ScrollText, aws: 'CloudTrail', name: 'Activity trail', text: 'Who did what, to which app, from which IP. Denied attempts too. Tamper-evident.', Demo: TrailDemo },
  { icon: Terminal, aws: 'CloudWatch', name: 'Node logs', text: 'Sentinel, pipeline, nginx and Docker in one searchable live tail.', Demo: LogsDemo, dark: true },
  { icon: ShieldCheck, aws: 'Trusted Advisor', name: 'Security audit', text: 'One button checks the server and every app. Score out of 100, a fix for each miss.', Demo: AuditDemo },
  { icon: GitBranch, aws: 'CodeDeploy', name: 'Blue-green & canary', text: 'Shift traffic 10 → 50 → 100%. Auto-abort on errors, instant switch back.', Demo: SplitDemo, span: 'md:col-span-2' },
  { icon: Globe, aws: 'CloudFront', name: 'Free public URL', text: 'Flip a switch, get an HTTPS link through a Cloudflare tunnel. No domain needed.', Demo: TunnelDemo },
  { icon: Activity, aws: 'CloudWatch metrics', name: 'Monitoring', text: 'CPU, memory, disk and load for the server, usage per container, and which apps need attention.', Demo: MetricsDemo, dark: true },
  { icon: FlaskConical, aws: 'Fault Injection', name: 'Recovery drills', text: 'Kill an app on purpose and time how long it takes to come back. Quarantine it in one click if it looks compromised.', Demo: DrillDemo },
  { icon: Radio, aws: 'Health Dashboard', name: 'Public status page', text: 'One switch gives each app a status page: uptime and recent incidents, never logs or secrets.', Demo: StatusDemo },
]

export function ControlTower() {
  return (
    <section id="control-tower" className="relative py-28 md:py-36 overflow-hidden">
      <div aria-hidden="true" className="absolute -top-40 -right-40 w-[520px] h-[520px] rounded-full border-2 border-dashed border-line animate-[radar_60s_linear_infinite]" />
      <div aria-hidden="true" className="absolute -top-20 -right-20 w-[360px] h-[360px] rounded-full border border-line" />
      <div className="relative max-w-7xl mx-auto px-5 md:px-8">
        <SectionHead
          code="§ 09"
          label="Control tower"
          title={<>Your own little cloud console. <span className="text-signal">On one server.</span></>}
          kicker="The parts of AWS a small team actually uses, rebuilt small and self-hosted. Hover a card: every one of these is a real screen in Sentinel."
        />
        <div className="mt-16 grid grid-cols-1 md:grid-cols-3 gap-6">
          {CARDS.map(({ icon, aws, name, text, Demo, dark, span }, i) => (
            <Reveal key={name} delay={0.05 * (i % 3)} className={span || ''}>
              <TiltCard dark={dark}>
                <CardHead icon={icon} aws={aws} name={name} dark={dark} />
                <h3 className="mt-5 font-display text-2xl font-extrabold tracking-[-0.03em]">{name}</h3>
                <p className={`mt-2 text-[15px] leading-relaxed ${dark ? 'text-paper/70' : 'text-ink-2'}`}>{text}</p>
                <Demo />
              </TiltCard>
            </Reveal>
          ))}
        </div>
        <Reveal delay={0.1}>
          <p className="mt-10 label-mono text-mute">
            Honest note: single server, software KMS (not an HSM), quick-tunnel URLs change on restart.
          </p>
        </Reveal>
      </div>
    </section>
  )
}
