import { useId, useRef, useState } from 'react'
import { FileUp, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { mergeVars, parseEnv } from '@/lib/envFile'

const MAX_FILE_BYTES = 256 * 1024

/** Rows of NAME and value. A whole .env can be pasted into any name field, or its file dropped on the box. */
export default function EnvEditor({ rows, onChange, note }) {
  const [message, setMessage] = useState('')
  const [dragging, setDragging] = useState(false)
  const picker = useRef(null)
  const pickerId = useId()

  const addText = (text) => {
    const { vars, badLines } = parseEnv(text)
    onChange(mergeVars(rows, vars))
    setMessage(`${vars.length} variable${vars.length === 1 ? '' : 's'} read.${badLines.length ? ` Not understood: line ${badLines.join(', ')}.` : ''}`)
  }
  const addFile = async (file) => {
    if (!file) return
    if (file.size > MAX_FILE_BYTES) { setMessage('That file is too large to be a .env file.'); return }
    addText(await file.text())
  }
  const setAt = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const pasteName = (e) => {
    const text = e.clipboardData.getData('text')
    if (!/[=\n]/.test(text)) return
    e.preventDefault()
    addText(text)
  }

  return (
    <div className={`grid gap-2 rounded-md border border-dashed p-3 ${dragging ? 'border-primary bg-accent' : ''}`}
      onDragOver={e => { e.preventDefault(); setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={e => { e.preventDefault(); setDragging(false); addFile(e.dataTransfer.files[0]) }}>
      <p className="text-xs text-muted-foreground">Paste a whole .env into a name field, drop the file here, or add rows. Rows without a value are left out.</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <Input className="w-2/5 font-mono" placeholder="NAME" autoComplete="off" spellCheck={false} aria-label={`Variable ${i + 1} name`}
            value={row.key} onPaste={pasteName} onChange={e => setAt(i, { key: e.target.value })} />
          <Input className="flex-1 font-mono" placeholder="value" autoComplete="off" spellCheck={false} aria-label={`Variable ${i + 1} value`}
            value={row.value} onChange={e => setAt(i, { value: e.target.value })} />
          <Button type="button" variant="ghost" size="icon" aria-label={`Remove variable ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 /></Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, { key: '', value: '' }])}><Plus /> Add variable</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => picker.current.click()}><FileUp /> Choose .env file</Button>
        <input ref={picker} id={pickerId} type="file" className="hidden" aria-label="Choose .env file" onChange={e => { addFile(e.target.files[0]); e.target.value = '' }} />
        <span role="status" className="text-xs text-muted-foreground">{message}</span>
      </div>
    </div>
  )
}
