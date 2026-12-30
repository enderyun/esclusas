/**
 * Progressive client-side search on the home page.
 *
 * Loads /datos/incidentes.json once on first interaction, builds an entity-first
 * index plus an incident index using the shared accent-insensitive normalizer,
 * and renders matches by cloning <template> nodes with textContent only (zero
 * innerHTML, zero inline styles, strict CSP compatible).
 */
import type { ExportedIncident, JsonExport } from '../lib/export';
import {
  capitalize,
  countLabel,
  DATOS_EXPUESTOS_LABELS,
  formatList,
  formatShortDate,
  RIESGO_LABELS,
  TIPO_ENTIDAD_LABELS,
  TIPO_INCIDENTE_LABELS,
} from '../lib/labels';
import { matchesSearchQuery } from '../lib/listing';
import { normalizeText } from '../lib/normalize';
import { entityUrl, incidentUrl } from '../lib/routes';
import type { Entidad, Incidente } from '../lib/schemas';

const RISK_ORDER: readonly Incidente['riesgo'][] = ['critico', 'alto', 'medio', 'bajo'];
const MAX_ENTITY_RESULTS = 6;
const MAX_INCIDENT_RESULTS = 5;

const PLACEHOLDER_LOGO_BY_TYPE: Record<Entidad['tipo'], string> = {
  publica: '/logos/entidad-publica.svg',
  privada_panama: '/logos/entidad-privada.svg',
  multinacional: '/logos/entidad-multinacional.svg',
};

interface IndexedEntity {
  entidad: Entidad;
  url: string;
  logoSrc: string;
  isCustomLogo: boolean;
  total: number;
  topRisk: Incidente['riesgo'] | undefined;
  typeLabel: string;
  haystack: string;
}

interface IndexedIncident {
  incidente: ExportedIncident;
  url: string;
  dateLabel: string;
  dataLabel: string;
  haystack: string;
}

interface SearchIndex {
  entities: IndexedEntity[];
  incidents: IndexedIncident[];
}

function buildIndex(catalog: JsonExport, customLogos: Record<string, string>): SearchIndex {
  const byEntity = new Map<string, { entidad: Entidad; incidents: ExportedIncident[] }>();

  const incidents: IndexedIncident[] = catalog.incidentes.map((incidente) => {
    const existing = byEntity.get(incidente.entidad.id);
    if (existing) {
      existing.incidents.push(incidente);
    } else {
      byEntity.set(incidente.entidad.id, { entidad: incidente.entidad, incidents: [incidente] });
    }

    const dataLabels = incidente.datos_expuestos.map((dato) => DATOS_EXPUESTOS_LABELS[dato]);
    const haystack = normalizeText(
      [
        incidente.titulo,
        incidente.resumen,
        TIPO_INCIDENTE_LABELS[incidente.tipo_incidente],
        incidente.entidad.nombre,
        incidente.entidad.siglas,
        ...(incidente.entidad.nombres_anteriores ?? []),
        TIPO_ENTIDAD_LABELS[incidente.entidad.tipo],
        incidente.entidad.sector,
        ...dataLabels,
        incidente.fecha_publicacion.slice(0, 4),
      ]
        .filter(Boolean)
        .join(' '),
    );

    return {
      incidente,
      url: incidentUrl(incidente.id),
      dateLabel: formatShortDate(incidente.fecha_publicacion),
      dataLabel: capitalize(formatList(dataLabels)),
      haystack,
    };
  });

  const entities: IndexedEntity[] = [...byEntity.values()]
    .map(({ entidad, incidents: list }) => {
      const substantiated = list.filter(({ estado }) => estado !== 'desmentido');
      const topRisk = RISK_ORDER.find((level) => substantiated.some(({ riesgo }) => riesgo === level));
      const haystack = normalizeText(
        [
          entidad.nombre,
          entidad.siglas,
          ...(entidad.nombres_anteriores ?? []),
          TIPO_ENTIDAD_LABELS[entidad.tipo],
          entidad.sector,
        ]
          .filter(Boolean)
          .join(' '),
      );
      const customLogo = customLogos[entidad.id];
      return {
        entidad,
        url: entityUrl(entidad.id),
        logoSrc: customLogo ?? PLACEHOLDER_LOGO_BY_TYPE[entidad.tipo],
        isCustomLogo: Boolean(customLogo),
        total: list.length,
        topRisk,
        typeLabel: capitalize(TIPO_ENTIDAD_LABELS[entidad.tipo]),
        haystack,
      };
    })
    .sort((a, b) => {
      const rankA = a.topRisk ? RISK_ORDER.indexOf(a.topRisk) : RISK_ORDER.length;
      const rankB = b.topRisk ? RISK_ORDER.indexOf(b.topRisk) : RISK_ORDER.length;
      if (rankA !== rankB) return rankA - rankB;
      if (a.total !== b.total) return b.total - a.total;
      return a.entidad.nombre.localeCompare(b.entidad.nombre, 'es');
    });

  return { entities, incidents };
}

const FILLED_BY_RISK: Record<Incidente['riesgo'], number> = {
  bajo: 1,
  medio: 2,
  alto: 3,
  critico: 4,
};

function createLockMeter(filled: number): HTMLSpanElement {
  const meter = document.createElement('span');
  meter.className = 'lock-meter';
  meter.setAttribute('aria-hidden', 'true');
  for (let step = 1; step <= 4; step++) {
    const block = document.createElement('i');
    if (step <= filled) block.className = 'on';
    meter.appendChild(block);
  }
  return meter;
}

function setRiskBadge(el: HTMLElement, riesgo: Incidente['riesgo'] | undefined): void {
  el.className = 'search-risk';
  const label = document.createElement('span');
  if (!riesgo) {
    label.textContent = 'Sin riesgo activo';
    el.replaceChildren(createLockMeter(0), label);
    return;
  }
  el.classList.add(`level-${riesgo}`);
  label.textContent = capitalize(RIESGO_LABELS[riesgo]);
  el.replaceChildren(createLockMeter(FILLED_BY_RISK[riesgo]), label);
}

function initSearch(): void {
  const box = document.querySelector<HTMLElement>('[data-search-box]');
  const form = box?.querySelector<HTMLFormElement>('[data-search-form]');
  const input = box?.querySelector<HTMLInputElement>('[data-search-input]');
  const submitBtn = box?.querySelector<HTMLButtonElement>('[data-search-submit]');
  const kbdHint = box?.querySelector<HTMLElement>('[data-search-kbd]');
  const panel = box?.querySelector<HTMLElement>('[data-search-panel]');
  const statusEl = box?.querySelector<HTMLElement>('[data-search-status]');
  const entitiesGroup = box?.querySelector<HTMLElement>('[data-search-entities]');
  const entitiesList = box?.querySelector<HTMLUListElement>('[data-search-entities-list]');
  const incidentsGroup = box?.querySelector<HTMLElement>('[data-search-incidents]');
  const incidentsList = box?.querySelector<HTMLUListElement>('[data-search-incidents-list]');
  const emptyEl = box?.querySelector<HTMLElement>('[data-search-empty]');
  const emptyQueryEl = box?.querySelector<HTMLElement>('[data-search-empty-query]');
  const errorEl = box?.querySelector<HTMLElement>('[data-search-error]');
  const entityTpl = document.querySelector<HTMLTemplateElement>('[data-search-entity-template]');
  const incidentTpl = document.querySelector<HTMLTemplateElement>('[data-search-incident-template]');

  if (
    !box ||
    !form ||
    !input ||
    !panel ||
    !statusEl ||
    !entitiesGroup ||
    !entitiesList ||
    !incidentsGroup ||
    !incidentsList ||
    !emptyEl ||
    !emptyQueryEl ||
    !errorEl ||
    !entityTpl ||
    !incidentTpl
  ) {
    return;
  }

  // Reveal the search bar only when JavaScript is running.
  form.hidden = false;

  let customLogos: Record<string, string> = {};
  try {
    const raw = box.dataset.entityLogos;
    if (raw) customLogos = JSON.parse(raw) as Record<string, string>;
  } catch {
    customLogos = {};
  }

  let indexPromise: Promise<SearchIndex> | null = null;
  let loadedIndex: SearchIndex | null = null;
  let loadFailed = false;
  let firstHref: string | null = null;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  let returningFocus = false;

  /** Focuses the field without its focus handler rendering the results again. */
  const focusInput = () => {
    returningFocus = true;
    input.focus();
    returningFocus = false;
  };

  const announceStatus = (message: string, immediate = false) => {
    if (statusTimer !== null) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    if (immediate || !message) {
      statusEl.textContent = message;
      return;
    }
    statusTimer = setTimeout(() => {
      statusEl.textContent = message;
      statusTimer = null;
    }, 350);
  };

  const ensureIndex = async (): Promise<SearchIndex | null> => {
    if (loadedIndex) return loadedIndex;
    if (!indexPromise) {
      indexPromise = (async () => {
        const init: RequestInit = {
          headers: { Accept: 'application/json' },
          ...(typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
            ? { signal: AbortSignal.timeout(10_000) }
            : {}),
        };
        const res = await fetch('/datos/incidentes.json', init);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as JsonExport;
        loadedIndex = buildIndex(data, customLogos);
        loadFailed = false;
        return loadedIndex;
      })();
    }
    try {
      return await indexPromise;
    } catch {
      indexPromise = null;
      loadFailed = true;
      return null;
    }
  };

  const syncSubmitState = () => {
    const hasMatch = Boolean(firstHref);
    if (submitBtn) submitBtn.hidden = !hasMatch;
    if (kbdHint) kbdHint.hidden = hasMatch;
  };

  const closePanel = () => {
    panel.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    firstHref = null;
    syncSubmitState();
    announceStatus('', true);
  };

  const render = (rawQuery: string) => {
    const trimmed = rawQuery.trim();

    if (!normalizeText(trimmed)) {
      closePanel();
      return;
    }

    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');

    if (loadFailed) {
      entitiesGroup.hidden = true;
      incidentsGroup.hidden = true;
      emptyEl.hidden = true;
      errorEl.hidden = false;
      firstHref = null;
      syncSubmitState();
      announceStatus('No se pudo cargar el buscador.', true);
      return;
    }

    if (!loadedIndex) {
      return;
    }

    errorEl.hidden = true;

    const entityMatches = loadedIndex.entities
      .filter((item) => matchesSearchQuery(item.haystack, trimmed))
      .slice(0, MAX_ENTITY_RESULTS);

    const incidentMatches = loadedIndex.incidents
      .filter((item) => matchesSearchQuery(item.haystack, trimmed))
      .slice(0, MAX_INCIDENT_RESULTS);

    const entityNodes: DocumentFragment[] = [];
    for (const match of entityMatches) {
      const node = entityTpl.content.cloneNode(true) as DocumentFragment;
      const link = node.querySelector<HTMLAnchorElement>('[data-hit-link]');
      const logo = node.querySelector<HTMLImageElement>('[data-hit-logo]');
      const name = node.querySelector<HTMLElement>('[data-hit-name]');
      const meta = node.querySelector<HTMLElement>('[data-hit-meta]');
      const count = node.querySelector<HTMLElement>('[data-hit-count]');
      const risk = node.querySelector<HTMLElement>('[data-hit-risk]');
      if (link) link.href = match.url;
      if (logo) {
        logo.src = match.logoSrc;
        logo.classList.toggle('search-logo-custom', match.isCustomLogo);
      }
      if (name) name.textContent = match.entidad.nombre;
      if (meta) {
        meta.textContent = match.entidad.siglas
          ? `${match.entidad.siglas}, ${TIPO_ENTIDAD_LABELS[match.entidad.tipo]}`
          : `${match.typeLabel}, ${match.entidad.sector}`;
      }
      if (count) count.textContent = countLabel(match.total, 'incidente', 'incidentes');
      if (risk) setRiskBadge(risk, match.topRisk);
      entityNodes.push(node);
    }
    entitiesList.replaceChildren(...entityNodes);
    entitiesGroup.hidden = entityMatches.length === 0;

    const incidentNodes: DocumentFragment[] = [];
    for (const match of incidentMatches) {
      const node = incidentTpl.content.cloneNode(true) as DocumentFragment;
      const link = node.querySelector<HTMLAnchorElement>('[data-hit-link]');
      const entity = node.querySelector<HTMLElement>('[data-hit-entity]');
      const title = node.querySelector<HTMLElement>('[data-hit-title]');
      const data = node.querySelector<HTMLElement>('[data-hit-data]');
      const date = node.querySelector<HTMLElement>('[data-hit-date]');
      const risk = node.querySelector<HTMLElement>('[data-hit-risk]');
      if (link) link.href = match.url;
      if (entity) entity.textContent = match.incidente.entidad.nombre;
      if (title) title.textContent = match.incidente.titulo;
      if (data) data.textContent = match.dataLabel;
      if (date) date.textContent = match.dateLabel;
      if (risk) setRiskBadge(risk, match.incidente.riesgo);
      incidentNodes.push(node);
    }
    incidentsList.replaceChildren(...incidentNodes);
    incidentsGroup.hidden = incidentMatches.length === 0;

    const totalHits = entityMatches.length + incidentMatches.length;
    emptyEl.hidden = totalHits > 0;
    if (totalHits === 0) {
      emptyQueryEl.textContent = trimmed;
      firstHref = null;
      syncSubmitState();
      announceStatus(`Sin resultados para ${trimmed}.`);
    } else {
      firstHref = entityMatches[0]?.url ?? incidentMatches[0]?.url ?? null;
      syncSubmitState();
      const parts: string[] = [];
      if (entityMatches.length > 0) parts.push(countLabel(entityMatches.length, 'entidad', 'entidades'));
      if (incidentMatches.length > 0) parts.push(countLabel(incidentMatches.length, 'incidente', 'incidentes'));
      announceStatus(`Resultados: ${parts.join(' y ')}.`);
    }
  };

  const handleInput = async () => {
    const query = input.value;
    if (!query.trim()) {
      render('');
      return;
    }
    if (!loadedIndex) {
      await ensureIndex();
      // The reader may have left the field while the index was loading.
      if (document.activeElement !== input) return;
    }
    render(input.value);
  };

  input.addEventListener('focus', () => {
    if (returningFocus) return;
    if (input.value.trim()) {
      void handleInput();
    } else {
      void ensureIndex();
    }
  });

  input.addEventListener('input', () => {
    void handleInput();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (firstHref) {
      window.location.assign(firstHref);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.isComposing || event.key === 'Process' || Reflect.get(event, 'keyCode') === 229) return;
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !target?.isContentEditable) {
        event.preventDefault();
        input.focus();
      }
    } else if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      if (document.activeElement === input && input.value) {
        input.value = '';
        render('');
      } else {
        closePanel();
        focusInput();
      }
    }
  });

  // The arrow keys move through the results, which stay plain links; going up from the first returns to the field.
  box.addEventListener('keydown', (event) => {
    if (panel.hidden || event.isComposing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    const hits = [...panel.querySelectorAll<HTMLAnchorElement>('[data-hit-link]')];
    const index = hits.findIndex((hit) => hit === document.activeElement);
    const next = index + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < -1 || hits.length === 0) return;
    event.preventDefault();
    if (next === -1) focusInput();
    else hits[Math.min(next, hits.length - 1)].focus();
  });

  document.addEventListener('click', (event) => {
    if (!panel.hidden && !box.contains(event.target as Node)) {
      closePanel();
    }
  });
}

initSearch();
