import { useEffect, useRef, useState } from 'react'
import { motion, useInView, useScroll, useTransform } from 'framer-motion'
import { GitBranch, ShieldCheck, Box, Repeat2, Radio, LifeBuoy, Check, X, Bell, FileWarning } from 'lucide-react'
import { Reveal, SectionHead, Pill, ease } from './kit'


const STEPS = [
  { icon: GitBranch, t: 'Paste a repo', d: 'Any GitHub repo with a Dockerfile. Push to deploy from then on.', tag: 'git push' },
  { icon: ShieldCheck, t: 'Pre-flight scan', d: 'Leaked secrets and risky Dockerfiles are caught before the build.', tag: 'guard' },
  { icon: Box, t: 'Isolated build', d: 'Built and run in Docker with memory, CPU and privilege limits.', tag: 'docker' },
  { icon: Repeat2, t: 'Safe rollout', d: 'The new version takes traffic only after its health checks pass.', tag: '3/3 healthy' },
  { icon: Radio, t: 'Live and watched', d: 'HTTPS URL, live logs, and crash detection: exit codes, OOM, restart loops.', tag: 'https' },
  { icon: LifeBuoy, t: 'Auto-rollback', d: 'A crash is recorded, rolled back, and sent to your team.', tag: 'v43 → v42', hot: true },
]

function StepCard({ s, i }) {
  const hot = s.hot
  return (
    <div
      className={`relative shrink-0 w-full lg:w-[400px] h-full lg:h-[440px] rounded-[28px] border-2 border-ink p-7 flex flex-col overflow-hidden ${
        hot ? 'bg-signal text-white shadow-hard-lg' : i % 2 ? 'bg-ink text-paper shadow-[10px_10px_0_0_#FF4F00]' : 'bg-card text-ink shadow-hard-lg'
      }`}
    >
      <div
        aria-hidden="true"
        className={`absolute -right-4 -bottom-10 font-display font-extrabold tracking-[-0.08em] leading-none text-[220px] select-none ${
          hot ? 'text-white/15' : i % 2 ? 'text-paper/[0.07]' : 'text-ink/[0.06]'
        }`}
      >
        {String(i + 1).padStart(2, '0')}
      </div>
      <div className="flex items-center justify-between">
        <div
          className={`grid place-items-center w-14 h-14 rounded-2xl border-2 ${
            hot ? 'border-white bg-white/10' : i % 2 ? 'border-paper/30 bg-paper/5' : 'border-ink bg-paper'
          }`}
        >
          <s.icon className="w-6 h-6" strokeWidth={2} />
        </div>
        <span className={`rounded-full px-3 py-1 font-mono text-[11px] font-bold ${hot ? 'bg-ink text-signal' : i % 2 ? 'bg-signal text-white' : 'bg-ink text-paper'}`}>
          {s.tag}
        </span>
      </div>
      <div className="relative mt-auto pt-8 lg:pt-16">
        <div className={`label-mono !text-[10px] ${hot ? 'text-white/70' : i % 2 ? 'text-paper/50' : 'text-mute'}`}>Step {String(i + 1).padStart(2, '0')} / 06</div>
        <h3 className="mt-2 font-display text-[38px] font-extrabold tracking-[-0.04em] leading-[0.95]">{s.t}</h3>
        <p className={`mt-3 text-[16px] leading-relaxed max-w-[30ch] ${hot ? 'text-white/90' : i % 2 ? 'text-paper/70' : 'text-ink-2'}`}>{s.d}</p>
      </div>
    </div>
  )
}

function useWide() {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const m = window.matchMedia('(min-width: 1024px) and (min-height: 640px)')
    const on = () => setWide(m.matches)
    on()
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

function PathHead() {
  return (
    <SectionHead
      code="§ 02"
      label="The flight path"
      title={<>From <span className="italic font-bold text-signal">git push</span> to live URL. Every step on the record.</>}
    />
  )
}

function PinnedPath() {
  const wrap = useRef(null)
  const track = useRef(null)
  const [dist, setDist] = useState(0)
  const { scrollYProgress } = useScroll({ target: wrap, offset: ['start start', 'end end'] })
  const x = useTransform(scrollYProgress, [0.05, 0.95], [0, -dist])
  const fill = useTransform(scrollYProgress, [0.05, 0.95], ['0%', '100%'])
  const plane = useTransform(scrollYProgress, [0.05, 0.95], ['0%', '100%'])

  useEffect(() => {
    const measure = () => {
      if (!track.current) return
      setDist(Math.max(0, track.current.scrollWidth - window.innerWidth + 80))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(track.current)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  return (
    <section id="flight-path" ref={wrap} className="relative bg-paper-2 border-y-2 border-ink" style={{ height: `calc(100vh + ${dist}px)` }}>
      <div className="sticky top-0 h-screen overflow-hidden flex flex-col justify-center">
        <div className="max-w-[1320px] w-full mx-auto px-8">
          <PathHead />
        </div>
        <motion.div ref={track} style={{ x }} className="mt-12 flex gap-8 pl-[max(2rem,calc((100vw-1320px)/2+2rem))] pr-8 w-max">
          {STEPS.map((s, i) => (
            <StepCard key={s.t} s={s} i={i} />
          ))}
          <div className="shrink-0 w-[340px] h-[440px] grid place-items-center">
            <div className="text-center">
              <div className="font-display text-[64px] font-extrabold tracking-[-0.05em] leading-[0.9]">
                Landed<span className="text-signal">.</span>
              </div>
              <div className="mt-3 label-mono text-mute">Cleared for the next push</div>
            </div>
          </div>
        </motion.div>
        <div className="max-w-[1320px] w-full mx-auto px-8 mt-10">
          <div className="relative h-[3px] bg-ink/15 rounded-full">
            <motion.div style={{ width: fill }} className="absolute inset-y-0 left-0 bg-signal rounded-full" />
            <motion.div style={{ left: plane }} className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2">
              <span className="block w-4 h-4 rounded-full bg-signal ring-[6px] ring-signal/25" />
            </motion.div>
          </div>
          <div className="mt-3 flex justify-between label-mono !text-[10px] text-mute">
            <span>Push</span>
            <span>Live</span>
            <span>Rolled back</span>
          </div>
        </div>
      </div>
    </section>
  )
}

function StackedPath() {
  return (
    <section id="flight-path" className="relative py-24 bg-paper-2 border-y-2 border-ink">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8">
        <PathHead />
        <div className="mt-14 grid sm:grid-cols-2 gap-6">
          {STEPS.map((s, i) => (
            <Reveal key={s.t} delay={(i % 2) * 0.06}>
              <StepCard s={s} i={i} />
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  )
}

export function FlightPath() {
  const wide = useWide()
  return wide ? <PinnedPath /> : <StackedPath />
}


const CODE = [
  { n: 1, t: "import express from 'express'" },
  { n: 2, t: "import { db } from './db'" },
  { n: 3, t: '' },
  { n: 4, t: "const AWS_SECRET = 'AKIA4QX7▇▇▇▇▇▇▇▇▇▇▇▇'", hit: true },
  { n: 5, t: "const app = express()" },
  { n: 6, t: "app.listen(process.env.PORT)" },
]

function GuardVisual() {
  return (
    <div className="relative">
      <div className="panel overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b-2 border-ink bg-paper-2">
          <span className="font-mono text-[12px] text-ink">src/config.js</span>
          <Pill tone="signal"><X className="w-3 h-3" strokeWidth={3} /> 1 blocking</Pill>
        </div>
        <div className="font-mono text-[13.5px] py-3 bg-card">
          {CODE.map((l) => (
            <div key={l.n} className={`relative flex gap-4 px-4 py-1 ${l.hit ? 'bg-signal/12' : ''}`}>
              {l.hit && <span className="absolute left-0 top-0 bottom-0 w-1 bg-signal" />}
              <span className="w-4 text-right text-mute select-none">{l.n}</span>
              <span className={`${l.hit ? 'text-ink font-semibold' : 'text-ink-2'} whitespace-pre`}>{l.t}</span>
            </div>
          ))}
        </div>
        <div className="border-t-2 border-ink px-4 py-3 bg-card space-y-2">
          <div className="flex items-start gap-3 text-[13.5px]">
            <span className="mt-0.5 grid place-items-center w-5 h-5 rounded bg-signal text-white shrink-0"><X className="w-3 h-3" strokeWidth={3} /></span>
            <span><span className="font-mono font-semibold">aws-access-key</span> · line 4 · <span className="text-ink-2">build stopped, nothing shipped</span></span>
          </div>
          <div className="flex items-start gap-3 text-[13.5px]">
            <span className="mt-0.5 grid place-items-center w-5 h-5 rounded bg-warn text-white shrink-0"><FileWarning className="w-3 h-3" strokeWidth={3} /></span>
            <span><span className="font-mono font-semibold">root-user</span> · Dockerfile:3 · <span className="text-ink-2">add a USER line</span></span>
          </div>
          <div className="flex items-start gap-3 text-[13.5px]">
            <span className="mt-0.5 grid place-items-center w-5 h-5 rounded bg-warn text-white shrink-0"><FileWarning className="w-3 h-3" strokeWidth={3} /></span>
            <span><span className="font-mono font-semibold">curl-pipe-sh</span> · Dockerfile:7 · <span className="text-ink-2">pin and verify the download</span></span>
          </div>
        </div>
      </div>
      <motion.div
        initial={{ scale: 2.2, opacity: 0, rotate: -24 }}
        whileInView={{ scale: 1, opacity: 1, rotate: -12 }}
        viewport={{ once: true, margin: '-120px' }}
        transition={{ type: 'spring', stiffness: 260, damping: 16, delay: 0.3 }}
        className="absolute -right-3 md:-right-8 top-[38%] rounded-xl border-[4px] border-signal px-5 py-2 bg-paper/70 backdrop-blur-[1px]"
      >
        <div className="font-display text-[44px] md:text-[56px] font-extrabold tracking-[-0.03em] text-signal leading-none">BLOCKED</div>
        <div className="label-mono !text-[10px] text-signal font-bold text-center mt-1">Pre-flight guard</div>
      </motion.div>
    </div>
  )
}

export function Guard() {
  return (
    <section id="guard" className="relative py-28 md:py-40 bg-paper">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 grid lg:grid-cols-2 gap-16 lg:gap-20 items-center">
        <div>
          <SectionHead
            code="§ 03"
            label="Pre-flight Guard"
            title={<>Bad code doesn&apos;t get off the ground.</>}
            kicker="Before anything builds, Sentinel scans the commit for leaked keys, risky Dockerfiles, dependencies with known CVEs and variables the code needs but nobody set. Real problems stop the deploy. Smaller ones are flagged. Secret values are blanked out of every log."
          />
          <Reveal delay={0.15}>
            <ul className="mt-10 grid sm:grid-cols-2 gap-3">
              {['API keys and tokens', 'Private keys and .env files', 'Root containers', 'curl | sh installs', 'Vulnerable packages (OSV)', 'Missing env variables'].map((x) => (
                <li key={x} className="flex items-center gap-3 rounded-xl border-2 border-ink bg-card px-4 py-3 font-medium text-[15px]">
                  <span className="grid place-items-center w-6 h-6 rounded-full bg-ink text-paper"><Check className="w-3.5 h-3.5" strokeWidth={3} /></span>
                  {x}
                </li>
              ))}
            </ul>
          </Reveal>
        </div>
        <Reveal delay={0.1}>
          <GuardVisual />
        </Reveal>
      </div>
    </section>
  )
}


const PHASES = [
  { old: 100, health: 0, label: 'v41 serving all traffic', standby: false },
  { old: 100, health: 1, label: 'v42 starting beside it', standby: false },
  { old: 100, health: 2, label: 'Health check 2 of 3', standby: false },
  { old: 100, health: 3, label: 'Health check 3 of 3 · cleared', standby: false },
  { old: 0, health: 3, label: 'Traffic switched to v42', standby: true },
  { old: 0, health: 3, label: 'v41 kept warm for instant rollback', standby: true },
]

function Lane({ name, tag, share, state, health }) {
  const live = share > 0
  return (
    <div className={`rounded-2xl border-2 border-ink p-5 transition-colors duration-500 ${live ? 'bg-card' : 'bg-paper-2'}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className={`w-3 h-3 rounded-full ${live ? 'bg-go' : state === 'standby' ? 'bg-sky' : 'bg-mute/50'} ${live ? 'animate-pulse' : ''}`} />
          <span className="font-display text-[26px] font-extrabold tracking-[-0.03em]">{name}</span>
          <span className="font-mono text-[12px] text-mute">{tag}</span>
        </div>
        <span className="font-mono text-[13px] font-semibold tabular-nums">{share}%</span>
      </div>
      <div className="mt-4 h-3 rounded-full border-2 border-ink bg-paper overflow-hidden">
        <motion.div className="h-full bg-ink" animate={{ width: `${share}%` }} transition={{ duration: 0.8, ease }} />
      </div>
      <div className="mt-4 flex items-center justify-between">
        <div className="flex gap-1.5">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className={`h-2 w-7 rounded-full border border-ink transition-colors duration-300 ${i < health ? 'bg-go' : 'bg-transparent'}`}
            />
          ))}
        </div>
        <span className="label-mono !text-[10px] text-ink-2">
          {live ? 'Serving traffic' : state === 'standby' ? 'Warm standby' : state === 'warming' ? 'Warming up' : 'Idle'}
        </span>
      </div>
    </div>
  )
}

function RolloutVisual() {
  const ref = useRef(null)
  const inView = useInView(ref, { margin: '-100px' })
  const [p, setP] = useState(0)
  useEffect(() => {
    if (!inView) return
    const id = setInterval(() => setP((x) => (x + 1) % PHASES.length), 1400)
    return () => clearInterval(id)
  }, [inView])
  const ph = PHASES[p]
  return (
    <div ref={ref} className="panel p-5 md:p-6 bg-card">
      <div className="flex items-center justify-between mb-5">
        <span className="label-mono font-bold">Rollout · storefront</span>
        <motion.span key={ph.label} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="font-mono text-[12.5px] text-ink-2">
          {ph.label}
        </motion.span>
      </div>
      <div className="space-y-4">
        <Lane name="v41" tag="a3f9c1" share={ph.old} health={3} state={ph.standby ? 'standby' : 'live'} />
        <div className="flex items-center gap-3 pl-6">
          <div className="h-8 border-l-2 border-dashed border-ink" />
          <span className="label-mono !text-[10px] text-mute">nginx upstream switch</span>
        </div>
        <Lane name="v42" tag="b71e02" share={100 - ph.old} health={ph.health} state="warming" />
      </div>
    </div>
  )
}

export function Rollout() {
  return (
    <section id="rollout" className="relative py-28 md:py-40 paper-grid">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 grid lg:grid-cols-2 gap-16 lg:gap-20 items-center">
        <Reveal className="order-2 lg:order-1">
          <RolloutVisual />
        </Reveal>
        <div className="order-1 lg:order-2">
          <SectionHead
            code="§ 04"
            label="Safe Rollout"
            title={<>The new version takes off before the old one lands.</>}
            kicker="Each release starts next to the one that's live and only gets traffic after its health checks pass. The previous version stays warm, so a rollback is an instant switch, not a rebuild."
          />
          <Reveal delay={0.15}>
            <div className="mt-10 grid grid-cols-3 border-2 border-ink rounded-2xl overflow-hidden bg-card">
              {[
                ['Zero', 'downtime while switching'],
                ['3×', 'health checks before traffic'],
                ['1-click', 'rollback, even from the alert'],
              ].map(([k, v], i) => (
                <div key={v} className={`p-5 ${i < 2 ? 'border-r-2 border-ink' : ''}`}>
                  <div className="font-display text-[34px] md:text-[42px] font-extrabold tracking-[-0.04em] leading-none">{k}</div>
                  <div className="mt-2 text-[13px] leading-snug text-ink-2">{v}</div>
                </div>
              ))}
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  )
}


const MEM = [22, 24, 23, 26, 25, 29, 31, 30, 36, 41, 47, 55, 61, 70, 78, 86, 93, 99]

function RecorderCard() {
  return (
    <div className="relative">
      <div className="relative rounded-[22px] border-2 border-ink bg-signal text-ink shadow-hard-lg overflow-hidden">
        {['top-3 left-3', 'top-3 right-3', 'bottom-3 left-3', 'bottom-3 right-3'].map((p) => (
          <span key={p} className={`absolute ${p} w-2.5 h-2.5 rounded-full bg-ink/80 ring-2 ring-ink/20`} />
        ))}

        <div className="px-7 pt-7 pb-5 flex items-start justify-between gap-4">
          <div>
            <div className="label-mono font-bold text-ink/70">Flight recorder · do not open</div>
            <div className="mt-1 font-display text-[34px] md:text-[40px] font-extrabold tracking-[-0.03em] leading-none">Autopsy aut_7f3c</div>
          </div>
          <span className="shrink-0 rounded-full bg-ink text-paper px-3 py-1 label-mono !text-[10px] font-bold">api · v43</span>
        </div>

        <div className="mx-4 mb-4 rounded-2xl border-2 border-ink bg-card overflow-hidden">
          <div className="grid grid-cols-3 border-b-2 border-ink">
            {[
              ['Reason', 'OOM'],
              ['Exit code', '137'],
              ['Detected', '02:14:07'],
            ].map(([k, v], i) => (
              <div key={k} className={`px-4 py-3 ${i < 2 ? 'border-r-2 border-ink' : ''}`}>
                <div className="label-mono !text-[10px] text-mute">{k}</div>
                <div className="font-display text-[26px] font-extrabold tracking-[-0.02em] leading-tight">{v}</div>
              </div>
            ))}
          </div>

          <div className="grid md:grid-cols-[1fr_1.15fr]">
            <div className="p-4 border-b-2 md:border-b-0 md:border-r-2 border-ink">
              <div className="flex items-center justify-between">
                <span className="label-mono !text-[10px] text-mute">Memory before crash</span>
                <span className="font-mono text-[11px] font-semibold text-signal">99%</span>
              </div>
              <div className="mt-3 h-24 flex items-end gap-[3px]">
                {MEM.map((h, i) => (
                  <motion.span
                    key={i}
                    initial={{ height: 0 }}
                    whileInView={{ height: `${h}%` }}
                    viewport={{ once: true }}
                    transition={{ duration: 0.5, delay: 0.3 + i * 0.04, ease }}
                    className={`flex-1 rounded-t-[3px] ${h > 85 ? 'bg-signal' : 'bg-ink'}`}
                  />
                ))}
              </div>
            </div>
            <div className="p-4 font-mono text-[12px] leading-[1.7] bg-ink text-paper/85">
              <div className="label-mono !text-[10px] text-paper/45 mb-1.5">Last log lines · redacted</div>
              <div>GET /api/catalog 200 41ms</div>
              <div>preloading 182,004 products…</div>
              <div>heap 1.91 GB / 2.00 GB</div>
              <div>DB_URL=<span className="bg-paper/20 px-1">[redacted]</span></div>
              <div className="text-signal">FATAL: JavaScript heap out of memory</div>
            </div>
          </div>

          <div className="border-t-2 border-ink p-4 grid sm:grid-cols-[1.2fr_1fr] gap-4 items-center">
            <div className="font-mono text-[12px] leading-[1.7]">
              <div className="label-mono !text-[10px] text-mute mb-1">What changed · a3f9c1 → b71e02</div>
              <div className="text-go">+ await catalog.preloadAll()</div>
              <div className="text-signal">- await catalog.warmTop(500)</div>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold"><span className="grid place-items-center w-5 h-5 rounded-full bg-go text-white"><Check className="w-3 h-3" strokeWidth={3} /></span>Rolled back to v42</div>
              <div className="flex items-center gap-2 text-[13px] font-semibold"><span className="grid place-items-center w-5 h-5 rounded-full bg-go text-white"><Bell className="w-3 h-3" strokeWidth={3} /></span>Alert sent to #ops</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function Recorder() {
  return (
    <section id="recorder" className="relative py-28 md:py-40 ink-grid text-paper overflow-hidden">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8 grid lg:grid-cols-[1fr_1.1fr] gap-16 lg:gap-20 items-center">
        <div>
          <SectionHead
            dark
            code="§ 05"
            label="Flight Recorder"
            title={<>Every crash leaves a <span className="text-signal">black box.</span></>}
            kicker="Other platforms show a red dot. Sentinel saves the story: why the app died, its last 200 log lines, memory and CPU before the crash, and the code change that caused it. It names the likely cause, rolls back and sends your team the link."
          />
          <Reveal delay={0.15}>
            <ol className="mt-10 space-y-3">
              {['Detect: exit code, OOM, restart loop, failed health', 'Record: autopsy saved with logs, metrics, diff', 'Diagnose: likely cause and fix from 6 failure playbooks', 'Recover: roll back to the last healthy version', 'Report: Slack / Discord alert with one-click rollback'].map((x, i) => (
                <li key={x} className="flex items-center gap-4 text-[16px] text-paper/85">
                  <span className="grid place-items-center w-8 h-8 rounded-full border-2 border-paper/30 font-mono text-[12px] font-bold text-paper">{i + 1}</span>
                  {x}
                </li>
              ))}
            </ol>
          </Reveal>
        </div>
        <Reveal delay={0.1}>
          <RecorderCard />
        </Reveal>
      </div>
    </section>
  )
}
