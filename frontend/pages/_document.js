import { Html, Head, Main, NextScript } from 'next/document'
import { themeScript } from '../lib/theme'

const base = process.env.NEXT_PUBLIC_BASE_PATH || ''

export default function Document() {
  return (
    <Html lang="en" className="dark">
      <Head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="stylesheet" href={`${base}/tailwind.css`} />
        <link rel="icon" type="image/svg+xml" href={`${base}/favicon.svg`} />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  )
}
