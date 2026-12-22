<p align="center">
  <img src=".github/media/banner.png" alt="Homeport. Build. Deploy. Host." width="860">
</p>

<p align="center">
  <strong>Your own deploy platform, on one server you own.</strong><br>
  Give it a GitHub repository. It builds it, checks it, puts it live, and rolls back when it breaks.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-4EC2B4?style=flat-square&labelColor=0C1420"></a>
  <img alt="Node.js 18 or newer" src="https://img.shields.io/badge/node-%E2%89%A5%2018-4EC2B4?style=flat-square&labelColor=0C1420">
  <img alt="Runs in Docker" src="https://img.shields.io/badge/runs%20in-Docker-4EC2B4?style=flat-square&labelColor=0C1420">
  <img alt="macOS, Linux and Windows" src="https://img.shields.io/badge/for-macOS%20%7C%20Linux%20%7C%20Windows-F26B66?style=flat-square&labelColor=0C1420">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#see-it-work">See it work</a> ·
  <a href="#features">Features</a> ·
  <a href="#command-line">Command line</a> ·
  <a href="#security">Security</a> ·
  <a href="#limits">Limits</a>
</p>

<p align="center">
  <img src=".github/media/deploy.gif" alt="Deploying a shop from GitHub: fill in the repository, paste the variables, watch the build log, and use the running shop" width="860">
</p>

<p align="center"><sub>A real deploy, from a GitHub link to a running shop. Only the waiting is sped up.</sub></p>

## Why Homeport

Hosted platforms are easy, until the bill grows with every app and teammate. A server of your own is cheap, until a bad deploy takes it down at night.

Homeport gives your server the safety net of a platform:

- **A bad version never replaces a good one.** The new version starts next to the old one and must pass its health check first.
- **A crash is explained, not just restarted.** You get the exit code, the last log lines, what changed, and a likely cause.
- **Your team can ship without holding the keys.** Developers deploy previews. An owner approves production.
- **It stays small.** One container, one SQLite file, about 31 MB of memory when idle.

## Quick start

You need macOS, Linux or Windows, with [Docker](https://docs.docker.com/get-docker/) and Node.js 18 or newer.

```bash
npm install -g https://github.com/vinoth12345678910/Homeport/releases/latest/download/homeport-cloud.tgz
homeport up
```

The first start builds the image, which takes a few minutes. Homeport then asks for your name, email and password, and prints the address of your dashboard: <http://localhost:3000/homeport>

Now deploy something. The repository needs a `Dockerfile`:

```bash
homeport deploy https://github.com/you/your-app
```

Add `--env-file .env` to send its variables along, or `--public` for a public HTTPS address at once.

## See it work

<table>
  <tr>
    <td width="50%"><img src=".github/media/team.gif" alt="A developer asks for a production deploy and the owner approves it"></td>
    <td width="50%"><img src=".github/media/rollback.gif" alt="Rolling back to an earlier version from the list of deployments"></td>
  </tr>
  <tr>
    <td><strong>Ask, approve, deploy.</strong> Dana, a developer, asks for production. Maya, the owner, approves.</td>
    <td><strong>Go back in a few clicks.</strong> The earlier version is still there, so nothing is built again.</td>
  </tr>
  <tr>
    <td width="50%"><img src=".github/media/crash.gif" alt="A crash report with the exit code, what changed, how it recovered and the likely cause"></td>
    <td width="50%"><img src=".github/media/terminal.gif" alt="Deploying from the terminal with homeport deploy"></td>
  </tr>
  <tr>
    <td><strong>Know why it crashed.</strong> We crashed this app on purpose. It was back within seconds, with a report.</td>
    <td><strong>Or stay in the terminal.</strong> The <code>homeport</code> command covers the daily work.</td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
    A[Push to GitHub] --> B[Check<br/>secrets, Dockerfile]
    B --> C[Build<br/>with Docker]
    C --> D[Try<br/>on a spare port]
    D -->|healthy 3 times| E[Live]
    D -->|not healthy| F[Old version<br/>keeps running]
    E --> G{Still healthy?}
    G -->|5 failed checks| H[Roll back]
    G -->|yes, every 30 s| G
```

Every app runs in its own container as a normal user, with 512 MB of memory, one CPU and almost no Linux privileges.

## Features

| | |
|---|---|
| **Deploy** | GitHub import, automatic deploys on push, private repositories, several apps from one repository, `.env` paste or upload |
| **Previews** | Every other branch can get its own container and address. Production is never touched |
| **Rollouts** | Checked replacement by default. Canary (10%, 50%, 100%) and blue-green for apps with a domain |
| **Recovery** | Health checks, automatic rollback, crash reports with likely causes, one-click rollback links |
| **Domains** | `my-app.yourdomain.com` for every app through Cloudflare, with HTTPS and no open ports. Or your own nginx |
| **Teams** | Owner, developer and viewer roles, teams, invite links, access per app and per branch, approvals |
| **Watch** | Live build and app logs, server metrics, Slack and Discord alerts, an optional public status page |
| **Protect** | Phone codes, encrypted variables, leaked-secret scan before each build, quarantine for an app you do not trust |

## Solo or team

Homeport starts **solo**: every deploy goes straight through. Invite somebody and it becomes a **team**.

| | Owner | Developer | Viewer |
|---|:---:|:---:|:---:|
| Deploy a preview | Yes | Yes | No |
| Deploy to production | Yes | Asks an owner | No |
| Roll back | Yes | No | No |
| Change variables | All | Preview only | No |
| See logs and crash reports | Every app | Their apps | Their apps |
| Manage people, domain and keys | Yes | No | No |

## Command line

```bash
homeport login                                 # sign in through your browser
homeport apps                                  # what is running
homeport deploy my-app --branch new-checkout   # deploy a branch
homeport logs my-app -f                        # follow the logs
homeport env my-app set DATABASE_URL=...       # set a variable
homeport rollback my-app                       # go back one version
homeport autopsies my-app                      # crash reports
homeport domain cloudflare yourdomain.com      # connect a domain
```

`homeport --help` lists everything. For scripts and CI, create a key in **Settings → API key** and set `HOMEPORT_API_KEY`.

## Connect GitHub and a domain

**GitHub, once per server.** Create an [OAuth app](https://github.com/settings/developers), tick **Enable Device Flow**, and paste its Client ID in **Settings**. After that, everybody connects with a short code. It works behind a router, too.

**A domain with Cloudflare.** Create an API token with *Cloudflare Tunnel: Edit* and *DNS: Edit*, then open **Admin → Domain**. Homeport makes one tunnel and one DNS record. Every app gets an address, and pushes to GitHub deploy by themselves. It never replaces a DNS record it did not make.

## Security

- **Nobody can claim your server.** The first account needs a one-time code that only somebody on that machine can read.
- **Closed by default.** The dashboard answers on your own machine only. `homeport up --bind 0.0.0.0` opens it to your network.
- **Phone codes** at sign-in, with backup codes.
- **Dangerous actions ask again.** Deleting an app, inviting people or changing the domain needs your phone code or password.
- **Personal API keys are limited.** They cannot do those actions, and they end when you change your password.
- **Everything is logged** in an activity log that notices edited or removed entries.

> [!IMPORTANT]
> Homeport controls Docker on its server, and its apps share that machine. In the Docker install, app ports are open to your network, so use a firewall. Run it for people you trust, not for strangers' code.

Found a security problem? Please report it privately through the **Security** tab of this repository, not in an issue.

## Limits

Homeport is small on purpose. Check this list before you choose it:

- **One server.** No cluster and no automatic scaling.
- **A Dockerfile is required,** and code comes from GitHub only.
- **A normal deploy has a short gap** while the checked version replaces the old one.
- **Canary looks at health checks,** not at how real visitors fare.
- **No backup command yet.** See below for how to copy your data.
- **An app can only be deleted through the API** for now.

## Look after it

<details>
<summary><strong>Upgrade, back up, remove</strong></summary>

```bash
# upgrade: your data and apps stay
npm install -g https://github.com/vinoth12345678910/Homeport/releases/latest/download/homeport-cloud.tgz && homeport up

# back up: everything is in one Docker volume
homeport down
docker run --rm -v homeport-data:/data -v "$PWD":/backup alpine tar czf /backup/homeport-backup.tar.gz -C /data .
homeport up
```

The backup holds your keys, accounts and variables, so keep it somewhere safe. The databases of your apps are not in it.

`homeport down` stops Homeport and keeps the data. To delete the data too: `docker volume rm homeport-data`.

**Coming from Sentinel?** Homeport is its new name. `homeport up` goes on with your old data, and old links, webhooks and `SENTINEL_*` variables keep working.

</details>

<details>
<summary><strong>Settings</strong></summary>

The defaults suit most servers. These are the ones people change:

| Option of `homeport up` | What it does |
|---|---|
| `--port 3000` | Port of the dashboard |
| `--bind 0.0.0.0` | Opens it to your network |
| `--allowed-hosts name,ip` | Extra addresses it answers to, for example a public IP behind NAT |
| `--public-url https://...` | The address GitHub can reach, when you do not use Cloudflare |
| `--http-port 80` | Serves your apps' domains without a tunnel |

[`.env.example`](.env.example) lists every variable, with the optional checks: known-vulnerable packages (`GUARD_CVE=1`), recovery drills (`CHAOS_DRILL=1`), and AI review with Claude (`AI_REVIEW=1`, which sends your changed code to the Claude API).

</details>

<details>
<summary><strong>Run it without Docker</strong></summary>

Homeport itself can run on the host. Your apps still need Docker.

```bash
npm install
cp .env.example .env          # then edit it
mkdir -p repos
npm run build:frontend
npm run dev                   # or: npm run prod  (needs PM2)
```

The server prints the setup code for the owner account when it starts.

</details>

## Development

```bash
npm install && npm install --prefix frontend
npm run build:frontend
bash test/run-unit.sh                  # all suites; the ones that need Docker skip without it
node test/e2e/homeport_flows.js        # a real browser against a real server
```

| Folder | What is in it |
|---|---|
| `src/`, `server.js` | The API: Express and SQLite |
| `scripts/` | The deploy pipeline, in shell |
| `frontend/` | The dashboard: Next.js, exported as static files |
| `cli/` | The `homeport` command, without dependencies |
| `desktop/` | An optional app that keeps a list of your servers |
| `control-plane/` | An optional service to sign in to several servers with one account |

Issues and pull requests are welcome. For a bigger change, please open an issue first. A fix should come with a test that fails without it.

## License

[MIT](LICENSE)
