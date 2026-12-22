import { useState } from 'react'
import { Button } from '@/components/ui/button'

export default function InlineConfirm({ label, icon: Icon, question, confirmLabel, busyLabel, variant = 'destructive', disabled, onConfirm, children }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)

  const confirm = async () => {
    setBusy(true)
    try { await onConfirm(); setAsking(false) } finally { setBusy(false) }
  }

  if (!asking) return <Button size="sm" variant={variant} className="justify-self-start" disabled={disabled} onClick={() => setAsking(true)}>{Icon && <Icon />} {label}</Button>
  return (
    <div role="group" aria-label={label} className="grid w-full gap-3 rounded-sm border border-destructive-border bg-destructive-soft p-3 text-sm"
      onKeyDown={e => { if (e.key === 'Escape' && !busy) setAsking(false) }}>
      <p>{question}</p>
      {children}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" autoFocus disabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
        <Button size="sm" variant="destructive" disabled={busy} onClick={confirm}>{busy ? busyLabel : confirmLabel}</Button>
      </div>
    </div>
  )
}
