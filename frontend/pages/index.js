import { useEffect } from 'react'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { useAuth } from '../lib/AuthContext'

export default function HomePage() {
  const { user, loading } = useAuth()
  const router = useRouter()

  useEffect(() => {
    if (!loading) router.replace(user ? '/dashboard' : '/login')
  }, [user, loading, router])

  return <Head><title>Homeport</title></Head>
}
