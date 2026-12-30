# Run ModelRouter locally

These instructions use PowerShell 7 in the Windows checkout. The Next.js process serves the console and gateway on port 3000. The catalog, routing preview, and benchmark setup work without provider credentials. [Local model guide](run-local-models.md)

## Start the project

Use Node.js 24 LTS and pnpm. An up-to-date Node.js 22 LTS also provides the built-in SQLite module used by the local server. Open PowerShell in the project root, where `package.json` and `pnpm-lock.yaml` live. On the first run, install dependencies and create the optional local environment file.

```powershell
node --version
pnpm --version
pnpm install --frozen-lockfile
if (-not (Test-Path .env.local)) {
  Copy-Item .env.example .env.local
}
pnpm dev --hostname 127.0.0.1
```

Open the [Dashboard](http://127.0.0.1:3000/dashboard), [Models](http://127.0.0.1:3000/dashboard/models), or [Routing](http://127.0.0.1:3000/dashboard/routing). In Routing, choose **Test routing** to see a shortlist, reasons, and guidance on research, planning, or breaking down the task. This action plans requests without sending them upstream.

The checked-in catalog is enough to start. Keep `NEXT_PUBLIC_USE_MOCKS=false` in `.env.local` to see real local data. With the admin and sign-in secrets blank, local admin access uses the loopback address. Real chat requires at least one eligible provider credential or a supported local runtime. Ollama's optional Qwen prompt editor has its own setup. [Local model guide](run-local-models.md)

For a production-style local process, use the same environment and loopback bind.

```powershell
pnpm build
pnpm start --hostname 127.0.0.1
```

Stop a running dev server with Ctrl+C before starting on the same port. To use another port, start Next directly with `pnpm exec next dev --hostname 127.0.0.1 --port 3107` and update the URLs below.

## Check the console and API

In another PowerShell terminal, run these keyless checks against the default local setup.

```powershell
$routerUrl = 'http://127.0.0.1:3000'
Invoke-RestMethod "$routerUrl/health"
Invoke-RestMethod "$routerUrl/ready"
$body = @{ prompt = 'Hi' } | ConvertTo-Json
$routing = Invoke-RestMethod "$routerUrl/admin/api/routing/recommend" -Method Post -ContentType 'application/json' -Body $body
$routing.assessment
$routing.overall | Select-Object modelId, providerId
```

`/health` checks that the process is running. `/ready` checks catalog and storage. The recommendation response has `overall` catalog picks and `available` picks usable with the current provider configuration. An empty available list is expected when no provider has been configured.

To explain a route from PowerShell without starting the server, pass the request JSON directly to Node.

```powershell
$request = @{ model = 'router/smart'; messages = @(@{ role = 'user'; content = 'Hi' }) } | ConvertTo-Json -Depth 5 -Compress
node --import tsx scripts/route.ts --explain $request --assume-available --no-local --json
```

For OpenAI-compatible clients, use `http://127.0.0.1:3000/api/v1` as the base URL. Provider keys authorize outbound requests. Admin sign-in controls the console. If you enable admin token authentication, use `ADMIN_TOKEN` from `.env.local` at the sign-in prompt or as a bearer token for Admin API calls. Keep credentials in the local environment file.

Model and provider discovery works without provider credentials.

```powershell
(Invoke-RestMethod "$routerUrl/api/v1/models/count?output_modalities=all").data
(Invoke-RestMethod "$routerUrl/api/v1/models?output_modalities=text&limit=5").data | Select-Object id, name
(Invoke-RestMethod "$routerUrl/api/v1/providers").data | Select-Object -First 5 name, slug
(Invoke-RestMethod "$routerUrl/api/v1/endpoints/zdr").data
```

The ZDR list can be empty when the catalog has no active offerings with a confirmed strict retention policy. [Public compatibility coverage](openrouter-local-parity.md)

## Storage and routine commands

- **Settings > Providers > Add key** saves provider keys to `data/provider-keys.json`. A key in the environment comes first. To change or remove a saved key, edit that file and restart.
- Local benchmark state defaults to `data/bench.db`. Local account storage defaults to `data/auth.db` when account sign-in is enabled. Tasks that people agreed to save go to `data/guide.db`. Use `BENCH_DB_PATH`, `AUTH_DB_PATH` and `GUIDE_DB_PATH` to override those paths. The value `memory` is useful for an isolated smoke test.
- `pnpm catalog:verify` validates the checked-in model catalog. `pnpm catalog:sync` is an optional network refresh that updates catalog files. The gateway also checks for new models once a day; see [New models](new-models.md).
- `pnpm verify` runs TypeScript checks, lint, tests, and the build. On this checkout, pnpm 11 can try to reconcile dependencies while running a script. If the existing installation works and that check tries to reinstall it, set `$env:pnpm_config_verify_deps_before_run='false'` for that session.

Cloudflare deployment is a separate setup. Local development uses the Node server and SQLite.
