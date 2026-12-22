const API_BASE = process.env.NEXT_PUBLIC_API_URL || ''

class ApiClient {
  constructor() {
    this.token = null
    this._refreshPromise = null
    this.onConfirm = null // set by ConfirmAgain: (method) => one-time token, or null when the person cancels
  }

  setToken(token) { this.token = token }
  clearToken() { this.token = null }

  getHeaders() {
    const h = { 'Content-Type': 'application/json' }
    if (this.token) h['Authorization'] = `Bearer ${this.token}`
    return h
  }

  async request(method, path, body, confirmToken) {
    const opts = { method, headers: this.getHeaders(), credentials: 'include' }
    if (confirmToken) opts.headers['X-Confirm'] = confirmToken
    if (body !== undefined) opts.body = JSON.stringify(body)
    let res = await fetch(`${API_BASE}${path}`, opts)
    if (res.status === 401 && path !== '/auth/refresh') {
      const ok = await this.refreshToken()
      if (!ok) { this.clearToken(); return null }
      opts.headers['Authorization'] = `Bearer ${this.token}`
      if (body !== undefined) opts.body = JSON.stringify(body)
      res = await fetch(`${API_BASE}${path}`, opts)
    }
    if (!res.ok) {
      let data; try { data = await res.json() } catch (e) { data = null }
      if (data?.code === 'confirm_required' && this.onConfirm && !confirmToken) {
        const token = await this.onConfirm(data.method)
        if (token) return this.request(method, path, body, token)
        throw Object.assign(new Error('Not confirmed, so nothing was changed.'), { status: res.status })
      }
      const err = new Error(data?.message || `Request failed (${res.status})`)
      err.status = res.status; throw err
    }
    return res.status === 204 ? null : res.json()
  }

  get(path, params) {
    let url = path
    if (params) {
      const qs = Object.entries(params).filter(([,v]) => v != null).map(([k,v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
      if (qs) url += `?${qs}`
    }
    return this.request('GET', url)
  }

  post(path, body) { return this.request('POST', path, body) }

  async download(path, params, fallbackName) {
    let url = path
    if (params) {
      const qs = Object.entries(params).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
      if (qs) url += `?${qs}`
    }
    let res = await fetch(`${API_BASE}${url}`, { headers: this.getHeaders(), credentials: 'include' })
    if (res.status === 401 && await this.refreshToken()) res = await fetch(`${API_BASE}${url}`, { headers: this.getHeaders(), credentials: 'include' })
    if (!res.ok) { let m; try { m = (await res.json()).message } catch (e) {} throw new Error(m || `Download failed (${res.status})`) }
    const blob = await res.blob()
    const name = (/filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '') || [])[1] || fallbackName
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = name
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  put(path, body) { return this.request('PUT', path, body) }
  patch(path, body) { return this.request('PATCH', path, body) }
  delete(path) { return this.request('DELETE', path) }

  // With phone codes on, the answer to the password alone is { two_factor_required }: send it again with the code.
  login(username, password, code) { return this.post('/auth/login', { username, password, ...(code ? { code } : {}) }) }
  // `invite` is the token from an invite link (everyone except the very first user needs one)
  register(username, email, password, { invite, setupCode } = {}) { return this.post('/auth/register', { username, email, password, invite, setup_code: setupCode }) }
  createApiKey() { return this.post('/auth/api-key') }
  deleteApiKey() { return this.delete('/auth/api-key') }
  confirm(method, value) { return this.post('/auth/confirm', { [method]: value }) }
  describeCliLogin(code) { return this.get(`/auth/cli/${encodeURIComponent(code)}`) }
  answerCliLogin(code, allow) { return this.post(`/auth/cli/${encodeURIComponent(code)}`, { allow }) }
  // Ends every other session of this person; this browser goes on with the new token.
  async changePassword(current, wanted) { const r = await this.post('/auth/password', { current_password: current, new_password: wanted }); if (r?.accessToken) this.setToken(r.accessToken); return r }
  setupTwoFactor(password) { return this.post('/auth/2fa/setup', { password }) }
  // Ends every other session too, so it answers with a new token like changePassword.
  async enableTwoFactor(code) { const r = await this.post('/auth/2fa/enable', { code }); if (r?.accessToken) this.setToken(r.accessToken); return r }
  disableTwoFactor(password, code) { return this.post('/auth/2fa/disable', { password, code }) }
  resetMemberTwoFactor(id) { return this.delete(`/members/${encodeURIComponent(id)}/2fa`) }
  getSignupStatus() { return this.get('/auth/signup-status') }

  getCanary(name) { return this.get(`/apps/${encodeURIComponent(name)}/canary`) }
  setStrategy(name, data) { return this.put(`/apps/${encodeURIComponent(name)}/strategy`, data) }
  promoteCanary(name) { return this.post(`/apps/${encodeURIComponent(name)}/canary/promote`) }
  abortCanary(name, reason) { return this.post(`/apps/${encodeURIComponent(name)}/canary/abort`, reason ? { reason } : {}) }
  switchBlueGreen(name, to) { return this.post(`/apps/${encodeURIComponent(name)}/bluegreen/switch`, { to }) }

  getOrg() { return this.get('/orgs/me') }
  renameOrg(name) { return this.patch('/orgs/me', { name }) }
  listMembers() { return this.get('/members') }
  updateMemberRole(id, role) { return this.patch(`/members/${encodeURIComponent(id)}`, { role }) }
  removeMember(id) { return this.delete(`/members/${encodeURIComponent(id)}`) }
  listInvites() { return this.get('/invites') }
  createInvite(data) { return this.post('/invites', data) }
  revokeInvite(id) { return this.delete(`/invites/${encodeURIComponent(id)}`) }
  describeInvite(token) { return this.get(`/invites/${encodeURIComponent(token)}`) }
  getAppAccess(name) { return this.get(`/apps/${encodeURIComponent(name)}/access`) }
  setAppAccess(name, userIds, branches) { return this.put(`/apps/${encodeURIComponent(name)}/access`, { user_ids: userIds, ...(branches ? { branches } : {}) }) }
  setOrgMode(mode) { return this.patch('/orgs/me', { mode }) }

  getCentralPublic() { return this.get('/central/public') }
  getCentralStatus() { return this.get('/central/status') }
  startCentralLink(body) { return this.post('/central/link/start', body || {}) }
  pollCentralLink() { return this.post('/central/link/poll') }
  unlinkCentral() { return this.delete('/central') }
  connectCentralAccount() { return this.post('/central/connect') }
  disconnectCentralAccount() { return this.delete('/central/connect') }
  centralStartUrl() { return `${API_BASE}/central/start` }
  getDomainSettings() { return this.get('/settings/domain') }
  setBaseDomain(baseDomain) { return this.put('/settings/domain', { base_domain: baseDomain }) }
  connectCloudflare(apiToken, baseDomain) { return this.post('/settings/cloudflare', { api_token: apiToken, base_domain: baseDomain }) }
  syncCloudflare() { return this.post('/settings/cloudflare/sync') }
  disconnectCloudflare(cleanup) { return this.delete(`/settings/cloudflare${cleanup ? '?cleanup=1' : ''}`) }
  addDomain(name, domain) { return this.post(`/apps/${encodeURIComponent(name)}/domains`, { domain }) }
  verifyDomain(name, domain) { return this.post(`/apps/${encodeURIComponent(name)}/domains/${encodeURIComponent(domain)}/verify`) }
  removeDomain(name, domain) { return this.delete(`/apps/${encodeURIComponent(name)}/domains/${encodeURIComponent(domain)}`) }

  getProtection(name) { return this.get(`/apps/${encodeURIComponent(name)}/protection`) }
  setProtection(name, data) { return this.put(`/apps/${encodeURIComponent(name)}/protection`, data) }
  // Which branches get a preview: { branches: [rule...] | null }, null = every branch.
  getPreviewBranches(name) { return this.get(`/apps/${encodeURIComponent(name)}/preview-branches`) }
  setPreviewBranches(name, branches) { return this.put(`/apps/${encodeURIComponent(name)}/preview-branches`, { branches }) }
  listRequests(name) { return this.get(`/apps/${encodeURIComponent(name)}/requests`) }
  approveRequest(name, id) { return this.post(`/apps/${encodeURIComponent(name)}/deployments/${encodeURIComponent(id)}/approve`) }
  rejectRequest(name, id, reason) { return this.post(`/apps/${encodeURIComponent(name)}/deployments/${encodeURIComponent(id)}/reject`, reason ? { reason } : {}) }
  listSources(name) { return this.get(`/apps/${encodeURIComponent(name)}/sources`) }
  addSource(name, fullName) { return this.post(`/apps/${encodeURIComponent(name)}/sources`, { full_name: fullName }) }
  removeSource(name, id) { return this.delete(`/apps/${encodeURIComponent(name)}/sources/${encodeURIComponent(id)}`) }

  async refreshToken() {
    if (this._refreshPromise) return this._refreshPromise
    this._refreshPromise = (async () => {
      try {
        const data = await this.post('/auth/refresh')
        if (data?.accessToken) { this.setToken(data.accessToken); return true }
        return false
      } catch (e) { return false }
      finally { this._refreshPromise = null }
    })()
    return this._refreshPromise
  }

  /** Reads a live stream with the token in the header. Reconnects until stop() is called. */
  stream(path, { onData, onLive = () => {} }) {
    const stop = new AbortController()
    const read = async () => {
      let res = await fetch(`${API_BASE}${path}`, { headers: this.getHeaders(), signal: stop.signal })
      if (res.status === 401 && await this.refreshToken()) res = await fetch(`${API_BASE}${path}`, { headers: this.getHeaders(), signal: stop.signal })
      if (!res.ok) return res.status >= 500 || res.status === 429
      onLive(true)
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let rest = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return true
        const events = (rest + value).split('\n\n')
        rest = events.pop()
        for (const event of events) {
          const line = /^data: ?(.*)$/m.exec(event)
          if (!line) continue
          try { onData(JSON.parse(line[1])) } catch { /* not for us */ }
        }
      }
    }
    const run = async () => {
      let again = true
      let wait = 3000
      while (again && !stop.signal.aborted) {
        const started = Date.now()
        again = await read().catch(() => true)
        if (stop.signal.aborted) return
        onLive(false)
        wait = Date.now() - started > 10000 ? 3000 : Math.min(wait * 1.5, 30000)
        await new Promise(resolve => setTimeout(resolve, wait))
      }
    }
    run()
    return () => stop.abort()
  }

  logout() { return this.post('/auth/logout') }
  getMe() { return this.get('/users/me') }
  listApps() { return this.get('/apps') }
  getApp(name) { return this.get(`/apps/${encodeURIComponent(name)}`) }
  updateAppConfig(name, data) { return this.post(`/apps/${encodeURIComponent(name)}/config`, data) }
  patchApp(name, data) { return this.patch(`/apps/${encodeURIComponent(name)}`, data) }
  rollbackToDeployment(name, depId) { return this.post(`/apps/${encodeURIComponent(name)}/deployments/${encodeURIComponent(depId)}/rollback`) }
  deleteApp(name) { return this.delete(`/apps/${encodeURIComponent(name)}`) }
  setSubdomain(name, subdomain) { return this.patch(`/apps/${encodeURIComponent(name)}/domain`, { subdomain }) }
  listCustomDomains(name) { return this.get(`/apps/${encodeURIComponent(name)}/custom-domains`) }
  addCustomDomain(name, domain) { return this.post(`/apps/${encodeURIComponent(name)}/custom-domains/${encodeURIComponent(domain)}`) }
  removeCustomDomain(name, domain) { return this.delete(`/apps/${encodeURIComponent(name)}/custom-domains/${encodeURIComponent(domain)}`) }
  enablePreview(name, branch) { return this.put(`/apps/${encodeURIComponent(name)}/previews/${encodeURIComponent(branch)}`) }
  disablePreview(name, branch) { return this.delete(`/apps/${encodeURIComponent(name)}/previews/${encodeURIComponent(branch)}`) }
  listAppDeployments(name) { return this.get(`/apps/${encodeURIComponent(name)}/deployments`) }
  getDeployment(id) { return this.get(`/deployments/${encodeURIComponent(id)}`) }
  listDeployments(params) { return this.get('/deployments', params) }
  triggerDeploy(name, data) { return this.post(`/apps/${encodeURIComponent(name)}/deploy`, data) }
  listEnvVars(name) { return this.get(`/apps/${encodeURIComponent(name)}/env`) }
  setEnvVar(name, key, value, scope) { return this.post(`/apps/${encodeURIComponent(name)}/env`, { key, value, ...(scope ? { scope } : {}) }) }
  deleteEnvVar(name, key) { return this.delete(`/apps/${encodeURIComponent(name)}/env/${encodeURIComponent(key)}`) }
  getDeploymentLogs(id) { return this.get(`/deployments/${encodeURIComponent(id)}/logs`) }
  listProjects() { return this.get('/projects') }
  getProject(id) { return this.get(`/projects/${encodeURIComponent(id)}`) }
  createProject(data) { return this.post('/projects', data) }
  getHealth() { return this.get('/health') }
  listTeams() { return this.get('/teams') }
  getTeam(id) { return this.get(`/teams/${encodeURIComponent(id)}`) }
  createTeam(data) { return this.post('/teams', data) }
  deleteTeam(id) { return this.delete(`/teams/${encodeURIComponent(id)}`) }
  addTeamApp(teamId, repoName) { return this.post(`/teams/${encodeURIComponent(teamId)}/apps`, { repo_name: repoName }) }
  removeTeamApp(teamId, repoName) { return this.delete(`/teams/${encodeURIComponent(teamId)}/apps/${encodeURIComponent(repoName)}`) }
  addTeamMember(teamId, data) { return this.post(`/teams/${encodeURIComponent(teamId)}/members`, data) }
  removeTeamMember(teamId, userId) { return this.delete(`/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`) }
  addTeamProject(teamId, data) { return this.post(`/teams/${encodeURIComponent(teamId)}/projects`, data) }
  removeTeamProject(teamId, projId) { return this.delete(`/teams/${encodeURIComponent(teamId)}/projects/${encodeURIComponent(projId)}`) }
  getServerMetrics() { return this.get('/monitoring/health') }
  getAuditLog(params) { return this.get('/audit-log', params) }
  getTrail(params) { return this.get('/trail', params) }
  exportTrail(params, format) { return this.download('/trail/export', { ...params, format }, `homeport-trail.${format}`) }
  getKeys() { return this.get('/keys') }
  getOverview() { return this.get('/overview') }
  getAdminOverview() { return this.get('/overview/admin') }
  runScan() { return this.post('/audit-scan') }
  getLatestScan() { return this.get('/audit-scan/latest') }
  getScanHistory() { return this.get('/audit-scan/history') }
  getNodeLogs(params) { return this.get('/nodelogs', params) }
  getNodeLogSummary() { return this.get('/nodelogs/summary') }
  collectNodeLogs() { return this.post('/nodelogs/collect') }
  getTunnel(name) { return this.get(`/apps/${encodeURIComponent(name)}/tunnel`) }
  setTunnel(name, body) { return this.post(`/apps/${encodeURIComponent(name)}/tunnel`, body) }
  rotateKeys() { return this.post('/keys/rotate', { confirm: true }) }
  listUsers(params) { return this.get('/users', params) }
  updateUser(id, data) { return this.patch(`/users/${encodeURIComponent(id)}`, data) }
  getGithubRepos() { return this.get('/github/repos') }
  getEnvTemplate(repo, branch, rootDir) { return this.get('/github/env-template', { repo, branch: branch || null, root_dir: rootDir || null }) }
  importGithubRepo(data) { return this.post('/apps/import', data) }
  getGithubStatus() { return this.get('/github/status') }
  startGithubDevice() { return this.post('/github/device/start') }
  pollGithubDevice(session) { return this.post('/github/device/poll', { session }) }
  setGithubClientId(clientId) { return this.put('/settings/github', { client_id: clientId }) }
  ensureWebhook(name) { return this.post(`/apps/${encodeURIComponent(name)}/webhook`) }
  disconnectGithub() { return this.post('/auth/github/disconnect') }

  getVersions(name) { return this.get(`/apps/${encodeURIComponent(name)}/versions`) }
  createRollbackToken(name, depId) { return this.post(`/apps/${encodeURIComponent(name)}/deployments/${encodeURIComponent(depId)}/rollback-token`) }
  describeRollbackLink(token) { return this.get(`/rollback-links/${encodeURIComponent(token)}`) }
  performRollbackLink(token) { return this.post(`/rollback-links/${encodeURIComponent(token)}`) }
  getPreflight(name, depId) { return this.get(`/apps/${encodeURIComponent(name)}/preflight/${encodeURIComponent(depId)}`) }
  runPreflight(name) { return this.post(`/apps/${encodeURIComponent(name)}/preflight`) }
  getRuntimeLogs(name, tail) { return this.get(`/apps/${encodeURIComponent(name)}/logs`, { tail }) }
  listAutopsies(name) { return this.get(`/apps/${encodeURIComponent(name)}/autopsies`) }
  getAutopsy(id) { return this.get(`/autopsies/${encodeURIComponent(id)}`) }
  explainAutopsy(id) { return this.post(`/autopsies/${encodeURIComponent(id)}/explain`) }
  getAlertSettings(name) { return this.get(`/apps/${encodeURIComponent(name)}/alerts`) }
  saveAlertSettings(name, data) { return this.put(`/apps/${encodeURIComponent(name)}/alerts`, data) }
  sendTestAlert(name) { return this.post(`/apps/${encodeURIComponent(name)}/alerts/test`) }
  getPublicStatus(name) { return this.get(`/status/${encodeURIComponent(name)}`) }
  getQuarantine(name) { return this.get(`/apps/${encodeURIComponent(name)}/quarantine`) }
  quarantineApp(name, reason) { return this.post(`/apps/${encodeURIComponent(name)}/quarantine`, reason ? { reason } : {}) }
  releaseQuarantine(name) { return this.post(`/apps/${encodeURIComponent(name)}/quarantine/release`) }
  verifyAuditLog(head) { return this.get('/audit-log/verify', { head }) }

  downloadQuarantineEvidence(name) {
    return this.download(`/apps/${encodeURIComponent(name)}/quarantine/evidence`, null, `quarantine-${name}.tar.gz`)
  }
}

const api = new ApiClient()
export default api
export { ApiClient }
