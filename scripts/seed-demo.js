#!/usr/bin/env node
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { getDb } = require('../src/db');

const MARKER = '.sentinel-demo';
const repoDir = (name) => path.join(config.REPOS_BASE_PATH, name);

const PROJECTS = [
  { name: 'Storefront (demo)', description: 'Customer-facing shop: web app and API' },
  { name: 'Internal tools (demo)', description: 'Back-office apps for the team' },
]

const APPS = [
  {
    repo_name: 'storefront-web', project: 0, port: 3000, host_port: 4101, domain: 'shop.example.com', ssl: 1,
    deploys: [
      { state: 'SUCCESS', commit: 'a41f2c9e7d', minutes: 14, took: 62, msg: 'Add holiday banner' },
      { state: 'SUCCESS', commit: '7c3e19b2aa', minutes: 60 * 26, took: 58, msg: 'Faster product images' },
      { state: 'SUCCESS', commit: '19ab44d2c0', minutes: 60 * 72, took: 71, msg: 'Checkout copy fixes' },
    ],
  },
  {
    repo_name: 'storefront-api', project: 0, port: 8080, host_port: 4102, health: '/healthz',
    deploys: [
      { state: 'FAILED', commit: '9e1bc07a55', minutes: 38, took: 121, reason: 'Health check /healthz returned 502 three times in a row', msg: 'Switch cache to Redis' },
      { state: 'SUCCESS', commit: '44d2ab19f3', minutes: 60 * 5, took: 84, msg: 'Rate-limit login' },
      { state: 'SUCCESS', commit: '0b7716e2c4', minutes: 60 * 49, took: 90, msg: 'Order export endpoint' },
    ],
  },
  {
    repo_name: 'billing-worker', project: 0, port: 9000, host_port: 4103,
    deploys: [
      { state: 'STARTED', commit: 'f00dcafe12', minutes: 1, took: null, msg: 'Retry failed invoices' },
      { state: 'SUCCESS', commit: 'be11e5aa90', minutes: 60 * 30, took: 47, msg: 'Stripe webhook v2' },
    ],
  },
  {
    repo_name: 'admin-panel', project: 1, port: 3000, host_port: 4104, domain: 'admin.example.com', ssl: 1,
    deploys: [
      { state: 'SUCCESS', commit: 'c0ffee4211', minutes: 60 * 3, took: 55, msg: 'Members page' },
    ],
  },
]

const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString()

function remove(db) {
  const names = APPS.map(a => a.repo_name)
  const marks = names.map(() => '?').join(',')
  const ids = db.prepare(`SELECT deployment_id FROM deployments WHERE repo_name IN (${marks})`).all(...names).map(r => r.deployment_id)
  if (ids.length) db.prepare(`DELETE FROM deployment_logs WHERE deployment_id IN (${ids.map(() => '?').join(',')})`).run(...ids)
  db.prepare(`DELETE FROM deployments WHERE repo_name IN (${marks})`).run(...names)
  db.prepare(`DELETE FROM app_configs WHERE repo_name IN (${marks})`).run(...names)
  for (const n of names) {
    const dir = repoDir(n)
    if (fs.existsSync(path.join(dir, MARKER))) fs.rmSync(dir, { recursive: true, force: true })
    else if (fs.existsSync(dir)) console.warn(`Left ${dir} alone: it was not created by this script.`)
  }
  db.prepare(`DELETE FROM projects WHERE name IN (${PROJECTS.map(() => '?').join(',')})`).run(...PROJECTS.map(p => p.name))
}

function main() {
  const db = getDb()
  const owner = db.prepare("SELECT id, username FROM users WHERE role = 'owner' ORDER BY id LIMIT 1").get()
    || db.prepare('SELECT id, username FROM users ORDER BY id LIMIT 1').get()
  if (!owner) { console.error('No user yet: start the server once (it creates the admin user), then run this again.'); process.exit(1) }

  db.transaction(() => {
    remove(db)
    if (process.argv.includes('--remove')) return

    const projectIds = PROJECTS.map(p => db.prepare('INSERT INTO projects (name, description, user_id) VALUES (?, ?, ?)').run(p.name, p.description, owner.id).lastInsertRowid)

    for (const a of APPS) {
      db.prepare(`INSERT INTO app_configs (repo_name, repo_url, health_path, container_port, host_port, project_id, user_id, domain, ssl, registered_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(a.repo_name, `https://github.com/example/${a.repo_name}`, a.health || '/health', a.port, a.host_port, projectIds[a.project], owner.id,
          a.domain || null, a.ssl || 0, iso(60 * 24 * 10), iso(a.deploys[0].minutes))

      const dir = repoDir(a.repo_name)
      if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, MARKER))) throw new Error(`${dir} already exists and is not demo data: not touching it.`)
      fs.mkdirSync(path.join(dir, 'deployments'), { recursive: true })
      fs.mkdirSync(path.join(dir, 'logs'), { recursive: true })
      fs.writeFileSync(path.join(dir, MARKER), 'Created by scripts/seed-demo.js\n')
      const pipelineLog = []
      a.deploys.slice().reverse().forEach((d, i) => {
        const id = `deploy-${a.repo_name}-demo${i + 1}`
        const start = iso(d.minutes)
        const end = d.took == null ? start : new Date(Date.parse(start) + d.took * 1000).toISOString()
        db.prepare(`INSERT INTO deployments (deployment_id, repo_name, branch, commit_hash, pusher, state, failure_reason, created_at, updated_at)
                    VALUES (?, ?, 'main', ?, ?, ?, ?, ?, ?)`)
          .run(id, a.repo_name, d.commit, owner.username, d.state, d.reason || null, start, end)
        fs.writeFileSync(path.join(dir, 'deployments', `${id}.json`), JSON.stringify({
          deployment_id: id, repo_name: a.repo_name, branch: 'main', commit_hash: d.commit, pusher: owner.username,
          state: d.state, failure_reason: d.reason || null, created_at: start, updated_at: end,
        }, null, 2))
        const lines = [
          `Commit ${d.commit.slice(0, 7)}: ${d.msg}`,
          'Cloning repository (branch main)',
          'Pre-flight Guard: 0 secrets, 0 blocking findings',
          `docker build -t ${a.repo_name}:${d.commit.slice(0, 7)} .`,
          'Step 1/8 : FROM node:20-alpine',
          'Step 8/8 : CMD ["npm", "start"]',
          ...(d.state === 'STARTED' ? ['Building…'] : ['Image built', `Starting container on port ${a.host_port}`]),
          ...(d.state === 'SUCCESS' ? [`Health check ${a.health || '/health'} → 200`, 'Traffic switched to the new version', 'Deployment SUCCESS'] : []),
          ...(d.state === 'FAILED' ? [`Health check ${a.health || '/health'} → 502`, `Health check ${a.health || '/health'} → 502`, `Health check ${a.health || '/health'} → 502`, 'Rolling back to the previous version', 'Deployment FAILED'] : []),
        ]
        lines.forEach((m, j) => pipelineLog.push(`[${new Date(Date.parse(start) + j * 3000).toISOString()}] [${/502|FAILED/.test(m) ? 'ERROR' : 'INFO'}] [${id}] ${m}`))
        lines.forEach((m, j) => db.prepare('INSERT INTO deployment_logs (deployment_id, level, message, timestamp) VALUES (?, ?, ?, ?)')
          .run(id, /502|FAILED/.test(m) ? 'ERROR' : 'INFO', m, new Date(Date.parse(start) + j * 3000).toISOString()))
      })
      fs.writeFileSync(path.join(dir, 'logs', 'pipeline.log'), pipelineLog.join('\n') + '\n')
      const liveIdx = a.deploys.slice().reverse().map(d => d.state).lastIndexOf('SUCCESS')
      if (liveIdx !== -1) fs.writeFileSync(path.join(dir, 'active_image.txt'), `${a.repo_name}:deploy-${a.repo_name}-demo${liveIdx + 1}\n`)
    }
  })()

  console.log(process.argv.includes('--remove')
    ? 'Demo data removed.'
    : `Added ${PROJECTS.length} demo projects and ${APPS.length} demo apps (owner: ${owner.username}). Remove them with: node scripts/seed-demo.js --remove`)
}

main()
