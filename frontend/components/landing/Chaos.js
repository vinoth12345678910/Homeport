import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, RotateCcw, Skull, X } from 'lucide-react'


const CrashCtx = createContext({ phase: 'idle', phaseRef: { current: 'idle' }, trigger: () => {} })
export const useCrash = () => useContext(CrashCtx)

const DOWN_MS = 2200
const RECOVER_MS = 2600

function useSfx() {
  const ctxRef = useRef(null)
  const get = () => {
    if (typeof window === 'undefined') return null
    if (!ctxRef.current) {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return null
      ctxRef.current = new AC()
    }
    return ctxRef.current
  }
  const tone = (freq, start, dur, type = 'square', vol = 0.04, slideTo) => {
    const ac = get()
    if (!ac) return
    const t = ac.currentTime + start
    const o = ac.createOscillator()
    const g = ac.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, t)
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(vol, t + 0.02)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(g).connect(ac.destination)
    o.start(t)
    o.stop(t + dur + 0.05)
  }
  return {
    alarm() {
      for (let i = 0; i < 4; i++) {
        tone(880, i * 0.5, 0.22, 'square', 0.035)
        tone(660, i * 0.5 + 0.25, 0.22, 'square', 0.035)
      }
      tone(120, 0, 0.6, 'sawtooth', 0.05, 40)
    },
    recover() {
      tone(523, 0, 0.12, 'sine', 0.06)
      tone(659, 0.1, 0.12, 'sine', 0.06)
      tone(784, 0.2, 0.3, 'sine', 0.06)
    },
  }
}

export function CrashProvider({ children }) {
  const [phase, setPhase] = useState('idle')
  const [stats, setStats] = useState(null)
  const phaseRef = useRef('idle')
  const timers = useRef([])
  const sfx = useSfx()

  const set = (p) => {
    phaseRef.current = p
    setPhase(p)
  }

  const trigger = useCallback(() => {
    if (phaseRef.current === 'down' || phaseRef.current === 'recover') return
    timers.current.forEach(clearTimeout)
    const started = performance.now()
    const id = 'aut_' + Math.random().toString(16).slice(2, 6)
    set('down')
    sfx.alarm()
    timers.current = [
      setTimeout(() => set('recover'), DOWN_MS),
      setTimeout(() => {
        set('restored')
        sfx.recover()
        setStats({ ms: performance.now() - started, id })
      }, DOWN_MS + RECOVER_MS),
      setTimeout(() => set('idle'), DOWN_MS + RECOVER_MS + 7000),
    ]
  }, [])

  const dismiss = () => {
    timers.current.forEach(clearTimeout)
    set('idle')
  }

  useEffect(() => () => timers.current.forEach(clearTimeout), [])

  useEffect(() => {
    const busy = phase === 'down' || phase === 'recover'
    document.documentElement.style.overflow = busy ? 'hidden' : ''
  }, [phase])

  return (
    <CrashCtx.Provider value={{ phase, phaseRef, trigger }}>
      <div className={phase === 'down' ? 'animate-quake' : ''}>{children}</div>
      <CrashOverlay phase={phase} />
      <RecoveredToast show={phase === 'restored'} stats={stats} onAgain={trigger} onClose={dismiss} />
    </CrashCtx.Provider>
  )
}


export function BreakButton() {
  const { trigger, phase } = useCrash()
  const busy = phase === 'down' || phase === 'recover'
  return (
    <button
      type="button"
      onClick={trigger}
      disabled={busy}
      className="group relative inline-flex items-center gap-3 rounded-full border-2 border-ink bg-paper pl-2 pr-5 py-2 font-semibold text-ink shadow-hard-sm hover:-translate-x-0.5 hover:-translate-y-0.5 hover:shadow-[5px_5px_0_0_#FF4F00] active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all cursor-pointer disabled:opacity-60"
    >
      <span className="relative grid place-items-center w-9 h-9 rounded-full bg-signal text-white">
        <span className="absolute inset-0 rounded-full bg-signal animate-ping opacity-40" />
        <Skull className="relative w-4.5 h-4.5" strokeWidth={2.4} />
      </span>
      <span className="text-[15px]">Break production</span>
      <span className="label-mono !text-[9.5px] text-mute group-hover:text-signal transition-colors">go on, try it</span>
    </button>
  )
}

export function BigRedButton({ innerRef }) {
  const { trigger, phase } = useCrash()
  const busy = phase === 'down' || phase === 'recover'
  return (
    <div ref={innerRef} className="relative grid place-items-center w-[230px] h-[230px] sm:w-[260px] sm:h-[260px] shrink-0 group">
      <svg viewBox="0 0 200 200" className="absolute inset-0 w-full h-full animate-[radar_18s_linear_infinite] group-hover:animate-[radar_3s_linear_infinite]" aria-hidden="true">
        <defs>
          <path id="ring" d="M100,100 m-86,0 a86,86 0 1,1 172,0 a86,86 0 1,1 -172,0" />
        </defs>
        <text className="font-mono" fontSize="10.5" fontWeight="700" letterSpacing="3.2" fill="#F4F0E6" fillOpacity="0.55">
          <textPath href="#ring">DO NOT PRESS · SERIOUSLY · OK FINE · PRESS IT · DO NOT PRESS · SERIOUSLY ·</textPath>
        </text>
      </svg>
      <div className="absolute inset-[15%] rounded-full hazard opacity-90 [mask:radial-gradient(circle,transparent_62%,#000_63%)]" aria-hidden="true" />
      <span className="absolute inset-[24%] rounded-full bg-signal/40 animate-ping" aria-hidden="true" />
      <button
        type="button"
        onClick={trigger}
        disabled={busy}
        aria-label="Break production: stage a crash and watch Sentinel recover"
        className="relative w-[52%] h-[52%] rounded-full cursor-pointer border-[3px] border-ink
          bg-[radial-gradient(circle_at_35%_30%,#FF8A4C_0%,#FF4F00_45%,#B83300_100%)]
          shadow-[0_10px_0_0_#7A2200,0_18px_40px_-6px_rgba(255,79,0,0.65)]
          hover:shadow-[0_12px_0_0_#7A2200,0_24px_60px_-4px_rgba(255,79,0,0.85)] hover:-translate-y-0.5
          active:translate-y-[9px] active:shadow-[0_1px_0_0_#7A2200,0_6px_20px_-6px_rgba(255,79,0,0.6)]
          transition-all duration-100 disabled:opacity-70"
      >
        <span className="absolute inset-[10%] rounded-full bg-[radial-gradient(circle_at_40%_25%,rgba(255,255,255,0.45),transparent_55%)]" aria-hidden="true" />
        <span className="relative block font-display font-extrabold text-white leading-[0.85] tracking-[-0.04em] text-[22px] sm:text-[25px] drop-shadow-[0_2px_0_rgba(0,0,0,0.25)]">
          BREAK<br />PROD
        </span>
      </button>
    </div>
  )
}


const ERRORS = [
  'GET /checkout 502 Bad Gateway',
  'Error: connect ECONNREFUSED 10.0.0.12:5432',
  'FATAL: JavaScript heap out of memory',
  'upstream prematurely closed connection',
  'container api exited with code 137',
  'OOMKilled=true restart 1/5',
  'GET /api/cart 503 Service Unavailable',
  'health check failed: timeout after 5000ms',
  'container api exited with code 137',
  'restart 2/5 … crash loop detected',
  'GET / 502 Bad Gateway',
  'POST /api/pay 504 Gateway Timeout',
]

const STEPS = [
  'Crash detected · exit 137 · OOMKilled',
  'Flight recorder: autopsy saved (200 log lines, memory, diff)',
  'Last healthy version found: v42 (warm standby)',
  'Traffic switched → v42',
  'Alert sent → #ops with one-click rollback',
]

function GlitchText({ children }) {
  return (
    <span className="relative inline-block">
      <span className="relative z-10">{children}</span>
      <span aria-hidden="true" className="absolute inset-0 text-sky mix-blend-multiply animate-glitch-a">{children}</span>
      <span aria-hidden="true" className="absolute inset-0 text-ink/70 animate-glitch-b">{children}</span>
    </span>
  )
}

function Flatline() {
  return (
    <svg viewBox="0 0 1200 160" preserveAspectRatio="none" className="w-full h-28" aria-hidden="true">
      <motion.path
        d="M0 80 L180 80 L200 40 L215 130 L230 10 L250 150 L270 80 L420 80 L440 60 L455 100 L470 80 L1200 80"
        fill="none"
        stroke="#121210"
        strokeWidth="5"
        strokeLinejoin="round"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 1.4, ease: 'linear' }}
      />
    </svg>
  )
}

function Down() {
  return (
    <motion.div
      key="down"
      className="fixed inset-0 z-[200] overflow-hidden bg-signal text-ink"
      initial={{ opacity: 0 }}
      animate={{ opacity: [0, 1, 0.6, 1, 0.85, 1] }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.5, times: [0, 0.15, 0.3, 0.45, 0.6, 1] }}
    >
      <div className="absolute inset-0 pointer-events-none opacity-30" style={{ backgroundImage: 'repeating-linear-gradient(0deg, rgba(0,0,0,0.25) 0 2px, transparent 2px 5px)' }} />

      {['top-[9%] -rotate-3', 'bottom-[12%] rotate-2'].map((pos, i) => (
        <div key={pos} className={`absolute -left-20 -right-20 ${pos} hazard h-12 border-y-4 border-ink overflow-hidden`}>
          <div className={`flex w-max h-full items-center ${i ? 'animate-marquee-rev' : 'animate-marquee-fast'}`}>
            {Array.from({ length: 16 }).map((_, k) => (
              <span key={k} className="mx-6 px-3 bg-ink text-signal label-mono !text-[13px] font-bold">Production down</span>
            ))}
          </div>
        </div>
      ))}

      <div className="absolute inset-0 pointer-events-none">
        {ERRORS.map((e, i) => (
          <motion.div
            key={i}
            className="absolute font-mono text-[13px] md:text-[15px] font-semibold text-ink/80 whitespace-nowrap"
            style={{ left: `${(i * 37) % 85}%`, top: `${18 + ((i * 53) % 62)}%` }}
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: [0, 1, 1, 0.4], x: 0 }}
            transition={{ delay: 0.08 * i, duration: 1.6 }}
          >
            <X className="inline w-3.5 h-3.5 mr-1.5 -mt-0.5" strokeWidth={3} />
            {e}
          </motion.div>
        ))}
      </div>

      <div className="relative h-full flex flex-col items-center justify-center px-6 text-center">
        <motion.div
          initial={{ scale: 1.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 300, damping: 14 }}
          className="font-display font-extrabold tracking-[-0.06em] leading-[0.82] text-[clamp(3.5rem,13vw,13rem)] text-ink"
        >
          <GlitchText>PRODUCTION</GlitchText>
          <br />
          <GlitchText>IS DOWN.</GlitchText>
        </motion.div>
        <div className="w-full max-w-5xl mt-4">
          <Flatline />
        </div>
        <div className="label-mono font-bold text-ink">api · v43 · 0 healthy instances</div>
      </div>
    </motion.div>
  )
}

function Recover() {
  return (
    <motion.div
      key="recover"
      className="fixed inset-0 z-[200] overflow-hidden ink-grid text-paper"
      initial={{ clipPath: 'circle(0% at 50% 50%)' }}
      animate={{ clipPath: 'circle(150% at 50% 50%)' }}
      exit={{ clipPath: 'circle(0% at 50% 50%)' }}
      transition={{ duration: 0.6, ease: [0.65, 0, 0.35, 1] }}
    >
      <div aria-hidden="true" className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[140vmax] h-[140vmax] rounded-full">
        <div className="absolute inset-0 rounded-full animate-radar-fast" style={{ background: 'conic-gradient(from 0deg, transparent 0deg, transparent 290deg, rgba(255,79,0,0.45) 360deg)' }} />
        {[12, 24, 36, 48].map((r) => (
          <div key={r} className="absolute rounded-full border border-paper/10" style={{ inset: `${r}%` }} />
        ))}
      </div>

      <div className="relative h-full flex flex-col items-center justify-center px-6">
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }} className="label-mono text-signal font-bold">
          Sentinel has the controls
        </motion.div>
        <motion.h2
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.25, duration: 0.5 }}
          className="mt-4 font-display font-extrabold tracking-[-0.05em] leading-[0.9] text-center text-[clamp(2.8rem,8vw,7rem)]"
        >
          Rolling back<span className="text-signal animate-blink">_</span>
        </motion.h2>
        <div className="mt-10 w-full max-w-xl rounded-2xl border-2 border-paper/25 bg-ink/80 backdrop-blur p-5 font-mono text-[13.5px] md:text-[15px]">
          {STEPS.map((s, i) => (
            <motion.div
              key={s}
              initial={{ opacity: 0, x: -14 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.45 + i * 0.36, duration: 0.25 }}
              className="flex items-center gap-3 py-1.5"
            >
              <motion.span
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ delay: 0.6 + i * 0.36, type: 'spring', stiffness: 500, damping: 15 }}
                className={`grid place-items-center w-5 h-5 rounded-full shrink-0 ${i === 0 ? 'bg-signal' : 'bg-go'}`}
              >
                {i === 0 ? <X className="w-3 h-3" strokeWidth={3.5} /> : <Check className="w-3 h-3" strokeWidth={3.5} />}
              </motion.span>
              <span className="text-paper/90">{s}</span>
            </motion.div>
          ))}
        </div>
      </div>
    </motion.div>
  )
}

function CrashOverlay({ phase }) {
  return (
    <AnimatePresence mode="wait">
      {phase === 'down' && <Down />}
      {phase === 'recover' && <Recover />}
    </AnimatePresence>
  )
}


function RecoveredToast({ show, stats, onAgain, onClose }) {
  return (
    <AnimatePresence>
      {show && stats && (
        <motion.div
          initial={{ y: 120, opacity: 0, rotate: -4 }}
          animate={{ y: 0, opacity: 1, rotate: 0 }}
          exit={{ y: 120, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 260, damping: 20 }}
          className="fixed z-[210] bottom-5 left-5 right-5 sm:right-auto sm:w-[420px] panel !bg-card overflow-hidden"
          role="status"
        >
          <div className="flex items-center justify-between px-4 py-2.5 bg-go text-white border-b-2 border-ink">
            <span className="label-mono font-bold">Recovered</span>
            <button type="button" onClick={onClose} aria-label="Dismiss" className="cursor-pointer opacity-80 hover:opacity-100">
              <X className="w-4 h-4" strokeWidth={3} />
            </button>
          </div>
          <div className="p-5">
            <div className="font-display text-[40px] font-extrabold tracking-[-0.04em] leading-none">
              Back up in {(stats.ms / 1000).toFixed(1)}s.
            </div>
            <p className="mt-2 text-[14.5px] text-ink-2">
              Nobody had to wake up. Autopsy <span className="font-mono font-semibold text-ink">{stats.id}</span> is saved and #ops has the link.
            </p>
            <div className="mt-4 flex items-center gap-3">
              <button type="button" onClick={onAgain} className="btn-ink !py-2 !px-4 !text-[14px] cursor-pointer">
                <RotateCcw className="w-4 h-4" /> Break it again
              </button>
              <a href="#recorder" onClick={onClose} className="text-[14px] font-semibold text-ink underline decoration-signal decoration-2 underline-offset-4">
                See the black box
              </a>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
