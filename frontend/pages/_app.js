import '@fontsource-variable/bitter'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/jetbrains-mono'
import { AuthProvider } from '../lib/AuthContext'

export default function App({ Component, pageProps }) {
  return (
    <AuthProvider>
      <Component {...pageProps} />
    </AuthProvider>
  )
}
