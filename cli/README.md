# `homeport` CLI

One-command CLI for **Homeport** — start your self-hosted mini-cloud in Docker (with persistent volumes) and deploy any GitHub repository straight from your terminal.

## Quickstart

```bash
# 0. Install (macOS, Linux or Windows, with Docker and Node.js 18+)
npm install -g https://github.com/vinoth12345678910/Homeport/releases/latest/download/homeport-cloud.tgz

# 1. Start Homeport in Docker: builds the image from the source inside this package the first time,
#    generates its own secrets, keeps everything in one volume, and asks for the owner's name, email and password
homeport up

# 2. Later, or on another computer: sign the terminal in through your browser
homeport login http://localhost:3000

# 3. Deploy any GitHub repo and (with --public) get a public HTTPS address at once
homeport deploy https://github.com/you/your-repo --public
```

## Day-to-day commands

```bash
homeport apps                                      # list reachable apps
homeport deploy my-app --branch v2-good            # redeploy a branch
homeport deploy <repo-url> --env-file .env         # first deploy with its variables
homeport logs my-app -f                            # stream redacted timestamped logs
homeport env my-app set DATABASE_URL=postgres://.. # set encrypted env var
homeport tunnel my-app on --token eyJ... --public-url https://app.example.com
homeport autopsies my-app                          # view crash autopsies & playbooks
homeport rollback my-app                           # roll back to previous version
homeport github login                              # connect your GitHub account with a short code
homeport domain cloudflare mycompany.com           # automatic <app>.mycompany.com addresses with HTTPS
homeport rotate-key                                # replace the server's API key
homeport down                                      # stop the container (your data is kept)
```

## Local dev install (from this repo)

```bash
npm link ./cli
homeport --help
```
