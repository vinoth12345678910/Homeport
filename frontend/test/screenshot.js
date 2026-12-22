const http = require('http')
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright')

const OUT = path.join(__dirname, '..', 'out')
const PORT = 3099
const SCREENSHOT_DIR = path.join(__dirname, '..', 'screenshots')

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain',
}

const server = http.createServer((req, res) => {
  let url = req.url
  if (url.startsWith('/homeport')) {
    url = url.slice('/homeport'.length) || '/'
  }
  let filePath = path.join(OUT, url)
  if (filePath.endsWith('/')) {
    filePath = path.join(filePath, 'index.html')
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    const htmlPath = filePath + '.html'
    if (fs.existsSync(htmlPath)) filePath = htmlPath
  }
  const ext = path.extname(filePath)
  const contentType = MIME_TYPES[ext] || 'application/octet-stream'
  try {
    const content = fs.readFileSync(filePath)
    res.writeHead(200, { 'Content-Type': contentType })
    res.end(content)
  } catch {
    res.writeHead(404)
    res.end('Not found')
  }
})

let failed = 0
function check(condition, msg) {
  if (!condition) failed++
  console.log((condition ? '  PASS: ' : '  FAIL: ') + msg)
}

async function main() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  await new Promise(resolve => server.listen(PORT, resolve))
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const shot = (name) => page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}.png`), fullPage: true })
  const canvas = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)

  try {
    await page.goto(`http://localhost:${PORT}/homeport/`)
    await page.waitForURL('**/homeport/login')
    check(true, 'Signed out, / goes to the sign-in page')
    check(await canvas() === 'rgb(12, 20, 32)', 'The dark theme is the default')

    await page.click('button[type="submit"]')
    check(await page.isVisible('text=Please fill in all fields.'), 'An empty sign-in form is explained')
    await shot('login-dark')

    await page.click('text=Create account')
    check(await page.isVisible('#email') && await page.isVisible('#confirm'), 'Create account asks for an email and the password twice')

    await page.click('[aria-label="Switch to light theme"]')
    await page.reload()
    check(await canvas() === 'rgb(244, 246, 248)', 'The light theme is remembered after a reload')
    await shot('login-light')

    await page.goto(`http://localhost:${PORT}/homeport/dashboard`)
    await page.waitForURL('**/homeport/login')
    check(true, 'Signed out, the dashboard goes to the sign-in page')
  } catch (err) {
    check(false, err.message)
  } finally {
    await browser.close()
    server.close()
  }
  process.exitCode = failed ? 1 : 0
}

main()
