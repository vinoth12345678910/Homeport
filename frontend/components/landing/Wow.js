import { useEffect, useRef, useState } from 'react'
import { motion, AnimatePresence, useScroll, useTransform, useSpring, useReducedMotion } from 'framer-motion'
import { ease } from './kit'

const BOOT = [
  'scanning commit for leaked keys',
  'checking container runs as non-root',
  'arming black box recorder',
  'locking last good version',
  'clearing airspace',
]

export function BootIntro() {
  const reduce = useReducedMotion()
  const [show, setShow] = useState(false)
  const [pct, setPct] = useState(0)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (reduce) return
    try {
      if (sessionStorage.getItem('sentinel-boot') && !location.search.includes('intro')) return
    } catch {}
    setShow(true)
    document.documentElement.style.overflow = 'hidden'
    const start = performance.now()
    const DUR = 2100
    let raf
    const step = (t) => {
      const p = Math.min(1, (t - start) / DUR)
      setPct(Math.round((1 - Math.pow(1 - p, 3)) * 100))
      if (p < 1) raf = requestAnimationFrame(step)
      else setTimeout(() => setOpen(true), 250)
    }
    raf = requestAnimationFrame(step)
    const skip = () => setOpen(true)
    window.addEventListener('pointerdown', skip)
    window.addEventListener('keydown', skip)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointerdown', skip)
      window.removeEventListener('keydown', skip)
      document.documentElement.style.overflow = ''
    }
  }, [reduce])

  useEffect(() => {
    if (!open) return
    try { sessionStorage.setItem('sentinel-boot', '1') } catch {}
    document.documentElement.style.overflow = ''
    const t = setTimeout(() => setShow(false), 1100)
    return () => clearTimeout(t)
  }, [open])

  if (!show) return null
  const done = Math.floor((pct / 100) * BOOT.length)

  return (
    <div className="fixed inset-0 z-[100] pointer-events-auto" aria-hidden="true">
      <motion.div
        className="absolute inset-x-0 top-0 h-1/2 bg-ink border-b-2 border-signal"
        animate={{ y: open ? '-101%' : 0 }}
        transition={{ duration: 0.9, ease: [0.83, 0, 0.17, 1] }}
      />
      <motion.div
        className="absolute inset-x-0 bottom-0 h-1/2 bg-ink border-t-2 border-signal"
        animate={{ y: open ? '101%' : 0 }}
        transition={{ duration: 0.9, ease: [0.83, 0, 0.17, 1] }}
      />
      <AnimatePresence>
        {!open && (
          <motion.div
            className="absolute inset-0 grid place-items-center text-paper"
            exit={{ opacity: 0, scale: 1.15, filter: 'blur(8px)' }}
            transition={{ duration: 0.35 }}
          >
            <div className="absolute w-[70vmin] h-[70vmin] rounded-full border border-paper/10" />
            <div className="absolute w-[48vmin] h-[48vmin] rounded-full border border-paper/10" />
            <div className="absolute w-[26vmin] h-[26vmin] rounded-full border border-paper/15" />
            <div
              className="absolute w-[70vmin] h-[70vmin] rounded-full animate-radar-fast"
              style={{ background: 'conic-gradient(from 0deg, transparent 0deg, transparent 270deg, rgba(255,79,0,0.45) 360deg)' }}
            />
            <div className="relative text-center px-6">
              <div className="label-mono text-paper/50 !text-[11px]">sentinel · pre-flight</div>
              <div className="mt-3 font-display font-extrabold tracking-[-0.06em] leading-none text-[clamp(5rem,22vw,15rem)] tabular-nums">
                {pct}
                <span className="text-signal">%</span>
              </div>
              <div className="mt-6 mx-auto w-[min(80vw,420px)] text-left font-mono text-[12px] leading-relaxed">
                {BOOT.map((line, i) => (
                  <div key={line} className={`flex items-center gap-2 transition-opacity ${i <= done ? 'opacity-100' : 'opacity-25'}`}>
                    <span className={i < done ? 'text-go' : 'text-signal'}>{i < done ? '✓' : i === done ? '›' : '·'}</span>
                    <span className="text-paper/80">{line}</span>
                    {i < done && <span className="ml-auto text-go">ok</span>}
                  </div>
                ))}
              </div>
              <div className="mt-6 label-mono text-paper/30 !text-[10px]">click to skip</div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export function ClickBurst() {
  const reduce = useReducedMotion()
  const [bursts, setBursts] = useState([])
  useEffect(() => {
    if (reduce) return
    let id = 0
    const on = (e) => {
      const b = { id: ++id, x: e.clientX, y: e.clientY }
      setBursts((all) => [...all.slice(-6), b])
      setTimeout(() => setBursts((all) => all.filter((o) => o.id !== b.id)), 900)
    }
    window.addEventListener('pointerdown', on)
    return () => window.removeEventListener('pointerdown', on)
  }, [reduce])

  return (
    <div aria-hidden="true" className="fixed inset-0 pointer-events-none z-[65]">
      {bursts.map((b) => (
        <div key={b.id} className="absolute" style={{ left: b.x, top: b.y }}>
          <motion.span
            className="absolute rounded-full border-[3px] border-signal"
            style={{ left: 0, top: 0, translateX: '-50%', translateY: '-50%' }}
            initial={{ width: 0, height: 0, opacity: 1 }}
            animate={{ width: 180, height: 180, opacity: 0 }}
            transition={{ duration: 0.7, ease }}
          />
          <motion.span
            className="absolute rounded-full border border-ink/40"
            style={{ left: 0, top: 0, translateX: '-50%', translateY: '-50%' }}
            initial={{ width: 0, height: 0, opacity: 1 }}
            animate={{ width: 300, height: 300, opacity: 0 }}
            transition={{ duration: 0.85, ease, delay: 0.05 }}
          />
          {Array.from({ length: 12 }).map((_, i) => {
            const a = (i / 12) * Math.PI * 2 + (b.id % 7) * 0.2
            const d = 50 + ((i * 37 + b.id * 13) % 50)
            return (
              <motion.span
                key={i}
                className={`absolute w-2 h-2 ${i % 3 === 0 ? 'bg-ink' : 'bg-signal'} ${i % 2 ? 'rounded-full' : 'rotate-45'}`}
                style={{ left: -4, top: -4 }}
                initial={{ x: 0, y: 0, scale: 1, opacity: 1 }}
                animate={{ x: Math.cos(a) * d, y: Math.sin(a) * d + 20, scale: 0, opacity: 0 }}
                transition={{ duration: 0.75, ease: 'easeOut' }}
              />
            )
          })}
        </div>
      ))}
    </div>
  )
}

const XRAY_LINES = [
  'guard.scan(commit=a41f2c) → 0 secrets · 0 cves · user=node',
  'docker build --pull -t api:v18 . ✓ 38.2s',
  'health GET /healthz → 200 · 12ms',
  'nginx upstream api: blue 90% / green 10%',
  'blackbox.record(api@v18) · ring buffer 512 lines',
  'exit 137 OOMKilled → rollback api@v17 ✓ 4.1s',
  'alert → #ops "api rolled back, autopsy aut_7f3c"',
  'trail.append(hash=9e1b…c07a, prev=44d2…ab19) ✓',
  'kms.unwrap(dek#212, kek=v4) ✓',
  'tunnel https://quiet-otter-lake.trycloudflare.com ↗',
]

export function XRay({ targetRef }) {
  const reduce = useReducedMotion()
  const [pos, setPos] = useState({ x: -999, y: -999, on: false })
  useEffect(() => {
    const el = targetRef?.current
    if (!el || reduce || !window.matchMedia('(pointer: fine)').matches) return
    const move = (e) => {
      const r = el.getBoundingClientRect()
      setPos({ x: e.clientX - r.left, y: e.clientY - r.top, on: true })
    }
    const leave = () => setPos((p) => ({ ...p, on: false }))
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
    }
  }, [targetRef, reduce])

  const mask = `radial-gradient(circle 170px at ${pos.x}px ${pos.y}px, #000 55%, transparent 100%)`
  const rows = Array.from({ length: 40 }, (_, i) => XRAY_LINES[i % XRAY_LINES.length])

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 z-[5] pointer-events-none transition-opacity duration-300"
      style={{ opacity: pos.on ? 1 : 0, WebkitMaskImage: mask, maskImage: mask }}
    >
      <div className="absolute inset-0 bg-signal" />
      <div className="absolute inset-0 overflow-hidden font-mono text-[13px] leading-[22px] text-ink/80 font-semibold p-4">
        {rows.map((l, i) => (
          <div key={i} className="whitespace-nowrap" style={{ marginLeft: `${(i * 53) % 260}px` }}>
            {l} &nbsp;&nbsp; {XRAY_LINES[(i + 3) % XRAY_LINES.length]} &nbsp;&nbsp; {XRAY_LINES[(i + 6) % XRAY_LINES.length]}
          </div>
        ))}
      </div>
      <div
        className="absolute w-[340px] h-[340px] rounded-full border-2 border-ink"
        style={{ left: pos.x - 170, top: pos.y - 170 }}
      >
        <span className="absolute left-1/2 top-0 bottom-0 w-px bg-ink/50" />
        <span className="absolute top-1/2 left-0 right-0 h-px bg-ink/50" />
        <span className="absolute left-1/2 -translate-x-1/2 -top-7 label-mono !text-[10px] text-ink bg-signal px-2 py-0.5 rounded">x-ray</span>
      </div>
    </div>
  )
}

const WORD = 'SENTINEL'
const SCATTER = [
  [-320, -260, -70], [180, -340, 120], [-120, 300, 200], [260, 220, -160],
  [-260, 180, 90], [340, -200, -220], [-80, -380, 160], [300, 320, 60],
]

function Letter({ ch, i, progress }) {
  const [sx, sy, sr] = SCATTER[i]
  const x = useTransform(progress, [0, 0.7], [sx, 0])
  const y = useTransform(progress, [0, 0.7], [sy, 0])
  const rotate = useTransform(progress, [0, 0.7], [sr, 0])
  const scale = useTransform(progress, [0, 0.7], [0.4, 1])
  const opacity = useTransform(progress, [0, 0.35], [0, 1])
  const color = useTransform(progress, [0.6, 0.75], ['#FF4F00', i === WORD.length - 1 ? '#FF4F00' : '#F4F0E6'])
  return (
    <motion.span className="inline-block" style={{ x, y, rotate, scale, opacity, color }}>
      {ch}
    </motion.span>
  )
}

export function Wordmark() {
  const ref = useRef(null)
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end end'] })
  const p = useSpring(scrollYProgress, { stiffness: 90, damping: 22 })
  const tag = useTransform(p, [0.7, 0.9], [0, 1])
  return (
    <section ref={ref} className="relative bg-ink overflow-hidden py-40 md:py-56" aria-label="Sentinel">
      <div aria-hidden="true" className="absolute inset-0 ink-grid opacity-60" />
      <h2 className="relative text-center font-display font-extrabold tracking-[-0.07em] leading-none text-[clamp(4rem,17vw,17rem)] select-none" aria-hidden="true">
        {Array.from(WORD).map((ch, i) => (
          <Letter key={i} ch={ch} i={i} progress={p} />
        ))}
      </h2>
      <motion.p style={{ opacity: tag }} className="relative mt-6 text-center label-mono text-paper/60">
        push code · break things · land safely
      </motion.p>
    </section>
  )
}
