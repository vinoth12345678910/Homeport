import Head from 'next/head'
import { Logo } from '@/components/brand/Logo'
import ThemeToggle from '@/components/shell/ThemeToggle'

export default function PublicPage({ title, children }) {
  return (
    <>
      <Head><title>{`${title} · Homeport`}</title></Head>
      <div className="ledger-grid flex min-h-svh flex-col">
        <header className="flex items-center justify-between border-b bg-background px-4 py-3 md:px-8">
          <Logo />
          <ThemeToggle />
        </header>
        <main className="mx-auto grid w-full max-w-xl flex-1 content-start gap-6 px-4 py-10 md:py-16">{children}</main>
      </div>
    </>
  )
}
