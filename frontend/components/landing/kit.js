import { useState } from 'react'
import { useRouter } from 'next/router'
import { motion } from 'framer-motion'
import { ArrowRight } from 'lucide-react'

export const ease = [0.22, 1, 0.36, 1]

export function Mark({ size = 30, spin = true, dark = false }) {
  return (
    <span
      className={`relative inline-grid place-items-center rounded-[9px] bg-ink overflow-hidden shrink-0 ${dark ? 'ring-1 ring-paper/40' : ''}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <span className="absolute inset-[18%] rounded-full border border-paper/30" />
      <span className="absolute inset-[34%] rounded-full border border-paper/20" />
      <span
        className={`absolute inset-0 ${spin ? 'animate-radar' : ''}`}
        style={{ background: 'conic-gradient(from 0deg, rgba(255,79,0,0.0) 0deg, rgba(255,79,0,0.0) 280deg, rgba(255,79,0,0.75) 360deg)' }}
      />
      <span className="absolute w-[22%] h-[22%] rounded-full bg-signal" style={{ top: '26%', left: '58%' }} />
    </span>
  )
}

export function Logo({ dark = false }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <Mark dark={dark} />
      <span className={`font-display text-[22px] font-bold tracking-[-0.03em] ${dark ? 'text-paper' : 'text-ink'}`}>
        sentinel<span className="text-signal">.</span>
      </span>
    </span>
  )
}

export function Reveal({ children, delay = 0, y = 28, className = '', as = 'div' }) {
  const M = motion[as] || motion.div
  return (
    <M
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-80px' }}
      transition={{ duration: 0.7, delay, ease }}
    >
      {children}
    </M>
  )
}

export function SectionHead({ code, label, title, kicker, dark = false, align = 'left' }) {
  return (
    <div className={`max-w-4xl ${align === 'center' ? 'mx-auto text-center' : ''}`}>
      <Reveal>
        <div className={`label-mono inline-flex items-center gap-3 ${dark ? 'text-paper/60' : 'text-mute'}`}>
          <span className="inline-block px-2 py-1 rounded-md bg-signal text-white font-bold tracking-[0.1em]">{code}</span>
          <span>{label}</span>
        </div>
      </Reveal>
      <Reveal delay={0.05}>
        <h2 className={`mt-6 font-display font-extrabold tracking-[-0.045em] leading-[0.92] text-[clamp(2.5rem,6vw,5.25rem)] ${dark ? 'text-paper' : 'text-ink'}`}>
          {title}
        </h2>
      </Reveal>
      {kicker && (
        <Reveal delay={0.1}>
          <p className={`mt-6 text-lg md:text-xl leading-relaxed max-w-2xl ${align === 'center' ? 'mx-auto' : ''} ${dark ? 'text-paper/70' : 'text-ink-2'}`}>
            {kicker}
          </p>
        </Reveal>
      )}
    </div>
  )
}

export function RepoLauncher({ dark = false, size = 'lg' }) {
  const router = useRouter()
  const [value, setValue] = useState('')
  const go = (e) => {
    e.preventDefault()
    router.push('/login')
  }
  const big = size === 'lg'
  return (
    <form
      onSubmit={go}
      className={`group flex items-center w-full max-w-xl rounded-full border-2 ${dark ? 'border-paper bg-ink' : 'border-ink bg-card'} p-1.5 ${dark ? 'shadow-[5px_5px_0_0_#FF4F00]' : 'shadow-hard'} focus-within:-translate-x-0.5 focus-within:-translate-y-0.5 transition-transform`}
    >
      <span className={`pl-4 pr-1 font-mono ${big ? 'text-[15px]' : 'text-[13px]'} ${dark ? 'text-paper/50' : 'text-mute'} hidden sm:inline whitespace-nowrap`}>
        github.com/
      </span>
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="you/your-app"
        aria-label="GitHub repository"
        className={`flex-1 min-w-0 bg-transparent outline-none font-mono ${big ? 'text-[15px] py-3' : 'text-[13px] py-2'} pl-3 sm:pl-0 ${dark ? 'text-paper placeholder:text-paper/35' : 'text-ink placeholder:text-mute/70'}`}
      />
      <button
        type="submit"
        className={`inline-flex items-center gap-2 rounded-full bg-signal text-white font-semibold ${big ? 'px-5 py-3 text-[15px]' : 'px-4 py-2 text-[13px]'} hover:bg-ink ${dark ? 'hover:bg-paper hover:text-ink' : ''} transition-colors cursor-pointer`}
      >
        Deploy <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
      </button>
    </form>
  )
}

export function Pill({ children, tone = 'ink', className = '' }) {
  const tones = {
    ink: 'bg-ink text-paper',
    signal: 'bg-signal text-white',
    go: 'bg-go text-white',
    line: 'border border-ink text-ink',
    soft: 'bg-paper-2 text-ink',
  }
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 label-mono !text-[10px] font-bold ${tones[tone]} ${className}`}>
      {children}
    </span>
  )
}
