# Esclusas Architecture and Decisions

This document captures the product, editorial, domain, and technical decisions for **Esclusas** (`esclusas.org`) so development can start cleanly inside the `esclusas` repository without relying on external chat notes.

**Core architectural verdict (updated 2026-12-15):** MVP v1 is **100% prerendered** (Astro + TypeScript Content Collections authored in YAML and served via Cloudflare Workers Static Assets), with **no D1 database, no SSR, and no edge response cache**.

## Core decisions

| Topic | Decision |
| :--- | :--- |
| Project identity | Single-word Spanish brand `esclusas` (`esclusas.org`), referencing the Panama Canal locks that contain flow. |
| Editorial priority | Primary focus on Panamanian public institutions; also includes Panamanian private companies and multinationals only when impact on people in Panama is explicitly documented. |
| Architecture (MVP v1) | 100% prerendered Astro + TypeScript deployed as a Cloudflare Workers project serving Workers Static Assets. No D1, no SSR, and no Worker edge cache in v1; v2 can add `prerender = false` routes and KV on the same project. |
| Source of truth | Git stores all verified public records as one **YAML** file per entity and per incident (Astro Content Collections validated with Zod), plus editorial pages. No web admin panel. |
| Search and filtering | Prerendered static filter routes (path segments, zero query strings) plus client-side search over a generated `/datos/incidentes.json`. Pagefind is deferred unless corpus size demands it. |
| MVP v1 boundary | Public catalog, static filter routes, entity directory and history, open data exports (JSON, CSV, RSS), and editorial methodology pages with a correction/reply contact. Anonymous encrypted tip box is deferred to v2. |
| Target cost | $0/month on Cloudflare free tier (Workers Static Assets have free, unlimited requests and bandwidth); ~$10/year for `.org` domain on Cloudflare Registrar. |

## Why 100% prerendered in v1 (no D1 or Worker SSR)

1. **Worker caching does not protect the free request quota:** On Cloudflare, Workers execute *before* cache (equivalent to a **Lambda@Edge viewer-request** trigger in AWS, not a Lambda origin behind CloudFront). Even cached hits count against the 100k requests/day free tier limit; a simple script could exhaust the daily quota in minutes and return HTTP 1027 until 00:00 UTC. By contrast, **Workers Static Assets** (equivalent to **S3 + CloudFront**) provide free, unlimited requests and bandwidth.
2. **D1 adds duplication without solving a v1 need:** Since Git is already the public source of truth and v1 has no user writes, D1 (equivalent to **Aurora Serverless**) would only be a derived copy requiring two-step deploys. The v2 anonymous tip box uses **Cloudflare KV** (equivalent to **DynamoDB with TTL**), not D1.
3. **YAML files beat SQL migrations for editorial content:** SQL migrations are append-only, so correcting a published incident would require adding new `UPDATE` migrations and splitting a record's current state across multiple SQL files. One YAML file per record keeps the current truth in one readable file, makes PR diffs reviewable, and turns Git history into a direct audit trail. If D1 is ever introduced later, migrations will manage schema only, fed by an idempotent sync script from YAML.

## Working convention: Cloudflare to AWS mapping

Always explain Cloudflare services alongside their AWS equivalents when discussing architecture, configuration, or deployment.

| Cloudflare service | AWS equivalent | Role in Esclusas | Cost tier (verified 2026-12) |
| :--- | :--- | :--- | :--- |
| Cloudflare Workers Static Assets | S3 + CloudFront | Serves 100% of v1 prerendered HTML pages, static filter routes, assets, and `/datos/incidentes.json` | Free and unlimited requests and bandwidth |
| Cloudflare `public/_headers` | CloudFront Response Headers Policy | Applies security headers (`frame-ancestors`, HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`) across all prerendered routes | Free |
| Cloudflare Workers *(shell in v1; active in v2)* | Lambda@Edge (viewer-request) or API Gateway + Lambda | Assets-only deployment in v1 (no Worker entrypoint; `runWorkerFirst: false`, `notFoundHandling: "404-page"`); dynamic `prerender = false` routes in v2 | Free: 100k req/day; Paid: $5/mo (10M req/mo) |
| Cloudflare WAF | AWS WAF | Baseline managed security rules and perimeter protection (free tier includes 1 rate-limiting rule and 5 custom rules) | Free managed ruleset and basic bot protection |
| Cloudflare CLI (`cf`) + `cloudflare.config.ts` | AWS SAM CLI | Local `workerd` preview (`astro preview`), runtime types (`cf workers types`), and deployment (`cf deploy`); replaces legacy `wrangler.jsonc` in `@astrojs/cloudflare` v15 | Free |
| Cloudflare Registrar | Route 53 Domains (at-cost wholesale pricing) | Domain registration with free WHOIS redaction for gTLDs | `.org`: ~$8.50 to $10.20 first year, ~$11.20 renewal |
| Cloudflare DNS | Route 53 Hosted Zone | Authoritative DNS management | Free (vs. $0.50/mo + queries on Route 53) |
| Cloudflare KV *(v2 only)* | DynamoDB simple key-value with TTL | Deferred: temporary storage for client-encrypted anonymous tips | Free tier available when needed in v2 |
| Cloudflare D1 *(omitted in v1)* | RDS or Aurora Serverless (managed serverless SQLite) | Not used in v1; Git YAML collections are the public source of truth | Free tier available if server-side SQL is ever needed |

## Domain, naming, and privacy rationale

- **Chosen name**: `esclusas` (`esclusas.org`). Avoids numbers, avoids reusing the word "brechas", avoids SEO conflicts with Panama Papers (`panamaleaks`) and Chiriqui tourism (`boquete.com` registered since 1998; `boquete.org` since 2003).
- **RDAP check (2026-12-15)**: `esclusas.org` returned HTTP 404 in PIR RDAP (no current registration; confirm final availability and price in Cloudflare Registrar before purchasing). `esclusas.com` is already registered (2026-04-01 to 2027-04-01), so securing `esclusas.org` early (~$10/year) is recommended.
- **Why `.org` instead of `.pa`**:
  - Budget: NIC Panama (`.com.pa` / `.org.pa`) costs $50 for the first 2 years and $25/year thereafter; direct `.pa` is ~$100/year. A `.org` on Cloudflare Registrar is ~$10 to $11/year.
  - Governance and privacy: `.pa` is administered by the Universidad Tecnologica de Panama (UTP) via NIC-Panama / PANNet (DITIC). Using a `.org` gTLD on Cloudflare Registrar provides free WHOIS personal data redaction and keeps domain control independent of state entities.

## Domain and editorial rules

### Entity taxonomy

| `tipo` value | Meaning | Inclusion rule |
| :--- | :--- | :--- |
| `publica` | Panamanian public institution (ministries, authorities, autonomous agencies, municipalities, e.g., CSS, MINSA, MEF, ANTAI) | Primary focus; include all verified public incidents. |
| `privada_panama` | Panamanian private company | Include when data of people in Panama was exposed. |
| `multinacional` | Multinational company | Include only when public sources explicitly document impact on people in Panama (`alcance_panama` required). |

### Data hygiene (strict security boundary)

- **Allowed in Git and generated exports**: verified public editorial metadata (entity, status, dates, risk level, summary, facts, exposed data categories, institutional response, citizen advice, public source URLs, and archive snapshots).
- **Strictly prohibited in Git**: leaked personal data (cedulas, emails, passwords, raw dumps), private whistleblower identities and files, and links to raw leak dumps or breach forums as sources.
- **Automated enforcement in CI**: validate schemas and cross-collection rules, run secret scanning, and fail builds on Panama cedula patterns, personal email patterns, or prohibited source domains.

## Data model (Git YAML Content Collections)

Records live in Astro Content Collections as one YAML file per record, using YAML block scalars (`|`) for multiline prose, Zod schemas (`src/content.config.ts`) for per-entry validation, and build-time cross-collection validation (`src/lib/catalog.ts`) that fails the build on dangling `entidad_id` references, filename/id mismatches, duplicate names, or missing `alcance_panama` on multinational entities.

### Collection: `entidades` (`src/content/entidades/<id>.yaml`)

| Field | Type / Values | Purpose |
| :--- | :--- | :--- |
| `id` | `string` (slug, lowercase alphanumeric with hyphens, e.g., `css`, `ministerio-de-salud`) | Stable entity identifier and URL slug (`/entidad/[id]`) |
| `nombre` | `string` (required, unique) | Official entity name |
| `siglas` | `string` (optional) | Common acronym (e.g., `CSS`, `MINSA`, `MEF`, `ANTAI`) |
| `nombres_anteriores` | `string[]` (optional) | Former official names for institutions that renamed |
| `tipo` | `'publica' \| 'privada_panama' \| 'multinacional'` | Editorial classification |
| `sector` | `string` (required) | Sector (e.g., gobierno central, salud, finanzas, telecomunicaciones) |

### Collection: `incidentes` (`src/content/incidentes/<id>.yaml`)

| Field | Type / Values | Purpose |
| :--- | :--- | :--- |
| `id` | `string` (immutable URL slug, e.g., `2026-03-css-expedientes`) | Stable public slug (`/incidente/[slug]`); never a composite `(entidad_id, fecha_publicacion)` key |
| `entidad_id` | `reference('entidades')` (required) | Affected entity |
| `estado` | `'confirmado' \| 'reportado_sin_confirmar' \| 'desmentido'` | Verification status |
| `tipo_incidente` | `string` (controlled enum, e.g., `filtracion`, `ransomware`, `acceso_no_autorizado`, `exposicion_configuracion`, `otro`) | Technical nature of the incident |
| `fecha_publicacion` | `YYYY-MM-DD` (required) | Date of public notice or cited report |
| `fecha_incidente` | `YYYY-MM-DD` (optional) | Known date of the breach if different from publication |
| `riesgo` | `'critico' \| 'alto' \| 'medio' \| 'bajo'` | Assessed risk level for affected people |
| `personas_afectadas` | `string \| number` (optional) | Reported affected count or documented estimate |
| `titulo` | `string` (required) | Concise incident headline |
| `resumen` | `string` (required) | Short list summary |
| `hechos` | `string` (required, YAML block `\|`) | Verified factual account |
| `datos_expuestos` | `enum[]` (`cedula`, `salud`, `financieros`, `credenciales`, `biometricos`, `contacto`, `otros`) | Controlled vocabulary for citizen-focused filtering |
| `datos_expuestos_detalle` | `string` (optional) | Free-text clarification of exposed data |
| `alcance_panama` | `string` (optional; **required in CI when entity `tipo = 'multinacional'`**) | Documents explicit impact on people in Panama |
| `respuesta_entidad` | `string` (required, YAML block `\|`) | Official response or documented silence |
| `recomendaciones` | `string` (required, YAML block `\|`) | Practical protective steps for affected citizens |
| `fuentes` | `object[]` (required, minimum 1 item) | Ordered list of `{ titulo, url, url_archivo, medio, fecha, tipo }` where `tipo` is `oficial \| prensa \| resolucion \| investigacion` and `url_archivo` stores a Wayback/archive snapshot |
| `fecha_revision` | `YYYY-MM-DD` (required) | Last editorial review date |
| `correcciones` | `object[]` (optional) | Visible list of `{ fecha, descripcion }` documenting post-publication edits |

### Cross-collection CI checks

- Enforce unique slugs across `entidades` and `incidentes`.
- Enforce `alcance_panama` as non-empty whenever the referenced entity has `tipo: multinacional`.
- Enforce at least one source per incident with valid URLs and recommended `url_archivo` snapshot.
- Run automated data-hygiene checks (no cedula patterns, personal emails, leaked secrets, or links to leak dumps/forums).

## MVP v1 scope

### In scope

- **Homepage (`/`)**: registry totals, latest documented incidents, client-side accent-insensitive search over `/datos/incidentes.json`, and links to static filters.
- **Static filter routes**: prerendered path routes (by year, risk level, entity type, and exposed data category) with zero query-string cache bypasses.
- **Incident detail (`/incidente/[slug]`)**: full timeline, verification status (`estado`), exposed data categories, institutional response, citizen advice, archived public sources, and visible correction history (`correcciones`).
- **Entity directory and history (`/entidades` and `/entidad/[id]`)**: alphabetical index (searchable by former names) and full incident history per entity to surface repeat offenders.
- **Static editorial pages (`/manifiesto` and `/criterios`)**: mission, verification criteria, risk rubric, multinational inclusion policy, visitor privacy disclosure (zero third-party resources; Cloudflare sees visitor IPs), and a public contact email for corrections and right of reply.
- **Open data exports**: generated `/datos/incidentes.json`, `/datos/incidentes.csv`, and `/rss.xml`, published under an explicit open data license (distinct from the code license).
- **Security, accessibility, and SEO baseline**:
  - Headers via `public/_headers` (`Content-Security-Policy` with `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Strict-Transport-Security`) plus Astro `security.csp` verified against `astro build && astro preview` (note: `<meta>` CSP ignores `frame-ancestors`, CSP is inactive in `dev`, avoid `<ClientRouter>`, and confirm Bot Fight Mode compatibility before enabling).
  - Accessibility and SEO: `lang="es-PA"`, functional without JavaScript, risk levels never conveyed by color alone, sitemap, canonical URLs, and OpenGraph tags.
  - E2E smoke test against `astro build && astro preview` (`workerd` runtime) verifying headers per route type, zero CSP violations, axe accessibility checks, and consistency between YAML sources and `/datos/incidentes.json`.

### Operational security and legal posture

- **Account security**: hardware-key 2FA on GitHub, Cloudflare, and Registrar; branch protection with mandatory review; least-privilege deploy token.
- **Maintainer privacy**: WHOIS redaction does not cover public Git commit metadata; configure privacy-safe author name and email before committing.
- **Legal review**: consult local legal guidance regarding defamation/libel (`calumnia e injuria`) and civil claims before public launch; `estado`, archived sources, and a visible correction channel form the technical baseline.
- **Portability**: static output plus open data exports allow third-party mirrors without vendor lock-in.

### Out of scope for v1 (deferred to v2)

- Anonymous client-side encrypted tip box (adds a Worker `prerender = false` POST route, Cloudflare KV with 30-day TTL, and rate limiting).
- Web admin panel or CMS.
- D1 database or Pagefind search (only adopt if future corpus size or dynamic queries require them; note Pagefind requires `'wasm-unsafe-eval'` in `script-src`).

## Reference project and license

- **Reference**: `midudev/brechas.es` (verified **MIT License**, `Copyright (c) 2026 Miguel Angel Duran (midudev)`).
- **Reuse rules**:
  - Structural and editorial ideas may be used as reference, while Esclusas uses a 100% static Workers Static Assets + YAML Content Collections architecture rather than D1 + Worker SSR because Esclusas records are public in Git.
  - If any code from `midudev/brechas.es` is copied or adapted, preserve the MIT copyright and license notice.
  - Build a distinct UI and identity tailored to `esclusas.org`.
  - Never copy Spain incident datasets, third-party logos, or encryption keys.
  - Define an explicit open data license (e.g., CC BY 4.0 or CC0) for catalog records and generated exports alongside the repository's code license.

## Checklist before scaffolding

- [x] Initialize Git (`git init`) with privacy-safe commit author/email configuration (`enderyun`, GitHub `noreply` email).
- [x] Scaffold Astro 7.5 + TypeScript + `@astrojs/cloudflare` 15 + `cf` (`cloudflare.config.ts`) using `pnpm`.
- [x] Verify empirically during scaffold that prerendered routes serve via Workers Static Assets without invoking a Worker (assets-only `.cloudflare/output/v1/workers/default/` with `notFoundHandling: "404-page"`, `runWorkerFirst: false`, and `_headers` active in `workerd` preview), and that Content Collection schema violations fail `astro build` (exit 1).
- [ ] Add sample verified YAML records (or fixtures), cross-collection CI validation (`alcance_panama`, unique slugs, valid sources), and automated data-hygiene checks.
- [ ] Implement MVP v1 static routes, client-side search over `/datos/incidentes.json`, CSV/RSS exports, and an E2E test against `astro build && astro preview`.
- [ ] Purchase `esclusas.org` in Cloudflare Registrar early to secure the domain.
