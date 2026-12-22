import { useEffect, useRef } from 'react'

const ORANGE = '#FF4F00'
const GREEN = '#3DBE7A'
const RED = '#FF3B3B'
const POINTS = 900

const APPS = [
  ['api', 18], ['web', 42], ['worker', 7], ['billing', 5], ['auth', 11], ['shop', 23], ['docs', 9],
]

function fibonacci(n) {
  const pts = []
  const g = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(1 - y * y)
    pts.push([Math.cos(g * i) * r, y, Math.sin(g * i) * r])
  }
  return pts
}
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l] }
function slerp(a, b, t) {
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))
  const om = Math.acos(dot)
  if (om < 1e-4) return a
  const s = Math.sin(om)
  const k1 = Math.sin((1 - t) * om) / s; const k2 = Math.sin(t * om) / s
  return [a[0] * k1 + b[0] * k2, a[1] * k1 + b[1] * k2, a[2] * k1 + b[2] * k2]
}

export default function Globe({ onStats, className = '' }) {
  const wrap = useRef(null)
  const canvas = useRef(null)
  const statsCb = useRef(onStats)
  statsCb.current = onStats

  useEffect(() => {
    const cv = canvas.current
    const box = wrap.current
    const ctx = cv.getContext('2d')
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const dots = fibonacci(POINTS)

    const core = { dir: norm([0.25, 0.15, 1]), name: 'SENTINEL' }
    const used = new Set()
    const nodes = APPS.map(([name, v], i) => {
      let k = Math.floor(((i + 1) / (APPS.length + 1)) * POINTS * 0.9 + 40)
      while (used.has(k)) k++
      used.add(k)
      return { name, v, dir: dots[k], state: 'ok', until: 0, label: '' }
    })
    const arcs = []
    const rings = []
    const floaters = []
    const stats = { deploys: 128, blocked: 9, recovered: 14 }
    let W = 0; let H = 0; let dpr = 1; let R = 0; let cx = 0; let cy = 0
    let rotY = 0.6; let tilt = -0.25; let targetTilt = -0.25; let yawOffset = 0; let targetYaw = 0
    let dragging = false; let lastX = 0; let spinVel = 0
    let running = true; let visible = true; let raf = 0
    let last = performance.now(); let clock = 0
    const timers = { deploy: 0, crash: 2500, attack: 5000 }

    const resize = () => {
      const r = box.getBoundingClientRect()
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      W = r.width; H = r.height
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr)
      cv.style.width = `${W}px`; cv.style.height = `${H}px`
      R = Math.min(W, H) * 0.34; cx = W / 2; cy = H / 2
    }

    const project = (v, scale = 1) => {
      const yaw = rotY + yawOffset
      const cy1 = Math.cos(yaw); const sy1 = Math.sin(yaw)
      let x = v[0] * cy1 + v[2] * sy1
      let z = -v[0] * sy1 + v[2] * cy1
      const ct = Math.cos(tilt); const st = Math.sin(tilt)
      const y = v[1] * ct - z * st
      z = v[1] * st + z * ct
      x *= R * scale; const yy = y * R * scale; z *= R * scale
      const f = R * 3.2
      const p = f / (f - z)
      return { x: cx + x * p, y: cy + yy * p, z: z / (R * scale), p }
    }

    const spawnArc = (from, to, kind, done) => arcs.push({ from, to, t: 0, speed: kind === 'attack' ? 0.9 : kind === 'rollback' ? 1.1 : 0.75 + Math.random() * 0.35, kind, done })
    const burst = (dir, color, max = 34) => rings.push({ dir, color, r: 4, max, life: 1 })
    const say = (dir, text, color) => floaters.push({ dir, text, color, life: 1 })

    const crash = (n) => {
      if (n.state !== 'ok') return
      n.state = 'down'; n.until = clock + 1.5
      burst(n.dir, RED, 60); burst(n.dir, RED, 40)
    }

    const tick = (dt) => {
      clock += dt
      timers.deploy -= dt * 1000; timers.crash -= dt * 1000; timers.attack -= dt * 1000
      if (timers.deploy <= 0) {
        timers.deploy = 650 + Math.random() * 500
        const ok = nodes.filter(n => n.state === 'ok')
        const n = ok[Math.floor(Math.random() * ok.length)]
        if (n) spawnArc(core.dir, n.dir, 'deploy', () => { burst(n.dir, GREEN, 18); stats.deploys++ })
      }
      if (timers.crash <= 0) {
        timers.crash = 5500 + Math.random() * 2500
        const ok = nodes.filter(n => n.state === 'ok')
        const n = ok[Math.floor(Math.random() * ok.length)]
        if (n) crash(n)
      }
      if (timers.attack <= 0) {
        timers.attack = 7000 + Math.random() * 3000
        const from = norm([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5])
        spawnArc(from, core.dir, 'attack', () => { burst(core.dir, RED, 46); say(core.dir, 'BLOCKED · AWS key', RED); stats.blocked++ })
      }
      nodes.forEach(n => {
        if (n.state === 'down' && clock >= n.until) {
          n.state = 'healing'
          spawnArc(core.dir, n.dir, 'rollback', () => {
            n.state = 'healed'; n.until = clock + 2.2
            burst(n.dir, GREEN, 56); burst(n.dir, GREEN, 30)
            stats.recovered++
          })
        }
        if (n.state === 'healed' && clock >= n.until) n.state = 'ok'
      })
      for (let i = arcs.length - 1; i >= 0; i--) {
        const a = arcs[i]
        a.t += dt * a.speed
        const end = a.kind === 'attack' ? 0.92 : 1
        if (a.t >= end) { arcs.splice(i, 1); if (a.done) a.done() }
      }
      rings.forEach(r => { r.r += (r.max - r.r) * Math.min(1, dt * 5); r.life -= dt * 1.4 })
      for (let i = rings.length - 1; i >= 0; i--) if (rings[i].life <= 0) rings.splice(i, 1)
      floaters.forEach(f => { f.life -= dt * 0.6 })
      for (let i = floaters.length - 1; i >= 0; i--) if (floaters[i].life <= 0) floaters.splice(i, 1)

      if (!dragging) { rotY += dt * 0.18 + spinVel; spinVel *= 0.94 }
      tilt += (targetTilt - tilt) * Math.min(1, dt * 3)
      yawOffset += (targetYaw - yawOffset) * Math.min(1, dt * 3)
    }

    const arcPoint = (a, t) => {
      if (a.kind === 'attack') {
        const s = 2.6 - 1.6 * t
        const d = slerp(a.from, a.to, t * 0.85)
        return [d[0] * s, d[1] * s, d[2] * s]
      }
      const d = slerp(a.from, a.to, t)
      const h = 1 + 0.38 * Math.sin(Math.PI * t)
      return [d[0] * h, d[1] * h, d[2] * h]
    }

    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)

      const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.7)
      g.addColorStop(0, 'rgba(255,79,0,0.22)'); g.addColorStop(0.55, 'rgba(255,79,0,0.06)'); g.addColorStop(1, 'rgba(255,79,0,0)')
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)

      for (let i = 0; i < dots.length; i++) {
        const q = project(dots[i])
        const front = q.z
        const a = front > 0 ? 0.28 + 0.6 * front : 0.05 + 0.13 * (1 + front)
        ctx.globalAlpha = a
        ctx.fillStyle = front > 0.6 ? '#FFD9C4' : '#F4F0E6'
        const s = (front > 0 ? 1.5 : 1) * q.p
        ctx.fillRect(q.x - s / 2, q.y - s / 2, s, s)
      }
      ctx.globalAlpha = 1

      ;[[0.5, 1.32, 0], [-0.9, 1.5, 2.1]].forEach(([inc, rad, phase], k) => {
        for (let d = 0; d < 360; d += 5) {
          const th = (d * Math.PI) / 180
          const v = [Math.cos(th) * rad, Math.sin(th) * Math.sin(inc) * rad, Math.sin(th) * Math.cos(inc) * rad]
          const q = project(v)
          ctx.globalAlpha = q.z > 0 ? 0.35 : 0.08
          ctx.fillStyle = k ? '#F4F0E6' : ORANGE
          ctx.fillRect(q.x - 0.8, q.y - 0.8, 1.6, 1.6)
        }
        const th = clock * (k ? 0.6 : 0.9) + phase
        const sat = project([Math.cos(th) * rad, Math.sin(th) * Math.sin(inc) * rad, Math.sin(th) * Math.cos(inc) * rad])
        ctx.globalAlpha = sat.z > 0 ? 1 : 0.3
        ctx.fillStyle = k ? '#F4F0E6' : ORANGE
        ctx.beginPath(); ctx.arc(sat.x, sat.y, 3 * sat.p, 0, Math.PI * 2); ctx.fill()
      })
      ctx.globalAlpha = 1

      arcs.forEach(a => {
        const col = a.kind === 'attack' ? RED : a.kind === 'rollback' ? GREEN : ORANGE
        const t0 = Math.max(0, a.t - (a.kind === 'rollback' ? 0.45 : 0.28))
        let prev = null
        for (let k = 0; k <= 16; k++) {
          const t = t0 + ((a.t - t0) * k) / 16
          const q = project(arcPoint(a, t))
          if (prev) {
            ctx.strokeStyle = col
            ctx.globalAlpha = (k / 16) * (q.z > -0.2 ? 0.95 : 0.25)
            ctx.lineWidth = (a.kind === 'rollback' ? 3.2 : 2) * q.p
            ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(q.x, q.y); ctx.stroke()
          }
          prev = q
        }
        const h = project(arcPoint(a, a.t))
        ctx.globalAlpha = 1
        ctx.shadowColor = col; ctx.shadowBlur = 16
        ctx.fillStyle = '#fff'
        ctx.beginPath(); ctx.arc(h.x, h.y, (a.kind === 'rollback' ? 3.6 : 2.6) * h.p, 0, Math.PI * 2); ctx.fill()
        ctx.shadowBlur = 0
      })
      ctx.globalAlpha = 1

      rings.forEach(r => {
        const q = project(r.dir)
        if (q.z < -0.2) return
        ctx.strokeStyle = r.color; ctx.globalAlpha = Math.max(0, r.life) * 0.9; ctx.lineWidth = 2
        ctx.beginPath(); ctx.ellipse(q.x, q.y, r.r, r.r * (0.45 + 0.55 * Math.max(0, q.z)), 0, 0, Math.PI * 2); ctx.stroke()
      })
      ctx.globalAlpha = 1

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace'
      nodes.forEach(n => {
        const q = project(n.dir)
        n.screen = q
        if (q.z < -0.15) return
        const col = n.state === 'down' ? RED : n.state === 'healing' ? '#F2C46D' : GREEN
        const pulse = n.state === 'down' ? 1 + 0.4 * Math.sin(clock * 18) : 1
        ctx.globalAlpha = Math.min(1, 0.4 + q.z)
        ctx.shadowColor = col; ctx.shadowBlur = 14
        ctx.fillStyle = col
        ctx.beginPath(); ctx.arc(q.x, q.y, 4.5 * q.p * pulse, 0, Math.PI * 2); ctx.fill()
        ctx.shadowBlur = 0
        const text = n.state === 'down' ? `${n.name} · exit 137 OOM` : n.state === 'healing' ? `${n.name} · rolling back…` : n.state === 'healed' ? `${n.name} · ↺ back in 4.1s` : `${n.name} v${n.v}`
        const tw = ctx.measureText(text).width
        const lx = q.x + 10; const ly = q.y - 9
        ctx.fillStyle = 'rgba(14,14,12,0.82)'
        ctx.strokeStyle = n.state === 'ok' ? 'rgba(244,240,230,0.18)' : col
        ctx.lineWidth = 1
        ctx.beginPath(); ctx.roundRect(lx, ly - 10, tw + 14, 19, 5); ctx.fill(); ctx.stroke()
        ctx.fillStyle = n.state === 'ok' ? '#F4F0E6' : col
        ctx.fillText(text, lx + 7, ly + 4)
      })
      ctx.globalAlpha = 1

      const c = project(core.dir)
      if (c.z > -0.3) {
        ctx.globalAlpha = Math.min(1, 0.5 + c.z)
        ctx.shadowColor = ORANGE; ctx.shadowBlur = 30
        ctx.fillStyle = ORANGE
        ctx.beginPath(); ctx.arc(c.x, c.y, 8 * c.p, 0, Math.PI * 2); ctx.fill()
        ctx.shadowBlur = 0
        ctx.strokeStyle = ORANGE; ctx.lineWidth = 2
        ctx.setLineDash([6, 6]); ctx.lineDashOffset = -clock * 30
        ctx.beginPath(); ctx.arc(c.x, c.y, 20 * c.p, 0, Math.PI * 2); ctx.stroke()
        ctx.setLineDash([])
        ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace'
        ctx.fillStyle = '#fff'
        ctx.fillText('SENTINEL', c.x - 30, c.y + 38 * c.p)
      }
      ctx.globalAlpha = 1

      floaters.forEach(f => {
        const q = project(f.dir)
        const y = q.y - 40 - (1 - f.life) * 30
        ctx.font = '800 12px ui-monospace, SFMono-Regular, Menlo, monospace'
        const tw = ctx.measureText(f.text).width
        ctx.globalAlpha = Math.min(1, f.life * 2)
        ctx.fillStyle = f.color
        ctx.beginPath(); ctx.roundRect(q.x - tw / 2 - 8, y - 14, tw + 16, 22, 6); ctx.fill()
        ctx.fillStyle = '#fff'
        ctx.fillText(f.text, q.x - tw / 2, y + 1)
      })
      ctx.globalAlpha = 1
    }

    const loop = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      if (running && visible) { tick(dt); draw() }
      raf = requestAnimationFrame(loop)
    }

    const onMove = (e) => {
      const r = cv.getBoundingClientRect()
      const nx = (e.clientX - r.left) / r.width - 0.5; const ny = (e.clientY - r.top) / r.height - 0.5
      if (dragging) { const dx = e.clientX - lastX; lastX = e.clientX; rotY += dx * 0.006; spinVel = dx * 0.0008; return }
      targetTilt = -0.25 + ny * 0.5; targetYaw = nx * 0.5
      const hit = nodes.some(n => n.screen && n.screen.z > 0 && Math.hypot(n.screen.x - (e.clientX - r.left), n.screen.y - (e.clientY - r.top)) < 18)
      cv.style.cursor = hit ? 'pointer' : 'grab'
    }
    const onDown = (e) => { dragging = true; lastX = e.clientX; cv.style.cursor = 'grabbing'; downAt = [e.clientX, e.clientY] }
    let downAt = [0, 0]
    const onUp = (e) => {
      if (!dragging) return
      dragging = false; cv.style.cursor = 'grab'
      if (Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return
      const r = cv.getBoundingClientRect()
      const x = e.clientX - r.left; const y = e.clientY - r.top
      let best = null; let bd = 28
      nodes.forEach(n => { if (n.screen && n.screen.z > 0) { const d = Math.hypot(n.screen.x - x, n.screen.y - y); if (d < bd) { bd = d; best = n } } })
      if (best) crash(best)
    }
    const onLeave = () => { targetTilt = -0.25; targetYaw = 0 }

    resize()
    const ro = new ResizeObserver(resize); ro.observe(box)
    const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting }, { threshold: 0 })
    io.observe(box)
    cv.addEventListener('pointermove', onMove)
    cv.addEventListener('pointerdown', onDown)
    window.addEventListener('pointerup', onUp)
    cv.addEventListener('pointerleave', onLeave)
    const statTimer = setInterval(() => statsCb.current && statsCb.current({ ...stats }), 300)

    if (reduce) { tick(0.016); draw(); running = false } else raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); clearInterval(statTimer)
      cv.removeEventListener('pointermove', onMove); cv.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointerup', onUp); cv.removeEventListener('pointerleave', onLeave)
    }
  }, [])

  return (
    <div ref={wrap} className={`relative ${className}`}>
      <canvas ref={canvas} className="absolute inset-0 touch-none" style={{ cursor: 'grab' }}
        role="img" aria-label="Interactive globe: Sentinel deploys to app servers, blocks attacks, and rolls back crashed servers. Click a server to crash it." />
    </div>
  )
}
