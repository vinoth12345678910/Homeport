import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Check } from 'lucide-react'


const STATIONS = ['Push', 'Guard', 'Build', 'Rollout', 'Live', 'Record', 'Rollback']

const SCRIPT = [
  { st: 0, mode: 'ok', ms: 1300, title: 'Push received', log: 'a3f9c1 · feat: new checkout flow' },
  { st: 1, mode: 'ok', ms: 1500, title: 'Pre-flight scan', log: 'Guard · 0 blocking · 1 warning (USER root)' },
  { st: 2, mode: 'ok', ms: 1600, title: 'Building in isolation', log: 'Image built · mem 1g · cpu 1 · 14.2s' },
  { st: 3, mode: 'ok', ms: 1700, title: 'Rolling out v42', log: 'v42 warming beside v41 · health 3/3' },
  { st: 4, mode: 'ok', ms: 3200, title: 'All systems nominal', log: 'v42 live → storefront.your.cloud' },
  { st: 0, mode: 'ok', ms: 1200, title: 'Push received', log: 'b71e02 · perf: preload everything' },
  { st: 3, mode: 'ok', ms: 1500, title: 'Rolling out v43', log: 'v43 live · v42 kept warm on standby' },
  { st: 5, mode: 'crash', ms: 2600, title: 'Crash detected', log: 'v43 exit 137 · OOMKilled · autopsy saved' },
  { st: 6, mode: 'recovered', ms: 3600, title: 'Recovered on its own', log: 'Rolled back to v42 · alert sent to #ops' },
]

const SAMPLES = 96

function beat(t) {
  const k = t % 22
  const shape = { 0: 0.52, 1: 0.3, 2: 0.96, 3: 0.12, 4: 0.58, 5: 0.5, 9: 0.6, 10: 0.64, 11: 0.58 }
  const base = shape[k] ?? 0.5
  return base + (Math.random() - 0.5) * 0.025
}

function useTelemetry(modeRef) {
  const [pts, setPts] = useState(() => Array.from({ length: SAMPLES }, () => 0.5))
  const t = useRef(0)
  const crashT = useRef(0)
  useEffect(() => {
    const id = setInterval(() => {
      t.current += 1
      const mode = modeRef.current
      let v
      if (mode === 'crash') {
        crashT.current += 1
        v = crashT.current < 7 ? 0.5 + (Math.random() - 0.5) * 0.9 : 0.5
      } else {
        crashT.current = 0
        v = beat(t.current)
      }
      setPts((p) => [...p.slice(1), v])
    }, 55)
    return () => clearInterval(id)
  }, [modeRef])
  return pts
}

function Trace({ pts, mode }) {
  const W = 480
  const H = 120
  const d = pts
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (SAMPLES - 1)) * W).toFixed(1)},${((1 - v) * H).toFixed(1)}`)
    .join(' ')
  const color = mode === 'crash' ? '#FF4F00' : mode === 'recovered' ? '#13804A' : '#121210'
  const last = pts[pts.length - 1]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="none" stroke={color} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={W} cy={(1 - last) * H} r="5" fill={color} />
    </svg>
  )
}

function pad(n) {
  return String(n).padStart(2, '0')
}

export default function FlightDeck() {
  const [step, setStep] = useState(0)
  const [logs, setLogs] = useState([])
  const [clock, setClock] = useState(0)
  const modeRef = useRef('ok')
  const cur = SCRIPT[step]
  modeRef.current = cur.mode
  const pts = useTelemetry(modeRef)

  useEffect(() => {
    setLogs((l) => [{ id: `${step}-${Date.now()}`, ...cur, at: clock }, ...l].slice(0, 4))
    const id = setTimeout(() => setStep((s) => (s + 1) % SCRIPT.length), cur.ms)
    return () => clearTimeout(id)
  }, [step])

  useEffect(() => {
    const id = setInterval(() => setClock((c) => c + 1), 1000)
    return () => clearInterval(id)
  }, [])

  const band =
    cur.mode === 'crash'
      ? 'bg-signal text-white'
      : cur.mode === 'recovered'
        ? 'bg-go text-white'
        : 'bg-ink text-paper'

  return (
    <div className="relative">
      <div className="absolute -top-4 -left-3 z-20 rotate-[-6deg] rounded-md bg-sky px-2.5 py-1 label-mono !text-[10px] font-bold text-white shadow-hard-sm">
        Live simulation
      </div>
      <div className="absolute -bottom-5 -right-4 z-20 rotate-[5deg] hidden sm:flex items-center gap-2 rounded-full border-2 border-ink bg-signal px-3 py-1.5 label-mono !text-[10px] font-bold text-white shadow-hard-sm">
        <span className="w-2 h-2 rounded-full bg-white animate-blink" /> Black box recording
      </div>

      <div className="panel overflow-hidden !shadow-hard-lg">
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b-2 border-ink bg-paper-2">
          <div className="flex items-center gap-2 label-mono font-bold text-ink">
            <span className="w-2 h-2 rounded-full bg-signal animate-blink" />
            Flight deck
          </div>
          <div className="hidden sm:block font-mono text-[12px] text-ink-2 truncate">acme/storefront · main</div>
          <div className="font-mono text-[12px] text-ink tabular-nums">
            T+{pad(Math.floor(clock / 60))}:{pad(clock % 60)}
          </div>
        </div>

        <div className={`relative px-5 py-4 transition-colors duration-300 ${band}`}>
          <div className="label-mono opacity-70">Status</div>
          <AnimatePresence mode="wait">
            <motion.div
              key={cur.title}
              initial={{ y: 14, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -14, opacity: 0 }}
              transition={{ duration: 0.25 }}
              className="font-display text-[28px] sm:text-[34px] font-extrabold tracking-[-0.03em] leading-none mt-1"
            >
              {cur.title}
            </motion.div>
          </AnimatePresence>
          {cur.mode === 'crash' && <div className="absolute inset-x-0 bottom-0 h-1.5 hazard" />}
        </div>

        <div className="relative h-32 border-b-2 border-ink paper-grid-fine bg-card">
          <div className="absolute top-2 left-3 label-mono !text-[10px] text-mute">Health · /api/health</div>
          <div className="absolute top-2 right-3 label-mono !text-[10px] text-mute tabular-nums">
            {cur.mode === 'crash' ? 'no signal' : '200 OK · 42ms'}
          </div>
          <div className="absolute inset-0 pt-6 pb-2">
            <Trace pts={pts} mode={cur.mode} />
          </div>
        </div>

        <div className="grid grid-cols-7 border-b-2 border-ink">
          {STATIONS.map((name, i) => {
            const active = i === cur.st
            const done = i < cur.st
            const crashCell = active && cur.mode === 'crash'
            return (
              <div
                key={name}
                className={`relative flex flex-col items-center justify-center gap-1 py-3 ${i < 6 ? 'border-r border-line' : ''} ${
                  crashCell ? 'bg-signal text-white' : active ? 'bg-ink text-paper' : done ? 'bg-paper-2 text-ink' : 'text-mute'
                } transition-colors duration-300`}
              >
                <span className="grid place-items-center w-5 h-5 rounded-full text-[10px] font-mono font-bold">
                  {done ? <Check className="w-3.5 h-3.5" strokeWidth={3} /> : pad(i + 1)}
                </span>
                <span className="text-[9px] sm:text-[10px] font-mono uppercase tracking-wider">{name}</span>
              </div>
            )
          })}
        </div>

        <div className="px-4 py-3 bg-card min-h-[132px]">
          <AnimatePresence initial={false}>
            {logs.map((l, i) => (
              <motion.div
                key={l.id}
                layout
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1 - i * 0.22, x: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
                className="flex items-baseline gap-3 py-1 font-mono text-[12.5px]"
              >
                <span className="text-mute tabular-nums shrink-0">{pad(Math.floor(l.at / 60))}:{pad(l.at % 60)}</span>
                <span
                  className={`shrink-0 font-bold ${l.mode === 'crash' ? 'text-signal' : l.mode === 'recovered' ? 'text-go' : 'text-ink'}`}
                >
                  {l.mode === 'crash' ? '✕' : l.mode === 'recovered' ? '↺' : '›'}
                </span>
                <span className="text-ink truncate">{l.log}</span>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}
