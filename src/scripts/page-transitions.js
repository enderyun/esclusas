/**
 * What travels from one page to the next: the logo of an entity, between a list and the page that it
 * opens, and the mark of the site, between the opening of the home page and the menu.
 *
 * CSS alone (`@view-transition` in global.css) animates the change of page, and names what has one
 * place in its page. It cannot know which row of a list was opened, or whether the opening of the
 * home page is still in view, so this script gives those names while the change lasts.
 *
 * Loaded as an external classic script in <head>. `pagereveal` fires before the first paint, so the
 * paint waits for this file (`blocking="render"`), while the browser goes on reading the page (`async`).
 * Browsers without these events change page as always.
 *
 * The idea comes from brechas.es, by Miguel Ángel Durán (MIT License).
 */
(() => {
  /**
   * Where the visitor comes from. The site sends no referrer, so the browser does not tell the new
   * page either: the old one leaves its path in the storage of the tab, and the new one removes it.
   */
  const FROM_KEY = 'esclusas-from';

  /** @type {Element | null} */
  let clicked = null;

  const isInView = (/** @type {Element} */ element) => {
    const { top, bottom, height } = element.getBoundingClientRect();
    return height > 0 && bottom > 0 && top < innerHeight;
  };

  /** The logo of the row that links to a page. The clicked link wins when several rows do. */
  const logoOf = (/** @type {string | null} */ pathname) => {
    const links = [...document.querySelectorAll('main :is(article, tr) a')].filter(
      (link) => link.getAttribute('href') === pathname,
    );
    const link = clicked && links.includes(clicked) ? clicked : links[0];
    const logo = link?.closest('article, tr')?.querySelector('.entity-logo');
    return logo && isInView(logo) ? logo : null;
  };

  /** Only the home page has two marks. */
  const homeMark = () => {
    const opening = document.querySelector('.hero-mark');
    return opening && (isInView(opening) ? opening : document.querySelector('.joins-hero .brand-mark'));
  };

  const travel = (/** @type {string | null} */ pathname, /** @type {ViewTransition | null} */ transition) => {
    if (!transition) return;
    for (const [element, name] of /** @type {const} */ ([
      [logoOf(pathname), 'entity-logo'],
      [homeMark(), 'brand-mark'],
    ])) {
      if (!(element instanceof HTMLElement || element instanceof SVGElement)) continue;
      element.style.viewTransitionName = name;
      // The page may come back from the cache of the browser: it must not keep the name.
      const forget = () => {
        element.style.viewTransitionName = '';
      };
      transition.finished.then(forget, forget);
    }
  };

  addEventListener('click', ({ target }) => {
    clicked = target instanceof Element ? target.closest('a') : null;
  });
  addEventListener('pageswap', ({ activation, viewTransition }) => {
    if (!viewTransition) return;
    const url = activation?.entry?.url;
    travel(url ? new URL(url).pathname : null, viewTransition);
    try {
      sessionStorage.setItem(FROM_KEY, location.pathname);
    } catch {
      // Without storage, the logo only travels towards the page of the entity.
    }
  });
  addEventListener('pagereveal', ({ viewTransition }) => {
    let from = null;
    try {
      from = sessionStorage.getItem(FROM_KEY);
      sessionStorage.removeItem(FROM_KEY);
    } catch {
      // See above.
    }
    travel(from, viewTransition);
  });
})();
