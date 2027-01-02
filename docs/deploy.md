# Production Launch and Operations Guide

This guide covers the first production launch and ongoing operations of **Esclusas** (`esclusas.org`) on GitHub Actions and Cloudflare Workers Static Assets.

## Launch path at a glance

1. Harden the GitHub repository, protect `main`, and create the `production` environment.
2. Create an independent Cloudflare account, register `esclusas.org`, and mint a least-privilege API token.
3. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to the GitHub `production` environment, then push `main` (or trigger `deploy.yml`) to create the `esclusas` Worker.
4. Attach `esclusas.org` as a Custom Domain on the `esclusas` Worker and verify the Cloudflare WAF baseline.
5. Set the optional `SITE_URL` environment variable to `https://esclusas.org` and run `bun run check:live https://esclusas.org`.

## 1. Overview and Cloudflare components

Esclusas v1 is 100% prerendered and served as static assets (`workersDev: false`, `previewUrls: false`, `runWorkerFirst: false`, `notFoundHandling: "404-page"` in `cloudflare.config.ts`). Setting `workersDev: false` and `previewUrls: false` disables public `*.workers.dev` and preview URLs so the site is reachable only through `esclusas.org`. The launch stack uses these Cloudflare components:

| Cloudflare component | Role in Esclusas |
| :--- | :--- |
| Cloudflare Dashboard | Account administration, Registrar, DNS, Workers, and WAF controls |
| Cloudflare Registrar and DNS | Registration and authoritative DNS for `esclusas.org` with free `.org` WHOIS redaction |
| Workers Static Assets | Serves all prerendered HTML, CSS, JS, images, and open data exports with free unlimited requests and bandwidth |
| `public/_headers` | Applies security headers across `/*` (including Trusted Types CSP, COOP `same-origin`, CORP `same-origin`), `Speculation-Rules` on HTML routes only, static asset `Cache-Control` (`public, max-age=86400, stale-while-revalidate=604800`), `Cross-Origin-Resource-Policy: cross-origin` on `/og-image.png`, and scopes `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`, and `Content-Type` to `/datos/incidentes.json`, `/datos/incidentes.csv`, and `/rss.xml` |
| Custom Domain TLS | Automatically provisions the DNS record and TLS certificate when attaching `esclusas.org` to the `esclusas` Worker |
| Cloudflare WAF | Baseline managed security rules and perimeter protection |
| `cf` CLI (`cloudflare.config.ts`) | Local `workerd` preview (`bun run preview`), dry-run packaging (`bun run cf deploy --prebuilt --dry-run`), and prebuilt deployment (`bun run cf deploy --prebuilt`) |

## 2. GitHub repository hardening (before first push)

Complete these steps before pushing `main` or enabling deployments:

1. **Configure privacy-safe Git author metadata.** WHOIS redaction does not hide names or emails stored in Git commits. Set local repository identity before committing:
   ```bash
   git config user.name "enderyun"
   git config user.email "<id>+enderyun@users.noreply.github.com"
   ```
2. **Enable strong 2FA on GitHub.** Use a hardware security key (FIDO2/WebAuthn) or TOTP authenticator app, and store recovery codes offline.
3. **Protect the `main` branch** (`Settings > Branches` or `Settings > Rules > Rulesets`):
   - Require a pull request before merging.
   - Require the `validate` status check (from `.github/workflows/validate.yml`) to pass before merging.
   - Block force pushes and branch deletions.
4. **Enable secret protection** (`Settings > Code security`):
   - Turn on **Secret Scanning** and **Push Protection** so credentials cannot be pushed accidentally.
   - `.github/workflows/validate.yml` also scans the full Git history with checksum-verified `gitleaks` on every PR and push to `main`.
5. **Create the `production` environment** (`Settings > Environments > New environment`, named `production`):
   - Under **Deployment branches and tags**, restrict deployments to the `main` branch only.
   - Add these **Environment secrets**:
     - `CLOUDFLARE_API_TOKEN`: least-privilege token created in Section 3.
     - `CLOUDFLARE_ACCOUNT_ID`: Cloudflare Account ID from Section 3.
   - Add this optional **Environment variable** (after attaching the custom domain in Section 4):
     - `SITE_URL`: `https://esclusas.org`. When set, `.github/workflows/deploy.yml` automatically runs `bun run check:live "${SITE_URL}"` right after deployment, for up to six attempts.

## 3. Cloudflare account, domain, and API token setup

### Account creation
1. Create an independent Cloudflare account with a dedicated email address and strong password. Avoid social SSO logins (such as GitHub or Google) so a compromise in one provider does not expose both code and DNS/hosting.
2. Enable 2FA immediately (hardware security key or TOTP) under `My Profile > Authentication`.

### Domain registration (`esclusas.org`)
1. Open `Domain Registration > Register Domains` in the Cloudflare Dashboard and search for `esclusas.org`.
2. Enter ASCII-only registrant contact details (avoid accented characters that can fail registrar validation).
3. Complete the purchase and confirm the mandatory ICANN registrant verification email within **15 days** so the domain is not suspended.
4. Confirm WHOIS/RDAP privacy: Cloudflare Registrar provides free personal data redaction for `.org` domains. Per ICANN policy, country and state/province fields may remain visible in RDAP responses.

### Least-privilege API token and Account ID
1. Open `My Profile > API Tokens > Create Token > Create Custom Token`.
2. Configure the minimal permission set required by `cf deploy --prebuilt`:
   - **Permissions**: `Account` > `Workers Scripts` > `Edit`. Do not grant zone-wide, DNS, or billing permissions.
   - **Account Resources**: `Include` > select only the target Esclusas account.
3. Create the token and copy it directly into the GitHub `production` environment secret `CLOUDFLARE_API_TOKEN`.
4. Open `Workers & Pages` in the Cloudflare Dashboard, copy the **Account ID** from the right-hand sidebar, and store it in the GitHub `production` environment secret `CLOUDFLARE_ACCOUNT_ID`.

## 4. First deploy and attaching `esclusas.org`

### How `.github/workflows/deploy.yml` works
The deploy workflow runs on pushes to `main` that touch deployable files (skipping documentation, license, `.gitignore`, test, and non-deploy workflow changes via `paths-ignore`) and via manual `workflow_dispatch`, serialized under concurrency group `deploy-production` (`cancel-in-progress: false`). It splits building from deployment so untrusted build steps never see Cloudflare credentials, and it publishes only after every check of `validate.yml` passes, tests included:

| Job | Environment / Secrets | Steps |
| :--- | :--- | :--- |
| `validate` | None (credential-free) | Calls `.github/workflows/validate.yml`, tests included; only the check of immutable slugs is left to pull requests. It runs in parallel with `build-and-verify`, and `deploy` waits for both. |
| `build-and-verify` | None (credential-free) | Runs `bun run validate`, `bun run check`, `bun run build`, `bun run validate:dist`, and `bun run cf deploy --prebuilt --dry-run`. Uploads `.cloudflare/output/v1` as artifact `cloudflare-prebuilt` with `include-hidden-files: true` (`retention-days: 1`). |
| `deploy` | `production` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, optional `SITE_URL`) | Downloads `cloudflare-prebuilt` into `.cloudflare/output/v1`, verifies both secrets are non-empty without printing values, runs `bun run cf deploy --prebuilt`, and runs `bun run check:live "${SITE_URL}"` when `SITE_URL` is configured. |

### Attach `esclusas.org` after the first deploy
The first successful run of `deploy.yml` creates the `esclusas` Worker in Cloudflare. Attach the custom domain once that Worker exists:

1. In the Cloudflare Dashboard, navigate to `Workers & Pages > esclusas > Settings > Domains & Routes`.
2. Click `Add > Custom Domain`, enter `esclusas.org`, and confirm.
3. Cloudflare automatically creates the DNS record and provisions the TLS certificate.
4. Set the `SITE_URL` variable in GitHub (`Settings > Environments > production > Environment variables`) to `https://esclusas.org` so subsequent deploys verify the live domain automatically.

### HSTS policy at launch
`public/_headers` serves `Strict-Transport-Security: max-age=31536000; includeSubDomains` without `preload`. Keep `preload` off until `esclusas.org` and any future subdomains have been verified stable over time, because removal from browser preload lists takes months.

## 5. Cloudflare WAF and edge hardening baseline

Esclusas serves both human-facing HTML pages and public machine-readable data. Configure perimeter and TLS/DNS controls so hardening does not break open data access or our strict CSP:

- **Keep baseline managed security rules active** for standard protocol and exploit protection.
- **Do not block automated readers, browsers, or crawlers** on public data, discovery, and prefetch endpoints:
  - `/datos/incidentes.json`
  - `/datos/incidentes.csv`
  - `/rss.xml`
  - `/speculation-rules.json`
  - `/robots.txt`
  - `/sitemap-index.xml`
- **Test Bot Fight Mode (or Super Bot Fight Mode) before leaving it enabled.** Aggressive bot challenges can intercept non-browser clients and break `curl`, `bun run check:live`, open data scripts, and RSS feed readers. After toggling any bot rule, verify with `bun run check:live https://esclusas.org` and an RSS client.
- **Enable Always Use HTTPS** (`SSL/TLS > Edge Certificates`) so plain HTTP requests redirect to HTTPS at the edge.
- **Set Minimum TLS Version to TLS 1.2** (`SSL/TLS > Edge Certificates`) to disable legacy TLS 1.0 and 1.1 handshakes.
- **Enable Cloudflare DNSSEC** (`DNS > Settings`). Because `esclusas.org` is registered on Cloudflare Registrar, Cloudflare publishes the DS record automatically.
- **Keep Cloudflare Web Analytics automatic RUM injection disabled** (`Analytics & Logs > Web Analytics`). Automatic injection inserts `static.cloudflareinsights.com/beacon.min.js` into HTML responses, which violates our strict `script-src 'self'` CSP and our zero-tracker privacy declaration.

## 6. Post-deploy verification and ongoing operations

### Manual live verification (`bun run check:live`)
Run the live verifier after launch or after changing `public/_headers`, DNS, or WAF settings:

```bash
bun run check:live https://esclusas.org
```

`scripts/check-live.ts` runs 18 route checks verifying:
- **HTML routes (6 checks)** (`/`, `/entidades/`, `/incidentes/`, `/datos/`, `/criterios/`, `/declaracion/`): HTTP 200, `text/html`, all baseline security headers matching `public/_headers` (including exact `Content-Security-Policy` directives with `require-trusted-types-for 'script'; trusted-types 'none'`, `Cross-Origin-Opener-Policy: same-origin`, and `Cross-Origin-Resource-Policy: same-origin`), `Speculation-Rules: "/speculation-rules.json"`, and no CORS wildcard leakage.
- **Open data routes (3 checks)** (`/datos/incidentes.json`, `/datos/incidentes.csv`, `/rss.xml`): HTTP 200, expected `Content-Type`, `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`, absence of `Speculation-Rules`, baseline security headers (including Trusted Types CSP and COOP), valid JSON schema (`esclusas/incidentes@1`), UTF-8 BOM + `id,url,` CSV header, and `<rss` XML payload.
- **Speculation rules, social preview image, and static asset caching (2 checks + `_headers` policy)**: `/speculation-rules.json` returns HTTP 200, `application/speculationrules+json`, a valid non-empty `prefetch` array, baseline security headers (`Cross-Origin-Resource-Policy: same-origin`, no CORS wildcard, and no `Speculation-Rules` header); `/og-image.png` returns HTTP 200, `image/png`, valid `1200x630` PNG bytes, `Cross-Origin-Resource-Policy: cross-origin`, no CORS wildcard, and no `Speculation-Rules` header; `public/_headers` sets `Cache-Control: public, max-age=86400, stale-while-revalidate=604800` on `/speculation-rules.json`, `/logos/*`, `/favicon.svg`, `/favicon.ico`, `/site.webmanifest`, `/icons/*`, and `/og-image.png`.
- **Discovery, redirects, and 404 (4 checks)**: `/robots.txt` (`Sitemap:`, no `Speculation-Rules`), `/sitemap-index.xml` (no `Speculation-Rules`), trailing-slash redirect from `/declaracion` to `/declaracion/` with baseline security headers, and HTTP 404 with `noindex`, no CORS wildcard, and baseline security headers on an unknown path.
- **CORS isolation**: against public hosts (such as `https://esclusas.org`), `check:live` automatically sends `Origin: https://example.org` to confirm CORS is enabled only on the four open data endpoints. Against local loopback targets (`localhost`, `127.0.0.1`, `[::1]`), it omits `Origin` by default because `astro preview` applies Vite's own loopback CORS policy; pass `--strict-cors-origin` to force the `Origin` header on loopback.

### Weekly source and archive link check (`.github/workflows/links.yml`)
- **Schedule**: runs every Monday at 11:17 UTC (06:17 Panama time) and supports manual `workflow_dispatch`.
- **Non-blocking behavior**: `bun run check:links` exits `0` by default even when broken links are found (pass `--fail-on-broken` locally if you want a non-zero exit code).
- **Polite requests and classification**: identifies itself with `EsclusasLinkChecker/1.0 (+https://esclusas.org/criterios/)`, sends `HEAD` first (falling back to `GET` only on 405 or 501), limits concurrency to 3 requests total and 1 per host with a 30-second timeout and a 1-second per-host delay (3 seconds for archive hosts such as `web.archive.org`), classifies HTTP 403, HTTP 429, and, on archive hosts only, TCP `ECONNREFUSED` and timeouts as `blocked` rather than `broken` without retrying or bypassing access controls, and classifies an unavailable source URL as `archived` (informational) when every citing record has an active (`ok`) `url_archivo` snapshot. Broken archive links (such as HTTP 404 or DNS errors) always stay `broken`.
- **Single tracking issue**: when broken links exist, the workflow creates or updates one GitHub issue titled `[links] Broken source or archive links` with the Markdown report and workflow run URL. When a later run finds zero broken links, the workflow closes that issue automatically.

### Local troubleshooting quick reference

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| The deploy failed on a test, and the fix did not start a new one | `paths-ignore` skips changes that only touch `tests/**`, documentation, or `validate.yml` | Run the `deploy` workflow by hand on `main` (`gh workflow run deploy.yml`). |
| Want to test packaging without Cloudflare credentials | Offline verification before pushing | Run `bun run build && bun run validate:dist && bun run cf deploy --prebuilt --dry-run`. |
| `deploy.yml` fails with `CLOUDFLARE_API_TOKEN is empty` or `CLOUDFLARE_ACCOUNT_ID is empty` | Missing secret in the `production` environment (the script fails cleanly without printing values) | Add the missing secret under `Settings > Environments > production > Environment secrets`. |
| `deploy.yml` fails during `cf deploy --prebuilt` with authentication or permission error | Token is revoked, scoped to the wrong account, or lacks `Workers Scripts: Edit` | Verify `CLOUDFLARE_ACCOUNT_ID` and recreate the custom token with `Account > Workers Scripts > Edit`. |
| `bun run check:live` fails on `/datos/*` or `/rss.xml` with HTTP 403 or HTML challenge page | Cloudflare Bot Fight Mode or custom WAF rule is challenging automated clients | Disable or narrow the bot challenge rule for open data and feed routes, then re-run `bun run check:live https://esclusas.org`. |
| `bun run check:live http://localhost:4321` behaves differently from production CORS checks | `astro preview` (Vite) applies its own loopback CORS headers | Loopback skips `Origin` by default; test strict CORS against the live Cloudflare deployment or pass `--strict-cors-origin`. |

## Launch readiness checklist

- [ ] Git author metadata uses privacy-safe name and GitHub `noreply` email.
- [ ] GitHub 2FA, `main` branch protection (`validate` required), Secret Scanning, and Push Protection are enabled.
- [ ] Independent Cloudflare account with 2FA is active.
- [ ] `esclusas.org` is registered in Cloudflare Registrar and the ICANN verification email is confirmed.
- [ ] GitHub `production` environment restricts deploys to `main` and contains `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- [ ] First `deploy.yml` run succeeded and created the `esclusas` Worker.
- [ ] Custom Domain `esclusas.org` is attached and serving valid TLS.
- [ ] `SITE_URL` is set to `https://esclusas.org` and `bun run check:live https://esclusas.org` passes all 18 checks.
- [ ] Cloudflare WAF baseline is verified not to block `/datos/*`, `/rss.xml`, `/speculation-rules.json`, `/robots.txt`, or `/sitemap-index.xml`.
- [ ] Always Use HTTPS is enabled, Minimum TLS Version is set to TLS 1.2, DNSSEC is enabled, and Cloudflare Web Analytics automatic RUM injection is disabled.
