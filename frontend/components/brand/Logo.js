import { cn } from '@/lib/cn'

const OUTLINE = '#14324F'
const TEAL = { top: '#5FC5BA', door: '#5FC5BA', side: '#17897F', rib: '#12686A' }
const TEAL_BACK = { ...TEAL, door: '#3DB5A8' }
const CORAL = { top: '#FF8280', door: '#FF6967', side: '#F25A5E', rib: '#B93A4A' }

const RIBS = [0, 1, 2, 3, 4, 5, 6, 7].map(i => 0.08 + i * 0.113)

// One isometric container. 0,0 is the corner where the roof, the doors and the long side meet; the matrices lay a
// 1 x 1 square on each face, so ribs and handles are plain rectangles.
function Container({ x, y, tone, simple }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g stroke={OUTLINE} strokeWidth={simple ? 2.4 : 1.3} strokeLinejoin="round">
        <path fill={tone.top} d="M0 0 30.4-17.4 16.2-25.1-14.2-7.7Z" />
        <path fill={tone.door} d="M0 0-14.2-7.7V10L0 17.7Z" />
        <path fill={tone.side} d="M0 0 30.4-17.4V.3L0 17.7Z" />
        {!simple && <path d="M-7.1-3.85v17.7" />}
      </g>
      {!simple && (
        <>
          <g fill={tone.side} transform="matrix(30.4 -17.4 14.2 7.7 -14.2 -7.7)">{RIBS.map(r => <rect key={r} x={r} y=".17" width=".05" height=".66" />)}</g>
          <g fill={tone.rib} transform="matrix(30.4 -17.4 0 17.7 0 0)">{RIBS.map(r => <rect key={r} x={r} y=".13" width=".045" height=".7" />)}</g>
          <g fill={OUTLINE} transform="matrix(14.2 7.7 0 17.7 -14.2 -7.7)">
            <rect x=".3" y=".42" width=".08" height=".19" />
            <rect x=".62" y=".42" width=".08" height=".19" />
          </g>
        </>
      )}
    </g>
  )
}

export function LogoMark({ simple = false, className }) {
  return (
    <svg viewBox="-1 -1 71 71" className={className} aria-hidden="true">
      <Container x={16.9} y={39.3} tone={TEAL_BACK} simple={simple} />
      <Container x={37.2} y={50.7} tone={CORAL} simple={simple} />
      <Container x={26.2} y={25.9} tone={TEAL} simple={simple} />
    </svg>
  )
}

export function Wordmark({ className }) {
  return <span className={cn('font-display font-bold tracking-tight', className)}>Homeport<span className="text-brand-coral">.</span></span>
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-log-border bg-brand-navy"><LogoMark simple className="size-6" /></span>
      <Wordmark className="text-xl text-foreground" />
    </span>
  )
}
