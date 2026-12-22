import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import Link from 'next/link'
import { Boxes, ChevronRight } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import { PageHeader, PageLoading, StatusBadge, Empty } from '@/components/shell/parts'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import api from '@/lib/api'
import { useGuard } from '@/lib/AuthContext'
import { formatDate } from '@/lib/utils'

const crumbs = [{ label: 'Projects', href: '/dashboard/projects' }]

export default function ProjectDetailPage() {
  useGuard()
  const router = useRouter()
  const { id } = router.query
  const [project, setProject] = useState(undefined)

  useEffect(() => {
    if (!id) return
    api.getProject(id).then(setProject).catch(() => setProject(null))
  }, [id])

  if (!id || project === undefined) return <AppShell title="Project" crumbs={crumbs}><PageLoading /></AppShell>
  if (!project) {
    return (
      <AppShell title="Not found" crumbs={crumbs}>
        <Card><Empty title="Project not found">It does not exist, or you do not have access to it.</Empty></Card>
      </AppShell>
    )
  }

  const name = project.name || id
  const apps = Array.isArray(project.apps) ? project.apps : []
  return (
    <AppShell title={name} crumbs={crumbs}>
      <PageHeader title={name} description={[project.description, project.created_at && `Created ${formatDate(project.created_at)}`].filter(Boolean).join(' · ')} />
      <Card className="gap-0 pb-0">
        <CardHeader className="border-b pb-4"><CardTitle>Apps</CardTitle></CardHeader>
        {apps.length === 0 ? <CardContent><Empty icon={Boxes} title="No apps in this project" /></CardContent> : (
          <ul className="divide-y">
            {apps.map(a => {
              const n = a.name || a.repo_name || 'Unnamed'
              return (
                <li key={n}>
                  <Link href={`/dashboard/apps/${encodeURIComponent(n)}`} className="group flex items-center gap-4 px-6 py-4 hover:bg-muted/60">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{n}</div>
                      {a.description && <div className="truncate text-xs text-muted-foreground">{a.description}</div>}
                    </div>
                    <StatusBadge status={a.status || 'unknown'} />
                    <ChevronRight className="size-4 text-muted-foreground" />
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
