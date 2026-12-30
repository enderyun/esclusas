/**
 * The visitor's own list of entities on /mis-entidades/.
 *
 * Every entity and every incident is already in the page: this script finds entities, moves their chips
 * between the options and the list, and shows only the incidents of the chosen ones. The choice stays in
 * localStorage and never leaves the browser (zero cookies, zero network requests, zero DOM XSS sinks).
 */
import { ENTITY_SUGGESTIONS, matchesSearchQuery, SUGGESTIONS_NOTE } from '../lib/listing';

const LIST_KEY = 'esclusas-mis-entidades';
/** More matches than this ask for a longer search, so the page stays short with any number of entities. */
const RESULTS = 12;

/** The stored ids, or none when the value is missing, damaged, or not readable. */
function readStoredIds(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeStoredIds(ids: readonly string[]): void {
  try {
    if (ids.length > 0) localStorage.setItem(LIST_KEY, JSON.stringify(ids));
    else localStorage.removeItem(LIST_KEY);
  } catch {
    // Storage can be blocked. The list still works until the page closes.
  }
}

const listOf = (value: string | undefined): string[] => (value ? value.split(' ') : []);
const count = (total: number, one: string, many: string): string => `${total} ${total === 1 ? one : many}`;

function initMyEntities(): void {
  const root = document.querySelector<HTMLElement>('[data-my-entities]');
  const form = root?.querySelector<HTMLFormElement>('[data-my-search]');
  const search = form?.querySelector('input');
  const found = root?.querySelector<HTMLElement>('[data-my-found]');
  const options = root?.querySelector<HTMLElement>('[data-my-options]');
  const chosenSection = root?.querySelector<HTMLElement>('[data-my-chosen]');
  const list = root?.querySelector<HTMLElement>('[data-my-list]');
  const clear = root?.querySelector<HTMLButtonElement>('[data-my-clear]');
  const status = root?.querySelector<HTMLElement>('[data-my-status]');
  const exposed = root?.querySelector<HTMLElement>('[data-my-exposed]');
  const results = root?.querySelector<HTMLElement>('[data-my-results]');
  if (
    !root ||
    !form ||
    !search ||
    !found ||
    !options ||
    !chosenSection ||
    !list ||
    !clear ||
    !status ||
    !exposed ||
    !results
  )
    return;

  const chips = [...options.querySelectorAll<HTMLElement>('[data-entity]')];
  const rows = [...results.querySelectorAll<HTMLElement>('[data-incident-row]')];
  const years = [...results.querySelectorAll<HTMLElement>('[data-year-group]')];
  const categories = [...exposed.querySelectorAll<HTMLElement>('[data-category]')];

  const chosenChips = (): HTMLElement[] => [...list.querySelectorAll<HTMLElement>('[data-entity]')];
  const freeChips = (): HTMLElement[] => chips.filter((chip) => chip.parentElement === options);
  const focusChip = (chip: HTMLElement | undefined): void => (chip?.querySelector('button') ?? search).focus();

  const showOptions = (): void => {
    const query = search.value.trim();
    const free = freeChips();
    const matches = query ? free.filter((chip) => matchesSearchQuery(chip.dataset.search ?? '', query)) : free;
    const shown = new Set(matches.slice(0, query ? RESULTS : ENTITY_SUGGESTIONS));
    for (const chip of free) chip.hidden = !shown.has(chip);

    if (!query) {
      found.textContent = free.length > 0 ? SUGGESTIONS_NOTE : 'Ya están todas en su lista.';
    } else if (matches.length > RESULTS) {
      found.textContent = `${matches.length} entidades encontradas. Siga escribiendo para ver menos resultados.`;
    } else if (matches.length > 0) {
      found.textContent = `${count(matches.length, 'entidad encontrada', 'entidades encontradas')}.`;
    } else if (chosenChips().some((chip) => matchesSearchQuery(chip.dataset.search ?? '', query))) {
      found.textContent = 'Ya está en su lista.';
    } else {
      found.textContent = 'Ninguna entidad coincide. Pruebe con las siglas o con otra parte del nombre.';
    }
  };

  const showChosen = (): void => {
    const chosen = chosenChips();
    const incidents = new Set(chosen.flatMap((chip) => listOf(chip.dataset.incidents)));

    for (const row of rows) row.hidden = !incidents.has(row.dataset.id ?? '');
    for (const year of years) year.hidden = !year.querySelector('[data-incident-row]:not([hidden])');
    for (const category of categories) {
      const names = chosen
        .filter((chip) => listOf(chip.dataset.exposed).includes(category.dataset.category ?? ''))
        .map((chip) => {
          const name = document.createElement('span');
          name.dataset.categoryEntity = '';
          name.textContent = chip.dataset.name ?? '';
          return name;
        });
      category.hidden = names.length === 0;
      category.querySelector('[data-category-entities]')?.replaceChildren(...names);
    }
    chosenSection.hidden = chosen.length === 0;
    results.hidden = incidents.size === 0;
    exposed.hidden = categories.every((category) => category.hidden);
    status.textContent =
      chosen.length === 0
        ? ''
        : `${count(chosen.length, 'entidad en su lista', 'entidades en su lista')}, ${
            incidents.size === 0
              ? 'sin incidentes documentados'
              : count(incidents.size, 'incidente documentado', 'incidentes documentados')
          }.`;
  };

  const place = (chip: HTMLElement, isChosen: boolean): void => {
    if (isChosen) list.append(chip);
    // Back to its place among the options, which keep the order of the page.
    else
      options.insertBefore(
        chip,
        chips.slice(chips.indexOf(chip) + 1).find((next) => next.parentElement === options) ?? null,
      );
    chip.hidden = false;
    const action = chip.querySelector('[data-chip-action]');
    if (action) action.textContent = isChosen ? 'Quitar ' : 'Agregar ';
  };

  const render = (): void => {
    showOptions();
    showChosen();
  };

  const save = (): void => {
    writeStoredIds(chosenChips().map((chip) => chip.dataset.entity ?? ''));
    render();
  };

  const restore = (): void => {
    for (const chip of chosenChips()) place(chip, false);
    for (const id of readStoredIds()) {
      const chip = chips.find((candidate) => candidate.dataset.entity === id);
      if (chip) place(chip, true);
    }
    render();
  };

  /** The chip that takes the focus when this one leaves its list. */
  const neighborOf = (chip: HTMLElement): HTMLElement | undefined => {
    const visible = [...(chip.parentElement?.querySelectorAll<HTMLElement>('[data-entity]:not([hidden])') ?? [])];
    const index = visible.indexOf(chip);
    return visible[index + 1] ?? visible[index - 1];
  };

  const add = (chip: HTMLElement): void => {
    const wasSearching = search.value !== '';
    const next = wasSearching ? undefined : neighborOf(chip);
    place(chip, true);
    search.value = '';
    save();
    focusChip(next);
  };

  search.addEventListener('input', showOptions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const first = search.value.trim() ? options.querySelector<HTMLElement>('[data-entity]:not([hidden])') : null;
    if (first) add(first);
  });
  root.addEventListener('click', (event) => {
    const chip =
      event.target instanceof Element ? event.target.closest('button')?.closest<HTMLElement>('[data-entity]') : null;
    if (!chip) return;
    if (chip.parentElement === options) {
      add(chip);
      return;
    }
    const next = neighborOf(chip);
    place(chip, false);
    save();
    focusChip(next);
  });
  clear.addEventListener('click', () => {
    for (const chip of chosenChips()) place(chip, false);
    save();
    // The button is now hidden: keep the keyboard position next to the list.
    search.focus();
  });
  // Another tab changed the list.
  window.addEventListener('storage', (event) => {
    if (event.key === LIST_KEY || event.key === null) restore();
  });
  // The browser may bring the page back with the list it had then.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) restore();
  });

  restore();
}

initMyEntities();
