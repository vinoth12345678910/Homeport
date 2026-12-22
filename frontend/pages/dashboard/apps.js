import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Boxes, Search, SquarePen, ChevronRight } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import { PageHeader, PageLoading, StatusBadge, Empty, Github } from '@/components/shell/parts'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import api from '@/lib/api'
import { useGuard, useAuth } from '@/lib/AuthContext'

export default function AppsPage() {
  useGuard()
  const { can } = useAuth()
  const [apps, setApps] = useState(null)
  const [filter, setFilter] = useState('')

  useEffect(() => {
    api.listApps().then(d => setApps(Array.isArray(d) ? d : [])).catch(() => setApps([]))
  }, [])

  if (!apps) return <AppShell title="Apps"><PageLoading /></AppShell>

  const nameOf = (a) => a.name || a.app_name || a.repo_name || 'Unnamed'
  const q = filter.toLowerCase()
  const filtered = q ? apps.filter(a => nameOf(a).toLowerCase().includes(q)) : apps
  const canCreate = can('app.create')

  return (
    <AppShell title="Apps">
      <PageHeader
        title="Apps"
        description={`${apps.length} app${apps.length === 1 ? '' : 's'} you can reach`}
        actions={canCreate ? <>
          <Button variant="outline" asChild><Link href="/dashboard/create"><SquarePen /> Manual setup</Link></Button>
          <Button asChild><Link href="/dashboard/import"><Github /> Import from GitHub</Link></Button>
        </> : null}
      />

      {apps.length > 0 && (
        <div className="relative mb-4 max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="bg-card pl-8" placeholder="Search apps" value={filter} onChange={e => setFilter(e.target.value)} />
        </div>
      )}

      <Card className="gap-0 py-0">
        {filtered.length === 0 ? (
          <Empty icon={Boxes} title={apps.length ? 'No app matches' : 'No apps yet'}
            action={!apps.length && canCreate ? <Button asChild><Link href="/dashboard/import"><Github /> Import from GitHub</Link></Button> : null}>
            {apps.length ? 'Try another name.' : 'Import a repository and Sentinel deploys it for you.'}
          </Empty>
        ) : (
          <ul className="divide-y">
            {filtered.map(a => {
              const name = nameOf(a)
              const domain = a.domain || a.domains?.[0] || ''
              return (
                <li key={name}>
                  <Link href={`/dashboard/apps/${encodeURIComponent(name)}`} className="group flex items-center gap-4 px-6 py-4 hover:bg-muted/60">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent font-display text-base font-bold text-accent-foreground uppercase">
                      {name.slice(0, 1)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{name}</div>
                      <div className="truncate text-xs text-muted-foreground">{domain || a.description || a.repo_url || 'No domain'}</div>
                    </div>
                    <StatusBadge status={a.status || 'unknown'} />
                    <ChevronRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </AppShell>
  )
}
