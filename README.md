# Esclusas (esclusas.org)

Esclusas is an independent civic registry documenting verified security breaches and data leaks affecting people in Panama, focused primarily on public institutions. MVP v1 is a 100% prerendered **Astro + TypeScript** site served through **Cloudflare Workers Static Assets**, with all catalog records authored as **YAML** files in Git and exported as open data (JSON, CSV, RSS).

## Quick overview

| Area | Decision |
| :--- | :--- |
| Project and domain | `esclusas` (target domain: `esclusas.org`) |
| Primary focus | Panamanian public institutions, plus Panamanian private companies and multinationals with explicit documented impact in Panama |
| Stack (MVP v1) | Astro, TypeScript, YAML Content Collections (Zod), Cloudflare Workers Static Assets (equivalent to S3 + CloudFront), `public/_headers`, Cloudflare WAF |
| Local tooling | `pnpm` + Astro 7.5 + `@astrojs/cloudflare` 15 + Cloudflare CLI (`cf`, equivalent to AWS SAM CLI; `astro preview` runs locally on `workerd` without a paid account) |
| Source of truth | One YAML file per entity and per incident in Git, plus generated `/datos/incidentes.json`, CSV, and RSS |
| MVP v1 status | Block 1 complete (strict YAML 1.2 contract, data-hygiene validator `pnpm validate`, CI workflow); ready for Block 2 open data exports and Block 3 static routes |

## Documentation

- [Architecture and Decisions](docs/architecture.md): full record of editorial scope, why v1 is 100% static without D1 or Worker SSR, Cloudflare to AWS service mapping, YAML Content Collections schema, security and CI hygiene checks, open data exports, cost estimates, and licensing notes.

## Common commands

| Command | Purpose |
| :--- | :--- |
| `pnpm validate` | Validate YAML schemas, cross-record catalog rules, and data hygiene (`src/content/**`, `src/pages/**`) |
| `pnpm check` | Run Astro and TypeScript typechecks |
| `pnpm build` | Build the 100% static Workers Static Assets bundle (`astro build --force`) |
| `pnpm test` | Run unit, hygiene, and scaffold integration tests |
| `pnpm preview` | Serve the built bundle locally on `workerd` |

## Next steps

1. ~~Initialize Git in this directory (`esclusas`) with privacy-safe commit author/email settings.~~ (Done)
2. ~~Scaffold the Astro + TypeScript + `@astrojs/cloudflare` + `cf` project with `pnpm`, and confirm assets-only Workers Static Assets output and build-time Zod validation.~~ (Done)
3. ~~Add strict schema validation, cross-record catalog checks, automated data-hygiene validation (`pnpm validate`), and CI (`validate.yml`).~~ (Done)
4. Build open data exports (`/datos/incidentes.json`, CSV, RSS, `/datos/`, and licenses) and `pnpm validate:dist`.
5. Build MVP v1 static routes, static filters (`/incidentes/<dimension>/<value>/`), progressive client-side search, HTTP-header CSP, and E2E checks against `astro build && astro preview`.
