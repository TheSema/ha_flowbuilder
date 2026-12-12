// Browser-Test mit simuliertem Home Assistant:  node tests/ui/ui.test.js   (benötigt playwright)
const { chromium } = require('playwright');
const path = require('path');
const assert = require('assert');

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  await p.goto('file://' + path.join(__dirname, 'page.html'));
  await p.waitForTimeout(400);

  const nodes = p.locator('flowbuilder-panel .node');
  const cv = p.locator('flowbuilder-panel .canvas');
  const drop = (text, x, y) => p.locator('flowbuilder-panel .pitem', { hasText: text }).dragTo(cv, { targetPosition: { x, y } });
  const click = (sel, opt) => p.locator('flowbuilder-panel ' + sel, opt);

  // 1) Drag & Drop + Verbinden
  await drop('Gerät ändert Zustand', 80, 120);
  await drop('Splitter', 420, 100);
  await drop('Einschalten', 800, 80);
  assert.equal(await nodes.count(), 3, 'drei Bausteine');
  async function connect(from, port, to) {
    const a = await nodes.nth(from).locator(`[data-port="${port}"]`).boundingBox();
    const t = await nodes.nth(to).boundingBox();
    await p.mouse.move(a.x + 8, a.y + 8); await p.mouse.down(); await p.mouse.move(t.x + 20, t.y + 40, { steps: 6 }); await p.mouse.up();
  }
  const ports = await nodes.nth(1).locator('[data-port]').evaluateAll((e) => e.map((x) => x.dataset.port));
  await connect(0, 'out', 1); await connect(1, ports[0], 2);

  // 2) Hinweise: Auslöser ohne Gerät, Aktion ohne Ziel
  const badge = (i) => nodes.nth(i).locator('.badge');
  assert.ok(await badge(0).isVisible(), 'Hinweis am Auslöser');
  assert.match(await badge(0).getAttribute('title'), /Kein Gerät gewählt/);
  assert.match(await click('header .status').innerText(), /Hinweis/);
  await nodes.nth(0).locator('.nh').click();
  // Gerät suchen -> Entitäten des Geräts ankreuzen
  const search = click('.inspector .picker input[type=text]').first();
  await search.fill('Wetter');
  const items = click('.inspector .picker .dd .it', { hasText: '3 Entitäten' });
  assert.equal(await items.count(), 1, 'ein Gerät gefunden');
  assert.match(await items.first().innerText(), /Wetterstation[\s\S]*Küche[\s\S]*3 Entitäten/);
  assert.match(await click('.inspector .picker .dd').innerText(), /einzelne entitäten/i, 'Entitäten direkt auffindbar');
  await items.first().click();
  const rows = click('.inspector .ents label.row');
  assert.equal(await rows.count(), 3, 'drei Entitäten des Geräts');
  assert.match(await rows.nth(2).innerText(), /Diagnose/, 'Diagnose-Entität steht zuletzt');
  assert.match(await rows.first().innerText(), /^(Luftfeuchtigkeit|Temperatur)/, 'Gerätename wird gekürzt');
  await rows.filter({ hasText: 'Temperatur' }).locator('input').check();
  assert.equal(await click('.inspector .chip', { hasText: 'Wetterstation Temperatur' }).count(), 1, 'Chip mit Entität');
  assert.ok(!/Kein Gerät gewählt/.test(await click('.inspector .issues').innerText()), 'Hinweisbox im Inspector aktualisiert sich live');
  assert.ok(!(await badge(0).isVisible()), 'Hinweis verschwindet nach Auswahl');

  // 3) neue Felder (Attribut, Schwelle) im Auslöser
  await p.locator('flowbuilder-panel .inspector .field', { hasText: 'Schwelle: unter' }).locator('input').fill('20');
  await p.locator('flowbuilder-panel .inspector .field', { hasText: 'Attribut (optional)' }).locator('input').fill('battery');

  // 4) Bereiche/Labels im Aktionsbaustein
  await nodes.nth(2).locator('.nh').click();
  const area = p.locator('flowbuilder-panel .inspector .field', { hasText: 'Bereiche' }).locator('input');
  await area.fill('Küche'); await area.press('Enter');
  assert.ok(await p.locator('flowbuilder-panel .inspector .chip', { hasText: 'Küche' }).count(), 'Bereich als Chip');

  const asearch = click('.inspector .picker').first().locator('input[type=text]');
  await asearch.fill('wz_night');
  await click('.inspector .dd .it', { hasText: 'light.wz_night' }).click();
  await asearch.fill('Ohne Gerät');
  await click('.inspector .dd .it', { hasText: 'Ohne Gerät' }).click();
  assert.equal(await click('.inspector .ents label.row').count(), 3, 'Helfer ohne Gerät');
  await click('.inspector .ents label.row', { hasText: 'Gast zu Besuch' }).locator('input').check();

  // 5) Duplizieren, Kopieren/Einfügen, Rückgängig/Wiederholen
  await click('.inspector button', { hasText: 'Duplizieren' }).click();
  assert.equal(await nodes.count(), 4, 'dupliziert');
  await p.waitForTimeout(500);
  await click('header button[title^="Rückgängig"]').click();
  assert.equal(await nodes.count(), 3, 'rückgängig');
  await click('header button[title^="Wiederholen"]').click();
  assert.equal(await nodes.count(), 4, 'wiederholen');
  await nodes.nth(3).locator('.nh').click();
  await p.keyboard.press('Delete');
  assert.equal(await nodes.count(), 3, 'Entf löscht');
  await nodes.nth(2).locator('.nh').click();
  await p.keyboard.press('Control+c'); await p.keyboard.press('Control+v');
  assert.equal(await nodes.count(), 4, 'Einfügen');

  // 6) Neue Bausteine: Zusammenführen, Wiederholen (zwei Ausgänge)
  await drop('Wiederholen', 300, 500);
  await drop('Zusammenführen', 600, 500);
  const rep = nodes.nth(4);
  assert.deepEqual(await rep.locator('[data-port]').evaluateAll((e) => e.map((x) => x.dataset.port)), ['each', 'done']);

  // 7) Speichern; Server bekommt neue Felder
  await p.locator('flowbuilder-panel header input[type=checkbox]').check();
  await click('header .primary').click(); await p.waitForTimeout(300);
  const flow = await p.evaluate(() => window.saved[0]);
  assert.equal(flow.nodes[0].config.below, '20');
  assert.equal(flow.nodes[0].config.attribute, 'battery');
  assert.deepEqual(flow.nodes[2].config.areas, ['kueche']);
  assert.deepEqual(flow.nodes[0].config.entities, ['sensor.temp']);
  assert.deepEqual(flow.nodes[2].config.entities, ['light.wz_night', 'input_boolean.gast']);
  assert.ok(flow.enabled);

  // 8) Live-Info am Baustein und Lauf-Protokoll
  await p.evaluate(() => { window.runs = [{ id: 'r', flow_id: 'abc', started: new Date().toISOString(), status: 'ok', trigger: { platform: 'state', entity_id: 'sensor.temp', to: '21' }, steps: [{ node: window.saved[0].nodes[1].id, type: 'split', status: 'ok', msg: 'Wert: 21' }] }]; });
  await p.evaluate(() => window.emit({ data: { flow_id: 'abc', node_id: window.saved[0].nodes[1].id, status: 'done', info: 'Wert: 21' } }));
  assert.equal(await nodes.nth(1).locator('.ni').innerText(), 'Wert: 21');
  await p.evaluate(() => window.emit({ data: { flow_id: 'abc', node_id: '', status: 'finished' } }));
  await p.waitForTimeout(200);
  await click('.log').evaluate((e) => { e.open = true; e.querySelectorAll('details').forEach((d) => (d.open = true)); });
  assert.match(await click('.log').innerText(), /Wert: 21/);

  // 9) Export / Import
  const [dl] = await Promise.all([p.waitForEvent('download'), click('header button[title^="Flow als Datei"]').click()]);
  const file = path.join(require('os').tmpdir(), 'fb-export.json');
  await dl.saveAs(file);
  const exported = JSON.parse(require('fs').readFileSync(file, 'utf8'));
  assert.equal(exported.format, 'flowbuilder'); assert.equal(exported.nodes.length, 6);
  await p.locator('flowbuilder-panel input[type=file]').setInputFiles(file);
  await p.waitForTimeout(200);
  assert.equal(await nodes.count(), 6, 'importierter Flow');
  assert.match(await click('header .status').innerText(), /Importiert/);

  // 10) Vorlagen
  await click('header select[title^="Mit einer Vorlage"]').selectOption({ label: 'Temperatur-Splitter' });
  await p.waitForTimeout(200);
  assert.equal(await nodes.count(), 5, 'Vorlage: Trigger, Splitter, 3x Benachrichtigung');
  assert.equal(await p.locator('flowbuilder-panel svg.edges path.hit').count(), 4, 'Vorlage ist verbunden');
  // 11) Zustands-Dropdown mit „Eigener Wert …“ als Ausnahme
  const cfgOf = (i) => p.evaluate((i) => document.querySelector('flowbuilder-panel').flow.nodes[i].config, i);
  const pickEntity = async (query, idPattern) => {
    const inp = click('.inspector .picker input[type=text]').first();
    await inp.fill(query);
    await click('.inspector .picker .dd .it', { hasText: idPattern }).first().click();
  };
  await drop('Auf Zustand warten', 500, 700);
  await nodes.last().locator('.nh').click();
  const waitIdx = (await p.evaluate(() => document.querySelector('flowbuilder-panel').flow.nodes.length)) - 1;
  const stateField = p.locator('flowbuilder-panel .inspector .field', { hasText: 'Zustand' }).filter({ has: p.locator('select, input') }).last();
  assert.equal(await stateField.locator('select').count(), 0, 'ohne Gerät: noch kein Dropdown (nur Textfeld)');
  await pickEntity('light.wz', /light\.wz\s*$/);
  const sel = p.locator('flowbuilder-panel .inspector .sc select');
  assert.equal(await sel.count(), 1, 'Dropdown erscheint nach Geräteauswahl');
  const texts = await sel.locator('option').allInnerTexts();
  assert.ok(texts.includes('an (on)') && texts.includes('aus (off)'), 'Zustände des Lichts: ' + texts);
  assert.ok(texts.includes('nicht verfügbar (unavailable)'), 'Sonderzustände vorhanden');
  assert.equal(texts[texts.length - 1], 'Eigener Wert …', 'Eigener Wert steht ganz unten');
  await sel.selectOption('off');
  assert.equal((await cfgOf(waitIdx)).to, 'off');
  assert.equal(await p.locator('flowbuilder-panel .inspector .sc input').count(), 0, 'kein Textfeld im Standardfall');
  await sel.selectOption('__custom');
  await p.locator('flowbuilder-panel .inspector .sc input').fill('standby');
  assert.equal((await cfgOf(waitIdx)).to, 'standby', 'eigener Wert wird übernommen');

  // Gerät wechseln -> Zustandsliste passt sich an (Tür: offen/geschlossen, Auswahl-Helfer: eigene Optionen)
  await click('.inspector .picker .chip b').first().click();
  await pickEntity('Haustür', /binary_sensor\.tuer/);
  assert.ok((await p.locator('flowbuilder-panel .inspector .sc select option').allInnerTexts()).includes('offen (on)'), 'Tür: offen (on)');
  await click('.inspector .picker .chip b').first().click();
  await pickEntity('input_select.modus', /input_select\.modus/);
  const modus = await p.locator('flowbuilder-panel .inspector .sc select option').allInnerTexts();
  assert.ok(['Tag', 'Nacht', 'Urlaub'].every((m) => modus.includes(m)), 'Optionen des Auswahl-Helfers: ' + modus);

  // Auslöser: "Zu Zustand" ist optional; Attribut schaltet auf Textfeld um
  await drop('Gerät ändert Zustand', 500, 400);
  await nodes.last().locator('.nh').click();
  await pickEntity('Haustür', /binary_sensor\.tuer/);
  const toSel = p.locator('flowbuilder-panel .inspector .field', { hasText: 'Zu Zustand' }).locator('select');
  assert.equal((await toSel.locator('option').first().innerText()), '— beliebig —');
  await toSel.selectOption('on');
  const trigIdx = (await p.evaluate(() => document.querySelector('flowbuilder-panel').flow.nodes.length)) - 1;
  assert.equal((await cfgOf(trigIdx)).to, 'on');
  await p.locator('flowbuilder-panel .inspector .field', { hasText: 'Attribut (optional)' }).locator('input').fill('battery');
  assert.equal(await toSel.count() === 0 || !(await toSel.isVisible().catch(() => false)), true, 'mit Attribut: Textfeld statt Zustandsliste');

  // 0) Versionsanzeige (Editor und Integration gleich) und Warnung bei Abweichung
  assert.match(await click('header .ver').innerText(), /^v0\.3\.0$/, 'Version sichtbar');
  const p2 = await b.newPage();
  await p2.goto('file://' + path.join(__dirname, 'page.html') + '?backend=0.9.9');
  await p2.waitForTimeout(300);
  assert.match(await p2.locator('flowbuilder-panel header .ver').innerText(), /Seite neu laden/, 'Warnung bei veraltetem Editor');
  await p2.close();

  // 12) Schleife bis …
  await drop('Schleife bis', 800, 500);
  const loop = nodes.last();
  assert.deepEqual(await loop.locator('[data-port]').evaluateAll((e) => e.map((x) => x.dataset.port)), ['each', 'done']);
  await loop.locator('.nh').click();
  const loopIdx = (await p.evaluate(() => document.querySelector('flowbuilder-panel').flow.nodes.length)) - 1;
  const lcfg = await cfgOf(loopIdx);
  assert.equal(lcfg.until_retrigger, true, 'Standard: bis der Auslöser erneut auslöst');
  assert.equal(lcfg.interrupt, true);
  assert.equal(lcfg.done_on_retrigger, false);
  assert.match(await loop.locator('.nb').innerText(), /Auslöser erneut/);
  assert.match(await loop.locator('.badge').getAttribute('title'), /Jeder Durchlauf/, 'Hinweis: Pfad nicht verbunden');
  // Abbruchbedingung per Gerätezustand (Zustands-Dropdown) – und Standard-Haken lässt sich abwählen
  await click('.inspector label.switch', { hasText: 'Auslöser dieses Flows' }).locator('input').uncheck();
  assert.equal((await cfgOf(loopIdx)).until_retrigger, false);
  assert.match(await loop.locator('.badge').getAttribute('title'), /endlos/, 'Hinweis: keine Abbruchbedingung');
  await pickEntity('light.wz', /light\.wz\s*$/);
  const untilSel = p.locator('flowbuilder-panel .inspector .field', { hasText: 'diesen Zustand' }).locator('select');
  await untilSel.selectOption('off');
  const l2 = await cfgOf(loopIdx);
  assert.equal(l2.until_entity, 'light.wz'); assert.equal(l2.until_state, 'off');
  assert.match(await loop.locator('.nb').innerText(), /light\.wz = off/);
  assert.ok(!/endlos/.test((await loop.locator('.badge').getAttribute('title')) || ''), 'Hinweis „endlos“ verschwindet');
  await p.locator('flowbuilder-panel .inspector .field', { hasText: 'nach … Sekunden' }).locator('input').fill('60');
  assert.equal((await cfgOf(loopIdx)).timeout_seconds, 60);

  await p.screenshot({ path: process.env.SHOT || path.join(require('os').tmpdir(), 'fb-ui.png') });

  assert.deepEqual(errs, [], 'keine Konsolenfehler');
  console.log('UI-TEST OK');
  await b.close();
})().catch((e) => { console.error('UI-TEST FEHLER:', e.message); process.exit(1); });
