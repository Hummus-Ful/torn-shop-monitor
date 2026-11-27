import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cleanClasses, pickTemplateIndex, insertAfterIndex, badgeFor, needsFab, iconSvg, MENUS } from '../src/sidebar.js';

// Row descriptions as in Torn's "Areas" menu (from a saved torn.com page): a header, a
// TornTools notice, then nav-... rows; TornTools/other scripts add rows at the end.
const AREAS = [
  { id: '', hasLink: false }, // header (h2)
  { id: 'ttUpdateNotice', hasLink: true }, // another script's row: never copied
  { id: 'nav-home', hasLink: true },
  { id: 'nav-items', hasLink: true },
  { id: 'nav-city', hasLink: true },
  { id: 'nav-crimes', hasLink: true },
];

describe('sidebar row', () => {
  test('state classes are not copied: active (current page) and attention', () => {
    assert.equal(cleanClasses('area-desktop___fRqIk notList___bj1FG active___ooP0d'), 'area-desktop___fRqIk notList___bj1FG');
    assert.equal(cleanClasses('area-desktop___fRqIk attention___vvtw4'), 'area-desktop___fRqIk');
    assert.equal(cleanClasses(''), '');
    assert.equal(cleanClasses(undefined), '');
  });

  test('the template is the first Torn nav- row with a link', () => {
    assert.equal(pickTemplateIndex(AREAS), 2);
    assert.equal(pickTemplateIndex([{ id: 'nav-home', hasLink: false }, { id: 'nav-city', hasLink: true }]), 1);
    assert.equal(pickTemplateIndex([{ id: 'ttUpdateNotice', hasLink: true }]), -1);
    assert.equal(pickTemplateIndex([]), -1);
  });

  test('the row goes after City, else at the end', () => {
    assert.equal(insertAfterIndex(AREAS), 4);
    assert.equal(insertAfterIndex(AREAS.filter((r) => r.id !== 'nav-city')), -1);
  });

  test('badge: alert count, "!" when stopped, else nothing', () => {
    assert.deepEqual(badgeFor({ popup: { rows: [{}, {}] }, status: { stopped: true } }),
      { text: '2', kind: 'alert', title: '2 items back in stock' });
    assert.equal(badgeFor({ popup: { rows: [{}] }, status: {} }).title, '1 item back in stock');
    assert.deepEqual(badgeFor({ popup: { rows: [] }, status: { stopped: true } }).text, '!');
    assert.equal(badgeFor({ popup: { rows: [] }, status: { stopped: false } }).text, '');
    assert.equal(badgeFor(null).text, '');
  });

  test('floating button only when no row can be reached', () => {
    assert.equal(needsFab([]), true);
    assert.equal(needsFab([{ kind: 'desktop', connected: true, visible: false }]), true, 'hidden desktop sidebar');
    assert.equal(needsFab([{ kind: 'desktop', connected: true, visible: true }]), false);
    assert.equal(needsFab([{ kind: 'mobile', connected: true, visible: false }]), false, 'closed mobile menu is reachable');
    assert.equal(needsFab([{ kind: 'mobile', connected: false, visible: false }]), true);
  });

  test('icon uses the given fill; menus are found by partial class names', () => {
    assert.ok(iconSvg('url(#sidebar_svg_gradient_regular_desktop)').includes('fill="url(#sidebar_svg_gradient_regular_desktop)"'));
    assert.ok(iconSvg('currentColor').includes('aria-hidden="true"'));
    assert.deepEqual(MENUS.map((m) => m.selector), ['[class*="areas___"]', '#fly-out-panel [class*="areasMobile"]']);
  });
});
