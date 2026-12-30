/**
 * Progressive combinable filters, sort controls, and inline entity search for
 * /incidentes/, static filter pages, and /entidades/.
 *
 * Works strictly by toggling `hidden` and reordering existing server-rendered
 * DOM nodes: zero innerHTML, zero inline styles, zero network requests, and
 * full compatibility with strict CSP and Trusted Types.
 * Without JavaScript, the forms stay hidden via no-js.css and static links stay active.
 */
import { countLabel, formatNumber } from '../lib/labels';
import {
  compareEntityItems,
  compareIncidentItems,
  isEntitySort,
  isFlatIncidentSort,
  isIncidentSort,
  matchesSearchQuery,
  type EntitySort,
  type IncidentSort,
} from '../lib/listing';

const STATUS_DEBOUNCE_MS = 350;

function setValidSelectValue(select: HTMLSelectElement | null, value: string | null): void {
  if (!select || !value) return;
  if ([...select.options].some((opt) => opt.value === value)) {
    select.value = value;
  }
}

function syncActiveState(select: HTMLSelectElement | null, defaultValue = ''): void {
  select?.classList.toggle('is-active', select.value !== defaultValue);
}

/**
 * Shows beside each option how many rows it would leave with the other filters applied, and disables the ones that
 * would leave none. Without a count (undefined), the option shows its label alone.
 */
function syncOptionCounts(
  select: HTMLSelectElement | null,
  countOf: (option: HTMLOptionElement) => number | undefined,
): void {
  if (!select) return;
  for (const option of select.options) {
    if (!option.value) continue;
    const count = countOf(option);
    const label = option.dataset.label ?? '';
    option.textContent = count === undefined ? label : `${label} (${formatNumber(count)})`;
    option.disabled = count === 0 && !option.selected;
  }
  // The closed control shows a copy taken when the option was chosen: later text changes do not reach it.
  const shown = select.querySelector('selectedcontent');
  if (shown) shown.textContent = select.selectedOptions[0]?.textContent ?? '';
}

/** Sentence that names the selected sort, so reordering the same number of rows still changes the live region. */
function sortStatus(select: HTMLSelectElement | null): string {
  const label = select?.selectedOptions[0]?.label;
  return label ? ` Orden: ${label}.` : '';
}

function syncChildrenOrder(parent: Element, ordered: readonly Element[]): void {
  const sameOrder =
    parent.children.length === ordered.length && ordered.every((node, index) => parent.children[index] === node);
  if (!sameOrder) {
    parent.append(...ordered);
  }
}

function buildQueryUrl(basePath: string, params: Record<string, string>): string {
  const search = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val) search.set(key, val);
  }
  const qs = search.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function isComposingEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.key === 'Process' || Reflect.get(event, 'keyCode') === 229;
}

function initIncidentFilters(): void {
  const form = document.querySelector<HTMLFormElement>('[data-incident-filters]');
  if (!form) return;

  const section = form.closest('section') ?? document.body;
  const staticNav = section.querySelector<HTMLElement>('[data-static-filters]');
  const chronoList = section.querySelector<HTMLElement>('[data-chrono-list]');
  const flatList = section.querySelector<HTMLOListElement>('[data-flat-list]');
  const countEl = section.querySelector<HTMLElement>('[data-filter-count]');
  const emptyEl = section.querySelector<HTMLElement>('[data-filter-empty]');
  const statusEl = form.querySelector<HTMLElement>('[data-filter-status]');
  const submitBtn = form.querySelector<HTMLButtonElement>('[data-filter-submit]');
  const resetBtn = form.querySelector<HTMLButtonElement>('[data-filter-reset]');

  const yearSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="anio"]');
  const riskSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="riesgo"]');
  const typeSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="tipo"]');
  const dataSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="dato"]');
  const sortSelect = form.querySelector<HTMLSelectElement>('[data-filter-sort]');

  const defaultSort: IncidentSort = isIncidentSort(sortSelect?.dataset.defaultSort)
    ? sortSelect.dataset.defaultSort
    : 'reciente';

  const rows = [...section.querySelectorAll<HTMLElement>('[data-incident-row]')].map((el) => {
    const group = el.closest<HTMLElement>('[data-year-group]');
    return {
      el,
      id: el.dataset.id ?? '',
      date: el.dataset.date ?? '',
      year: el.dataset.year ?? '',
      risk: el.dataset.risk ?? '',
      entityName: el.dataset.entityName ?? '',
      entityType: el.dataset.entityType ?? '',
      exposed: new Set((el.dataset.exposed ?? '').split(',').filter(Boolean)),
      group,
    };
  });
  const yearGroups = [...section.querySelectorAll<HTMLElement>('[data-year-group]')].map((el) => ({
    el,
    year: el.dataset.year ?? '',
    list: el.querySelector<HTMLOListElement>('ol.tl-list'),
  }));
  const lockedDim = form.dataset.lockedDim ?? '';
  const lockedValue = form.dataset.lockedValue ?? '';

  // Reveal interactive selects and retire the zero-JS chip disclosure on this page.
  form.hidden = false;
  if (staticNav) staticNav.hidden = true;

  // Hydrate initial values from query parameters on /incidentes/ (never override a locked static page).
  const initialParams = new URLSearchParams(window.location.search);
  if (lockedDim !== 'anio') setValidSelectValue(yearSelect, initialParams.get('anio'));
  if (lockedDim !== 'riesgo') setValidSelectValue(riskSelect, initialParams.get('riesgo'));
  if (lockedDim !== 'tipo') setValidSelectValue(typeSelect, initialParams.get('tipo'));
  if (lockedDim !== 'dato') setValidSelectValue(dataSelect, initialParams.get('dato'));
  const initialSort = initialParams.get('orden');
  if (isIncidentSort(initialSort)) setValidSelectValue(sortSelect, initialSort);

  const selects = [yearSelect, riskSelect, typeSelect, dataSelect];
  const selectedSort = (): IncidentSort => (isIncidentSort(sortSelect?.value) ? sortSelect.value : defaultSort);
  let appliedSort = selectedSort();

  const syncActiveStyles = () => {
    for (const select of selects) {
      syncActiveState(select);
    }
    syncActiveState(sortSelect, defaultSort);
  };

  const currentValues = () => {
    const sort = selectedSort();
    return {
      anio: yearSelect?.value ?? '',
      riesgo: riskSelect?.value ?? '',
      tipo: typeSelect?.value ?? '',
      dato: dataSelect?.value ?? '',
      orden: sort === defaultSort ? '' : sort,
    };
  };

  type Values = ReturnType<typeof currentValues>;
  type Row = (typeof rows)[number];
  const tests = {
    anio: (row: Row, value: string) => row.year === value,
    riesgo: (row: Row, value: string) => row.risk === value,
    tipo: (row: Row, value: string) => row.entityType === value,
    dato: (row: Row, value: string) => row.exposed.has(value),
  };
  type Dimension = keyof typeof tests;
  const dimensions = Object.keys(tests) as Dimension[];
  const matchesFilters = (row: Row, values: Values) =>
    dimensions.every((dimension) => !values[dimension] || tests[dimension](row, values[dimension]));

  const syncCounts = (values: Values) => {
    const controls = { anio: yearSelect, riesgo: riskSelect, tipo: typeSelect, dato: dataSelect };
    for (const dimension of dimensions) {
      if (dimension === lockedDim) {
        // This page holds only the rows of its own value, so the other values are known only as catalog totals.
        const filtered = dimensions.some((other) => other !== lockedDim && values[other]);
        syncOptionCounts(controls[dimension], (option) => (filtered ? undefined : Number(option.dataset.total)));
      } else {
        syncOptionCounts(
          controls[dimension],
          (option) => rows.filter((row) => matchesFilters(row, { ...values, [dimension]: option.value })).length,
        );
      }
    }
  };

  const applyOrder = (sort: IncidentSort, visibleGroups: Set<HTMLElement>, visibleCount: number) => {
    if (!chronoList) return;
    const sortedRows = [...rows].sort((a, b) => compareIncidentItems(a, b, sort));

    if (flatList && isFlatIncidentSort(sort)) {
      chronoList.classList.add('is-flat-sort');
      for (const group of yearGroups) {
        group.el.hidden = true;
      }
      syncChildrenOrder(
        flatList,
        sortedRows.map((row) => row.el),
      );
      flatList.hidden = visibleCount === 0;
      return;
    }

    chronoList.classList.remove('is-flat-sort');
    if (flatList) flatList.hidden = true;

    const rowsByGroup = new Map<HTMLElement, HTMLElement[]>();
    for (const row of sortedRows) {
      if (!row.group) continue;
      const list = rowsByGroup.get(row.group);
      if (list) {
        list.push(row.el);
      } else {
        rowsByGroup.set(row.group, [row.el]);
      }
    }

    const orderedGroups = [...yearGroups].sort((a, b) => {
      if (a.year === b.year) return 0;
      return sort === 'antiguo' ? (a.year < b.year ? -1 : 1) : a.year < b.year ? 1 : -1;
    });

    for (const group of orderedGroups) {
      const groupRows = rowsByGroup.get(group.el) ?? [];
      if (group.list) syncChildrenOrder(group.list, groupRows);
      group.el.hidden = !visibleGroups.has(group.el);
    }

    const chronoChildren: Element[] = orderedGroups.map((group) => group.el);
    if (flatList) chronoChildren.push(flatList);
    syncChildrenOrder(chronoList, chronoChildren);
  };

  const apply = (syncUrl: boolean) => {
    const values = currentValues();
    const sort = selectedSort();
    syncActiveStyles();

    // If the user changed the locked dimension of a static filter page, reveal an explicit submit button
    // instead of auto-navigating on select change (WCAG 3.2.2).
    if (lockedDim && values[lockedDim as keyof typeof values] !== lockedValue) {
      if (submitBtn) submitBtn.hidden = false;
      if (resetBtn) resetBtn.hidden = false;
      if (syncUrl && statusEl) {
        statusEl.textContent = 'Pulse el botón Ver en incidentes para aplicar el cambio en el listado completo.';
      }
      return;
    }
    if (submitBtn) submitBtn.hidden = true;
    syncCounts(values);

    let visibleCount = 0;
    const visibleGroups = new Set<HTMLElement>();
    for (const row of rows) {
      const matches = matchesFilters(row, values);
      row.el.hidden = !matches;
      if (matches) {
        visibleCount++;
        if (row.group) visibleGroups.add(row.group);
      }
    }

    applyOrder(sort, visibleGroups, visibleCount);
    const announceSort = sort !== appliedSort || sort !== defaultSort;
    appliedSort = sort;

    const hasAnyFilter = Boolean(values.anio || values.riesgo || values.tipo || values.dato || values.orden);
    if (countEl) countEl.textContent = formatNumber(visibleCount);
    if (emptyEl) emptyEl.hidden = rows.length === 0 || visibleCount > 0;
    if (resetBtn) resetBtn.hidden = !hasAnyFilter;
    if (syncUrl && statusEl) {
      statusEl.textContent =
        visibleCount === 0
          ? 'Ningún incidente coincide con los filtros seleccionados.'
          : `${countLabel(visibleCount, 'incidente visible', 'incidentes visibles')}.${announceSort ? sortStatus(sortSelect) : ''}`;
    }

    if (syncUrl && !lockedDim) {
      window.history.replaceState(null, '', buildQueryUrl(window.location.pathname, values));
    }
  };

  for (const select of [...selects, sortSelect]) {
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
    if (sortSelect) sortSelect.value = defaultSort;
    (yearSelect ?? riskSelect ?? typeSelect ?? dataSelect ?? sortSelect)?.focus();
    apply(true);
  });

  apply(false);
}

function initEntityFilters(): void {
  const form = document.querySelector<HTMLFormElement>('[data-entity-filters]');
  if (!form) return;

  const section = form.closest('section') ?? document.body;
  const table = section.querySelector<HTMLElement>('[data-entity-table]');
  const tbody = table?.querySelector<HTMLTableSectionElement>('tbody') ?? null;
  const countEl = section.querySelector<HTMLElement>('[data-filter-count]');
  const emptyEl = section.querySelector<HTMLElement>('[data-filter-empty]');
  const statusEl = form.querySelector<HTMLElement>('[data-filter-status]');
  const resetBtn = form.querySelector<HTMLButtonElement>('[data-filter-reset]');

  const searchInput = form.querySelector<HTMLInputElement>('[data-filter-search]');
  const searchClearBtn = form.querySelector<HTMLButtonElement>('[data-filter-search-clear]');
  const searchKbd = form.querySelector<HTMLElement>('[data-filter-search-kbd]');
  const typeSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="tipo"]');
  const sectorSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="sector"]');
  const riskSelect = form.querySelector<HTMLSelectElement>('[data-filter-select="riesgo"]');
  const repeatCountEl = form.querySelector<HTMLElement>('[data-filter-repeat-count]');
  const repeatCheckbox = form.querySelector<HTMLInputElement>('[data-filter-checkbox="reincidente"]');
  const sortSelect = form.querySelector<HTMLSelectElement>('[data-filter-sort]');

  const defaultSort: EntitySort = isEntitySort(sortSelect?.dataset.defaultSort)
    ? sortSelect.dataset.defaultSort
    : 'nombre-asc';

  const rows = [...section.querySelectorAll<HTMLElement>('[data-entity-row]')].map((el) => ({
    el,
    entityType: el.dataset.entityType ?? '',
    sector: el.dataset.sector ?? '',
    risk: el.dataset.risk ?? '',
    repeat: el.dataset.repeat ?? '0',
    name: el.dataset.name ?? '',
    lastDate: el.dataset.lastDate ?? '',
    incidents: Number(el.dataset.incidents ?? '0'),
    search: el.dataset.search ?? '',
  }));

  form.hidden = false;

  const initialParams = new URLSearchParams(window.location.search);
  if (searchInput) searchInput.value = initialParams.get('q') ?? '';
  setValidSelectValue(typeSelect, initialParams.get('tipo'));
  setValidSelectValue(sectorSelect, initialParams.get('sector'));
  setValidSelectValue(riskSelect, initialParams.get('riesgo'));
  if (repeatCheckbox && initialParams.get('reincidente') === '1') {
    repeatCheckbox.checked = true;
  }
  const initialSort = initialParams.get('orden');
  if (isEntitySort(initialSort)) setValidSelectValue(sortSelect, initialSort);

  const selects = [typeSelect, sectorSelect, riskSelect];
  const selectedSort = (): EntitySort => (isEntitySort(sortSelect?.value) ? sortSelect.value : defaultSort);
  let appliedSort = selectedSort();

  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  const announceStatus = (message: string, immediate: boolean) => {
    if (!statusEl) return;
    if (statusTimer !== undefined) {
      clearTimeout(statusTimer);
      statusTimer = undefined;
    }
    if (immediate) {
      statusEl.textContent = message;
      return;
    }
    statusTimer = setTimeout(() => {
      statusEl.textContent = message;
      statusTimer = undefined;
    }, STATUS_DEBOUNCE_MS);
  };

  const syncActiveStyles = () => {
    for (const select of selects) {
      syncActiveState(select);
    }
    syncActiveState(sortSelect, defaultSort);
    const hasQuery = Boolean(searchInput?.value);
    if (searchClearBtn) searchClearBtn.hidden = !hasQuery;
    if (searchKbd) searchKbd.hidden = hasQuery;
  };

  type Row = (typeof rows)[number];
  const tests = {
    q: (row: Row, value: string) => matchesSearchQuery(row.search, value),
    tipo: (row: Row, value: string) => row.entityType === value,
    sector: (row: Row, value: string) => row.sector === value,
    riesgo: (row: Row, value: string) => row.risk === value,
    reincidente: (row: Row, value: string) => row.repeat === value,
  };
  type Dimension = keyof typeof tests;
  type Values = Record<Dimension, string>;
  const matchesFilters = (row: Row, values: Values) =>
    (Object.keys(tests) as Dimension[]).every(
      (dimension) => !values[dimension] || tests[dimension](row, values[dimension]),
    );

  const syncCounts = (values: Values) => {
    const countWith = (dimension: Dimension, value: string) =>
      rows.filter((row) => matchesFilters(row, { ...values, [dimension]: value })).length;
    syncOptionCounts(typeSelect, (option) => countWith('tipo', option.value));
    syncOptionCounts(sectorSelect, (option) => countWith('sector', option.value));
    syncOptionCounts(riskSelect, (option) => countWith('riesgo', option.value));
    if (repeatCountEl) repeatCountEl.textContent = formatNumber(countWith('reincidente', '1'));
  };

  const apply = (syncUrl: boolean, immediateStatus = true) => {
    const sort = selectedSort();
    const values = {
      q: searchInput?.value.trim() ?? '',
      tipo: typeSelect?.value ?? '',
      sector: sectorSelect?.value ?? '',
      riesgo: riskSelect?.value ?? '',
      reincidente: repeatCheckbox?.checked ? '1' : '',
      orden: sort === defaultSort ? '' : sort,
    };
    syncActiveStyles();
    syncCounts(values);

    let visibleCount = 0;
    for (const row of rows) {
      const matches = matchesFilters(row, values);
      row.el.hidden = !matches;
      if (matches) visibleCount++;
    }

    if (tbody) {
      const sortedRows = [...rows].sort((a, b) => compareEntityItems(a, b, sort));
      syncChildrenOrder(
        tbody,
        sortedRows.map((row) => row.el),
      );
    }
    const announceSort = sort !== appliedSort || sort !== defaultSort;
    appliedSort = sort;

    const hasAnyFilter = Boolean(
      values.q || values.tipo || values.sector || values.riesgo || values.reincidente || values.orden,
    );
    if (table) table.hidden = rows.length > 0 && visibleCount === 0;
    if (countEl) countEl.textContent = formatNumber(visibleCount);
    if (emptyEl) emptyEl.hidden = rows.length === 0 || visibleCount > 0;
    if (resetBtn) resetBtn.hidden = !hasAnyFilter;
    if (syncUrl) {
      const message =
        visibleCount === 0
          ? values.q
            ? 'Ninguna entidad coincide con la búsqueda o los filtros seleccionados.'
            : 'Ninguna entidad coincide con los filtros seleccionados.'
          : `${countLabel(visibleCount, 'entidad visible', 'entidades visibles')}.${announceSort ? sortStatus(sortSelect) : ''}`;
      announceStatus(message, immediateStatus);
    }

    if (syncUrl) {
      window.history.replaceState(null, '', buildQueryUrl(window.location.pathname, values));
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
  });

  for (const select of [...selects, sortSelect]) {
    select?.addEventListener('change', () => apply(true, true));
  }
  repeatCheckbox?.addEventListener('change', () => apply(true, true));
  searchInput?.addEventListener('input', () => apply(true, false));

  searchClearBtn?.addEventListener('click', () => {
    if (!searchInput) return;
    searchInput.value = '';
    searchInput.focus();
    apply(true, true);
  });

  resetBtn?.addEventListener('click', () => {
    if (searchInput) searchInput.value = '';
    if (typeSelect) typeSelect.value = '';
    if (sectorSelect) sectorSelect.value = '';
    if (riskSelect) riskSelect.value = '';
    if (repeatCheckbox) repeatCheckbox.checked = false;
    if (sortSelect) sortSelect.value = defaultSort;
    (searchInput ?? typeSelect ?? sectorSelect ?? riskSelect ?? repeatCheckbox ?? sortSelect)?.focus();
    apply(true, true);
  });

  if (searchInput) {
    document.addEventListener('keydown', (event) => {
      if (isComposingEvent(event)) return;
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !target?.isContentEditable) {
          event.preventDefault();
          searchInput.focus();
        }
      } else if (event.key === 'Escape' && document.activeElement === searchInput && searchInput.value) {
        event.preventDefault();
        searchInput.value = '';
        apply(true, true);
      }
    });
  }

  apply(false);
}

initIncidentFilters();
initEntityFilters();
