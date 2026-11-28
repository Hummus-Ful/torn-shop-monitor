// DOM layer: sidebar row, floating button (fallback), panel, alert popup, sound, title flash.
// It only puts HTML from src/view.js on the page and forwards user actions to the app.
// On Torn's page it only adds its own row to the sidebar menu (src/sidebar.js); it never
// clicks, fills in or reads anything else there.
import {
  STYLES, renderStatus, renderTravelPill, renderWatchList, renderToday, renderOptions, renderKey, renderPopup,
  buildWatchGroups, clampPosition,
} from './view.js';
import { createSidebarEntry, badgeFor } from './sidebar.js';

// Midnight Cyan layout (Design A): a header bar, a side nav of sections, and one section shown
// at a time. The panel has a fixed size and sits in the middle of the screen, so switching
// sections or a longer list never moves it. Status is shown first; the Watch list only when
// the user picks it.
export const TABS = [
  { id: 'status', label: 'Status' },
  { id: 'watch', label: 'Watch list' },
  { id: 'today', label: 'Today' },
  { id: 'options', label: 'Options' },
  { id: 'key', label: 'API key' },
];
export const DEFAULT_TAB = 'status';

const SECTION_BODY = {
  status: '<div data-part="status"></div>',
  watch: '<input type="search" class="tssm-search" placeholder="Search items or shops" aria-label="Search items">' +
    '<div class="tssm-list" data-part="list"></div>',
  today: '<div data-part="today"></div>',
  options: '<div data-part="options"></div>',
  key: '<div data-part="key"></div>',
};

export const SHELL =
  '<button type="button" class="tssm-fab" aria-label="Shop Monitor" title="Shop Monitor (drag to move)">Shop</button>' +
  '<div class="tssm-backdrop" hidden></div>' +
  '<div class="tssm-panel" role="dialog" aria-modal="true" aria-label="Shop Monitor" hidden>' +
  '<div class="tssm-panel-head"><div class="tssm-brand"><span class="tssm-logo" aria-hidden="true">TS</span><h3>Shop Monitor</h3></div>' +
  '<div class="tssm-head-side"><span class="tssm-head-label">Travel status</span><span data-part="travel"></span>' +
  '<button type="button" class="tssm-icon" data-action="close-panel" aria-label="Close">\u00d7</button></div></div>' +
  '<div class="tssm-panel-body">' +
  '<div class="tssm-tabs" role="tablist" aria-label="Sections" aria-orientation="vertical">' +
  TABS.map((t) =>
    '<button type="button" class="tssm-tab" role="tab" id="tssm-tab-' + t.id + '" data-action="tab" data-tab="' + t.id + '"' +
    ' aria-controls="tssm-sec-' + t.id + '" aria-selected="' + (t.id === DEFAULT_TAB) + '"' + (t.id === DEFAULT_TAB ? '' : ' tabindex="-1"') + '>' + t.label + '</button>'
  ).join('') +
  '</div>' +
  '<div class="tssm-main">' +
  TABS.map((t) =>
    '<section class="tssm-section" role="tabpanel" id="tssm-sec-' + t.id + '" data-section="' + t.id + '" aria-labelledby="tssm-tab-' + t.id + '"' +
    (t.id === DEFAULT_TAB ? '' : ' hidden') + '><h2>' + t.label + '</h2>' + SECTION_BODY[t.id] + '</section>'
  ).join('') +
  '</div></div>' +
  '</div>' +
  '<div class="tssm-popup" role="alertdialog" aria-label="In stock" aria-live="assertive" hidden></div>';

export function createUi({ document: doc, window: win, actions }) {
  const style = doc.createElement('style');
  style.id = 'tssm-style';
  style.textContent = STYLES;
  (doc.head || doc.documentElement).appendChild(style);

  const root = doc.createElement('div');
  root.id = 'tssm-root';
  root.innerHTML = SHELL;
  doc.body.appendChild(root);

  const fab = root.querySelector('.tssm-fab');
  const panel = root.querySelector('.tssm-panel');
  const backdrop = root.querySelector('.tssm-backdrop');
  let opener = null; // element that had focus before the panel opened; focus returns to it
  const popup = root.querySelector('.tssm-popup');
  const search = root.querySelector('.tssm-search');
  const parts = {};
  for (const el of root.querySelectorAll('[data-part]')) parts[el.getAttribute('data-part')] = el;

  let lastVm = null;
  const lastHtml = {};

  // ---- Rendering --------------------------------------------------------------
  // Replaces a part's HTML only when it changed, and never while the user is typing in it.
  function setPart(name, el, html, force) {
    if (!force && lastHtml[name] === html) return;
    const active = doc.activeElement;
    if (!force && active && el.contains(active) && active.tagName === 'INPUT' && active.type !== 'checkbox') return;
    el.innerHTML = html;
    lastHtml[name] = html;
  }

  function renderPanel(force) {
    if (!lastVm || panel.hidden) return;
    const vm = lastVm;
    setPart('travel', parts.travel, renderTravelPill(vm.status), force);
    setPart('status', parts.status, renderStatus(vm.status), force);
    setPart('list', parts.list, renderWatchList(buildWatchGroups({ ...vm.watch, query: search.value })), force);
    setPart('today', parts.today, renderToday(vm.today), force);
    setPart('options', parts.options, renderOptions(vm.options), force);
    setPart('key', parts.key, renderKey(vm.key), force);
  }

  function render(vm) {
    lastVm = vm;
    const html = renderPopup(vm.popup);
    fab.classList.toggle('tssm-has-alert', !!html);
    sidebar.setBadge(badgeFor(vm));
    setPart('popup', popup, html, false);
    popup.hidden = !html;
    if (vm.alertIsNew && doc.hidden) startFlash();
    if (!pos) place();
    renderPanel(false);
  }

  function openPanel() {
    opener = doc.activeElement;
    panel.hidden = false;
    backdrop.hidden = false;
    root.classList.add('tssm-panel-open');
    sidebar.setExpanded(true);
    renderPanel(true);
    const close = panel.querySelector('[data-action="close-panel"]');
    if (close) close.focus();
  }

  function closePanel() {
    const wasOpen = !panel.hidden;
    panel.hidden = true;
    backdrop.hidden = true;
    root.classList.remove('tssm-panel-open');
    sidebar.setExpanded(false);
    if (wasOpen && opener && typeof opener.focus === 'function') opener.focus();
    opener = null;
  }

  // Shows one section and marks its tab as selected (roving tabindex for the arrow keys).
  function selectTab(id, focus) {
    if (!TABS.some((t) => t.id === id)) return;
    for (const tab of panel.querySelectorAll('.tssm-tab')) {
      const on = tab.getAttribute('data-tab') === id;
      tab.setAttribute('aria-selected', String(on));
      if (on) tab.removeAttribute('tabindex');
      else tab.setAttribute('tabindex', '-1');
      if (on && focus) tab.focus();
    }
    for (const sec of panel.querySelectorAll('[data-section]')) sec.hidden = sec.getAttribute('data-section') !== id;
    const main = panel.querySelector('.tssm-main');
    if (main) main.scrollTop = 0;
  }

  function togglePanel() {
    if (panel.hidden) openPanel();
    else closePanel();
  }

  // ---- Title flash --------------------------------------------------------------
  let flashTimer = null;
  let savedTitle = '';
  function startFlash() {
    if (flashTimer !== null) return;
    savedTitle = doc.title;
    let on = false;
    flashTimer = win.setInterval(() => {
      on = !on;
      doc.title = on ? '(!) In stock' : savedTitle;
    }, 1000);
  }
  function stopFlash() {
    if (flashTimer === null) return;
    win.clearInterval(flashTimer);
    flashTimer = null;
    doc.title = savedTitle;
  }
  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden) stopFlash();
  });

  // ---- Sound --------------------------------------------------------------------
  // Browsers allow audio only after the user has interacted with the page;
  // "Test sound" is such an interaction and unlocks it.
  let audio = null;
  function playSound() {
    try {
      const AC = win.AudioContext || win.webkitAudioContext;
      if (!AC) return false;
      if (!audio) audio = new AC();
      if (audio.state === 'suspended') audio.resume();
      const t = audio.currentTime;
      for (const d of [0, 0.25]) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, t + d);
        gain.gain.exponentialRampToValueAtTime(0.2, t + d + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.18);
        osc.connect(gain);
        gain.connect(audio.destination);
        osc.start(t + d);
        osc.stop(t + d + 0.2);
      }
      return true;
    } catch {
      return false;
    }
  }

  function openUrl(url) {
    try {
      win.focus();
    } catch {
      /* ignore */
    }
    win.location.href = url;
  }

  // ---- Events ---------------------------------------------------------------------
  const keyOf = (el) => el.getAttribute('data-key');

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || !root.contains(el) || el.tagName === 'INPUT') return;
    const a = el.getAttribute('data-action');
    if (a === 'close-panel') closePanel();
    else if (a === 'tab') selectTab(el.getAttribute('data-tab'), false);
    else if (a === 'dismiss') actions.dismiss(keyOf(el));
    else if (a === 'snooze') actions.snooze(keyOf(el));
    else if (a === 'dismiss-all') actions.dismissAll();
    else if (a === 'remove-watch') actions.removeWatch(keyOf(el));
    else if (a === 'bought-minus') actions.adjustBought(-1);
    else if (a === 'bought-plus') actions.adjustBought(1);
    else if (a === 'bought-set') setBoughtFromInput();
    else if (a === 'retry-log') actions.retryLog();
    else if (a === 'test-sound') playSound();
    else if (a === 'key-save') saveKeyFromInput();
    else if (a === 'key-remove') actions.removeKey();
    else if (a === 'resume') actions.resume();
  });

  root.addEventListener('change', (e) => {
    const el = e.target;
    const a = el.getAttribute && el.getAttribute('data-action');
    if (a === 'toggle-watch') actions.toggleWatch(keyOf(el), el.checked);
    else if (a === 'min-stock') actions.setMinStock(keyOf(el), el.value);
    else if (a === 'option') {
      const name = el.getAttribute('data-name');
      actions.setOption(name, el.type === 'checkbox' ? el.checked : el.value);
    }
    if (a) {
      el.blur();
      renderPanel(true);
    }
  });

  // A click on the dimmed page closes the panel, like the Close button.
  backdrop.addEventListener('click', closePanel);

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) closePanel();
    if (e.target.classList && e.target.classList.contains('tssm-tab') && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const ids = TABS.map((t) => t.id);
      const i = ids.indexOf(e.target.getAttribute('data-tab'));
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1
        : (i + (e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1) + ids.length) % ids.length;
      selectTab(ids[next], true);
      return;
    }
    if (e.key !== 'Enter') return;
    if (e.target.classList.contains('tssm-key-input')) saveKeyFromInput();
    else if (e.target.classList.contains('tssm-bought-input')) setBoughtFromInput();
  });

  search.addEventListener('input', () => {
    if (lastVm) setPart('list', parts.list, renderWatchList(buildWatchGroups({ ...lastVm.watch, query: search.value })), true);
  });

  function setBoughtFromInput() {
    const input = root.querySelector('.tssm-bought-input');
    if (input && actions.setBought(input.value)) input.value = '';
    renderPanel(true);
  }

  function saveKeyFromInput() {
    const input = root.querySelector('.tssm-key-input');
    if (!input) return;
    const value = input.value;
    input.value = ''; // the key never stays in the page longer than needed
    input.blur();
    Promise.resolve(actions.saveKey(value)).then(() => renderPanel(true));
  }

  // ---- Sidebar row: opens the panel. The floating button is only the fallback ------------
  // for pages where no sidebar row can be reached (src/sidebar.js decides).
  const sidebar = createSidebarEntry({ document: doc, window: win, onClick: togglePanel, onChange: updateFab });
  function updateFab() {
    fab.hidden = !sidebar.needsFab();
  }

  // ---- Floating button: click opens the panel, drag moves it -------------------------
  // userPos is where the user put the button; pos is that position kept on screen.
  // A page can report a 0 x 0 window while it is still loading or hidden: then the
  // button keeps its CSS default spot until a real size is known.
  const viewport = () => ({ width: win.innerWidth || 0, height: win.innerHeight || 0 });
  let userPos = actions.getButtonPos();
  let pos = null;
  let drag = null;
  let suppressClick = false;

  function place() {
    const vp = viewport();
    if (vp.width < 100 || vp.height < 100) return;
    pos = clampPosition(userPos, vp);
    fab.style.right = 'auto';
    fab.style.left = pos.x + 'px';
    fab.style.top = pos.y + 'px';
  }
  place();

  fab.addEventListener('pointerdown', (e) => {
    const r = fab.getBoundingClientRect();
    drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
    try {
      fab.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  });
  fab.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 6) return;
    drag.moved = true;
    userPos = { x: drag.ox + dx, y: drag.oy + dy };
    place();
  });
  fab.addEventListener('pointerup', () => {
    if (drag && drag.moved && pos) {
      userPos = pos;
      actions.setButtonPos(pos);
      suppressClick = true;
    }
    drag = null;
  });
  fab.addEventListener('pointercancel', () => {
    drag = null;
  });
  fab.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    togglePanel();
  });
  win.addEventListener('resize', place);
  sidebar.start();
  updateFab();

  return { render, playSound, openPanel, closePanel, openUrl, root };
}
