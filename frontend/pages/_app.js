import '@fontsource-variable/bitter'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/jetbrains-mono'
import ConfirmAgain from '@/components/security/ConfirmAgain'
import { AuthProvider } from '../lib/AuthContext'

export default function App({ Component, pageProps }) {
  return (
    <AuthProvider>
      <Component {...pageProps} />
      <ConfirmAgain />
    </AuthProvider>
  )
}
