// Settings > Previews: which branches get a preview when they are pushed.
// Data: GET/PUT /apps/:repo/preview-branches { branches: [rule...] | null } (null = every branch, the default).
// A rule is a branch name ("feature/login", which also covers feature/login/...) or a prefix ending in * ("release/*").
// Production is never affected, and "Deploy a branch" on the app page still works for any branch.
import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { Plus, X } from 'lucide-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { ErrorAlert } from '@/components/shell/parts'
import api from '@/lib/api'
import { useAuth } from '@/lib/AuthContext'

const MAX_RULES = 50
const validRule = (r) => /^[A-Za-z0-9._/*-]{1,100}$/.test(r) && !r.includes('..')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export default function PreviewBranches({ repoName, knownBranches, productionBranch }) {
  const { can } = useAuth()
  const canEdit = can('app.manage', repoName)
  const [saved, setSaved] = useState(undefined)
  const [mode, setMode] = useState('all')
  const [rules, setRules] = useState([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const apply = (branches) => { setSaved(branches); setMode(branches ? 'chosen' : 'all'); setRules(branches || []) }
  const load = useCallback(() => api.getPreviewBranches(repoName).then(r => apply(r.branches)).catch(e => { setSaved(null); setError(e.message) }), [repoName])
  useEffect(() => { load() }, [load])

  const add = (raw) => {
    const rule = raw.trim()
    if (!rule) return
    if (!validRule(rule)) { setError('Use letters, numbers, dots, dashes, underscores and slashes, with * only for a prefix such as release/*.'); return }
    if (rules.length >= MAX_RULES) { setError(`At most ${MAX_RULES} branches.`); return }
    setError('')
    if (!rules.includes(rule)) setRules([...rules, rule])
    setDraft('')
  }

  const dirty = saved !== undefined && (mode === 'all' ? saved !== null : !same(saved, rules))
  const save = async () => {
    if (mode === 'chosen' && rules.length === 0) { setError('Add at least one branch, or choose every branch.'); return }
    setBusy(true); setError('')
    try {
      const r = await api.setPreviewBranches(repoName, mode === 'all' ? null : rules)
      apply(r.branches)
      toast.success(r.branches ? 'Only the chosen branches get a preview' : 'Every branch gets a preview')
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  const suggestions = (knownBranches || []).filter(b => b !== productionBranch && !rules.includes(b)).slice(0, 8)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Preview branches</CardTitle>
        <CardDescription>
          A push to a branch on GitHub starts a preview with its own link. Choose which branches get one, so a repository with hundreds of branches does not
          build hundreds of previews. Production ({productionBranch}) is not affected, and Deploy a branch on the app page works for any branch.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <ErrorAlert>{error}</ErrorAlert>
        <RadioGroup value={mode} onValueChange={v => { setMode(v); setError('') }} disabled={!canEdit || saved === undefined}>
          <label className="flex items-start gap-3">
            <RadioGroupItem value="all" className="mt-1" />
            <span className="grid gap-0.5 text-sm">
              <span className="font-medium">Every branch</span>
              <span className="text-muted-foreground">Each pushed branch gets a preview.</span>
            </span>
          </label>
          <label className="flex items-start gap-3">
            <RadioGroupItem value="chosen" className="mt-1" />
            <span className="grid gap-0.5 text-sm">
              <span className="font-medium">Only the branches I choose</span>
              <span className="text-muted-foreground">Pushes to any other branch are ignored: nothing is built.</span>
            </span>
          </label>
        </RadioGroup>

        {mode === 'chosen' && (
          <div className="grid gap-3 border-l-2 pl-4">
            <div className="flex flex-wrap gap-2">
              {rules.length === 0 && <span className="text-sm text-muted-foreground">No branch chosen yet.</span>}
              {rules.map(r => (
                <Badge key={r} variant="outline" className="gap-1 font-mono">
                  {r}
                  {canEdit && <button type="button" className="rounded-sm hover:text-destructive" aria-label={`Remove ${r}`} onClick={() => setRules(rules.filter(x => x !== r))}><X className="size-3" /></button>}
                </Badge>
              ))}
            </div>
            {canEdit && (
              <>
                <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); add(draft) }}>
                  <Input className="max-w-xs font-mono" placeholder="feature/login or release/*" aria-label="Branch to add" value={draft} onChange={e => setDraft(e.target.value)} />
                  <Button type="submit" variant="outline" disabled={!draft.trim()}><Plus /> Add</Button>
                </form>
                {suggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    Seen on this app:
                    {suggestions.map(b => <Button key={b} type="button" variant="ghost" size="sm" className="h-6 px-2 font-mono text-xs" onClick={() => add(b)}><Plus /> {b}</Button>)}
                  </div>
                )}
                <p className="text-xs text-muted-foreground">A name covers that branch and anything under it. End with * to cover a prefix: <code className="font-mono">release/*</code> covers release/1.0, release/2.0 and so on.</p>
              </>
            )}
          </div>
        )}
      </CardContent>
      {canEdit && (
        <CardFooter className="gap-2">
          <Button onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</Button>
          {dirty && <Button variant="ghost" onClick={() => { apply(saved); setError('') }} disabled={busy}>Discard changes</Button>}
        </CardFooter>
      )}
    </Card>
  )
}
