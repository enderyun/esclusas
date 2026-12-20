/**
 * Progressive combinable <select> filters for /incidentes/, static filter pages,
 * and /entidades/.
 *
 * Works strictly by toggling `hidden` on server-rendered DOM nodes: zero innerHTML,
 * zero inline styles, zero network requests, and full compatibility with strict CSP.
 * Without JavaScript, the forms stay hidden and static links remain active.
 */
import { countLabel, formatNumber } from '../lib/labels';

function setValidSelectValue(select: HTMLSelectElement | null, value: string | null): void {
  if (!select || !value) return;
  if ([...select.options].some((opt) => opt.value === value)) {
    select.value = value;
  }
}

function syncSelectState(select: HTMLSelectElement | null): void {
  if (!select) return;
  const active = Boolean(select.value);
  select.classList.toggle('is-active', active);
  const emptyOption = select.querySelector<HTMLOptionElement>('option[value=""]');
  if (!emptyOption) return;
  emptyOption.hidden = !active;
  const nextLabel = active ? emptyOption.dataset.resetLabel : emptyOption.dataset.placeholder;
  if (nextLabel) emptyOption.textContent = nextLabel;
}

function buildQueryUrl(basePath: string, params: Record<string, string>): string {
  const search = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val) search.set(key, val);
  }
  const qs = search.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function initIncidentFilters(): void {
  const form = document.querySelector<HTMLFormElement>('[data-incident-filters]');
  if (!form) return;

  const section = form.closest('section') ?? document.body;
  const staticNav = section.querySelector<HTMLElement>('[data-static-filters]');
  const countEl = section.querySelector<HTMLElement>('[data-filter-count]');
  const emptyEl = section.querySelector<HTMLElement>('[data-filter-empty]');
  const statusEl = form.querySelector<HTMLElement>('[data-filter-status]');
  const submitBtn = form.querySelector<HTMLButtonElement>('[data-filter-submit]');
  const resetBtn = form.querySelector<HTMLButtonElement>('[data-filter-reset]');

  const yearSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="anio"]');
  const riskSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="riesgo"]');
  const typeSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="tipo"]');
  const dataSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="dato"]');

  const rows = [...section.querySelectorAll<HTMLElement>('[data-incident-row]')].map((el) => ({
    el,
    year: el.dataset.year ?? '',
    risk: el.dataset.risk ?? '',
    entityType: el.dataset.entityType ?? '',
    exposed: new Set((el.dataset.exposed ?? '').split(',').filter(Boolean)),
    group: el.closest<HTMLElement>('[data-year-group]'),
  }));
  const yearGroups = [...section.querySelectorAll<HTMLElement>('[data-year-group]')];
  const lockedDim = form.dataset.lockedDim ?? '';
  const lockedValue = form.dataset.lockedValue ?? '';
  const redirectMode = form.dataset.redirectIncidents === '1';

  // Reveal interactive selects and retire the zero-JS chip disclosure on this page.
  form.hidden = false;
  if (staticNav) staticNav.hidden = true;

  // Hydrate initial values from query parameters on /incidentes/ (never override a locked static page).
  if (!redirectMode) {
    const initialParams = new URLSearchParams(window.location.search);
    if (lockedDim !== 'anio') setValidSelectValue(yearSelect, initialParams.get('anio'));
    if (lockedDim !== 'riesgo') setValidSelectValue(riskSelect, initialParams.get('riesgo'));
    if (lockedDim !== 'tipo') setValidSelectValue(typeSelect, initialParams.get('tipo'));
    if (lockedDim !== 'dato') setValidSelectValue(dataSelect, initialParams.get('dato'));
  }

  const selects = [yearSelect, riskSelect, typeSelect, dataSelect];
  const syncActiveStyles = () => {
    for (const select of selects) {
      syncSelectState(select);
    }
  };

  const currentValues = () => ({
    anio: yearSelect?.value ?? '',
    riesgo: riskSelect?.value ?? '',
    tipo: typeSelect?.value ?? '',
    dato: dataSelect?.value ?? '',
  });

  const apply = (syncUrl: boolean) => {
    const values = currentValues();
    syncActiveStyles();

    // On the home overview (capped at 5 rows), wait for explicit form submit before navigating.
    if (redirectMode) {
      const hasAny = Boolean(values.anio || values.riesgo || values.tipo || values.dato);
      if (resetBtn) resetBtn.hidden = !hasAny;
      return;
    }

    // If the user changed the locked dimension of a static filter page, reveal an explicit submit button
    // instead of auto-navigating on select change (WCAG 3.2.2).
    if (lockedDim && values[lockedDim as keyof typeof values] !== lockedValue) {
      if (submitBtn) submitBtn.hidden = false;
      if (resetBtn) resetBtn.hidden = false;
      if (syncUrl && statusEl) {
        statusEl.textContent = 'Pulse «Ver en incidentes» para aplicar este cambio en el listado completo.';
      }
      return;
    }
    if (submitBtn) submitBtn.hidden = true;

    let visibleCount = 0;
    const visibleGroups = new Set<HTMLElement>();
    for (const row of rows) {
      const matches =
        (!values.anio || row.year === values.anio) &&
        (!values.riesgo || row.risk === values.riesgo) &&
        (!values.tipo || row.entityType === values.tipo) &&
        (!values.dato || row.exposed.has(values.dato));
      row.el.hidden = !matches;
      if (matches) {
        visibleCount++;
        if (row.group) visibleGroups.add(row.group);
      }
    }

    for (const group of yearGroups) {
      group.hidden = !visibleGroups.has(group);
    }

    const hasAnyFilter = Boolean(values.anio || values.riesgo || values.tipo || values.dato);
    if (countEl) countEl.textContent = formatNumber(visibleCount);
    if (emptyEl) emptyEl.hidden = rows.length === 0 || visibleCount > 0;
    if (resetBtn) resetBtn.hidden = !hasAnyFilter;
    if (syncUrl && statusEl) {
      statusEl.textContent =
        visibleCount === 0
          ? 'Ningún incidente coincide con los filtros seleccionados.'
          : `${countLabel(visibleCount, 'incidente visible', 'incidentes visibles')}.`;
    }

    if (syncUrl && !lockedDim) {
      window.history.replaceState(null, '', buildQueryUrl(window.location.pathname, values));
    }
  };

  for (const select of [yearSelect, riskSelect, typeSelect, dataSelect]) {
    select?.addEventListener('change', () => apply(true));
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    window.location.assign(buildQueryUrl('/incidentes/', currentValues()));
  });

  resetBtn?.addEventListener('click', () => {
    if (lockedDim) {
      window.location.assign('/incidentes/');
      return;
    }
    if (yearSelect) yearSelect.value = '';
    if (riskSelect) riskSelect.value = '';
    if (typeSelect) typeSelect.value = '';
    if (dataSelect) dataSelect.value = '';
    (yearSelect ?? riskSelect ?? typeSelect ?? dataSelect)?.focus();
    apply(true);
  });

  apply(false);
}

function initEntityFilters(): void {
  const form = document.querySelector<HTMLFormElement>('[data-entity-filters]');
  if (!form) return;

  const section = form.closest('section') ?? document.body;
  const table = section.querySelector<HTMLElement>('[data-entity-table]');
  const countEl = section.querySelector<HTMLElement>('[data-filter-count]');
  const emptyEl = section.querySelector<HTMLElement>('[data-filter-empty]');
  const statusEl = form.querySelector<HTMLElement>('[data-filter-status]');
  const resetBtn = form.querySelector<HTMLButtonElement>('[data-filter-reset]');

  const typeSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="tipo"]');
  const sectorSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="sector"]');
  const riskSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="riesgo"]');
  const repeatCheckbox = form.querySelector<HTMLInputElement>('[data-filter-checkbox="reincidente"]');

  const rows = [...section.querySelectorAll<HTMLElement>('[data-entity-row]')];

  form.hidden = false;

  const initialParams = new URLSearchParams(window.location.search);
  setValidSelectValue(typeSelect, initialParams.get('tipo'));
  setValidSelectValue(sectorSelect, initialParams.get('sector'));
  setValidSelectValue(riskSelect, initialParams.get('riesgo'));
  if (repeatCheckbox && initialParams.get('reincidente') === '1') {
    repeatCheckbox.checked = true;
  }

  const selects = [typeSelect, sectorSelect, riskSelect];
  const syncActiveStyles = () => {
    for (const select of selects) {
      syncSelectState(select);
    }
  };

  const apply = (syncUrl: boolean) => {
    const values = {
      tipo: typeSelect?.value ?? '',
      sector: sectorSelect?.value ?? '',
      riesgo: riskSelect?.value ?? '',
      reincidente: repeatCheckbox?.checked ? '1' : '',
    };
    syncActiveStyles();

    let visibleCount = 0;
    for (const row of rows) {
      const matches =
        (!values.tipo || row.dataset.entityType === values.tipo) &&
        (!values.sector || row.dataset.sector === values.sector) &&
        (!values.riesgo || row.dataset.risk === values.riesgo) &&
        (!values.reincidente || row.dataset.repeat === values.reincidente);
      row.hidden = !matches;
      if (matches) visibleCount++;
    }

    const hasAnyFilter = Boolean(values.tipo || values.sector || values.riesgo || values.reincidente);
    if (table) table.hidden = rows.length > 0 && visibleCount === 0;
    if (countEl) countEl.textContent = formatNumber(visibleCount);
    if (emptyEl) emptyEl.hidden = rows.length === 0 || visibleCount > 0;
    if (resetBtn) resetBtn.hidden = !hasAnyFilter;
    if (syncUrl && statusEl) {
      statusEl.textContent =
        visibleCount === 0
          ? 'Ninguna entidad coincide con los filtros seleccionados.'
          : `${countLabel(visibleCount, 'entidad visible', 'entidades visibles')}.`;
    }

    if (syncUrl) {
      window.history.replaceState(null, '', buildQueryUrl(window.location.pathname, values));
    }
  };

  for (const select of selects) {
    select?.addEventListener('change', () => apply(true));
  }
  repeatCheckbox?.addEventListener('change', () => apply(true));

  resetBtn?.addEventListener('click', () => {
    if (typeSelect) typeSelect.value = '';
    if (sectorSelect) sectorSelect.value = '';
    if (riskSelect) riskSelect.value = '';
    if (repeatCheckbox) repeatCheckbox.checked = false;
    (typeSelect ?? sectorSelect ?? riskSelect ?? repeatCheckbox)?.focus();
    apply(true);
  });

  apply(false);
}

initIncidentFilters();
initEntityFilters();
