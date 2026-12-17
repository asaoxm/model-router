# Publish ModelRouter to GitHub

## What to include

Commit source and reproducibility inputs:

```text
src/
server/
scripts/
catalog/
docs/
public/
fixtures/
e2e/
training/                 # source, manifests, and documentation only
apps/                     # if present
packages/                 # if present
package.json
pnpm-lock.yaml
pnpm-workspace.yaml       # if present
tsconfig.json
next.config.ts
postcss.config.*
routing.config.yaml
.env.example
.gitignore
README.md
```

## Never upload

Do not commit these, even to a private repository:

```text
.env.local
.env
node_modules/
.next/
.open-next/
.wrangler/
data/                     # local SQLite databases and request state
Ollama model blobs
Ollama model-store archives
large generated training scores, shards, and logs
browser reports, coverage, and screenshots unless deliberately curated
```

`.gitignore` already excludes most of these. `training/data/` is intentionally not broadly ignored because it can hold small, reviewed manifests. Before every commit, inspect it carefully. Do not add model weights, raw downloaded data, or large generated score collections.

## First upload

Run these commands from the project root in one environment only. WSL is the recommended environment for this checkout.

```bash
cd /mnt/c/Users/aditya/Documents/Codex/2026-11-28/router

# Confirm that secrets and generated files are not staged.
git status --short

# Initialize only when this directory is not already a Git repository.
git init
git branch -M main

# Add intentionally, rather than using git add . on a first upload.
git add README.md AGENTS.md .gitignore .env.example package.json pnpm-lock.yaml \
  tsconfig.json next.config.ts postcss.config.mjs routing.config.yaml \
  src server scripts catalog docs public fixtures e2e training

git status --short
git diff --cached --stat
git diff --cached -- . ':!*.lock'

git commit -m "Initial local-first ModelRouter"

# Create an empty GitHub repository in the browser, then substitute its URL.
git remote add origin https://github.com/YOUR_GITHUB_USER/modelrouter.git
git push -u origin main
```

If a named path does not exist, remove it from the `git add` command. If this directory is already a repository, do not run `git init` again. Instead inspect `git status`, make a normal commit, then add or update `origin`.

## Required final safety check

Run this before every push:

```bash
git status --short
git diff --cached --name-only
git check-ignore -v .env.local data/auth.db node_modules
```

Stop if `.env.local`, `data/`, a model blob, an archive, or a multi-gigabyte training export appears in `git diff --cached --name-only`. Remove it from the staging area with `git restore --staged <path>` before committing. Do not delete the local file.

## Clone on another computer

```bash
git clone https://github.com/YOUR_GITHUB_USER/modelrouter.git
cd modelrouter
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm verify
pnpm dev --hostname 127.0.0.1
```

Local Ollama models are separate from Git. Pull or transfer them as described in [Local model portability](local-model-portability.md).
