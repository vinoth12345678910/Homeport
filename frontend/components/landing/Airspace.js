import { useCallback, useEffect, useRef, useState } from 'react'
import { ShieldCheck, KeyRound, Flame } from 'lucide-react'
import { SectionHead, Reveal } from './kit'


const SIGNAL = '#FF4F00'
const PAPER = '#F4F0E6'
const GREEN = '#34D17A'
const RED = '#FF3B30'
const CARD = '#1B1B18'

const TRAVEL = 2.0
const LAND = 1.7
const BOUNCE = 1.2
const SWAP = 1.1
const CRASHED = 1.5
const ROLLBACK = 0.9

const THREATS = [
  { tag: 'AKIA4QX7…', reason: 'leaked AWS key' },
  { tag: 'ghp_9fK2…', reason: 'leaked GitHub token' },
  { tag: 'curl | sh', reason: 'pipe to shell' },
  { tag: 'USER root', reason: 'root container' },
  { tag: 'lodash@4.17.11', reason: 'known CVE' },
  { tag: '.env', reason: 'env file committed' },
]
const CRASHES = ['out of memory (exit 137)', 'exit code 1', 'restart loop', 'health check failed']
const APPS = [['api', 14], ['web', 9], ['worker', 3], ['auth', 7], ['billing', 5], ['docs', 21]]


const LAYOUTS = {
  wide: {
    w: 1200, h: 600, axis: 'y', font: 13,
    source: { x: 30, y: 150, w: 200, h: 300 },
    lanes: [{ x: 230, y: 220 }, { x: 230, y: 300 }, { x: 230, y: 380 }],
    shield: { cx: 540, cy: 300, len: 400, thick: 28 },
    cloud: {
      circles: [[764, 287, 129], [910, 218, 150], [1020, 255, 135], [1090, 335, 95]],
      body: { x: 650, y: 255, w: 520, h: 285, r: 100 },
      label: { x: 910, y: 150 },
    },
    slot: { w: 130, h: 66 },
    slots: [[690, 290], [840, 290], [990, 290], [690, 378], [840, 378], [990, 378]],
    box: { x: 830, y: 466, w: 160, h: 40 },
    packet: { w: 124, h: 28 },
  },
  narrow: {
    w: 600, h: 1000, axis: 'x', font: 15,
    source: { x: 60, y: 20, w: 480, h: 110 },
    lanes: [{ x: 150, y: 130 }, { x: 300, y: 130 }, { x: 450, y: 130 }],
    shield: { cx: 300, cy: 340, len: 500, thick: 28 },
    cloud: {
      circles: [[150, 690, 140], [300, 610, 170], [440, 650, 145], [505, 730, 85]],
      body: { x: 20, y: 650, w: 560, h: 320, r: 110 },
      label: { x: 300, y: 545 },
    },
    slot: { w: 230, h: 66 },
    slots: [[60, 668], [310, 668], [60, 752], [310, 752], [60, 836], [310, 836]],
    box: { x: 220, y: 922, w: 160, h: 38 },
    packet: { w: 140, h: 32 },
  },
}

const lerp = (a, b, k) => a + (b - a) * k
const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2)
const quad = (p0, c, p1, k) => ({
  x: (1 - k) * (1 - k) * p0.x + 2 * (1 - k) * k * c.x + k * k * p1.x,
  y: (1 - k) * (1 - k) * p0.y + 2 * (1 - k) * k * c.y + k * k * p1.y,
})
const hex7 = () => Math.floor(Math.random() * 0xfffffff).toString(16).padStart(7, '0')
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)]
const clock = (t) => `T+${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`

function shieldPoint(L, lane) {
  const s = L.shield
  return L.axis === 'y'
    ? { x: s.cx, y: s.cy + (lane.y - s.cy) * 0.7 }
    : { x: s.cx + (lane.x - s.cx) * 0.7, y: s.cy }
}
function slotCenter(L, i) {
  const [x, y] = L.slots[i]
  return { x: x + L.slot.w / 2, y: y + L.slot.h / 2 }
}

function packetPos(L, p, now) {
  const age = now - p.born
  const lane = L.lanes[p.lane]
  const hit = shieldPoint(L, lane)
  if (age < TRAVEL) {
    const c = L.axis === 'y' ? { x: (lane.x + hit.x) / 2, y: lane.y } : { x: lane.x, y: (lane.y + hit.y) / 2 }
    return { ...quad(lane, c, hit, easeInOut(age / TRAVEL)), o: Math.min(1, age * 4) }
  }
  if (p.kind === 'bad') {
    const k = Math.min(1, (age - TRAVEL) / BOUNCE)
    const back = L.axis === 'y' ? { x: -110, y: 90 } : { x: (lane.x - L.shield.cx) * 0.4, y: -110 }
    return { x: hit.x + back.x * k, y: hit.y + back.y * k * k, o: 1 - k, r: -24 * k }
  }
  const k = Math.min(1, (age - TRAVEL) / LAND)
  const to = slotCenter(L, p.slot)
  const c = L.axis === 'y' ? { x: hit.x + 130, y: hit.y } : { x: hit.x, y: hit.y + 130 }
  return { ...quad(hit, c, to, easeInOut(k)), o: k > 0.85 ? (1 - k) / 0.15 : 1, s: k > 0.85 ? 1 - (k - 0.85) * 3 : 1 }
}


function makeWorld() {
  return {
    t: 0, id: 0, packets: [], ripples: [], notes: [], log: [],
    slots: APPS.map(([app, v], i) => ({ i, app, v, status: 'live', since: -10, target: v, reason: '' })),
    stats: { shipped: 0, blocked: 0, recovered: 0 },
    nextSpawn: 0.4, nextCrash: 9, flashUntil: -1, passUntil: -1, boxUntil: -1, autopsies: 0,
  }
}

function say(w, text, tone) {
  w.log = [{ id: ++w.id, t: w.t, text, tone }, ...w.log].slice(0, 6)
}

function spawn(w, kind) {
  const live = w.slots.filter((s) => s.status === 'live')
  const slot = (live.length ? pick(live) : pick(w.slots)).i
  w.packets.push({
    id: ++w.id, kind, born: w.t, lane: Math.floor(Math.random() * 3), slot,
    hash: hex7(), threat: kind === 'bad' ? pick(THREATS) : null, hit: false,
  })
}

function crash(w) {
  const live = w.slots.filter((s) => s.status === 'live')
  if (!live.length) return false
  const s = pick(live)
  s.status = 'crashed'; s.since = w.t; s.reason = pick(CRASHES); s.target = Math.max(1, s.v - 1)
  w.autopsies += 1; w.boxUntil = w.t + 1.6
  say(w, `${s.app} v${s.v} crashed: ${s.reason}. Black box saved.`, 'bad')
  return true
}

function step(w, dt, L, auto) {
  w.t += dt
  const now = w.t
  if (auto && now >= w.nextSpawn) { spawn(w, Math.random() < 0.32 ? 'bad' : 'clean'); w.nextSpawn = now + 1.05 + Math.random() * 0.9 }
  if (auto && now >= w.nextCrash) { crash(w); w.nextCrash = now + 9 + Math.random() * 6 }

  w.packets = w.packets.filter((p) => {
    const age = now - p.born
    if (!p.hit && age >= TRAVEL) {
      p.hit = true
      const at = shieldPoint(L, L.lanes[p.lane])
      if (p.kind === 'bad') {
        w.stats.blocked += 1; w.flashUntil = now + 0.4
        w.ripples.push({ id: ++w.id, ...at, born: now })
        w.notes.push({ id: ++w.id, ...at, born: now, text: `BLOCKED · ${p.threat.reason}` })
        say(w, `Blocked ${p.hash}: ${p.threat.reason} (${p.threat.tag})`, 'bad')
      } else {
        w.passUntil = now + 0.3
        say(w, `${p.hash} passed the guard → ${w.slots[p.slot].app}`, 'ok')
      }
    }
    if (p.kind === 'bad') return age < TRAVEL + BOUNCE
    if (age >= TRAVEL + LAND) {
      const s = w.slots[p.slot]
      if (s.status === 'live') { s.status = 'swapping'; s.since = now; s.target = s.v + 1 }
      w.stats.shipped += 1
      return false
    }
    return true
  })

  for (const s of w.slots) {
    const age = now - s.since
    if (s.status === 'swapping' && age >= SWAP) {
      s.v = s.target; s.status = 'live'; s.since = now
      say(w, `${s.app} v${s.v} live · blue-green swap, zero downtime`, 'ok')
    } else if (s.status === 'crashed' && age >= CRASHED) {
      s.status = 'rolling'; s.since = now
    } else if (s.status === 'rolling' && age >= ROLLBACK) {
      s.v = s.target; s.status = 'live'; s.since = now; w.stats.recovered += 1
      say(w, `${s.app} rolled back to v${s.v} in ${ROLLBACK}s · 0 humans paged`, 'warn')
    }
  }
  w.ripples = w.ripples.filter((r) => now - r.born < 0.8)
  w.notes = w.notes.filter((n) => now - n.born < 1.8)
}


function useLayout() {
  const [wide, setWide] = useState(true)
  useEffect(() => {
    const m = window.matchMedia('(min-width: 900px)')
    const on = () => setWide(m.matches)
    on()
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide ? LAYOUTS.wide : LAYOUTS.narrow
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    const m = window.matchMedia('(prefers-reduced-motion: reduce)')
    const on = () => setReduced(m.matches)
    on()
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return reduced
}


function Cloud({ L }) {
  const { circles, body } = L.cloud
  const shapes = (props) => (
    <>
      {circles.map(([cx, cy, r]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} {...props} />)}
      <rect x={body.x} y={body.y} width={body.w} height={body.h} rx={body.r} {...props} />
    </>
  )
  return (
    <g>
      <g opacity="0.18">{shapes({ fill: 'none', stroke: SIGNAL, strokeWidth: 26 })}</g>
      <g>{shapes({ fill: 'none', stroke: SIGNAL, strokeWidth: 5 })}</g>
      <g>{shapes({ fill: '#141412' })}</g>
      <g>{shapes({ fill: 'url(#air-dots)' })}</g>
    </g>
  )
}

function Shield({ L, now, flash, pass }) {
  const s = L.shield
  const vertical = L.axis === 'y'
  const w = vertical ? s.thick : s.len
  const h = vertical ? s.len : s.thick
  const x = s.cx - w / 2
  const y = s.cy - h / 2
  const scan = (now * 0.55) % 1
  const color = flash ? RED : pass ? GREEN : SIGNAL
  return (
    <g>
      <rect x={x - 10} y={y - 10} width={w + 20} height={h + 20} rx={(Math.min(w, h) + 20) / 2}
        fill="none" stroke={color} strokeOpacity={flash ? 0.55 : 0.2} strokeWidth={flash ? 16 : 10} />
      <rect x={x} y={y} width={w} height={h} rx={Math.min(w, h) / 2}
        fill={color} fillOpacity={flash ? 0.3 : 0.1} stroke={color} strokeWidth="2.5" strokeDasharray="10 6"
        style={{ strokeDashoffset: -now * 30 }} />
      {vertical
        ? <line x1={x + 3} x2={x + w - 3} y1={y + 14 + scan * (h - 28)} y2={y + 14 + scan * (h - 28)} stroke={PAPER} strokeWidth="3" strokeLinecap="round" />
        : <line y1={y + 3} y2={y + h - 3} x1={x + 14 + scan * (w - 28)} x2={x + 14 + scan * (w - 28)} stroke={PAPER} strokeWidth="3" strokeLinecap="round" />}
      <text x={s.cx} y={vertical ? y - 26 : y - 22} textAnchor="middle" className="font-mono" fontSize={L.font} fontWeight="700" letterSpacing="2.5" fill={SIGNAL}>
        PRE-FLIGHT GUARD
      </text>
      <text x={s.cx} y={vertical ? y + h + 40 : y + h + 34} textAnchor="middle" className="font-mono" fontSize={L.font - 2} fill={PAPER} fillOpacity="0.5">
        secrets · Dockerfile · CVEs
      </text>
    </g>
  )
}

function Source({ L }) {
  const s = L.source
  const vertical = L.axis === 'y'
  return (
    <g>
      <rect x={s.x} y={s.y} width={s.w} height={s.h} rx="16" fill={CARD} stroke={PAPER} strokeOpacity="0.25" strokeWidth="2" />
      <text x={s.x + 20} y={s.y + (vertical ? 42 : 46)} className="font-display" fontSize={vertical ? 26 : 30} fontWeight="800" fill={PAPER}>git push</text>
      <text x={s.x + 20} y={s.y + (vertical ? 68 : 76)} className="font-mono" fontSize={L.font - 1} fill={PAPER} fillOpacity="0.55">you/app · main</text>
      {vertical && [0, 1, 2, 3].map((i) => (
        <rect key={i} x={s.x + 20} y={s.y + 100 + i * 22} width={[120, 150, 96, 136][i]} height="8" rx="4" fill={PAPER} fillOpacity="0.1" />
      ))}
      {L.lanes.map((l, i) => (
        <circle key={i} cx={l.x} cy={l.y} r="7" fill={CARD} stroke={SIGNAL} strokeWidth="2.5" />
      ))}
    </g>
  )
}

function Lanes({ L }) {
  return (
    <g fill="none" stroke={PAPER} strokeOpacity="0.14" strokeWidth="2" strokeDasharray="4 8">
      {L.lanes.map((lane, i) => {
        const hit = shieldPoint(L, lane)
        const c = L.axis === 'y' ? { x: (lane.x + hit.x) / 2, y: lane.y } : { x: lane.x, y: (lane.y + hit.y) / 2 }
        return <path key={i} d={`M${lane.x},${lane.y} Q${c.x},${c.y} ${hit.x},${hit.y}`} />
      })}
    </g>
  )
}

const STATUS = {
  live: { color: GREEN, text: '● live' },
  swapping: { color: SIGNAL, text: '⇄ blue-green swap' },
  crashed: { color: RED, text: '✕ crashed' },
  rolling: { color: SIGNAL, text: '↺ rolling back' },
}

function Slot({ L, s, now }) {
  const [x, y] = L.slots[s.i]
  const { w, h } = L.slot
  const st = STATUS[s.status]
  const age = now - s.since
  const shake = s.status === 'crashed' ? Math.sin(now * 70) * 3 * Math.max(0, 1 - age / CRASHED) : 0
  const swapK = s.status === 'swapping' ? Math.min(1, age / SWAP) : 0
  const justLive = s.status === 'live' && age < 0.6
  const f = L.font
  return (
    <g transform={`translate(${x + shake},${y})`}>
      {s.status === 'swapping' && (
        <rect x={lerp(w * 0.55, 0, easeInOut(swapK))} y="0" width={w} height={h} rx="12"
          fill="none" stroke={GREEN} strokeWidth="2.5" strokeDasharray="6 5" opacity={0.3 + swapK * 0.7} />
      )}
      <rect width={w} height={h} rx="12" fill={s.status === 'crashed' ? '#3A1512' : CARD}
        stroke={st.color} strokeWidth={justLive || s.status === 'crashed' ? 3 : 2}
        opacity={s.status === 'swapping' ? 1 - swapK * 0.35 : 1} />
      {justLive && <rect x="-5" y="-5" width={w + 10} height={h + 10} rx="16" fill="none" stroke={GREEN} strokeOpacity={0.6 * (1 - age / 0.6)} strokeWidth="6" />}
      <text x="14" y={h / 2 - 4} className="font-display" fontSize={f + 4} fontWeight="800" fill={PAPER}>{s.app}</text>
      <text x={w - 14} y={h / 2 - 4} textAnchor="end" className="font-mono" fontSize={f} fontWeight="700" fill={PAPER} fillOpacity="0.75">
        v{s.status === 'swapping' ? `${s.v}→${s.target}` : s.v}
      </text>
      <text x="14" y={h / 2 + 18} className="font-mono" fontSize={f - 2} fill={st.color}>{st.text}</text>
    </g>
  )
}

function BlackBox({ L, now, w }) {
  const b = L.box
  const on = now < w.boxUntil
  const pulse = on ? 0.5 + 0.5 * Math.sin(now * 14) : 0
  return (
    <g>
      <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="8" fill={on ? SIGNAL : '#2A1A10'} stroke={SIGNAL} strokeWidth="2" />
      {on && <rect x={b.x - 6} y={b.y - 6} width={b.w + 12} height={b.h + 12} rx="12" fill="none" stroke={SIGNAL} strokeOpacity={pulse} strokeWidth="3" />}
      <text x={b.x + b.w / 2} y={b.y + b.h / 2 + 5} textAnchor="middle" className="font-mono" fontSize={L.font - 2} fontWeight="700"
        letterSpacing="1.5" fill={on ? '#fff' : SIGNAL}>
        BLACK BOX · {w.autopsies}
      </text>
    </g>
  )
}

function Packet({ L, p, now }) {
  const pos = packetPos(L, p, now)
  if (!pos || pos.o <= 0) return null
  const { w, h } = L.packet
  const scanned = p.hit
  const bad = p.kind === 'bad'
  const fill = scanned ? (bad ? RED : GREEN) : PAPER
  const ink = scanned ? '#fff' : '#121210'
  const label = bad ? p.threat.tag : p.hash
  const mark = scanned ? (bad ? '✕ ' : '✓ ') : ''
  return (
    <g transform={`translate(${pos.x},${pos.y}) rotate(${pos.r || 0}) scale(${pos.s || 1})`} opacity={pos.o}>
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} fill={fill} stroke="#121210" strokeWidth="2" />
      <text y={L.font * 0.36} textAnchor="middle" className="font-mono" fontSize={L.font - 1} fontWeight="700" fill={ink}>{mark}{label}</text>
    </g>
  )
}

function Scene({ L, w }) {
  const now = w.t
  const label = L.cloud.label
  return (
    <svg viewBox={`0 0 ${L.w} ${L.h}`} className="block w-full h-auto" role="img"
      aria-label="Animation: commits fly from git push to the Pre-flight Guard. Clean commits pass and land in your cloud with a blue-green swap; commits with leaked keys, root containers or known vulnerabilities bounce off. When a container crashes, the black box records it and Sentinel rolls back.">
      <defs>
        <pattern id="air-dots" width="18" height="18" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1.3" fill={PAPER} fillOpacity="0.09" />
        </pattern>
      </defs>
      <Lanes L={L} />
      <Cloud L={L} />
      <text x={label.x} y={label.y} textAnchor="middle" className="font-mono" fontSize={L.font} fontWeight="700" letterSpacing="2.5" fill={PAPER} fillOpacity="0.85">
        YOUR CLOUD · ONE VPS
      </text>
      <text x={label.x} y={label.y + L.font + 12} textAnchor="middle" className="font-mono" fontSize={L.font - 2} fill={PAPER} fillOpacity="0.45">
        docker · nginx · https
      </text>
      {w.slots.map((s) => <Slot key={s.i} L={L} s={s} now={now} />)}
      <BlackBox L={L} now={now} w={w} />
      <Source L={L} />
      <Shield L={L} now={now} flash={now < w.flashUntil} pass={now < w.passUntil} />
      {w.ripples.map((r) => {
        const k = (now - r.born) / 0.8
        return <circle key={r.id} cx={r.x} cy={r.y} r={12 + k * 80} fill="none" stroke={RED} strokeWidth={4 * (1 - k)} opacity={1 - k} />
      })}
      {w.packets.map((p) => <Packet key={p.id} L={L} p={p} now={now} />)}
      {w.notes.map((n) => {
        const k = (now - n.born) / 1.8
        const dx = L.axis === 'y' ? -34 : 0
        return (
          <text key={n.id} x={n.x + dx} y={n.y - 30 - k * 40} textAnchor={L.axis === 'y' ? 'end' : 'middle'} className="font-mono"
            fontSize={L.font} fontWeight="800" fill={RED} opacity={k < 0.7 ? 1 : (1 - k) / 0.3}>
            {n.text}
          </text>
        )
      })}
    </svg>
  )
}


const TONE = { ok: 'text-[#34D17A]', bad: 'text-[#FF6A5F]', warn: 'text-signal-2', info: 'text-paper/70' }

export function Airspace() {
  const L = useLayout()
  const reduced = useReducedMotion()
  const world = useRef(null)
  if (!world.current) world.current = makeWorld()
  const [, setFrame] = useState(0)
  const box = useRef(null)
  const visible = useRef(false)
  const raf = useRef(0)
  const last = useRef(0)
  const kick = useRef(() => {})

  useEffect(() => {
    const loop = (ts) => {
      const dt = last.current ? Math.min((ts - last.current) / 1000, 0.1) : 0
      last.current = ts
      const w = world.current
      step(w, dt, L, !reduced)
      setFrame((f) => (f + 1) % 1e9)
      const busy = w.packets.length || w.ripples.length || w.notes.length || w.slots.some((s) => s.status !== 'live')
      if (visible.current && !document.hidden && (!reduced || busy)) raf.current = requestAnimationFrame(loop)
      else { raf.current = 0; last.current = 0 }
    }
    const start = () => { if (!raf.current) raf.current = requestAnimationFrame(loop) }
    kick.current = start

    const io = new IntersectionObserver(([e]) => { visible.current = e.isIntersecting; if (e.isIntersecting && !reduced) start() }, { threshold: 0.15 })
    if (box.current) io.observe(box.current)
    const onVis = () => { if (!document.hidden && visible.current && !reduced) start() }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      io.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      cancelAnimationFrame(raf.current); raf.current = 0; last.current = 0
    }
  }, [L, reduced])

  const act = useCallback((what) => {
    const w = world.current
    if (what === 'crash') crash(w)
    else spawn(w, what)
    kick.current()
    setFrame((f) => f + 1)
  }, [])

  const w = world.current
  return (
    <section id="airspace" className="relative py-28 md:py-40 ink-grid text-paper overflow-hidden scroll-mt-24">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8">
        <SectionHead
          dark
          code="§ 08"
          label="Airspace"
          title={<>Your cloud. <span className="text-signal">Guarded</span> at the gate.</>}
          kicker="Every push flies through the Pre-flight Guard before it reaches your server. Clean code lands with a blue-green swap. Leaked keys, root containers and known CVEs bounce off. If something still crashes, the black box records why and the last good version is back in seconds."
        />

        <Reveal delay={0.1}>
          <div ref={box} className="mt-14 rounded-[22px] border-2 border-paper/20 bg-[#0E0E0C] p-3 md:p-6 shadow-[0_30px_80px_-30px_rgba(255,79,0,0.35)]">
            <div className="flex items-center justify-between px-2 pb-3 md:pb-4">
              <span className="label-mono text-paper/60 inline-flex items-center gap-2">
                <span className="relative inline-flex w-2.5 h-2.5">
                  <span className="absolute inset-0 rounded-full bg-[#34D17A] animate-ping opacity-60" />
                  <span className="relative w-2.5 h-2.5 rounded-full bg-[#34D17A]" />
                </span>
                Live simulation
              </span>
              <span className="label-mono text-paper/45 tabular-nums">{clock(w.t)}</span>
            </div>
            <Scene L={L} w={w} />
          </div>
        </Reveal>

        <div className="mt-6 grid lg:grid-cols-[1.1fr_1fr] gap-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 border-2 border-paper/20 rounded-2xl overflow-hidden">
            {[
              [w.stats.shipped, 'commits shipped', 'text-[#34D17A]'],
              [w.stats.blocked, 'blocked at the gate', 'text-[#FF6A5F]'],
              [w.stats.recovered, 'crashes rolled back', 'text-signal'],
              [0, 'humans paged', 'text-paper'],
            ].map(([n, l, c], i) => (
              <div key={l} className={`p-4 md:p-5 border-paper/20 ${i % 2 === 0 ? 'border-r-2' : ''} ${i < 2 ? 'border-b-2 sm:border-b-0' : ''} ${i === 1 ? 'sm:border-r-2' : ''}`}>
                <div className={`font-display text-[40px] md:text-[46px] font-extrabold tracking-[-0.05em] leading-none tabular-nums ${c}`}>{n}</div>
                <div className="mt-2 text-[12.5px] leading-snug text-paper/60">{l}</div>
              </div>
            ))}
          </div>

          <div className="border-2 border-paper/20 rounded-2xl p-4 md:p-5 flex flex-col gap-4">
            <ol className="font-mono text-[12.5px] leading-relaxed space-y-1 min-h-[7.5rem]" aria-label="Simulation events">
              {w.log.length === 0 && <li className="text-paper/40">{reduced ? 'Press a button to send a commit.' : 'Waiting for the first push…'}</li>}
              {w.log.slice(0, 5).map((e) => (
                <li key={e.id} className="flex gap-3">
                  <span className="text-paper/35 tabular-nums shrink-0">{clock(e.t)}</span>
                  <span className={`${TONE[e.tone] || TONE.info} truncate`}>{e.text}</span>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => act('clean')}
                className="inline-flex items-center gap-2 rounded-full border-2 border-[#34D17A] px-4 py-2 text-[14px] font-semibold text-[#34D17A] hover:bg-[#34D17A] hover:text-ink transition-colors">
                <ShieldCheck className="w-4 h-4" /> Ship a clean commit
              </button>
              <button type="button" onClick={() => act('bad')}
                className="inline-flex items-center gap-2 rounded-full border-2 border-[#FF6A5F] px-4 py-2 text-[14px] font-semibold text-[#FF6A5F] hover:bg-[#FF6A5F] hover:text-ink transition-colors">
                <KeyRound className="w-4 h-4" /> Sneak in a secret
              </button>
              <button type="button" onClick={() => act('crash')}
                className="inline-flex items-center gap-2 rounded-full border-2 border-signal px-4 py-2 text-[14px] font-semibold text-signal hover:bg-signal hover:text-white transition-colors">
                <Flame className="w-4 h-4" /> Crash a container
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
