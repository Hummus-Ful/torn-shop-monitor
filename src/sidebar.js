// "Shop Monitor" row in Torn's own sidebar menu (desktop "Areas" list and the mobile menu).
//
// Torn's class names end in a hash that changes with each Torn release (area-desktop___fRqIk),
// so everything is found by partial class name ([class*="areas___"]) and by the rows' ids
// (nav-home, nav-city, ...). Our row is built from EMPTY copies of a Torn row's own elements
// (row > areaRow > link > icon wrap + name), so it gets Torn's look in light and dark mode
// without copying any of Torn's content. Torn redraws the sidebar (React), so the row is put
// back by a watcher. If no row can be shown, the floating button stays as a fallback.
//
// The pure helpers below are tested in Node; createSidebarEntry() needs a real DOM.

export const ROW_CLASS = 'tssm-nav';
export const ROW_ATTR = 'data-tssm-nav';
export const MENUS = [
  { kind: 'desktop', selector: '[class*="areas___"]', gradient: 'sidebar_svg_gradient_regular_desktop' },
  { kind: 'mobile', selector: '#fly-out-panel [class*="areasMobile"]', gradient: 'sidebar_svg_gradient_regular_mobile' },
];
export const WATCH_DELAY_MS = 250;
export const REPAIR_MS = 5000;
const LABEL = 'Shop Monitor';

// Torn's state classes that must not be copied: "active" marks the current page,
// "attention" highlights a row (e.g. the gym).
export function cleanClasses(className) {
  return String(className || '')
    .split(/\s+/)
    .filter((c) => c && !/^(active|attention)/i.test(c))
    .join(' ');
}

// rows: [{ id, hasLink }] for a menu's children. Returns the index of the row to copy:
// the first Torn area row (id nav-...) that has a link, or -1.
export function pickTemplateIndex(rows) {
  return rows.findIndex((r) => typeof r.id === 'string' && r.id.startsWith('nav-') && r.hasLink);
}

// Where our row goes: right after City (the shops are in the City), else at the end.
// Returns the index of the row to insert after, or -1 for "append at the end".
export function insertAfterIndex(rows) {
  return rows.findIndex((r) => r.id === 'nav-city');
}

// Badge next to the name: the number of items in the alert popup, or "!" when checking
// has stopped (e.g. the key was rejected). Empty when there is nothing to say.
export function badgeFor(vm) {
  const n = vm && vm.popup && Array.isArray(vm.popup.rows) ? vm.popup.rows.length : 0;
  if (n > 0) return { text: String(n), kind: 'alert', title: n === 1 ? '1 item back in stock' : n + ' items back in stock' };
  if (vm && vm.status && vm.status.stopped) return { text: '!', kind: 'stopped', title: 'Checking has stopped: open Shop Monitor' };
  return { text: '', kind: '', title: '' };
}

// The floating button is only needed when no sidebar row can be reached: a visible desktop
// row, or a row in the mobile menu (that menu is hidden until opened, but it is reachable).
export function needsFab(rows) {
  return !rows.some((r) => r.connected && (r.kind === 'mobile' || r.visible));
}

// Our own shop icon (awning + door), filled with Torn's own icon gradient when the page has it.
export function iconSvg(fill) {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" ' +
    'class="tssm-nav-icon" style="display:block" fill="' + fill + '">' +
    '<path d="M2 1h12l2 4.5c0 1.1-.9 2-2 2s-2-.9-2-2c0 1.1-.9 2-2 2s-2-.9-2-2c0 1.1-.9 2-2 2s-2-.9-2-2' +
    'c0 1.1-.9 2-2 2s-2-.9-2-2zM1.5 8.6c.4.2.9.4 1.5.4V15h4v-4h2v4h4V9c.6 0 1.1-.2 1.5-.4V16h-13z"/></svg>';
}

// ---------------------------------------------------------------------------
// DOM

const describe = (children) =>
  children.map((el) => ({ id: el.id || '', hasLink: !!(el.querySelector && el.querySelector('a')) }));

// Builds our row from empty copies of the template row's elements. Returns { row, link, badge }.
function buildRow(doc, template, kind, fill) {
  const link = template.querySelector('a');
  // Empty copies of every wrapper from the row down to the link (e.g. row > areaRow > a).
  const chain = [];
  for (let el = link.parentElement; el && el !== template; el = el.parentElement) chain.unshift(el);
  const row = template.cloneNode(false);
  row.removeAttribute('id');
  row.removeAttribute('style');
  row.className = cleanClasses(template.className) + ' ' + ROW_CLASS;
  row.setAttribute(ROW_ATTR, kind);
  let parent = row;
  for (const el of chain) {
    const copy = el.cloneNode(false);
    copy.removeAttribute('id');
    copy.className = cleanClasses(el.className);
    parent.appendChild(copy);
    parent = copy;
  }
  const a = doc.createElement('a');
  a.className = cleanClasses(link.className);
  a.href = '#';
  a.setAttribute('role', 'button');
  a.setAttribute('aria-label', LABEL);
  a.setAttribute('aria-expanded', 'false');
  // Icon: Torn's icon wrapper (and inner icon span, if any), with our own SVG inside.
  const wrapT = link.querySelector('[class*="svgIconWrap"]');
  const innerT = wrapT && wrapT.querySelector('[class*="defaultIcon"]');
  const wrap = wrapT ? wrapT.cloneNode(false) : doc.createElement('span');
  wrap.className = cleanClasses(wrap.className);
  const holder = innerT ? innerT.cloneNode(false) : wrap;
  if (holder !== wrap) {
    holder.className = cleanClasses(holder.className);
    wrap.appendChild(holder);
  }
  holder.innerHTML = iconSvg(fill);
  const nameT = link.querySelector('[class*="linkName"]');
  const name = nameT ? nameT.cloneNode(false) : doc.createElement('span');
  if (nameT) name.className = cleanClasses(nameT.className);
  name.textContent = LABEL;
  const badge = doc.createElement('span');
  badge.className = 'tssm-nav-badge';
  badge.hidden = true;
  a.appendChild(wrap);
  a.appendChild(name);
  a.appendChild(badge);
  parent.appendChild(a);
  return { row, link: a, badge };
}

// opts = { document, window, onClick(), onChange() }
// Returns { ensure(), setBadge(b), setExpanded(on), needsFab(), start(), stop() }.
export function createSidebarEntry({ document: doc, window: win, onClick, onChange }) {
  let badge = { text: '', kind: '', title: '' };
  let expanded = false;
  let observer = null;
  let timer = null;
  let repair = null;
  let lastNeedsFab = null;

  const rows = () => Array.from(doc.querySelectorAll('[' + ROW_ATTR + ']'));

  function fillFor(menu) {
    return doc.getElementById(menu.gradient) ? 'url(#' + menu.gradient + ')' : 'currentColor';
  }

  function applyState(row) {
    const a = row.querySelector('a');
    const b = row.querySelector('.tssm-nav-badge');
    if (a) a.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (b) {
      b.textContent = badge.text;
      b.hidden = !badge.text;
      b.className = 'tssm-nav-badge' + (badge.kind ? ' tssm-nav-' + badge.kind : '');
      b.title = badge.title;
    }
  }

  // Adds the row to every Torn menu that lacks it. Cheap when nothing changed.
  function ensure() {
    for (const menu of MENUS) {
      for (const list of doc.querySelectorAll(menu.selector)) {
        if (list.querySelector(':scope > [' + ROW_ATTR + ']')) continue;
        const children = Array.from(list.children);
        const info = describe(children);
        const t = pickTemplateIndex(info);
        if (t < 0) continue;
        const built = buildRow(doc, children[t], menu.kind, fillFor(menu));
        built.link.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onClick();
        });
        built.link.addEventListener('keydown', (e) => {
          if (e.key === ' ') {
            e.preventDefault();
            onClick();
          }
        });
        const after = insertAfterIndex(info);
        if (after >= 0 && children[after].nextSibling) list.insertBefore(built.row, children[after].nextSibling);
        else list.appendChild(built.row);
        applyState(built.row);
      }
    }
    const now = needsFab(rows().map((r) => ({
      kind: r.getAttribute(ROW_ATTR),
      connected: r.isConnected !== false,
      visible: r.getClientRects().length > 0,
    })));
    if (now !== lastNeedsFab) {
      lastNeedsFab = now;
      if (onChange) onChange();
    }
    return !now;
  }

  function setBadge(b) {
    badge = b;
    rows().forEach(applyState);
  }

  function setExpanded(on) {
    expanded = !!on;
    rows().forEach(applyState);
  }

  // Torn redraws its sidebar: check again shortly after any change, and every few seconds.
  function queue() {
    if (timer !== null) return;
    timer = win.setTimeout(() => {
      timer = null;
      ensure();
    }, WATCH_DELAY_MS);
  }

  function start() {
    ensure();
    if (typeof win.MutationObserver === 'function' && !observer) {
      observer = new win.MutationObserver(queue);
      observer.observe(doc.body, { childList: true, subtree: true });
    }
    if (repair === null) repair = win.setInterval(ensure, REPAIR_MS);
    win.addEventListener('resize', queue);
  }

  function stop() {
    if (observer) observer.disconnect();
    observer = null;
    if (repair !== null) win.clearInterval(repair);
    repair = null;
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
    win.removeEventListener('resize', queue);
  }

  return { ensure, setBadge, setExpanded, needsFab: () => lastNeedsFab !== false, start, stop };
}
