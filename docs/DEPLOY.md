# How deploys work

Merging anything into `main` deploys it to https://runbookit.wiki. The workflow is
`.github/workflows/deploy.yml` and runs on GitHub Actions; you can watch each run on the
repo's **Actions** tab, and re-run the latest deploy there with **Run workflow**.

## What happens on each merge

1. GitHub connects to the Lightsail server over SSH as `zack`, using the `DEPLOY_KEY` secret.
2. On the server, in `/home/zack/runbookit`:
   - If any tracked file was edited by hand on the server, the deploy **stops** and lists the
     files, so nothing gets overwritten. Untracked files (`.env`, `.env.bak`, the database in
     `data/`) are never touched.
   - `~/backup-runbookit.sh` runs first, so there's a fresh database backup before new code starts.
   - `git fetch`, then fast-forward `main` to GitHub's `main`. If the server somehow has commits
     GitHub doesn't, it stops instead of discarding them.
   - `npm ci --omit=dev` runs only if `package.json` or `package-lock.json` changed.
   - `pm2 restart runbookit`, then a check that pm2 reports it `online`.
3. Still on the server, it loads https://runbookit.wiki/ through Nginx and checks for a 200.
   It also checks `/sitemap.xml`; until the sitemap change is merged that's only a warning.
   (The check runs on the server because the site answers 403 to requests from GitHub's
   machines.)

## How to tell if it worked

- Green check on the commit / Actions tab: deployed and the site answered.
- Red X: something stopped it. Open the run; the failing step says why (missing secret, hand
  edits on the server, app didn't come up, site didn't answer). GitHub also emails you about
  failed runs by default.
- Every run's log prints the commit the server was on before, and the one-line command to roll
  back to it.

## Repo secrets (Settings > Secrets and variables > Actions)

| Secret | Value |
| --- | --- |
| `DEPLOY_KEY` | private half of the deploy key (`github-actions-deploy`) |
| `DEPLOY_HOST` | server address |
| `DEPLOY_USER` | `zack` |
| `DEPLOY_PATH` | `/home/zack/runbookit` |
| `DEPLOY_KNOWN_HOSTS` | optional, recommended: on the server run `ssh-keyscan -t ed25519 localhost`, replace `localhost` at the start of the line with the server's address, and paste the line in. Without it, each run trusts whatever key answers at that address. |

## Things that are still manual

- `.env` changes (secrets, `PUBLIC_URL`) are edited on the server by hand, then restart.
- If Node is upgraded through nvm, update `NODE_BIN` at the top of the workflow.
- To roll back: run the command printed in the last good run's log, or revert the commit on
  GitHub (which deploys the revert).
