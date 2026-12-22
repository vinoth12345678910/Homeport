
import { ApiClient } from '../lib/api.js'
import { internalPath } from '../lib/internalPath.js'
import { mergeVars, parseEnv, toEnvObject } from '../lib/envFile.js'

function mockFetch(fn) {
  global.fetch = fn
}

function mockLocalStorage() {
  const store = {}
  global.localStorage = {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => { store[k] = v },
    removeItem: (k) => { delete store[k] },
  }
}

function setupEnv() {
  if (!global.process) global.process = { env: {} }
  global.process.env = global.process.env || {}
  global.process.env.NEXT_PUBLIC_API_URL = ''
}

let passed = 0
let failed = 0

function assert(condition, msg) {
  if (condition) { passed++; console.log(`  PASS: ${msg}`) }
  else { failed++; console.error(`  FAIL: ${msg}`) }
}

function assertEq(a, b, msg) {
  if (a === b) { passed++; console.log(`  PASS: ${msg} (${JSON.stringify(a)})`) }
  else { failed++; console.error(`  FAIL: ${msg} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }
}

const originalFetch = global.fetch
const originalLS = global.localStorage

function before() {
  setupEnv()
  mockLocalStorage()
}

function cleanup() {
  delete global.fetch
  delete global.localStorage
}

function makeResponse(status, body, headers) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body || {},
    text: async () => JSON.stringify(body || {}),
    headers: new Map(Object.entries(headers || {})),
  }
}

async function testNormal401RefreshSuccess() {
  before()
  let idx = 0
  const calls = []
  mockFetch(async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET' })
    const i = idx++
    if (i === 0) return makeResponse(401, { message: 'Unauthorized' })
    if (i === 1) return makeResponse(200, { accessToken: 'new-token-123' })
    if (i === 2) return makeResponse(200, { id: 1, username: 'test' })
    throw new Error(`Unexpected fetch #${i}: ${url}`)
  })
  const client = new ApiClient()
  client.setToken('expired-token')
  const result = await client.getMe()
  assert(result?.id === 1, '(a) getMe returns user data after refresh')
  assert(client.token === 'new-token-123', '(a) token updated after refresh')
  assertEq(calls.length, 3, '(a) exactly 3 fetch calls')
  assertEq(calls[0].url, '/users/me', '(a) call 1: GET /users/me')
  assertEq(calls[1].url, '/auth/refresh', '(a) call 2: POST /auth/refresh')
  assertEq(calls[2].url, '/users/me', '(a) call 3: GET /users/me retry')
  cleanup()
}

async function testNormal401RefreshFails() {
  before()
  let idx = 0
  const calls = []
  mockFetch(async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET' })
    const i = idx++
    if (i === 0) return makeResponse(401, { message: 'Unauthorized' })
    if (i === 1) return makeResponse(401, { message: 'No session' })
    throw new Error(`Unexpected fetch #${i}: ${url}`)
  })
  const client = new ApiClient()
  client.setToken('expired-token')
  const result = await client.getMe()
  assert(result === null, '(b) getMe returns null when refresh fails')
  assert(client.token === null, '(b) token cleared after failed refresh')
  assertEq(calls.length, 2, '(b) exactly 2 fetch calls — NO recursion')
  assertEq(calls[0].url, '/users/me', '(b) call 1: GET /users/me')
  assertEq(calls[1].url, '/auth/refresh', '(b) call 2: POST /auth/refresh (no retry)')
  cleanup()
}

async function testDirectRefresh401() {
  before()
  let idx = 0
  const calls = []
  mockFetch(async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET' })
    const i = idx++
    if (i === 0) return makeResponse(401, { message: 'No session' })
    throw new Error(`Unexpected fetch #${i}: ${url}`)
  })
  const client = new ApiClient()
  const result = await client.refreshToken()
  assert(result === false, '(c) refreshToken returns false on 401')
  assertEq(calls.length, 1, '(c) exactly 1 fetch call — NO recursion')
  assertEq(calls[0].url, '/auth/refresh', '(c) single POST /auth/refresh')
  cleanup()
}

async function testRefreshTokenNetworkError() {
  before()
  let callCount = 0
  mockFetch(async (url, opts) => {
    callCount++
    throw new Error('Network error')
  })
  const client = new ApiClient()
  client.setToken('some-token')
  const result = await client.refreshToken()
  assert(result === false, '(d) refreshToken returns false on network error')
  assertEq(callCount, 1, '(d) exactly 1 fetch call — error caught cleanly')
  cleanup()
}

async function testConfirmAgain() {
  before()
  const sent = []
  mockFetch(async (url, opts) => {
    sent.push(opts.headers['X-Confirm'] || null)
    return opts.headers['X-Confirm'] === 'tok' ? makeResponse(200, { ok: true }) : makeResponse(428, { code: 'confirm_required', method: 'password' })
  })
  const client = new ApiClient()
  client.setToken('t')
  client.onConfirm = async (method) => (method === 'password' ? 'tok' : null)
  assert((await client.delete('/apps/x')).ok, '(e) a confirmed action is repeated with the token')
  assertEq(JSON.stringify(sent), '[null,"tok"]', '(e) asked once')
  client.onConfirm = async () => null
  const err = await client.delete('/apps/x').catch(e => e)
  assertEq(err.status, 428, '(e) cancelling leaves the action undone')
  client.onConfirm = async () => 'stale'
  assertEq((await client.delete('/apps/x').catch(e => e)).status, 428, '(e) a refused token does not ask for ever')
  cleanup()
}

function testEnvFile() {
  const { vars, badLines } = parseEnv('A=1\nexport B="x y"\nC= # note\nnope\nK="-----BEGIN\nZ=1\n-----END"\nD=a#b')
  assertEq(JSON.stringify(vars), JSON.stringify([{ key: 'A', value: '1' }, { key: 'B', value: 'x y' }, { key: 'C', value: '' }, { key: 'D', value: 'a#b' }]), '(f) .env text')
  assertEq(badLines.join(), '4,5,6,7', '(f) names the lines it cannot use')
  const open = parseEnv('MOTTO=\'tis the season\nB=2\nC="x" # say "hi"')
  assertEq(JSON.stringify(open.vars.map(v => v.value)), JSON.stringify(["'tis the season", '2', 'x']), '(f) a lone quote does not swallow the rest')
  assertEq(mergeVars([{ key: '', value: 'typed first' }], [{ key: 'A', value: '1' }]).length, 2, '(f) a value without a name yet is kept')
  for (const bad of ['//evil.example', '/\t/evil.example/login', '/\n/evil.example', '/\r/evil.example', '/\\evil.example', 'https://evil.example', '/%2F/x/..//evil.example', undefined, ['/a']]) {
    const got = internalPath(bad, 'http://localhost:3000')
    assert(got === null || new URL(got, 'http://localhost:3000').origin === 'http://localhost:3000', `(g) stays here: ${JSON.stringify(bad)} -> ${got}`)
  }
  assertEq(internalPath('/\t/evil.example/login', 'http://localhost:3000'), null, '(g) a tab does not hide another site')
  assertEq(internalPath('/cli?code=AB-CD', 'http://localhost:3000'), '/cli?code=AB-CD', '(g) an own page')
  const merged = mergeVars([{ key: 'A', value: 'typed' }, { key: '', value: '' }], [{ key: 'A', value: '' }, { key: 'E', value: '' }])
  assertEq(JSON.stringify(merged), JSON.stringify([{ key: 'A', value: 'typed' }, { key: 'E', value: '' }]), '(f) a typed value is not wiped')
  assertEq(JSON.stringify(toEnvObject(merged)), '{"A":"typed"}', '(f) empty rows are not sent')
}

console.log('\n=== ApiClient.request() Recursion Guard Tests ===\n')
try {
  await testNormal401RefreshSuccess()
  await testNormal401RefreshFails()
  await testDirectRefresh401()
  await testRefreshTokenNetworkError()
  await testConfirmAgain()
  testEnvFile()
} catch (e) {
  console.error('UNEXPECTED ERROR:', e)
  failed++
}
console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`)
process.exit(failed > 0 ? 1 : 0)
