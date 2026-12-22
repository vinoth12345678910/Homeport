import { useEffect } from 'react'
import { useRouter } from 'next/router'

export default function Redirect() {
  const router = useRouter()
  useEffect(() => { router.replace('/admin/audit-scan') }, [router])
  return null
}
