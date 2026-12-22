import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import {
  Moon, EyeOff, Terminal, ArrowRight, Webhook, ScanSearch, Container, ArrowLeftRight, HeartPulse, Globe, Siren,
  FileSearch, Undo2, BellRing, KeyRound, Link2, EyeClosed, UserX, ShieldOff, Users, Check, X, Minus,
} from 'lucide-react'
import { SectionHead, Reveal, ease } from './kit'

function useLoop(ms, n) {
  const [i, setI] = useState(0)
  useEffect(() => { const id = setInterval(() => setI((x) => (x + 1) % n), ms); return () => clearInterval(id) }, [ms, n])
  return i
}


const PAINS = [
  { icon: Moon, title: 'It goes down at night', bad: 'A release crashes after you log off. Users find out before you do.', good: 'Sentinel notices the crash in seconds and rolls back on its own.' },
  { icon: EyeOff, title: 'Nobody knows why', bad: 'A red dot and a wall of raw logs. The container that crashed is already gone.', good: 'An autopsy: the reason, exit code, last log lines, memory, and the diff that caused it.' },
  { icon: Terminal, title: 'Fixing it is manual', bad: 'SSH in, find the last good image, restart by hand, hope nothing else broke.', good: 'One-click rollback, and a rollback link right inside the alert.' },
]

export function WhyWeBuilt() {
  return (
    <section id="why" className="relative py-28 md:py-36 bg-paper">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8">
        <SectionHead
          code="§ 00"
          label="Why we built this"
          title={<>Self-hosting is cheap. <span className="text-signal">Until 2am.</span></>}
          kicker="Running your apps on your own server saves real money, but you lose the safety net the big platforms give you. We wanted that safety net on a single cheap VPS: catch the bad release, explain it, and undo it, without a DevOps team."
        />
        <div className="mt-14 grid md:grid-cols-3 gap-6">
          {PAINS.map(({ icon: Icon, title, bad, good }, i) => (
            <Reveal key={title} delay={0.08 * i}>
              <div className="panel h-full flex flex-col overflow-hidden">
                <div className="p-6 flex-1">
                  <span className="grid place-items-center w-11 h-11 rounded-xl border-2 border-ink bg-paper-2"><Icon className="w-5 h-5" /></span>
                  <h3 className="mt-5 font-display text-[24px] font-extrabold tracking-[-0.03em]">{title}</h3>
                  <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{bad}</p>
                </div>
                <div className="flex items-start gap-3 border-t-2 border-ink bg-signal/[0.08] px-6 py-4 text-[15px] font-medium">
                  <ArrowRight className="w-4 h-4 mt-1 shrink-0 text-signal" />
                  {good}
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  )
}


const DEPLOY = [
  { icon: Webhook, name: 'GitHub webhook', tech: 'HMAC-SHA256 verified', text: 'A push to the branch starts a deploy. Unsigned requests are rejected.' },
  { icon: ScanSearch, name: 'Pre-flight Guard', tech: 'secrets · Dockerfile · CVEs', text: 'Leaked keys, root containers and vulnerable packages stop the deploy.' },
  { icon: Container, name: 'Docker build', tech: '512 MB · 1 CPU · uid 1000', text: 'Built and run with limits, no root, every Linux capability dropped.' },
  { icon: HeartPulse, name: 'Health checks', tech: '3 passes · /health', text: 'The new version must answer three times before it gets any traffic.' },
  { icon: ArrowLeftRight, name: 'nginx switch', tech: 'blue-green · canary', text: 'Traffic moves to the new version; the old one stays warm for an instant switch back.' },
  { icon: Globe, name: 'Live', tech: 'HTTPS · Cloudflare tunnel', text: 'Your domain with TLS, or a free public URL with no open ports.' },
]
const CRASH = [
  { icon: Siren, name: 'Crash monitor', tech: 'OOM · exit · restart loop', text: 'Watches every container and its health endpoint.' },
  { icon: FileSearch, name: 'Flight recorder', tech: 'logs · metrics · diff', text: 'Saves the autopsy and matches it against 6 failure playbooks.' },
  { icon: Undo2, name: 'Auto-rollback', tech: 'last healthy image', text: 'Puts the last good version back, usually in about 4 seconds.' },
  { icon: BellRing, name: 'Alert', tech: 'Slack · Discord', text: 'Your team gets the autopsy and a signed one-click rollback link.' },
]
const STACK = ['Node.js + Express', 'SQLite', 'Docker', 'nginx', 'Bash pipeline', 'cloudflared', 'AES-256-GCM', 'Next.js']

function Lane({ title, nodes, active, tone }) {
  return (
    <div>
      <div className="mb-4 flex items-center gap-3">
        <span className={`w-2.5 h-2.5 rounded-full ${tone === 'go' ? 'bg-go' : 'bg-signal'}`} />
        <span className="label-mono text-paper/60">{title}</span>
      </div>
      <div className={`grid gap-3 ${nodes.length === 6 ? 'sm:grid-cols-3 lg:grid-cols-6' : 'sm:grid-cols-2 lg:grid-cols-4'}`}>
        {nodes.map(({ icon: Icon, name, tech, text }, i) => {
          const on = i === active
          const done = i < active
          return (
            <div key={name} className="relative">
              <motion.div
                animate={{ y: on ? -4 : 0, borderColor: on ? (tone === 'go' ? '#3DBE7A' : '#FF4F00') : 'rgba(244,240,230,0.14)' }}
                transition={{ duration: 0.3 }}
                className={`h-full rounded-2xl border-2 bg-[#1c1c19] p-4 ${on ? 'shadow-[0_20px_40px_-16px_rgba(255,79,0,0.6)]' : ''}`}
              >
                <div className="flex items-center justify-between">
                  <span className={`grid place-items-center w-9 h-9 rounded-lg ${on ? (tone === 'go' ? 'bg-go text-white' : 'bg-signal text-white') : done ? 'bg-paper/15 text-paper' : 'bg-paper/5 text-paper/50'}`}><Icon className="w-4 h-4" /></span>
                  <span className="font-mono text-[10px] text-paper/35">{String(i + 1).padStart(2, '0')}</span>
                </div>
                <div className="mt-3 font-display text-[17px] font-bold text-paper leading-tight">{name}</div>
                <div className={`mt-1 font-mono text-[10.5px] ${on ? (tone === 'go' ? 'text-go' : 'text-signal') : 'text-paper/45'}`}>{tech}</div>
                <p className="mt-2 text-[12.5px] leading-snug text-paper/55">{text}</p>
              </motion.div>
              {i < nodes.length - 1 && (
                <span className="hidden lg:block absolute top-1/2 -right-3 w-3 h-[2px] bg-paper/15 overflow-hidden">
                  {on && <motion.span className={`absolute inset-y-0 w-2 ${tone === 'go' ? 'bg-go' : 'bg-signal'}`} initial={{ x: -8 }} animate={{ x: 12 }} transition={{ duration: 0.6, repeat: Infinity }} />}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Architecture() {
  const step = useLoop(1000, DEPLOY.length + CRASH.length + 2)
  const deployActive = step < DEPLOY.length ? step : DEPLOY.length
  const crashActive = step >= DEPLOY.length ? step - DEPLOY.length : -1
  return (
    <section id="architecture" className="relative py-28 md:py-36 ink-grid text-paper overflow-hidden">
      <div aria-hidden="true" className="pointer-events-none absolute -top-40 right-0 w-[600px] h-[600px] rounded-full bg-[radial-gradient(circle,rgba(255,79,0,0.18),transparent_65%)] blur-2xl" />
      <div className="relative max-w-[1320px] mx-auto px-5 md:px-8">
        <SectionHead
          dark
          code="§ 06"
          label="Under the hood"
          title={<>Two loops. One for every deploy, <span className="text-signal">one for every crash.</span></>}
          kicker="This is the real architecture, not a diagram for the slides. Every box is code in the repo, running on one server."
        />
        <div className="mt-14 grid gap-10">
          <Lane title="Every deploy" nodes={DEPLOY} active={deployActive} tone="go" />
          <div className="flex items-center gap-3 font-mono text-[11px] text-paper/45">
            <span className="h-px flex-1 bg-gradient-to-r from-transparent via-paper/25 to-transparent" />
            <motion.span animate={{ opacity: crashActive >= 0 ? 1 : 0.5 }} className={crashActive >= 0 ? 'text-signal' : ''}>
              {crashActive >= 0 ? '✕ the live version crashes' : 'while it runs…'}
            </motion.span>
            <span className="h-px flex-1 bg-gradient-to-r from-transparent via-paper/25 to-transparent" />
          </div>
          <Lane title="Every crash" nodes={CRASH} active={crashActive} tone="signal" />
          <div className="flex items-center gap-3 font-mono text-[11px] text-paper/50">
            <Undo2 className="w-3.5 h-3.5 text-go" /> the rollback goes back through the same nginx switch, so recovery has zero downtime too
          </div>
        </div>
        <div className="mt-12 flex flex-wrap items-center gap-2">
          <span className="label-mono text-paper/45 mr-2">Built with</span>
          {STACK.map((t) => <span key={t} className="rounded-full border border-paper/20 px-3 py-1 font-mono text-[12px] text-paper/75">{t}</span>)}
        </div>
      </div>
    </section>
  )
}


const PLATFORMS = ['Vercel', 'Railway', 'Render', 'Coolify', 'Sentinel']
const FEATURES = [
  ['Runs on your own server', [['no'], ['no'], ['no'], ['yes'], ['yes']]],
  ['Health checks before traffic moves', [['part', 'serverless'], ['yes'], ['yes'], ['yes'], ['yes']]],
  ['Rolls back by itself when the live app crashes', [['part', 'manual'], ['part', 'manual'], ['part', 'manual'], ['part', 'manual'], ['yes']]],
  ['Crash autopsy with the code change that caused it', [['part', 'logs'], ['part', 'logs'], ['part', 'logs'], ['part', 'logs'], ['yes']]],
  ['Blocks a leaked secret before the build', [['no'], ['no'], ['no'], ['no'], ['yes']]],
  ['Recovery drills (crash it on purpose, time the comeback)', [['no'], ['no'], ['no'], ['no'], ['yes']]],
  ['What you pay', [['part', 'per seat + usage'], ['part', 'usage'], ['part', 'per service'], ['yes', 'your server'], ['yes', 'your server']]],
]

function Mark({ m, note, us }) {
  return (
    <span className="inline-flex flex-col items-center gap-1">
      {m === 'yes' ? <span className={`grid place-items-center w-6 h-6 rounded-full ${us ? 'bg-signal text-white' : 'bg-go text-white'}`}><Check className="w-3.5 h-3.5" strokeWidth={3} /></span>
        : m === 'no' ? <span className="grid place-items-center w-6 h-6 rounded-full bg-paper-2 text-mute"><X className="w-3.5 h-3.5" strokeWidth={3} /></span>
          : <span className="grid place-items-center w-6 h-6 rounded-full bg-paper-2 text-ink-2"><Minus className="w-3.5 h-3.5" strokeWidth={3} /></span>}
      {note && <span className="font-mono text-[10px] text-mute leading-tight">{note}</span>}
    </span>
  )
}

export function NamedCompare() {
  return (
    <Reveal delay={0.1}>
      <div className="mt-10 panel overflow-x-auto">
        <table className="w-full min-w-[760px] text-left">
          <thead>
            <tr className="border-b-2 border-ink">
              <th className="px-5 py-4 label-mono text-mute font-normal">Side by side</th>
              {PLATFORMS.map((p) => (
                <th key={p} className={`px-3 py-4 text-center font-display text-[16px] font-bold ${p === 'Sentinel' ? 'bg-signal text-white' : ''}`}>{p}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {FEATURES.map(([label, cells], i) => (
              <tr key={label} className={i < FEATURES.length - 1 ? 'border-b border-line' : ''}>
                <td className="px-5 py-4 text-[15px] font-medium">{label}</td>
                {cells.map(([m, note], j) => (
                  <td key={j} className={`px-3 py-4 text-center ${j === PLATFORMS.length - 1 ? 'bg-signal/[0.07]' : ''}`}><Mark m={m} note={note} us={j === PLATFORMS.length - 1} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-4 label-mono text-mute">Based on each platform&apos;s public docs at the time of writing. Coolify is self-hosted too: we add the black box, Guard and auto-rollback on top.</p>
    </Reveal>
  )
}


const SECURITY = [
  { icon: KeyRound, title: 'Envelope encryption', text: 'Every secret gets its own data key (AES-256-GCM), wrapped by a master key you can rotate without losing a single secret.', code: 'dek#212 ← kek v4' },
  { icon: Link2, title: 'Tamper-evident audit log', text: 'Each entry is chained to the one before with HMAC-SHA256. Edit or delete a row and the chain breaks, and the page says where.', code: 'hash = HMAC(prev + row)' },
  { icon: EyeClosed, title: 'Secrets masked everywhere', text: 'Keys, tokens and your own env values are blanked out of build logs, live logs and crash autopsies before anyone sees them.', code: 'DB_URL=[redacted]' },
  { icon: UserX, title: 'Hardened containers', text: 'Apps run as uid 1000 with no-new-privileges, every Linux capability dropped, and memory and CPU limits.', code: '--cap-drop=ALL --user=1000' },
  { icon: ShieldOff, title: 'One-click quarantine', text: 'If an app looks compromised: save the evidence first, then pause it and cut it off from every network.', code: 'docker pause · net disconnect' },
  { icon: Users, title: 'Roles that mean it', text: 'Owner, Developer, Viewer. Viewers never see a secret, and every refused request is logged.', code: 'app.env.read → denied' },
]

export function Security() {
  return (
    <section id="security" className="relative py-28 md:py-36 bg-paper-2 border-y-2 border-ink">
      <div className="max-w-[1320px] mx-auto px-5 md:px-8">
        <SectionHead
          code="§ 10"
          label="Security"
          title={<>Your server. Your keys. <span className="text-signal">Locked down by default.</span></>}
          kicker="Self-hosted only matters if it is safe. These are on from the first deploy, with nothing to configure."
        />
        <div className="mt-14 grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {SECURITY.map(({ icon: Icon, title, text, code }, i) => (
            <Reveal key={title} delay={0.05 * (i % 3)}>
              <motion.div whileHover={{ y: -4 }} transition={{ duration: 0.2, ease }} className="panel h-full p-6 flex flex-col">
                <span className="grid place-items-center w-11 h-11 rounded-xl bg-ink text-paper"><Icon className="w-5 h-5" /></span>
                <h3 className="mt-5 font-display text-[22px] font-extrabold tracking-[-0.03em]">{title}</h3>
                <p className="mt-2 flex-1 text-[15px] leading-relaxed text-ink-2">{text}</p>
                <code className="mt-5 self-start rounded-lg bg-ink px-3 py-1.5 font-mono text-[12px] text-paper"><span className="text-signal">$</span> {code}</code>
              </motion.div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  )
}
