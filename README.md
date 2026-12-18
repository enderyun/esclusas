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
| MVP v1 status | Blocks 1 to 5 complete (strict YAML 1.2 contract, open data JSON/CSV/RSS exports, all static routes without JS, progressive live search and combinable filters under strict HTTP-header CSP, entity logo resolver for AVIF/WebP/SVG/PNG, initial verified catalog of 18 entities and 21 incidents across public, private Panamanian, and multinational categories, Playwright + axe E2E, `deploy.yml`, `links.yml`, `check:live`, `check:links`, and `docs/deploy.md`); ready for final operational launch (domain registration and live production deploy) |

## Documentation and licenses

- [Architecture and Decisions](docs/architecture.md): full record of editorial scope, why v1 is 100% static without D1 or Worker SSR, Cloudflare to AWS service mapping, YAML Content Collections schema, validation and hygiene pipeline, open data export contracts, cost estimates, and licensing notes.
- [Deployment and Operations Guide](docs/deploy.md): step-by-step production launch on GitHub Actions and Cloudflare Workers Static Assets, Cloudflare to AWS service mapping, repository and account hardening, custom domain and WAF setup, live verification, and weekly link monitoring.
- Code license: [LICENSE](LICENSE) (MIT, Esclusas y colaboradores).
- Open data license: [DATA-LICENSE](DATA-LICENSE) (CC BY 4.0, covering `src/content/**`, `/datos/*`, and `/rss.xml`).

### Third-party trademarks and logo attributions

Entity names, emblems, and logos displayed on the site belong to their respective holders, are used solely to identify registry entries, and are excluded from both the MIT code license and the CC BY 4.0 open data license.

The following emblems originate from Wikimedia Commons, have been resized and converted to WebP under `public/logos/`, and retain their original Creative Commons ShareAlike licenses:

- [Metro de Panama](https://commons.wikimedia.org/wiki/File:Metro_de_Panama_Logo.svg) (`public/logos/metro-de-panama.webp`), by AntoFran, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- [Policia Nacional de Panama](https://commons.wikimedia.org/wiki/File:Escudo_de_la_Policia_Nacional_de_Panam%C3%A1.svg) (`public/logos/policia-nacional.webp`), by AnelGTR, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)

## Common commands

| Command | Purpose |
| :--- | :--- |
| `pnpm validate` | Validate YAML schemas, cross-record catalog rules, and data hygiene (`src/content/**`, `src/pages/**`, `src/layouts/**`, `src/components/**`, `src/styles/**`, `src/scripts/**`) |
| `pnpm check` | Run Astro and TypeScript typechecks |
| `pnpm build` | Build the 100% static Workers Static Assets bundle (`astro build --force`) |
| `pnpm validate:dist` | Run the data-hygiene scanner over built assets (`.cloudflare/output/v1/workers/default/assets/**`) |
| `pnpm test` | Run unit, hygiene, export, scaffold, and Playwright + axe E2E tests |
| `pnpm preview` | Serve the built bundle locally on `workerd` |
| `pnpm check:live <base URL>` | Verify status codes, security headers, CORS isolation, redirects, 404, and open data formats against a running or deployed site |
| `pnpm check:links` | Check all incident source and archive URLs politely, classifying 403/429 blocks separately from broken links |

## Next steps

1. ~~Initialize Git in this directory (`esclusas`) with privacy-safe commit author/email settings.~~ (Done)
2. ~~Scaffold the Astro + TypeScript + `@astrojs/cloudflare` + `cf` project with `pnpm`, and confirm assets-only Workers Static Assets output and build-time Zod validation.~~ (Done)
3. ~~Add strict schema validation, cross-record catalog checks, automated data-hygiene validation (`pnpm validate`), and CI (`validate.yml`).~~ (Done)
4. ~~Build open data exports (`/datos/incidentes.json`, CSV, RSS, `/datos/`, and MIT/CC BY 4.0 licenses) and `pnpm validate:dist`.~~ (Done)
5. ~~Build MVP v1 static routes, static filters (`/incidentes/<dimension>/<value>/`), HTTP-header CSP with external CSS/JS, and Playwright + axe E2E checks against `astro build && astro preview`.~~ (Done)
6. ~~Add progressive client-side search over `/datos/incidentes.json`, combinable filters, UI/UX redesign, and initial verified catalog of 18 entities and 21 incidents (Block 4).~~ (Done)
7. ~~Add Cloudflare deployment workflow (`deploy.yml` with `cf deploy --prebuilt`, equivalent to AWS SAM CLI deployment to S3 + CloudFront), weekly non-blocking link and archive checker (`links.yml`), live site verifier (`check:live`), link checker (`check:links`), and production launch guide (`docs/deploy.md`) (Block 5).~~ (Done)
8. Complete final operational launch: register `esclusas.org` in Cloudflare Registrar, configure GitHub `production` environment secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`), push `main`, attach the custom domain, and run `pnpm check:live https://esclusas.org`.
