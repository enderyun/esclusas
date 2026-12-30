# Guía de desarrollo y contribución de Esclusas

Esta guía explica cómo levantar **Esclusas** (`esclusas.org`) en local, añadir o corregir registros del catálogo y pasar todas las verificaciones de integración continua (CI) antes de abrir un Pull Request. El sitio se genera de forma 100 % estática con Astro y TypeScript, y se sirve mediante Cloudflare Workers Static Assets.

## 1. Requisitos y puesta en marcha

| Herramienta | Versión requerida | Notas |
| :--- | :--- | :--- |
| Node.js | `>= 22.23.4` | CI fija `26.15.1` en `.github/workflows/validate.yml`. |
| Bun | `1.5.0` | Instala las dependencias, lanza los comandos y revisa el código. Fijado mediante `packageManager` en `package.json` ([instalación](https://bun.com/docs/installation)). No sustituye a Node.js: Astro, la CLI `cf` y las pruebas se ejecutan con Node, porque Cloudflare no admite Bun para leer `cloudflare.config.ts`. |
| Chromium (Playwright) | Gestionado por `bun.lock` | Necesario para `bun run test`; instalar una vez con `bun run playwright install chromium`. |
| Herramientas de compilación | Astro 7.5 + `@astrojs/cloudflare` 15 + CLI `cf` | Instaladas vía `bun install`; la CLI `cf` gestiona tipos y empaquetado local sin requerir una cuenta de pago. |

Pasos para iniciar en local:

```bash
bun install
bun run dev
```

Para compilar y previsualizar el paquete estático final tal como se ejecuta en producción:

```bash
bun run build
bun run preview
```

`bun run preview` levanta el sitio localmente sobre `workerd` (el entorno de ejecución local de Cloudflare) sin necesidad de crear ni autenticar una cuenta de Cloudflare.

## 2. Comandos disponibles

Todos los scripts están definidos en `package.json`. Escriba siempre `bun run`: `bun test`, `bun check` y `bun build` son herramientas propias de Bun y no ejecutan los scripts del proyecto.

| Comando | Acción |
| :--- | :--- |
| `bun run dev` | Inicia el servidor de desarrollo local (`astro dev`). |
| `bun run validate` | Valida esquemas YAML, reglas cruzadas del catálogo e higiene de datos en `src/content/**`, `src/pages/**`, `src/layouts/**`, `src/components/**`, `src/styles/**` y `src/scripts/**` (`node scripts/validate.ts`). |
| `bun run check` | Ejecuta la comprobación de tipos de Astro y TypeScript (`astro check`). |
| `bun lint` | Revisa el código TypeScript y JavaScript con el linter de Bun. No analiza los archivos `.astro`; sus tipos se comprueban con `bun run check`. |
| `bun fmt` | Da formato al código TypeScript y JavaScript, a los estilos y a las fichas YAML, con las opciones de `bunfig.toml`. No cambia los archivos `.astro` ni la documentación. Con `--check` solo revisa, sin escribir. |
| `bun run build` | Compila el paquete 100 % estático para Workers Static Assets (`astro build --force`). |
| `bun run validate:dist` | Escanea la higiene de datos sobre los activos compilados en `.cloudflare/output/v1/workers/default/assets/**` (`node scripts/validate.ts --dist`). |
| `bun run test` | Ejecuta pruebas unitarias, de higiene, de exportación y E2E con Playwright y axe (`node --test --test-concurrency=1 tests/*.test.mjs`). |
| `bun run preview` | Sirve el paquete compilado localmente sobre `workerd` (`astro preview`). |
| `bun run check:live <URL>` | Verifica en 18 comprobaciones cabeceras de seguridad, CSP con Trusted Types, COOP/CORP, `Speculation-Rules`, `Cache-Control` de activos, la vista previa `/og-image.png`, aislamiento CORS, redirecciones, página 404 y formatos de datos abiertos contra un servidor local o desplegado (`node scripts/check-live.ts`). |
| `bun run check:links` | Comprueba de forma respetuosa todas las URL de fuentes y archivos (tiempo límite de 30 s y pausa de 3 s en servidores de archivo); clasifica como `blocked` las respuestas HTTP 403 y 429 y, solo en servidores de archivo (`web.archive.org`, `archive.ph`, `archive.today`, `archive.is`, `perma.cc`, `ghostarchive.org`), los errores TCP `ECONNREFUSED` y los tiempos de espera agotados; clasifica como `archived` las fuentes retiradas con `url_archivo` activa, aparte de los enlaces rotos (`node scripts/check-links.ts`; acepta `--fail-on-broken`). |
| `bun run find:candidates` | Lee los canales RSS de medios e instituciones y lista noticias que podrían describir un incidente ausente del registro. Solo propone enlaces: nunca crea fichas (`node scripts/find-candidates.ts`; acepta `--days`). |
| `bun run og` | Genera en `public/og/` la imagen social de cada incidente y borra las que ya no corresponden a ninguna ficha. Requiere Chromium de Playwright (`node scripts/generate-og.ts`). |
| `bun run cf-typegen` | Regenera las definiciones de tipos del entorno de Cloudflare con la CLI `cf` (`cf workers types`). |

Además, para verificar el empaquetado de Cloudflare sin credenciales ni publicación mediante la CLI `cf`, ejecute:

```bash
bun run cf deploy --prebuilt --dry-run
```

## 3. Estructura del proyecto

| Ruta | Responsabilidad |
| :--- | :--- |
| `src/content/entidades/` | Un archivo YAML 1.2 plano por entidad registrada (`<id>.yaml`). |
| `src/content/incidentes/` | Un archivo YAML 1.2 plano por incidente documentado (`<YYYY-MM-slug>.yaml`). |
| `src/lib/` | Esquemas Zod (`schemas.ts`), reglas cruzadas (`rules.ts`), higiene (`hygiene.ts`), ordenamiento y búsqueda en listados (`listing.ts`), totales para los gráficos de la página de inicio (`stats.ts`), datos estructurados JSON-LD y `<lastmod>` del sitemap (`seo.ts`, `sitemap-lastmod.ts`), resolución de logotipos (`logos.ts`), carga del catálogo y exportadores. |
| `src/pages/` | Rutas estáticas del sitio, páginas editoriales (`/declaracion`, `/criterios`), guía para personas afectadas (`/que-hacer/`), sectores (`/sectores/`), informes anuales (`/informe/<año>/`), filtros estáticos (`/incidentes/<dimension>/<valor>/`) y endpoints de datos abiertos (`/datos/`, `/rss.xml`, `/actualizaciones.xml`). |
| `src/components/` | Componentes reutilizables de interfaz en Astro (logotipos, medidor de riesgo, barras de filtro, migas de pan, tooltips, gráficos de la página de inicio) con bloques `<style>` locales ordenados mediante `@layer`. |
| `src/scripts/` | Mejora progresiva en cliente: búsqueda global (`search.ts`), filtros combinables, ordenamiento y búsqueda de entidades (`filters.ts`), copia de citas CC BY 4.0 (`copy.ts`), selector claro/oscuro (`theme.ts`), arranque sincrónico del tema (`theme-init.js`) y logotipos que viajan entre páginas (`page-transitions.js`). |
| `src/fonts/` | Tipografía propia del sitio (Radio Canada, subconjunto latino) y su licencia. Si la reemplaza, recalcule las medidas de `Radio Canada Fallback` en `global.css`. |
| `src/styles/` | Hojas externas de estilo: `global.css` (tokens semánticos `light-dark()`, base y orden de cascada `@layer`), `filter-bar.css` (campo de búsqueda y barra compacta de filtros), `charts.css` (gráficas por nivel de riesgo), `hover.css` (respuesta al puntero de todo el sitio) y `no-js.css` (reglas sin capas cargadas vía `<noscript>`). |
| `public/logos/` | Logotipos propios de entidades y los tres SVG genéricos por tipo de entidad. |
| `public/og-image.png` | Imagen estática propia (`1200x630` PNG) para vistas previas Open Graph y Twitter Card. |
| `public/og/` | Imagen social de cada incidente, generada con `bun run og`. Su nombre incluye un código que cambia con los datos de la ficha; mientras falte, se usa `/og-image.png`. |
| `public/speculation-rules.json` | Reglas de precarga (`prefetch` moderado) anunciadas por la cabecera `Speculation-Rules` en rutas HTML. |
| `public/_headers` | Cabeceras HTTP de seguridad, CSP con Trusted Types, COOP/CORP, `Speculation-Rules`, `Cache-Control` de activos y reglas CORS para Cloudflare Workers Static Assets. |
| `scripts/` | Herramientas ejecutables en Node: validador (`validate.ts`), verificador en vivo (`check-live.ts`), comprobador de enlaces (`check-links.ts`), buscador de noticias candidatas (`find-candidates.ts`) y generador de imágenes sociales (`generate-og.ts`). |
| `tests/` | Pruebas automatizadas unitarias, de contratos de exportación y E2E con Playwright y axe. |
| `.github/workflows/` | Flujos de CI (`validate.yml`), despliegue a producción (`deploy.yml`) monitoreo semanal de enlaces (`links.yml`) y búsqueda diaria de noticias candidatas (`candidates.yml`). |

## 4. Cómo añadir una entidad o un incidente

Cada registro vive en un único archivo **YAML 1.2 plano** (extensión `.yaml`, sin subdirectorios, `.yml` ni `.json`). El nombre del archivo sin extensión debe coincidir exactamente con el campo `id`.

### Ejemplo mínimo válido de entidad

Archivo: `src/content/entidades/autoridad-ejemplo.yaml`

```yaml
id: autoridad-ejemplo
nombre: Autoridad Nacional de Ejemplo
siglas: ANE
tipo: publica
sector: gobierno central
```

Campos definidos en `src/lib/schemas.ts`:
- Obligatorios: `id` (slug en minúsculas con guiones simples), `nombre`, `tipo` (`publica`, `privada_panama` o `multinacional`) y `sector`.
- Opcionales: `siglas`, `nombres_anteriores` (lista de cadenas) y `grupo_sector` (`gobierno`, `salud`, `educacion`, `comercio`, `servicios_juridicos`, `tecnologia`, `turismo`, `transporte` u `otros`), que decide la página de sector. Sin él, la entidad aparece en `otros`.

### Ejemplo mínimo válido de incidente

Archivo: `src/content/incidentes/2026-03-autoridad-ejemplo-portal.yaml`

```yaml
id: 2026-03-autoridad-ejemplo-portal
entidad_id: autoridad-ejemplo
estado: confirmado
tipo_incidente: exposicion_configuracion
fecha_publicacion: "2026-03-15"
riesgo: alto
titulo: Exposición de expedientes en portal de trámites
resumen: Una configuración incorrecta dejó accesibles documentos de trámites ciudadanos en línea.
hechos: |
  El portal público de trámites permitió la descarga sin autenticación de formularios almacenados en un directorio abierto.
  El acceso fue restringido después del aviso.
datos_expuestos:
  - cedula
  - contacto
respuesta_entidad: |
  La institución confirmó el cierre del directorio expuesto e informó la apertura de una revisión interna.
recomendaciones: |
  - Desconfíe de llamadas o mensajes no solicitados que mencionen trámites previos.
  - Verifique cualquier comunicación por los canales oficiales de la entidad.
fuentes:
  - titulo: Comunicado oficial sobre revisión del portal de trámites
    url: https://ejemplo.gob.pa/comunicados/revision-portal
    url_archivo: https://web.archive.org/web/20260316143000/https://ejemplo.gob.pa/comunicados/revision-portal
    medio: Autoridad Nacional de Ejemplo
    fecha: "2026-03-15"
    tipo: oficial
fecha_revision: "2026-03-16"
```

Campos adicionales opcionales en `src/lib/schemas.ts`:
- `fecha_incidente`, `personas_afectadas` (número entero no negativo o texto descriptivo), `datos_expuestos_detalle`, `alcance_panama` y `correcciones` (lista de `{ fecha, descripcion }`).
- `eventos`: novedades del caso en orden cronológico, cada una con `fecha`, `descripcion` y `fuente` (la `url` exacta de una de las `fuentes` de la ficha). Aparecen en la cronología y en `/actualizaciones.xml`.
- `seguimiento`: situación del caso, según las definiciones de `/criterios/#seguimiento`. Use `sin_constancia` cuando ninguna fuente lo confirme: no significa que no haya ocurrido.

```yaml
eventos:
  - fecha: "2026-03-20"
    descripcion: La fiscalía abre una investigación de oficio.
    fuente: https://ejemplo.gob.pa/comunicados/revision-portal
seguimiento:
  investigacion: abierta # abierta, con_decision o sin_constancia
  sancion: sin_constancia # impuesta, acuerdo o sin_constancia
  aviso_afectados: sin_constancia # realizado o sin_constancia
  ultima_novedad: "2026-03-20"
  nota: Texto opcional que aclara la situación.
```

- Valores permitidos:
  - `estado`: `confirmado`, `reportado_sin_confirmar`, `desmentido`.
  - `tipo_incidente`: `filtracion`, `ransomware`, `acceso_no_autorizado`, `exposicion_configuracion`, `otro`.
  - `riesgo`: `critico`, `alto`, `medio`, `bajo`.
  - `datos_expuestos`: `cedula`, `salud`, `financieros`, `credenciales`, `biometricos`, `contacto`, `otros`, `por_confirmar`.
  - `fuentes[].tipo`: `oficial`, `prensa`, `resolucion`, `investigacion`.

### Reglas editoriales y técnicas clave

- **Sin claves desconocidas ni fórmulas:** los esquemas usan objetos estrictos (`z.strictObject`). Los campos cortos exportados a CSV (`titulo`, `nombre`, `siglas`, `sector`, `medio`) no pueden comenzar por `=`, `+`, `-` ni `@`.
- **Formato de los textos largos:** en `hechos`, `respuesta_entidad` y `recomendaciones`, cada línea del YAML se publica como un párrafo y las líneas seguidas que empiezan por `- ` forman una lista. No parta una oración en varias líneas ni use otra sintaxis Markdown.
- **Unicidad de nombres de entidad:** `nombre`, `siglas` y `nombres_anteriores` deben ser únicos en todo el catálogo sin distinguir mayúsculas ni tildes.
- **Coherencia de fechas:** todas las fechas usan formato ISO `YYYY-MM-DD` y deben cumplir `fecha_incidente <= fecha_publicacion <= fecha_revision <= hoy`. Las fechas de `eventos` (en orden cronológico) y `seguimiento.ultima_novedad` no pueden superar `fecha_revision`. Las fechas de `fuentes` no pueden ser futuras, y las entradas de `correcciones` deben estar en orden cronológico dentro del rango `[fecha_publicacion, fecha_revision]`.
- **Requisito para multinacionales:** si la entidad tiene `tipo: multinacional`, el campo `alcance_panama` es obligatorio y debe documentar el impacto concreto sobre personas en Panamá.
- **Riesgo según el tipo de dato:** asigne el nivel con la escala de [`/criterios/`](https://esclusas.org/criterios/), que depende del tipo de dato expuesto y no de la cantidad de personas afectadas.
- **Alcance por confirmar:** si las fuentes no aclaran si hubo datos personales afectados o cuáles fueron, use solo `por_confirmar` en `datos_expuestos` (el esquema no permite combinarlo con otra categoría) y `riesgo: medio` de forma provisional. Si los datos se conocen pero no encajan en ninguna categoría, use `otros`.
- **Respaldo de fuentes (`url_archivo`):** se recomienda incluir una instantánea inmutable por HTTPS en un archivo aprobado (`web.archive.org`, `archive.ph`, `archive.today`, `archive.is`, `perma.cc` o `ghostarchive.org`). En Wayback Machine debe usar el formato de 14 dígitos (`https://web.archive.org/web/<14 dígitos>/<URL original>`) y el dominio archivado debe coincidir con `url`.
- **Higiene estricta de datos:** jamás incluya datos personales filtrados (cédulas, correos electrónicos personales, contraseñas), cadenas hexadecimales de 32 o más caracteres, prefijos `bcrypt` ni enlaces a foros o repositorios de filtraciones. Para excepciones legítimas y revisadas (como el buzón institucional `contacto@esclusas.org` en `src/pages/criterios.astro`), utilice `config/hygiene-allowlist.txt` con el formato `ruta|literal|motivo`. Los proveedores de correo de consumo nunca pueden incluirse en la lista de excepciones.
- **Slugs inmutables:** no renombre ni elimine un archivo `.yaml` ya publicado por correcciones o desmentidos, porque su `id` forma la URL permanente del registro; toda corrección posterior se edita sobre el mismo archivo y se documenta en `correcciones`. La única excepción es la retirada documentada de una ficha cuando una revisión editorial determina que no cumple los criterios de inclusión: en ese caso se retira la ficha (y la entidad y su logotipo si queda sin incidentes) con la justificación explícita en el commit.

### Verificación obligatoria antes de abrir PR

Si añadió un incidente o cambió su título, riesgo, estado, fecha de publicación o entidad, ejecute antes `bun run og` e incluya las imágenes en el PR (`bun run validate` avisa cuando falta alguna).

Ejecute la secuencia completa en local y confirme que todos los pasos terminen sin errores:

```bash
bun lint && bun fmt --check && bun run validate && bun run check && bun run build && bun run validate:dist && bun run test
```

## 5. Logotipos de entidades y licencias

- **Resolución en tiempo de compilación:** el plugin `virtual:esclusas-logos` en `astro.config.mjs` (consumido por `src/lib/logos.ts`) inspecciona `public/logos/` en Node durante el build para evitar lecturas de disco dentro de `workerd`. Busca `public/logos/<id>.{avif,webp,svg,png}` siguiendo ese orden exacto de prioridad (`avif`, luego `webp`, luego `svg` y por último `png`).
- **Respaldo automático:** si una entidad no tiene archivo propio en `public/logos/`, `resolveEntityLogo` asigna automáticamente uno de los tres SVG genéricos según su `tipo`: `entidad-publica.svg`, `entidad-privada.svg` o `entidad-multinacional.svg`.
- **Formato recomendado:** imagen cuadrada de `128x128` píxeles en formato WebP sin pérdida.
- **Regla legal estricta:** jamás copie archivos marcados como `Fair use` o bajo licencias no libres desde Wikipedia. Si incorpora un emblema procedente de Wikimedia Commons con una licencia Creative Commons (por ejemplo, CC BY-SA 3.0 o CC BY-SA 4.0), debe documentar su autor, enlace de origen y licencia tanto en `src/pages/datos/index.astro` como en `README.md`.

## 6. Arquitectura estática, CSP y accesibilidad

- **Funcionalidad completa sin JavaScript:** todas las páginas, fichas de incidentes, directorios de entidades y filtros por dimensión (`/incidentes/anio/`, `/incidentes/riesgo/`, `/incidentes/tipo-entidad/`, `/incidentes/dato/`) se prerrenderizan en HTML estático. Los scripts de cliente (`search.ts`, `filters.ts`, `copy.ts`, `theme.ts`, `theme-init.js` y `page-transitions.js`) operan únicamente como mejora progresiva, mientras que los estilos viven en bloques `<style>` locales por componente y página junto con `src/styles/global.css` y `src/styles/filter-bar.css` bajo orden de cascada `@layer`, más `src/styles/no-js.css` sin capas dentro de `<noscript>`.
- **Política estricta de CSP y activos externos:** `public/_headers` aplica en todas las rutas (`/*`) una CSP estricta con Trusted Types (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'`) junto con cabeceras de seguridad (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Strict-Transport-Security`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin` y `Cross-Origin-Resource-Policy: same-origin`), `Speculation-Rules: "/speculation-rules.json"` únicamente en rutas HTML (retirada explícitamente con `! Speculation-Rules` en rutas no HTML) y `Cache-Control: public, max-age=86400, stale-while-revalidate=604800` en `/speculation-rules.json`, `/logos/*`, `/favicon.svg`, `/favicon.ico`, `/og-image.png` y `/og/*`. Las vistas previas sociales `/og-image.png` y `/og/*` sobrescriben `Cross-Origin-Resource-Policy: cross-origin` para permitir su carga en tarjetas externas sin abrir CORS, mientras que solo `/datos/incidentes.json`, `/datos/incidentes.csv`, `/rss.xml` y `/actualizaciones.xml` sobrescriben `Cross-Origin-Resource-Policy: cross-origin` y añaden `Access-Control-Allow-Origin: *`. Por ello:
  - No use estilos en línea (`style="..."`).
  - No incluya código JavaScript en línea dentro de `<script>`. Solo se permiten: (1) la etiqueta externa clásica y vacía `<script is:inline src={...}></script>` que apunta a un activo empaquetado del mismo origen mediante `?url` de Vite (como `src/scripts/theme-init.js` y `src/scripts/page-transitions.js` en `src/layouts/BaseLayout.astro`), y (2) bloques inertes de datos estructurados `<script type="application/ld+json">` serializados con `serializeJsonLd()` (`src/lib/seo.ts`) para escapar `<`, `>`, `&` y separadores de línea.
  - No use URIs `data:` en CSS ni HTML (`astro.config.mjs` fija `build.inlineStylesheets: 'never'` y `vite.build.assetsInlineLimit: 0`).
  - No cargue fuentes, scripts ni imágenes desde terceros.
- **Pruebas E2E y accesibilidad:** `bun run test` corre con `--test-concurrency=1` para ejecutar pruebas unitarias, validaciones de exportación y pruebas E2E de Playwright contra el sitio compilado en `workerd`, verificando cabeceras, ausencia de violaciones de CSP y cumplimiento de WCAG 2.1 niveles A y AA con `@axe-core/playwright`.

## 7. Flujo de contribución y CI

### Privacidad en confirmaciones Git

Antes de crear confirmaciones, configure un nombre y un correo que no expongan datos personales (por ejemplo, su dirección `noreply` de GitHub):

```bash
git config user.name "<su-usuario>"
git config user.email "<id>+<su-usuario>@users.noreply.github.com"
```

### Pull Requests y verificaciones automáticas

1. Cree una rama desde `main`, realice sus cambios y ejecute la verificación local completa.
2. Abra un Pull Request hacia `main`. La administración del repositorio y la fusión final corresponden al mantenedor bajo protección de rama.
3. El flujo `.github/workflows/validate.yml` se ejecuta sin secretos en cada Pull Request y en cada envío a `main`. El despliegue (`deploy.yml`) también lo ejecuta y no publica nada si falla. Exige que pasen todas estas comprobaciones:
   - Instalación reproducible (`bun install --frozen-lockfile`).
   - Revisión del código TypeScript y JavaScript (`bun lint`).
   - Formato del código, los estilos y las fichas (`bun fmt --check`).
   - Validación de esquemas, reglas cruzadas e higiene (`bun run validate`).
   - Comprobación de tipos (`bun run check`).
   - Compilación estática e higiene de activos generados (`bun run build` y `bun run validate:dist`).
   - Empaquetado en seco para Cloudflare Workers Static Assets (`bun run cf deploy --prebuilt --dry-run`).
   - Pruebas E2E con Playwright y accesibilidad con axe (`bun run test`).
   - Verificación de slugs inmutables (falla si el PR renombra o borra archivos `.yaml` en `src/content/`).
   - Escaneo del historial completo de Git en busca de secretos con `gitleaks`.

### Lista rápida antes de enviar un PR

- [ ] Configuré autor y correo de Git adecuados para privacidad.
- [ ] No renombré ni eliminé ningún `.yaml` ya publicado en `src/content/` (salvo retirada excepcional y documentada por criterio de inclusión).
- [ ] Si añadí un logotipo de Wikimedia Commons con licencia Creative Commons, actualicé `src/pages/datos/index.astro` y `README.md`.
- [ ] Ejecuté `bun lint && bun fmt --check && bun run validate && bun run check && bun run build && bun run validate:dist && bun run test` sin errores.
- [ ] Probé `bun run cf deploy --prebuilt --dry-run` si modifiqué configuración de compilación o rutas.

### Documentación relacionada

- [Arquitectura y decisiones técnicas](docs/architecture.md): modelo de datos completo, motivos de la arquitectura 100 % estática, arquitectura de componentes en Cloudflare y contratos de datos abiertos.
- [Guía de despliegue y operaciones](docs/deploy.md): configuración de Cloudflare Workers Static Assets, Cloudflare WAF, dominio personalizado, endurecimiento del repositorio y monitoreo de enlaces.
