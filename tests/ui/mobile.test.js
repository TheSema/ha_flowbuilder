// Handy-Ansicht (390x844, Touch):  node tests/ui/mobile.test.js   (benötigt playwright)
const { chromium } = require('playwright');
const path = require('path');
const assert = require('assert');

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  await p.goto('file://' + path.join(__dirname, 'page.html'));
  await p.waitForTimeout(400);
  const q = (sel, opt) => p.locator('flowbuilder-panel ' + sel, opt);
  const noOverflow = async (what) => {
    const o = await p.evaluate(() => { const r = document.querySelector('flowbuilder-panel').shadowRoot.querySelector('.app'); return [r.scrollWidth, r.clientWidth, document.documentElement.scrollWidth, window.innerWidth]; });
    assert.ok(o[0] <= o[1] + 1 && o[2] <= o[3] + 1, `${what}: kein horizontales Scrollen (${o})`);
  };

  // Dashboard
  await noOverflow('Dashboard');
  assert.equal(await q('.dash').isVisible(), true);
  const bigBtn = await q('.dtop button.primary').boundingBox();
  assert.ok(bigBtn.height >= 38, 'Touch-Ziele groß genug');

  // Karten einspaltig: zuerst einen Flow anlegen
  await q('.dtop button.primary').tap();
  assert.equal(await q('header').isVisible(), true, 'Editor offen');
  await noOverflow('Editor');
  assert.equal(await q('.palette').evaluate((e) => e.getBoundingClientRect().top >= window.innerHeight - 1), true, 'Palette ist zu Beginn eingeklappt');
  assert.equal(await q('.fab').isVisible(), true, 'Baustein-Knopf sichtbar');

  // Baustein per Tippen hinzufügen
  await q('.fab').tap();
  await p.waitForTimeout(300);
  assert.equal(await q('.palette').evaluate((e) => e.getBoundingClientRect().bottom <= window.innerHeight + 1 && e.getBoundingClientRect().top < window.innerHeight - 100), true, 'Palette ausgefahren');
  await q('.pitem', { hasText: 'Gerät ändert Zustand' }).tap();
  await p.waitForTimeout(350);
  assert.equal(await q('.node').count(), 1, 'Baustein hinzugefügt');
  assert.equal(await q('.inspector').evaluate((e) => e.getBoundingClientRect().top < window.innerHeight - 100), true, 'Einstellungen als Blatt geöffnet');
  assert.equal(await q('.palette').evaluate((e) => e.getBoundingClientRect().top >= window.innerHeight - 1), true, 'Palette wieder zu');

  // Schließen
  await q('.sheetx').tap();
  await p.waitForTimeout(300);
  assert.equal(await q('.inspector').evaluate((e) => e.getBoundingClientRect().top >= window.innerHeight - 1), true, 'Blatt geschlossen');

  // Zwei-Finger-Zoom (per CDP simuliert)
  const cdp = await ctx.newCDPSession(p);
  const z0 = await p.evaluate(() => document.querySelector('flowbuilder-panel').zoom);
  const pts = (d) => [{ x: 195 - d, y: 400, id: 1 }, { x: 195 + d, y: 400, id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(30) });
  for (const d of [40, 55, 70, 90]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(d) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const z1 = await p.evaluate(() => document.querySelector('flowbuilder-panel').zoom);
  assert.ok(z1 > z0, `Pinch vergrößert (${z0} -> ${z1})`);

  // Zurück zur Übersicht
  await q('header button.back').tap();
  await p.waitForTimeout(300);
  assert.equal(await q('.dash').isVisible(), true);
  await noOverflow('Dashboard 2');
  await p.screenshot({ path: process.env.SHOT || path.join(require('os').tmpdir(), 'fb-mobile.png') });
  assert.deepEqual(errs, [], 'keine Konsolenfehler');
  console.log('MOBILE-TEST OK');
  await b.close();
})().catch((e) => { console.error('MOBILE-TEST FEHLER:', e.message); process.exit(1); });
