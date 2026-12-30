# Esclusas

**Esclusas** ([esclusas.org](https://esclusas.org)) es un registro cívico independiente que documenta incidentes de seguridad y filtraciones de datos verificables que afectan a personas en Panamá. Su enfoque principal son las instituciones públicas panameñas, junto con empresas privadas panameñas y multinacionales con impacto explícito y documentado en Panamá.

## Sitio público

| Sección | Enlace | Contenido |
| :--- | :--- | :--- |
| Portada | [esclusas.org](https://esclusas.org) | Resumen general y acceso rápido al catálogo. |
| Directorio de entidades | [esclusas.org/entidades/](https://esclusas.org/entidades/) | Instituciones públicas, empresas privadas y multinacionales registradas. |
| Cronología de incidentes | [esclusas.org/incidentes/](https://esclusas.org/incidentes/) | Historial de incidentes con filtros por año, riesgo, tipo de entidad y datos expuestos. |
| Qué hacer si le afectó | [esclusas.org/que-hacer/](https://esclusas.org/que-hacer/) | Pasos según el dato expuesto, qué debe decir el aviso de la entidad y vías oficiales de reclamo. |
| Guía para entidades | [esclusas.org/para-entidades/](https://esclusas.org/para-entidades/) | Primeras 72 horas, avisos obligatorios y documentación de un incidente. |
| Mis entidades | [esclusas.org/mis-entidades/](https://esclusas.org/mis-entidades/) | Incidentes de las entidades que usted marque. La lista no sale de su navegador. |
| Sectores | [esclusas.org/sectores/](https://esclusas.org/sectores/) | Incidentes por sector e informes anuales. |
| Criterios editoriales | [esclusas.org/criterios/](https://esclusas.org/criterios/) | Reglas de inclusión, clasificación de riesgo, verificación y derecho a réplica. |
| Declaración de independencia y privacidad | [esclusas.org/declaracion/](https://esclusas.org/declaracion/) | Principios editoriales, independencia y compromisos de privacidad. |

## Principios del proyecto

- **HTML 100 % estático:** todas las rutas, fichas y filtros funcionan por completo sin JavaScript; los scripts del cliente operan únicamente como mejora progresiva.
- **Privacidad estricta:** sin cookies, sin scripts de terceros, sin analítica ni rastreadores.
- **Fuentes públicas verificables:** cada incidente se respalda con fuentes públicas verificables e instantáneas de archivo.
- **Higiene estricta de datos:** el registro nunca publica, almacena ni redistribuye datos personales filtrados ni enlaces a repositorios de filtraciones.

## Datos abiertos

El catálogo completo se publica como datos abiertos bajo licencia **CC BY 4.0** con CORS abierto para facilitar el análisis periodístico, académico y ciudadano:

| Formato | Enlace |
| :--- | :--- |
| Portal de datos y formato de cita | [esclusas.org/datos/](https://esclusas.org/datos/) |
| JSON | [esclusas.org/datos/incidentes.json](https://esclusas.org/datos/incidentes.json) |
| CSV | [esclusas.org/datos/incidentes.csv](https://esclusas.org/datos/incidentes.csv) |
| RSS de incidentes nuevos | [esclusas.org/rss.xml](https://esclusas.org/rss.xml) |
| RSS de novedades y correcciones | [esclusas.org/actualizaciones.xml](https://esclusas.org/actualizaciones.xml) |

## Resumen técnico y documentación

El sitio se construye con **Astro** y **TypeScript** a partir de registros en **YAML 1.2** validados en tiempo de compilación con **Zod**. Se despliega como activos 100 % estáticos sobre **Cloudflare Workers Static Assets**, protegido con cabeceras HTTP estrictas de seguridad y **Cloudflare WAF**.

- [Guía de desarrollo y contribución](DEVELOPMENT.md): instalación local, comandos de Bun, estructura del proyecto, alta de registros YAML y flujo de CI.
- [Arquitectura y decisiones técnicas](docs/architecture.md): modelo de datos, decisiones de arquitectura estática, componentes de Cloudflare y contratos de exportación.
- [Guía de despliegue y operaciones](docs/deploy.md): despliegue en producción, endurecimiento de Cloudflare y monitoreo de enlaces.

## Cómo colaborar, reportar incidentes o solicitar correcciones

Cualquier persona puede proponer un nuevo incidente, solicitar una corrección o ejercer derecho a réplica mediante cualquiera de estas vías:

1. **Pull Request en este repositorio:** siga las instrucciones, esquemas y verificaciones descritos en la [Guía de desarrollo y contribución](DEVELOPMENT.md).
2. **Correo electrónico:** escriba a `contacto@esclusas.org` adjuntando fuentes públicas verificables.

Por seguridad e higiene de datos, **nunca envíe ni adjunte datos personales filtrados** (como cédulas, contraseñas, bases de datos o muestras de archivos filtrados).

## Inspiración

Esclusas nació inspirado en [brechas.es](https://brechas.es) ([`midudev/brechas.es`](https://github.com/midudev/brechas.es)), el proyecto creado por **Miguel Ángel Durán** ([midudev](https://github.com/midudev)).

## Licencias y atribuciones

- **Código fuente:** [LICENSE](LICENSE) (MIT, Esclusas y colaboradores).
- **Catálogo (`src/content/**`) y datos abiertos (`/datos/*`, `/rss.xml`, `/actualizaciones.xml`):** [DATA-LICENSE](DATA-LICENSE) (CC BY 4.0).
- **Tipografía (`src/fonts/`):** [Radio Canada](https://github.com/cbcrc/radiocanadafonts), de The Radio-Canada Project Authors, [SIL Open Font License 1.1](src/fonts/radio-canada-OFL.txt).
- **Banderas del pie (`src/components/CountryFlag.astro`):** adaptadas de [brechas.es](https://github.com/midudev/brechas.es), de Miguel Ángel Durán (midudev), licencia [MIT](https://github.com/midudev/brechas.es/blob/main/LICENSE).

### Marcas de terceros y atribuciones de logotipos

Los nombres, emblemas y logotipos de entidades pertenecen a sus respectivos titulares, se utilizan únicamente para identificar las entradas del registro y quedan excluidos tanto de la licencia MIT como de la licencia CC BY 4.0.

Los siguientes emblemas proceden de Wikimedia Commons, han sido redimensionados y convertidos a WebP en `public/logos/`, y conservan sus licencias originales:

- [Metro de Panamá](https://commons.wikimedia.org/wiki/File:Metro_de_Panama_Logo.svg) (`public/logos/metro-de-panama.webp`), de AntoFran, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- [Policía Nacional de Panamá](https://commons.wikimedia.org/wiki/File:Escudo_de_la_Policia_Nacional_de_Panam%C3%A1.svg) (`public/logos/policia-nacional.webp`), de AnelGTR, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)
