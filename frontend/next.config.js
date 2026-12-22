const isVercel = Boolean(process.env.VERCEL)
const basePath = isVercel ? '' : '/homeport'

const nextConfig = {
  ...(isVercel ? {} : { output: 'export' }),
  basePath,
  assetPrefix: basePath,
  images: { unoptimized: true },
  trailingSlash: false,
  devIndicators: false,
  distDir: '.next',
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
  },
}

module.exports = nextConfig
