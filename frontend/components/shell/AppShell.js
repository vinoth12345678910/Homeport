import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import {
  LayoutDashboard, Boxes, FolderKanban, Activity, Settings, Users, Gauge, UserCog, History, ScrollText,
  ShieldCheck, KeyRound, LogOut, ChevronsUpDown, ChevronRight, Globe,
} from 'lucide-react'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger,
} from '@/components/ui/sidebar'
import { Separator } from '@/components/ui/separator'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Toaster } from '@/components/ui/sonner'
import { Logo } from '@/components/brand/Logo'
import ThemeToggle from '@/components/shell/ThemeToggle'
import { useAuth } from '@/lib/AuthContext'
import { initials } from '@/lib/utils'

const NAV = [
  {
    label: 'Workspace',
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard, exact: true },
      { label: 'Apps', href: '/dashboard/apps', icon: Boxes },
      { label: 'Projects', href: '/dashboard/projects', icon: FolderKanban },
      { label: 'Monitoring', href: '/dashboard/monitoring', icon: Activity, perm: 'node.view' },
    ],
  },
  {
    label: 'Account',
    items: [
      { label: 'Teams', href: '/dashboard/teams', icon: Users },
      { label: 'Settings', href: '/dashboard/settings', icon: Settings },
    ],
  },
  {
    label: 'Admin',
    items: [
      { label: 'Overview', href: '/admin', icon: Gauge, perm: 'trail.view', exact: true },
      { label: 'Members', href: '/admin/members', icon: UserCog, perm: 'members.manage' },
      { label: 'Activity', href: '/admin/trail', icon: History, perm: 'trail.view' },
      { label: 'Server logs', href: '/admin/nodelogs', icon: ScrollText, perm: 'node.view' },
      { label: 'Security audit', href: '/admin/audit-scan', icon: ShieldCheck, perm: 'node.view' },
      { label: 'Domain', href: '/admin/domain', icon: Globe, perm: 'settings.manage' },
      { label: 'Central account', href: '/admin/central', icon: Globe, perm: 'settings.manage' },
      { label: 'Keys', href: '/admin/keys', icon: KeyRound, perm: 'keys.manage' },
    ],
  },
]

const ROLE = { owner: 'Owner', developer: 'Developer', viewer: 'Viewer' }

function UserMenu() {
  const { user, role, logout } = useAuth()
  const name = user?.name || user?.username || 'User'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
          <Avatar>
            <AvatarFallback className="border bg-accent text-xs font-semibold text-accent-foreground">{initials(name)}</AvatarFallback>
          </Avatar>
          <div className="grid flex-1 text-left text-sm leading-tight">
            <span className="truncate font-medium text-sidebar-accent-foreground">{name}</span>
            <span className="truncate text-xs">{ROLE[role] || role || ''}</span>
          </div>
          <ChevronsUpDown className="ml-auto size-4" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <div className="text-sm font-medium">{name}</div>
          {user?.email && <div className="text-xs text-muted-foreground">{user.email}</div>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link href="/dashboard/settings"><Settings /> Settings</Link></DropdownMenuItem>
        <DropdownMenuItem onSelect={() => logout()}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export default function AppShell({ title, crumbs = [], children }) {
  const { can, access } = useAuth()
  const router = useRouter()
  const path = (router.asPath.split(/[?#]/)[0].replace(router.basePath, '') || '/').replace(/\/+$/, '') || '/'
  const allowed = (i) => !i.perm || (access && can && can(i.perm))
  const groups = NAV.map(g => ({ ...g, items: g.items.filter(allowed) })).filter(g => g.items.length)
  const isActive = (i) => (i.exact ? path === i.href : path === i.href || path.startsWith(`${i.href}/`))

  return (
    <>
      <Head><title>{title ? `${title} · Homeport` : 'Homeport'}</title></Head>
      <SidebarProvider>
        <Sidebar>
          <SidebarHeader className="h-14 justify-center border-b px-4">
            <Link href="/dashboard" aria-label="Homeport dashboard"><Logo /></Link>
          </SidebarHeader>
          <SidebarContent>
            {groups.map(g => (
              <SidebarGroup key={g.label}>
                <SidebarGroupLabel className="font-mono text-[11px] text-sidebar-foreground">{g.label}</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {g.items.map(item => (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton asChild isActive={isActive(item)}
                          className="data-[active=true]:bg-accent data-[active=true]:text-accent-foreground">
                          <Link href={item.href}><item.icon /> <span>{item.label}</span></Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ))}
          </SidebarContent>
          <SidebarFooter>
            <SidebarMenu><SidebarMenuItem><UserMenu /></SidebarMenuItem></SidebarMenu>
          </SidebarFooter>
        </Sidebar>
        <SidebarInset className="min-w-0 overflow-x-clip">
          <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
            <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
              {crumbs.map(c => (
                <span key={c.href} className="flex items-center gap-1.5 text-muted-foreground">
                  <Link href={c.href} className="hover:text-foreground">{c.label}</Link>
                  <ChevronRight className="size-3.5" />
                </span>
              ))}
              <span className="truncate font-medium">{title}</span>
            </nav>
            <ThemeToggle />
          </header>
          <div className="mx-auto w-full min-w-0 max-w-6xl flex-1 p-4 md:p-8">{children}</div>
        </SidebarInset>
      </SidebarProvider>
      <Toaster />
    </>
  )
}
