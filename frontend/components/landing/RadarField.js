import { useEffect, useRef } from 'react'
import { useCrash } from './Chaos'


const GAP = 32
const TAU = Math.PI * 2

export default function RadarField({ dark = false, focus }) {
  const canvasRef = useRef(null)
  const { phaseRef } = useCrash()

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let w = 0
    let h = 0
    let dpr = 1
    let dots = []
    let raf = 0
    let visible = true
    let angle = -Math.PI / 2
    const mouse = { x: -9999, y: -9999 }
    const pings = []
    let lastPing = 0

    const resize = () => {
      const r = canvas.getBoundingClientRect()
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = r.width
      h = r.height
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      dots = []
      for (let x = 0; x <= w + GAP; x += GAP) {
        for (let y = 0; y <= h + GAP; y += GAP) {
          dots.push({ x, y, glow: 0 })
        }
      }
    }

    const center = () => {
      if (focus) {
        const el = focus.current
        if (el) {
          const a = el.getBoundingClientRect()
          const b = canvas.getBoundingClientRect()
          return { x: a.left - b.left + a.width / 2, y: a.top - b.top + a.height / 2 }
        }
      }
      return { x: w > 1024 ? w * 0.74 : w * 0.5, y: w > 1024 ? h * 0.52 : h * 0.78 }
    }
    const INK = dark ? '244,240,230' : '18,18,16'

    const onMove = (e) => {
      const r = canvas.getBoundingClientRect()
      mouse.x = e.clientX - r.left
      mouse.y = e.clientY - r.top
    }
    const onLeave = () => {
      mouse.x = -9999
      mouse.y = -9999
    }

    const frame = (t) => {
      raf = requestAnimationFrame(frame)
      if (!visible) return
      const crashed = phaseRef.current === 'down'
      const recovering = phaseRef.current === 'recover'
      ctx.clearRect(0, 0, w, h)
      const c = center()
      const R = Math.hypot(Math.max(c.x, w - c.x), Math.max(c.y, h - c.y))

      if (!reduce) angle += crashed ? 0 : recovering ? 0.09 : 0.018

      if (!crashed) {
        const g = ctx.createConicGradient ? ctx.createConicGradient(angle - 0.9, c.x, c.y) : null
        if (g) {
          g.addColorStop(0, 'rgba(255,79,0,0)')
          g.addColorStop(0.14, `rgba(255,79,0,${dark ? 0.16 : 0.1})`)
          g.addColorStop(0.1433, 'rgba(255,79,0,0)')
          g.addColorStop(1, 'rgba(255,79,0,0)')
          ctx.fillStyle = g
          ctx.beginPath()
          ctx.arc(c.x, c.y, R, 0, TAU)
          ctx.fill()
        }
        ctx.strokeStyle = `rgba(${INK},${dark ? 0.06 : 0.07})`
        ctx.lineWidth = 1
        for (let k = 1; k <= 5; k++) {
          ctx.beginPath()
          ctx.arc(c.x, c.y, k * 140, 0, TAU)
          ctx.stroke()
        }
      }

      if (!crashed && t - lastPing > 650 && dots.length) {
        lastPing = t
        const d = dots[(Math.random() * dots.length) | 0]
        pings.push({ x: d.x, y: d.y, born: t })
      }

      for (const d of dots) {
        let a = Math.atan2(d.y - c.y, d.x - c.x)
        let diff = (angle - a) % TAU
        if (diff < 0) diff += TAU
        if (!crashed && diff < 0.06) d.glow = 1
        d.glow *= crashed ? 1 : 0.965

        const md = Math.hypot(d.x - mouse.x, d.y - mouse.y)
        const near = md < 150 ? 1 - md / 150 : 0

        let x = d.x
        let y = d.y
        if (near > 0) {
          x += ((mouse.x - d.x) / (md || 1)) * near * 6
          y += ((mouse.y - d.y) / (md || 1)) * near * 6
        }
        if (crashed) {
          x += (Math.random() - 0.5) * 5
          y += (Math.random() - 0.5) * 5
        }

        const r = 1.1 + d.glow * 2.2 + near * 3.2 + (crashed ? 1.6 : 0)
        let color
        if (crashed) color = `rgba(255,79,0,${0.55 + Math.random() * 0.45})`
        else if (near > 0.05) color = `rgba(255,79,0,${0.35 + near * 0.65})`
        else if (d.glow > 0.05) color = `rgba(${INK},${0.14 + d.glow * 0.6})`
        else color = `rgba(${INK},${dark ? 0.12 : 0.16})`

        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(x, y, r, 0, TAU)
        ctx.fill()
      }

      if (mouse.x > 0 && !crashed) {
        ctx.strokeStyle = 'rgba(255,79,0,0.55)'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(mouse.x, mouse.y, 22, 0, TAU)
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(mouse.x - 34, mouse.y); ctx.lineTo(mouse.x - 26, mouse.y)
        ctx.moveTo(mouse.x + 26, mouse.y); ctx.lineTo(mouse.x + 34, mouse.y)
        ctx.moveTo(mouse.x, mouse.y - 34); ctx.lineTo(mouse.x, mouse.y - 26)
        ctx.moveTo(mouse.x, mouse.y + 26); ctx.lineTo(mouse.x, mouse.y + 34)
        ctx.stroke()
      }

      for (let i = pings.length - 1; i >= 0; i--) {
        const p = pings[i]
        const age = (t - p.born) / 1600
        if (age > 1) { pings.splice(i, 1); continue }
        ctx.strokeStyle = `rgba(255,79,0,${0.6 * (1 - age)})`
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(p.x, p.y, 4 + age * 46, 0, TAU)
        ctx.stroke()
        ctx.fillStyle = `rgba(255,79,0,${1 - age})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, 3.5, 0, TAU)
        ctx.fill()
      }
    }

    resize()
    raf = requestAnimationFrame(frame)
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting })
    io.observe(canvas)
    const section = canvas.parentElement
    section.addEventListener('pointermove', onMove)
    section.addEventListener('pointerleave', onLeave)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      io.disconnect()
      section.removeEventListener('pointermove', onMove)
      section.removeEventListener('pointerleave', onLeave)
    }
  }, [phaseRef, dark, focus])

  return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 w-full h-full" />
}
