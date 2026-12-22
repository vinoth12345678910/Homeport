import { useState, useEffect, useCallback, createContext, useContext } from 'react'
import { useRouter } from 'next/router'
import api from '../lib/api'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [access, setAccess] = useState(null)
  const [loading, setLoading] = useState(true)
  const router = useRouter()

  const loadAccess = useCallback(() => {
    return api.getOrg().then(a => { setAccess(a || null); return a }).catch(() => { setAccess(null); return null })
  }, [])

  useEffect(() => {
    const finish = (d) => {
      if (!d) return null
      setUser(d)
      return loadAccess()
    }
    const token = api.token
    if (token) {
      api.getMe()
        .then(data => finish(data))
        .catch(() => api.refreshToken().then(ok => {
          if (ok) return api.getMe().then(d => finish(d))
        }))
        .finally(() => setLoading(false))
    } else {
      api.refreshToken().then(ok => {
        if (ok) return api.getMe().then(d => finish(d))
      }).finally(() => setLoading(false))
    }
  }, [loadAccess])

  // true = signed in, 'code' = the password is right and a phone code is needed too, false = refused
  const login = async (username, password, code) => {
    const data = await api.login(username, password, code)
    if (data?.two_factor_required) return 'code'
    if (data?.accessToken) {
      api.setToken(data.accessToken)
      setUser(data.user || { username, name: username })
      await loadAccess()
      return true
    }
    return false
  }

  const register = async (username, email, password, proof) => {
    const data = await api.register(username, email, password, proof)
    if (data?.accessToken) {
      api.setToken(data.accessToken)
      setUser(data.user || { username, name: username, email })
      await loadAccess()
      return true
    }
    return false
  }

  const logout = async () => {
    try { await api.logout() } catch (e) {}
    api.clearToken()
    setUser(null)
    setAccess(null)
    router.push('/login')
  }

  const role = access?.user?.role || null

  const can = useCallback((permission, app) => {
    if (!access) return false
    if (app) return !!(access.apps && access.apps[app] && access.apps[app].includes(permission))
    return Array.isArray(access.permissions) && access.permissions.includes(permission)
  }, [access])

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, access, role, org: access?.org || null, mode: access?.mode || 'solo', can, refreshAccess: loadAccess }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

export function useCan() {
  return useAuth().can
}

export function useGuard() {
  const { user, loading } = useAuth()
  const router = useRouter()

  useEffect(() => {
    if (!loading && !user && router.pathname !== '/login') {
      router.push({ pathname: '/login', query: { next: router.asPath } })
    }
  }, [user, loading, router])

  return { user, loading }
}
