import { useSyncExternalStore } from 'react'

const KEY = 'homeport-theme'
const listeners = new Set()

export const themeScript = `try{if(localStorage.getItem('${KEY}')==='light')document.documentElement.classList.remove('dark')}catch(e){}`

const current = () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener) }

export function setTheme(theme) {
  document.documentElement.classList.toggle('dark', theme === 'dark')
  try { localStorage.setItem(KEY, theme) } catch {}
  listeners.forEach(listener => listener())
}

export const useTheme = () => useSyncExternalStore(subscribe, current, () => 'dark')
