const config = require('./config');

let db = null;

function getDb() {
  if (db) return db;
  const Database = require('better-sqlite3');
  const dbPath = require('./services/legacyNames').databaseFile(config.DATA_PATH);
  db = new Database(dbPath);
  try { require('fs').chmodSync(dbPath, 0o600); } catch {}
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initSchema();
  runMigrations();
  return db;
}

function runMigrations() {
  const row = db.prepare('SELECT MAX(version) as v FROM _schema_version').get();
  const version = row ? row.v || 0 : 0;

  if (version < 1) {
    const hasProjectUserId = db.prepare("SELECT COUNT(*) as c FROM pragma_table_info('projects') WHERE name = 'user_id'").get().c > 0;
    if (!hasProjectUserId) {
      db.exec("ALTER TABLE projects ADD COLUMN user_id INTEGER REFERENCES users(id)");
    }
    const hasAppConfigUserId = db.prepare("SELECT COUNT(*) as c FROM pragma_table_info('app_configs') WHERE name = 'user_id'").get().c > 0;
    if (!hasAppConfigUserId) {
      db.exec("ALTER TABLE app_configs ADD COLUMN user_id INTEGER REFERENCES users(id)");
    }
    db.prepare('INSERT INTO _schema_version (version) VALUES (1)').run();
  }

  if (version < 2) {
    const hasGithubUsername = db.prepare("SELECT COUNT(*) as c FROM pragma_table_info('users') WHERE name = 'github_username'").get().c > 0;
    if (!hasGithubUsername) {
      db.exec("ALTER TABLE users ADD COLUMN github_username TEXT");
    }
    db.prepare('INSERT INTO _schema_version (version) VALUES (2)').run();
  }

  if (version < 3) {
    const cols = ['domain', 'ssl', 'custom_domains', 'previews', 'user_id'];
    for (const col of cols) {
      const exists = db.prepare(`SELECT COUNT(*) as c FROM pragma_table_info('app_configs') WHERE name = '${col}'`).get().c > 0;
      if (!exists) {
        switch (col) {
          case 'domain': db.exec("ALTER TABLE app_configs ADD COLUMN domain TEXT"); break;
          case 'ssl': db.exec("ALTER TABLE app_configs ADD COLUMN ssl INTEGER DEFAULT 0"); break;
          case 'custom_domains': db.exec("ALTER TABLE app_configs ADD COLUMN custom_domains TEXT DEFAULT '{}'"); break;
          case 'previews': db.exec("ALTER TABLE app_configs ADD COLUMN previews TEXT DEFAULT '{}'"); break;
          case 'user_id': db.exec("ALTER TABLE app_configs ADD COLUMN user_id INTEGER REFERENCES users(id)"); break;
        }
      }
    }
    db.prepare('INSERT INTO _schema_version (version) VALUES (3)').run();
  }

  if (version < 4) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS autopsies (
        id TEXT PRIMARY KEY,
        deployment_id TEXT,
        repo_name TEXT NOT NULL,
        detected_at TEXT NOT NULL,
        reason TEXT NOT NULL,
        exit_code INTEGER,
        oom_killed INTEGER NOT NULL DEFAULT 0,
        drill INTEGER NOT NULL DEFAULT 0,
        log_tail TEXT NOT NULL DEFAULT '[]',
        metrics TEXT NOT NULL DEFAULT '{}',
        commit_info TEXT NOT NULL DEFAULT '{}',
        rolled_back_to TEXT,
        rollback_status TEXT NOT NULL DEFAULT 'none',
        alert_sent INTEGER NOT NULL DEFAULT 0,
        suggestions TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_autopsies_repo ON autopsies(repo_name, detected_at);
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (4)').run();
  }

  if (version < 5) {
    const hasAiRootCause = db.prepare("SELECT COUNT(*) as c FROM pragma_table_info('autopsies') WHERE name = 'ai_root_cause'").get().c > 0;
    if (!hasAiRootCause) {
      db.exec('ALTER TABLE autopsies ADD COLUMN ai_root_cause TEXT');
    }
    db.prepare('INSERT INTO _schema_version (version) VALUES (5)').run();
  }

  if (version < 6) {
    for (const col of ['prev_hash', 'hash']) {
      const exists = db.prepare(`SELECT COUNT(*) as c FROM pragma_table_info('audit_log') WHERE name = '${col}'`).get().c > 0;
      if (!exists) db.exec(`ALTER TABLE audit_log ADD COLUMN ${col} TEXT`);
    }
    db.prepare('INSERT INTO _schema_version (version) VALUES (6)').run();
  }

  if (version < 7) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS organizations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      -- Who may reach which app, besides the owner role (sees all) and the app's creator (apps.user_id).
      CREATE TABLE IF NOT EXISTS app_access (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_name TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        granted_by INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(repo_name, user_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_app_access_user ON app_access(user_id);

      -- One-time invite links. Only a hash of the token is stored; the link is shown once.
      CREATE TABLE IF NOT EXISTS invites (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL,
        apps TEXT NOT NULL DEFAULT '[]',
        note TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT NOT NULL,
        used_at TEXT,
        used_by INTEGER,
        revoked_at TEXT
      );
    `);
    if (!db.prepare('SELECT 1 FROM organizations LIMIT 1').get()) {
      db.prepare('INSERT INTO organizations (name) VALUES (?)').run(process.env.ORG_NAME || 'My Organization');
    }
    db.prepare("UPDATE users SET role = 'owner' WHERE role = 'admin'").run();
    db.prepare("UPDATE users SET role = 'developer' WHERE role = 'member'").run();
    const hasOwner = db.prepare("SELECT 1 FROM users WHERE role = 'owner' LIMIT 1").get();
    const first = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
    if (!hasOwner && first) db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(first.id);
    db.prepare('INSERT INTO _schema_version (version) VALUES (7)').run();
  }

  if (version < 8) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS node_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        source TEXT NOT NULL,
        level TEXT NOT NULL,
        app TEXT,
        message TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_node_logs_at ON node_logs(at);
      CREATE INDEX IF NOT EXISTS idx_node_logs_source ON node_logs(source, id);
      CREATE INDEX IF NOT EXISTS idx_node_logs_level ON node_logs(level, id);
      CREATE TABLE IF NOT EXISTS node_log_cursors (
        name TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (8)').run();
  }

  if (version < 9) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS audit_scans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        score INTEGER NOT NULL,
        counts TEXT NOT NULL,
        results TEXT NOT NULL,
        run_by TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_scans_at ON audit_scans(at);
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (9)').run();
  }

  if (version < 10) {
    const addColumn = (table, col, ddl) => {
      const exists = db.prepare(`SELECT COUNT(*) as c FROM pragma_table_info('${table}') WHERE name = ?`).get(col).c > 0;
      if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addColumn('organizations', 'mode', "mode TEXT NOT NULL DEFAULT 'solo'");
    if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 1) db.prepare("UPDATE organizations SET mode = 'team'").run();
    addColumn('app_configs', 'require_approval', 'require_approval INTEGER NOT NULL DEFAULT 0');
    addColumn('app_configs', 'production_branch', 'production_branch TEXT');
    addColumn('app_env_vars', 'scope', "scope TEXT NOT NULL DEFAULT 'all'");
    addColumn('app_access', 'branches', 'branches TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_name TEXT NOT NULL,
        full_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        kind TEXT NOT NULL DEFAULT 'upstream',
        user_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_app_sources_repo ON app_sources(repo_name);
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (10)').run();
  }

  if (version < 11) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (11)').run();
  }

  if (version < 12) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS central_users (
        central_user_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE,
        email TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (12)').run();
  }

  if (version < 13) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS used_rollback_tokens (
        token_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (13)').run();
  }

  if (version < 14) {
    // Which branches get a preview when pushed: a JSON list of branch rules, NULL = every branch (the old behaviour).
    const has = db.prepare("SELECT COUNT(*) as c FROM pragma_table_info('app_configs') WHERE name = 'preview_branches'").get().c > 0;
    if (!has) db.exec('ALTER TABLE app_configs ADD COLUMN preview_branches TEXT');
    db.prepare('INSERT INTO _schema_version (version) VALUES (14)').run();
  }

  if (version < 15) {
    // An app's chosen subdomain (NULL = the repo name), and teams that give their people access to apps.
    const addColumn = (table, col, ddl) => {
      const exists = db.prepare(`SELECT COUNT(*) as c FROM pragma_table_info('${table}') WHERE name = ?`).get(col).c > 0;
      if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addColumn('app_configs', 'subdomain', 'subdomain TEXT');
    addColumn('invites', 'team_id', 'team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS team_apps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id INTEGER NOT NULL,
        repo_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(team_id, repo_name),
        FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_team_apps_repo ON team_apps(repo_name);
    `);
    db.prepare('INSERT INTO _schema_version (version) VALUES (15)').run();
  }

  if (version < 16) {
    // users.sessions_from: sign-ins from before this moment (a password change) are over. app_configs.root_dir: the folder of the
    // repository an app is built from, so one repository can hold several apps (app_sources: unique per app, not per server).
    // autopsies.rollback_reason: why a crash was not rolled back.
    const add = (table, col, type) => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all();
      if (cols.length && !cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
    };
    db.transaction(() => {
      add('users', 'sessions_from', 'INTEGER NOT NULL DEFAULT 0');
      add('app_configs', 'root_dir', 'TEXT');
      add('autopsies', 'rollback_reason', 'TEXT');
      db.exec(`
        CREATE TABLE app_sources_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          repo_name TEXT NOT NULL,
          full_name TEXT NOT NULL COLLATE NOCASE,
          kind TEXT NOT NULL DEFAULT 'upstream',
          user_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(full_name, repo_name)
        );
        INSERT INTO app_sources_new (id, repo_name, full_name, kind, user_id, created_at) SELECT id, repo_name, full_name, kind, user_id, created_at FROM app_sources;
        DROP TABLE app_sources;
        ALTER TABLE app_sources_new RENAME TO app_sources;
        CREATE INDEX IF NOT EXISTS idx_app_sources_repo ON app_sources(repo_name);
      `);
      db.prepare('INSERT INTO _schema_version (version) VALUES (16)').run();
    })();
  }

  if (version < 17) {
    // Phone-code sign-in (services/twoFactorService.js): the phone's key, since when it is on, the last code used, backup code hashes.
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    db.transaction(() => {
      for (const [col, type] of [['totp_secret_encrypted', 'TEXT'], ['totp_enabled_at', 'TEXT'], ['totp_last_step', 'INTEGER NOT NULL DEFAULT 0'], ['totp_backup_codes', 'TEXT']]) {
        if (!cols.includes(col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
      }
      db.prepare('INSERT INTO _schema_version (version) VALUES (17)').run();
    })();
  }

  if (version < 18) {
    // The server's own lines in Server logs carry the product name (services/legacyNames.js renames the files)
    db.transaction(() => {
      db.prepare("UPDATE node_logs SET source = 'homeport' WHERE source = 'sentinel'").run();
      db.prepare("UPDATE OR REPLACE node_log_cursors SET name = 'homeport:' || substr(name, 10) WHERE name LIKE 'sentinel:%'").run();
      db.prepare('INSERT INTO _schema_version (version) VALUES (18)').run();
    })();
  }

  if (version < 19) {
    // Containers that ended normally were marked as errors
    db.transaction(() => {
      db.prepare("UPDATE node_logs SET level = 'info' WHERE source = 'docker' AND level = 'error' AND message LIKE '% die % (exit 0)'").run();
      db.prepare('INSERT INTO _schema_version (version) VALUES (19)').run();
    })();
  }

  if (version < 20) {
    const has = db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'api_key_created_at');
    db.transaction(() => {
      if (!has) db.exec('ALTER TABLE users ADD COLUMN api_key_created_at TEXT');
      db.prepare('INSERT INTO _schema_version (version) VALUES (20)').run();
    })();
  }
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _schema_version (
      version INTEGER PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      api_key TEXT,
      role TEXT NOT NULL DEFAULT 'viewer',
      github_id TEXT,
      github_token_encrypted TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repo_name TEXT UNIQUE NOT NULL,
      repo_url TEXT,
      health_path TEXT DEFAULT '/health',
      container_port INTEGER,
      host_port INTEGER,
      is_sentinel INTEGER DEFAULT 0,
      project_id INTEGER,
      user_id INTEGER REFERENCES users(id),
      domain TEXT,
      ssl INTEGER DEFAULT 0,
      custom_domains TEXT DEFAULT '{}',
      previews TEXT DEFAULT '{}',
      registered_at TEXT,
      updated_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS app_env_vars (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repo_name TEXT NOT NULL,
      key TEXT NOT NULL,
      value_encrypted TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(repo_name, key)
    );

    CREATE TABLE IF NOT EXISTS deployments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deployment_id TEXT UNIQUE NOT NULL,
      repo_name TEXT NOT NULL,
      branch TEXT,
      commit_hash TEXT,
      pusher TEXT,
      state TEXT NOT NULL DEFAULT 'PENDING',
      failure_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS deployment_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deployment_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'INFO',
      message TEXT NOT NULL,
      timestamp TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_deployments_repo ON deployments(repo_name);
    CREATE INDEX IF NOT EXISTS idx_deployments_state ON deployments(state);
    CREATE INDEX IF NOT EXISTS idx_deployment_logs_deploy ON deployment_logs(deployment_id);
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token ON refresh_tokens(token);
    CREATE INDEX IF NOT EXISTS idx_app_configs_project ON app_configs(project_id);
    CREATE INDEX IF NOT EXISTS idx_app_env_vars_app ON app_env_vars(repo_name);

    CREATE TABLE IF NOT EXISTS custom_domains (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repo_name TEXT NOT NULL,
      domain TEXT NOT NULL,
      ssl_enabled INTEGER NOT NULL DEFAULT 1,
      ssl_provisioned_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(domain)
    );

    CREATE INDEX IF NOT EXISTS idx_custom_domains_repo ON custom_domains(repo_name);

    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS team_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'viewer',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(team_id, user_id),
      FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS team_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL,
      project_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(team_id, project_id),
      FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT,
      action TEXT NOT NULL,
      resource_type TEXT,
      resource_id TEXT,
      details TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS quotas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE,
      max_apps INTEGER NOT NULL DEFAULT 10,
      max_deployments_per_day INTEGER NOT NULL DEFAULT 50,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
    CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
    CREATE INDEX IF NOT EXISTS idx_team_members_team ON team_members(team_id);
    CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);

    CREATE TABLE IF NOT EXISTS autopsies (
      id TEXT PRIMARY KEY,
      deployment_id TEXT,
      repo_name TEXT NOT NULL,
      detected_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      exit_code INTEGER,
      oom_killed INTEGER NOT NULL DEFAULT 0,
      drill INTEGER NOT NULL DEFAULT 0,
      log_tail TEXT NOT NULL DEFAULT '[]',
      metrics TEXT NOT NULL DEFAULT '{}',
      commit_info TEXT NOT NULL DEFAULT '{}',
      rolled_back_to TEXT,
      rollback_status TEXT NOT NULL DEFAULT 'none',
      alert_sent INTEGER NOT NULL DEFAULT 0,
      suggestions TEXT NOT NULL DEFAULT '[]',
      ai_root_cause TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_autopsies_repo ON autopsies(repo_name, detected_at);
  `);
}

function close() {
  if (db) {
    db.close();
    db = null;
  }
}

module.exports = { getDb, close };
