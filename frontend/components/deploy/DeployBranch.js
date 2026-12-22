// "Deploy a branch" for one app: any branch other than the production branch starts a preview at
// <branch>--<app>.<your domain>. Data: POST /apps/:repo/deploy { branch }. The server decides what each person may
// deploy (production needs an owner, members may be limited to some branches); this dialog only shows its answer.
import { useState } from 'react'
import { toast } from 'sonner'
import { GitBranch, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import api from '@/lib/api'

// Same rule the server applies to a branch name.
const validBranch = (b) => /^[a-zA-Z0-9._/-]{1,100}$/.test(b) && !b.includes('..') && !b.startsWith('-')

export default function DeployBranch({ repoName, productionBranch, knownBranches, onStarted }) {
  const [open, setOpen] = useState(false)
  const [branch, setBranch] = useState('')
  const [busy, setBusy] = useState(false)
  const clean = branch.trim()
  const isProduction = clean === productionBranch

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    try {
      const r = await api.triggerDeploy(repoName, { branch: clean })
      if (r && r.state === 'AWAITING_APPROVAL') toast.success('Request sent', { description: 'An owner has to approve this production deploy.' })
      else toast.success(isProduction ? 'Production deploy started' : 'Preview deploy started', { description: isProduction ? undefined : 'Its link appears on this page when it is ready.' })
      setOpen(false)
      setBranch('')
      onStarted()
    } catch (err) { toast.error(err.message) } finally { setBusy(false) }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline"><GitBranch /> Deploy a branch</Button></DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Deploy a branch</DialogTitle>
            <DialogDescription>
              Type a branch that exists on GitHub. Any branch except <code className="font-mono">{productionBranch}</code> starts a preview with its own address, and production is not touched.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="deploy-branch">Branch</Label>
            <Input id="deploy-branch" className="font-mono" list="deploy-branch-known" placeholder="feature/my-change" autoComplete="off"
              value={branch} onChange={e => setBranch(e.target.value)} />
            <datalist id="deploy-branch-known">{knownBranches.map(b => <option key={b} value={b} />)}</datalist>
            {clean && !validBranch(clean) && <p className="text-xs text-destructive">Use letters, numbers, dots, dashes, underscores and slashes only.</p>}
            {isProduction && <p className="text-xs text-warning">This is the production branch: this deploys production, not a preview.</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !validBranch(clean)}>
              {busy ? <><LoaderCircle className="animate-spin" /> Starting…</> : isProduction ? 'Deploy production' : 'Deploy preview'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
