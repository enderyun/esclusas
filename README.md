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
| MVP v1 status | Initial scaffold verified (Git initialized, assets-only static output and Zod schema build gate confirmed); ready for MVP routes and CI checks |

## Documentation

- [Architecture and Decisions](docs/architecture.md): full record of editorial scope, why v1 is 100% static without D1 or Worker SSR, Cloudflare to AWS service mapping, YAML Content Collections schema, security and CI hygiene checks, open data exports, cost estimates, and licensing notes.

## Next steps

1. ~~Initialize Git in this directory (`esclusas`) with privacy-safe commit author/email settings.~~ (Done)
2. ~~Scaffold the Astro + TypeScript + `@astrojs/cloudflare` + `cf` project with `pnpm`, and confirm assets-only Workers Static Assets output and build-time Zod validation.~~ (Done)
3. Add cross-collection CI validation (`alcance_panama`, unique slugs, source URL checks) and automated data-hygiene checks.
4. Build MVP v1 static routes, static filters, client-side search over `/datos/incidentes.json`, CSV/RSS exports, and E2E checks against `astro build && astro preview`.
