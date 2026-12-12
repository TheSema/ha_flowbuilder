/* Flow Builder – grafischer Drag-&-Drop-Editor (ohne Build-Schritt, reines Web Component) */

const FRONTEND_VERSION = '0.8.0';

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false || k === 'value') continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  if (attrs && 'value' in attrs && attrs.value != null) el.value = attrs.value;
  return el;
};
const uid = () => Math.random().toString(36).slice(2, 9);
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const OPS = [
  ['eq', 'ist gleich'], ['ne', 'ist nicht'], ['gt', 'größer als'], ['gte', 'größer/gleich'],
  ['lt', 'kleiner als'], ['lte', 'kleiner/gleich'], ['between', 'zwischen'],
  ['contains', 'enthält'], ['in', 'ist eins von (a, b, c)'],
];
const opLabel = (op) => (OPS.find((o) => o[0] === op) || [0, op])[1];

/* ------------------------------------------------------------------ Knotentypen */
const ONE = [{ id: 'out', label: '' }];
const NODE_TYPES = {
  trigger_state: {
    cat: 'trigger', label: 'Gerät ändert Zustand', icon: 'mdi:flash', color: '#f59e0b',
    desc: 'Startet, wenn ein Gerät oder Sensor seinen Zustand, ein Attribut oder eine Schwelle ändert',
    defaults: () => ({ entities: [], attribute: '', from: '', to: '', above: '', below: '', for_seconds: 0 }),
    summary: (c) => {
      const lim = [c.above !== '' && c.above != null ? `> ${c.above}` : '', c.below !== '' && c.below != null ? `< ${c.below}` : ''].filter(Boolean).join(' und ');
      return [(c.entities || []).length ? c.entities.join(', ') : 'Gerät wählen …', c.attribute ? `Attribut ${c.attribute}` : '', lim,
        c.to ? `→ ${c.to}` : '', c.for_seconds > 0 ? `(${c.for_seconds}s)` : ''].filter(Boolean).join(' · ');
    },
    form: (u, c) => [
      u.entities('Geräte / Sensoren', c, 'entities'),
      u.text('Attribut (optional)', c, 'attribute', { hint: 'leer = der Zustand selbst; z. B. battery, brightness, temperature', onChange: () => u.refresh() }),
      u.stateSelect('Von Zustand (optional)', c, 'from', () => (c.attribute ? [] : c.entities), { optional: true, hint: 'leer = beliebig' }),
      u.stateSelect('Zu Zustand (optional)', c, 'to', () => (c.attribute ? [] : c.entities), { optional: true, hint: 'leer = beliebig. Eigene Werte über „Eigener Wert …“' }),
      u.text('Schwelle: über … (optional)', c, 'above', { hint: 'löst aus, wenn der Wert diese Zahl überschreitet' }),
      u.text('Schwelle: unter … (optional)', c, 'below', { hint: 'löst aus, wenn der Wert diese Zahl unterschreitet (z. B. Batterie < 20)' }),
      u.number('Wert halten für … Sekunden', c, 'for_seconds', { hint: '0 = sofort auslösen' }),
    ],
  },
  trigger_event: {
    cat: 'trigger', label: 'Ereignis (Event)', icon: 'mdi:lightning-bolt-circle', color: '#f59e0b',
    desc: 'Startet bei einem Home-Assistant-Ereignis, z. B. Tastendruck eines Zigbee-Buttons',
    defaults: () => ({ event_type: '', event_data: '' }),
    summary: (c) => (c.event_type || 'Ereignistyp wählen …') + (c.event_data ? ` · ${typeof c.event_data === 'string' ? c.event_data : JSON.stringify(c.event_data)}` : ''),
    form: (u, c) => [
      u.text('Ereignistyp', c, 'event_type', { hint: 'z. B. zha_event, deconz_event, mqtt_event. Zu finden unter Entwicklerwerkzeuge → Ereignisse → „Auf Ereignisse hören“.' }),
      u.textarea('Ereignisdaten (JSON, optional)', c, 'event_data', { hint: 'Nur wenn alle diese Werte im Ereignis stehen, startet der Ablauf. Beispiel: {"press_type": 2}. Leer = jedes Ereignis dieses Typs.' }),
    ],
  },
  trigger_time: {
    cat: 'trigger', label: 'Uhrzeit', icon: 'mdi:clock-outline', color: '#f59e0b',
    desc: 'Startet jeden gewählten Tag zu einer festen Uhrzeit',
    defaults: () => ({ time: '07:00:00', weekdays: [0, 1, 2, 3, 4, 5, 6] }),
    summary: (c) => `${(c.time || '').slice(0, 5)} · ${c.weekdays.length === 7 ? 'täglich' : c.weekdays.map((d) => DAYS[d]).join(' ')}`,
    form: (u, c) => [u.time('Uhrzeit', c, 'time'), u.weekdays('Wochentage', c, 'weekdays')],
  },
  trigger_interval: {
    cat: 'trigger', label: 'Wiederholung', icon: 'mdi:timer-sand', color: '#f59e0b',
    desc: 'Startet regelmäßig, z. B. alle 10 Minuten',
    defaults: () => ({ every: 10, unit: 'minutes' }),
    summary: (c) => `alle ${c.every} ${({ seconds: 'Sek.', minutes: 'Min.', hours: 'Std.' })[c.unit]}`,
    form: (u, c) => [
      u.number('Alle …', c, 'every', { min: 1 }),
      u.select('Einheit', c, 'unit', [['seconds', 'Sekunden'], ['minutes', 'Minuten'], ['hours', 'Stunden']]),
    ],
  },
  trigger_sun: {
    cat: 'trigger', label: 'Sonnenauf-/untergang', icon: 'mdi:weather-sunset', color: '#f59e0b',
    desc: 'Startet bei Sonnenaufgang oder -untergang (mit Versatz)',
    defaults: () => ({ event: 'sunset', offset_min: 0 }),
    summary: (c) => `${c.event === 'sunrise' ? 'Sonnenaufgang' : 'Sonnenuntergang'}${c.offset_min ? ` ${c.offset_min > 0 ? '+' : ''}${c.offset_min} Min.` : ''}`,
    form: (u, c) => [
      u.select('Ereignis', c, 'event', [['sunrise', 'Sonnenaufgang'], ['sunset', 'Sonnenuntergang']]),
      u.number('Versatz in Minuten', c, 'offset_min', { hint: 'negativ = davor, positiv = danach' }),
    ],
  },
  trigger_manual: {
    cat: 'trigger', label: 'Manueller Start', icon: 'mdi:gesture-tap-button', color: '#f59e0b',
    desc: 'Startet per „Jetzt ausführen“ oder Dienst flowbuilder.run_flow',
    defaults: () => ({}), summary: () => 'per Knopfdruck', form: () => [],
  },

  split: {
    cat: 'logic', label: 'Splitter', icon: 'mdi:call-split', color: '#8b5cf6',
    desc: 'Verzweigt je nach Wert eines Sensors in mehrere Pfade',
    defaults: () => ({
      source: 'state', entity_id: '', attribute: '', template: '', mode: 'first',
      cases: [
        { id: uid(), label: 'Niedrig', op: 'lt', value: '18', value2: '' },
        { id: uid(), label: 'Mittel', op: 'between', value: '18', value2: '24' },
        { id: uid(), label: 'Hoch', op: 'gt', value: '24', value2: '' },
      ],
    }),
    ports: (c) => [...c.cases.map((k) => ({ id: k.id, label: k.label || `${opLabel(k.op)} ${k.value}` })), { id: 'else', label: 'Sonst' }],
    summary: (c) => ({ state: 'Zustand', attribute: `Attribut ${c.attribute || '?'}`, template: 'Vorlage' })[c.source] + (c.source !== 'template' ? ` von ${c.entity_id || '…'}` : ''),
    form: (u, c, node) => u.splitForm(c, node),
  },
  split_if: { alias: 'split', cat: 'logic', label: 'Wenn / Sonst', icon: 'mdi:source-branch', color: '#8b5cf6',
    desc: 'Einfache Ja/Nein-Entscheidung',
    defaults: () => ({
      source: 'state', entity_id: '', attribute: '', template: '', mode: 'first',
      cases: [{ id: uid(), label: 'Wenn', op: 'eq', value: 'on', value2: '' }],
    }) },
  cond_time: {
    cat: 'logic', label: 'Zeitfenster prüfen', icon: 'mdi:calendar-clock', color: '#8b5cf6',
    desc: 'Läuft weiter nur innerhalb eines Zeitfensters (z. B. nachts)',
    defaults: () => ({ after: '22:00:00', before: '06:00:00', weekdays: [0, 1, 2, 3, 4, 5, 6] }),
    ports: () => [{ id: 'yes', label: 'Ja' }, { id: 'no', label: 'Nein' }],
    summary: (c) => `${(c.after || '').slice(0, 5)} – ${(c.before || '').slice(0, 5)}`,
    form: (u, c) => [u.time('Von', c, 'after'), u.time('Bis', c, 'before'), u.weekdays('Wochentage', c, 'weekdays')],
  },
  delay: {
    cat: 'logic', label: 'Warten', icon: 'mdi:timer-outline', color: '#8b5cf6',
    desc: 'Pausiert den Ablauf für eine Zeit',
    defaults: () => ({ amount: 30, unit: 'seconds' }),
    summary: (c) => `${c.amount} ${({ seconds: 'Sek.', minutes: 'Min.', hours: 'Std.' })[c.unit]}`,
    form: (u, c) => [u.text('Dauer', c, 'amount', { hint: 'Zahl oder Vorlage. Pausen ab 30 Sek. überstehen einen Neustart von Home Assistant.' }), u.select('Einheit', c, 'unit', [['seconds', 'Sekunden'], ['minutes', 'Minuten'], ['hours', 'Stunden']])],
  },
  wait_state: {
    cat: 'logic', label: 'Auf Zustand warten', icon: 'mdi:timer-sand-complete', color: '#8b5cf6',
    desc: 'Wartet, bis ein Gerät einen Zustand erreicht (mit Zeitlimit)',
    defaults: () => ({ entity_id: '', to: 'off', timeout_seconds: 300 }),
    ports: () => [{ id: 'out', label: 'Erreicht' }, { id: 'timeout', label: 'Zeit um' }],
    summary: (c) => `${c.entity_id || '…'} = ${c.to}`,
    form: (u, c) => [u.entity('Gerät', c, 'entity_id'), u.stateSelect('Zustand', c, 'to', () => [c.entity_id]), u.number('Zeitlimit (Sek., 0 = unendlich)', c, 'timeout_seconds')],
  },
  set_var: {
    cat: 'logic', label: 'Variable setzen', icon: 'mdi:variable', color: '#8b5cf6',
    desc: 'Merkt sich einen Wert für nachfolgende Schritte',
    defaults: () => ({ name: 'wert', value: '' }),
    summary: (c) => `${c.name} = ${c.value}`,
    form: (u, c) => [u.text('Name', c, 'name'), u.textarea('Wert (Vorlage möglich)', c, 'value', { hint: 'z. B. {{ states("sensor.temp") }}' })],
  },

  join: {
    cat: 'logic', label: 'Zusammenführen', icon: 'mdi:call-merge', color: '#8b5cf6',
    desc: 'Führt Pfade zusammen: läuft nur einmal weiter, auch wenn mehrere Pfade ankommen',
    defaults: () => ({}), summary: () => 'nur der erste ankommende Pfad läuft weiter', form: () => [],
  },
  repeat: {
    cat: 'logic', label: 'Wiederholen', icon: 'mdi:repeat', color: '#8b5cf6',
    desc: 'Führt die Bausteine am Ausgang „Jeder Durchlauf“ mehrfach aus – oder einmal je Gerät/Eintrag',
    defaults: () => ({ mode: 'count', count: 3, items: '' }),
    ports: () => [{ id: 'each', label: 'Jeder Durchlauf' }, { id: 'done', label: 'Danach' }],
    summary: (c) => (c.mode === 'items' ? `für jeden: ${c.items || '…'}` : `${c.count}× wiederholen`),
    form: (u, c) => [
      u.select('Wiederholen', c, 'mode', [['count', 'Eine feste Anzahl'], ['items', 'Für jeden Eintrag einer Liste']], true),
      c.mode === 'items'
        ? u.textarea('Liste', c, 'items', { hint: 'Kommagetrennt (light.a, light.b) oder Vorlage. Im Durchlauf: {{ item }}' })
        : u.number('Anzahl', c, 'count', { min: 1, hint: 'Im Durchlauf: {{ repeat_index }} (0, 1, 2 …)' }),
    ],
  },

  loop_until: {
    cat: 'logic', label: 'Schleife bis …', icon: 'mdi:sync', color: '#8b5cf6',
    desc: 'Wiederholt „Jeder Durchlauf“, bis etwas passiert. Jede Abbruchbedingung hat ihren eigenen Ausgang.',
    defaults: () => ({ interval_seconds: 10, conditions: [{ id: uid(), type: 'retrigger', label: 'Auslöser erneut' }], interrupt: true, done_on_retrigger: false }),
    ports: (c) => [{ id: 'each', label: 'Jeder Durchlauf' },
      ...(c.conditions || []).map((k) => ({ id: k.id, label: '↳ ' + (k.label || LOOP_TYPES[k.type] || k.type) })),
      { id: 'done', label: 'Danach (immer)' }],
    summary: (c) => `alle ${c.interval_seconds}s · Enden: ${(c.conditions || []).map((k) => k.label || k.type).join(', ') || 'keins – endlos!'}`,
    form: (u, c, node) => u.loopForm(c, node),
  },

  action_service: {
    cat: 'action', label: 'Gerät steuern', icon: 'mdi:lightbulb-on-outline', color: '#10b981',
    desc: 'Ruft einen beliebigen Home-Assistant-Dienst auf',
    defaults: () => ({ service: 'homeassistant.turn_on', entities: [], areas: [], labels: [], data: {}, timeout_seconds: 60 }),
    summary: (c) => {
      const t = [...(c.entities || []), ...(c.areas || []).map((a) => `Bereich ${a}`), ...(c.labels || []).map((l) => `Label ${l}`)];
      return `${c.service || '…'}${t.length ? ` → ${t.join(', ')}` : ''}`;
    },
    form: (u, c) => [
      u.service('Dienst', c, 'service'),
      u.entities('Geräte', c, 'entities'),
      u.ids('Bereiche (alle Geräte darin)', c, 'areas', 'areas'),
      u.ids('Labels', c, 'labels', 'labels'),
      u.json('Zusätzliche Daten (JSON)', c, 'data', { hint: 'z. B. {"brightness_pct": 40}' }),
      u.number('Zeitlimit (Sekunden)', c, 'timeout_seconds', { hint: 'bricht ab, wenn der Dienst so lange hängt' }),
    ],
  },
  on: { alias: 'action_service', cat: 'action', label: 'Einschalten', icon: 'mdi:toggle-switch', color: '#10b981', desc: 'Schaltet Geräte ein',
    defaults: () => ({ service: 'homeassistant.turn_on', entities: [], areas: [], labels: [], data: {}, timeout_seconds: 60 }) },
  off: { alias: 'action_service', cat: 'action', label: 'Ausschalten', icon: 'mdi:toggle-switch-off-outline', color: '#10b981', desc: 'Schaltet Geräte aus',
    defaults: () => ({ service: 'homeassistant.turn_off', entities: [], areas: [], labels: [], data: {}, timeout_seconds: 60 }) },
  toggle: { alias: 'action_service', cat: 'action', label: 'Umschalten', icon: 'mdi:swap-horizontal', color: '#10b981', desc: 'Wechselt zwischen an und aus',
    defaults: () => ({ service: 'homeassistant.toggle', entities: [], areas: [], labels: [], data: {}, timeout_seconds: 60 }) },
  action_notify: {
    cat: 'action', label: 'Benachrichtigung', icon: 'mdi:bell-ring-outline', color: '#10b981',
    desc: 'Sendet eine Nachricht (Handy-App, Telegram, …)',
    defaults: () => ({ service: 'persistent_notification.create', title: '', message: 'Hallo!' }),
    summary: (c) => c.message || '…',
    form: (u, c) => [u.notifyService('Ziel', c, 'service'), u.text('Titel (optional)', c, 'title'), u.textarea('Nachricht', c, 'message', { hint: 'Vorlagen möglich: {{ trigger.to_state.state }}' })],
  },
  end: {
    cat: 'action', label: 'Ende', icon: 'mdi:stop-circle-outline', color: '#6b7280',
    desc: 'Sackgasse: beendet diesen Pfad – oder den ganzen Lauf',
    defaults: () => ({ scope: 'branch', reason: '' }),
    ports: () => [],
    summary: (c) => (c.scope === 'flow' ? 'ganzen Lauf beenden' : 'Pfad endet hier') + (c.reason ? `: ${c.reason}` : ''),
    form: (u, c) => [
      u.select('Was beenden?', c, 'scope', [['branch', 'Nur diesen Pfad'], ['flow', 'Gesamten Lauf (auch parallele Pfade und Schleifen)']]),
      u.textarea('Grund (optional, Vorlage möglich)', c, 'reason', { hint: 'Erscheint im Protokoll, z. B. „Niemand zu Hause“' }),
    ],
  },
};
// Aliase (Palette-Einträge, die auf einen echten Typ zeigen)
const realType = (key) => NODE_TYPES[key].alias || key;
const typeDef = (type) => NODE_TYPES[type];
const portsOf = (node) => { const d = typeDef(node.type); return d.ports ? d.ports(node.config) : ONE; };
const isTrigger = (type) => type.startsWith('trigger_');

/* ------------------------------------------------------------------ Schleife: Bedingungen */
const LOOP_TYPES = {
  retrigger: 'Auslöser löst erneut aus', state: 'Gerät erreicht einen Zustand', template: 'Bedingung wird wahr (Vorlage)',
  timeout: 'Zeitlimit erreicht', max: 'Anzahl Durchläufe erreicht',
};
const LOOP_DEFAULT_LABELS = { retrigger: 'Auslöser erneut', state: 'Zustand erreicht', template: 'Bedingung erfüllt', timeout: 'Zeit abgelaufen', max: 'Max. Durchläufe' };
/** Alte Schleifen (v0.3.0: until_*-Felder) in Bedingungen mit eigenen Ausgängen umwandeln. */
const migrateLoop = (n) => {
  if (n.type !== 'loop_until' || (n.config && Array.isArray(n.config.conditions))) return;
  const c = n.config || {}; const out = [];
  if (c.until_retrigger !== false) out.push({ id: 'retrigger', type: 'retrigger', label: LOOP_DEFAULT_LABELS.retrigger });
  if (c.until_entity) out.push({ id: 'state', type: 'state', label: LOOP_DEFAULT_LABELS.state, entity: c.until_entity, state: c.until_state || '' });
  if (c.until_template) out.push({ id: 'template', type: 'template', label: LOOP_DEFAULT_LABELS.template, template: c.until_template });
  if (c.timeout_seconds > 0) out.push({ id: 'timeout', type: 'timeout', label: LOOP_DEFAULT_LABELS.timeout, seconds: c.timeout_seconds });
  if (c.max_iterations > 0) out.push({ id: 'max', type: 'max', label: LOOP_DEFAULT_LABELS.max, count: c.max_iterations });
  n.config = { interval_seconds: c.interval_seconds ?? 10, conditions: out, interrupt: c.interrupt !== false, done_on_retrigger: !!c.done_on_retrigger };
};

/* ------------------------------------------------------------------ Mögliche Zustände */
const STATE_LABELS = {
  on: 'an', off: 'aus', open: 'offen', closed: 'geschlossen', opening: 'öffnet', closing: 'schließt',
  locked: 'verriegelt', unlocked: 'entriegelt', locking: 'verriegelt gerade', unlocking: 'entriegelt gerade', jammed: 'blockiert',
  home: 'zu Hause', not_home: 'abwesend', playing: 'spielt', paused: 'pausiert', idle: 'untätig', standby: 'Standby', buffering: 'puffert',
  armed_home: 'scharf (zu Hause)', armed_away: 'scharf (abwesend)', armed_night: 'scharf (Nacht)', armed_vacation: 'scharf (Urlaub)',
  armed_custom_bypass: 'scharf (benutzerdefiniert)', disarmed: 'unscharf', triggered: 'ausgelöst', pending: 'ausstehend', arming: 'wird scharf', disarming: 'wird unscharf',
  cleaning: 'reinigt', docked: 'angedockt', returning: 'kehrt zurück', error: 'Fehler', mowing: 'mäht',
  above_horizon: 'Sonne oben', below_horizon: 'Sonne unten', heat: 'Heizen', cool: 'Kühlen', auto: 'Automatik', heat_cool: 'Heizen/Kühlen', dry: 'Entfeuchten', fan_only: 'Nur Lüfter',
  active: 'aktiv', sunny: 'sonnig', cloudy: 'bewölkt', partlycloudy: 'teils bewölkt', rainy: 'regnerisch', pouring: 'Starkregen', snowy: 'Schnee', fog: 'Nebel',
  windy: 'windig', lightning: 'Gewitter', hail: 'Hagel', 'clear-night': 'klare Nacht', unavailable: 'nicht verfügbar', unknown: 'unbekannt',
};
const BINARY_LABELS = {
  door: ['offen', 'geschlossen'], window: ['offen', 'geschlossen'], opening: ['offen', 'geschlossen'], garage_door: ['offen', 'geschlossen'],
  motion: ['Bewegung erkannt', 'keine Bewegung'], occupancy: ['belegt', 'frei'], presence: ['anwesend', 'abwesend'],
  smoke: ['Rauch erkannt', 'kein Rauch'], gas: ['Gas erkannt', 'kein Gas'], moisture: ['nass', 'trocken'], carbon_monoxide: ['CO erkannt', 'kein CO'],
  problem: ['Problem', 'in Ordnung'], safety: ['unsicher', 'sicher'], tamper: ['Manipulation', 'in Ordnung'], battery: ['schwach', 'normal'],
  connectivity: ['verbunden', 'getrennt'], plug: ['eingesteckt', 'ausgesteckt'], power: ['Strom an', 'Strom aus'], lock: ['entriegelt', 'verriegelt'], vibration: ['Vibration', 'ruhig'],
};
const FIXED_STATES = {
  light: ['on', 'off'], switch: ['on', 'off'], input_boolean: ['on', 'off'], fan: ['on', 'off'], automation: ['on', 'off'], script: ['on', 'off'], siren: ['on', 'off'],
  humidifier: ['on', 'off'], remote: ['on', 'off'], update: ['on', 'off'], schedule: ['on', 'off'], calendar: ['on', 'off'], binary_sensor: ['on', 'off'],
  cover: ['open', 'closed', 'opening', 'closing'], valve: ['open', 'closed', 'opening', 'closing'],
  lock: ['locked', 'unlocked', 'locking', 'unlocking', 'jammed', 'open', 'opening'],
  media_player: ['off', 'on', 'idle', 'playing', 'paused', 'standby', 'buffering'],
  person: ['home', 'not_home'], device_tracker: ['home', 'not_home'],
  alarm_control_panel: ['disarmed', 'armed_home', 'armed_away', 'armed_night', 'armed_vacation', 'armed_custom_bypass', 'pending', 'arming', 'disarming', 'triggered'],
  vacuum: ['cleaning', 'docked', 'idle', 'paused', 'returning', 'error'], lawn_mower: ['mowing', 'docked', 'paused', 'returning', 'error'],
  sun: ['above_horizon', 'below_horizon'], timer: ['idle', 'active', 'paused'],
  weather: ['clear-night', 'cloudy', 'fog', 'hail', 'lightning', 'lightning-rainy', 'partlycloudy', 'pouring', 'rainy', 'snowy', 'snowy-rainy', 'sunny', 'windy', 'windy-variant', 'exceptional'],
};

/* ------------------------------------------------------------------ Vorlagen */
const mk = (key, x, y, over = {}) => ({ id: uid(), type: realType(key), x, y, config: { ...NODE_TYPES[key].defaults(), ...over } });
const link = (n, pairs) => pairs.map(([a, port, b]) => ({ id: uid(), from: n[a].id, fromPort: port, to: n[b].id }));
const TEMPLATES = {
  motion: { label: 'Licht bei Bewegung (nachts)', build() {
    const n = [mk('trigger_state', 40, 40, { to: 'on' }), mk('cond_time', 340, 40), mk('on', 620, 20), mk('delay', 620, 170, { amount: 5, unit: 'minutes' }), mk('off', 620, 320)];
    return { name: 'Licht bei Bewegung', nodes: n, edges: link(n, [[0, 'out', 1], [1, 'yes', 2], [2, 'out', 3], [3, 'out', 4]]) };
  } },
  temp: { label: 'Temperatur-Splitter', build() {
    const n = [mk('trigger_interval', 40, 60, { every: 10, unit: 'minutes' }), mk('split', 340, 40),
      mk('action_notify', 650, 0, { message: 'Zu kalt: {{ states("sensor.temperatur") }} °C' }),
      mk('action_notify', 650, 170, { message: 'Angenehm: {{ states("sensor.temperatur") }} °C' }),
      mk('action_notify', 650, 340, { message: 'Zu warm: {{ states("sensor.temperatur") }} °C' })];
    const [c1, c2, c3] = n[1].config.cases.map((k) => k.id);
    return { name: 'Temperatur-Splitter', nodes: n, edges: link(n, [[0, 'out', 1], [1, c1, 2], [1, c2, 3], [1, c3, 4]]) };
  } },
  door: { label: 'Tür zu lange offen', build() {
    const n = [mk('trigger_state', 40, 40, { to: 'on', for_seconds: 300 }), mk('action_notify', 340, 40, { message: 'Die Tür ist seit 5 Minuten offen!' })];
    return { name: 'Tür zu lange offen', nodes: n, edges: link(n, [[0, 'out', 1]]) };
  } },
  morning: { label: 'Werktags um 7 Uhr einschalten', build() {
    const n = [mk('trigger_time', 40, 40, { time: '07:00:00', weekdays: [0, 1, 2, 3, 4] }), mk('on', 340, 40)];
    return { name: 'Morgenroutine', nodes: n, edges: link(n, [[0, 'out', 1]]) };
  } },
};

/* ------------------------------------------------------------------ Styles */
const STYLE = `
:host{display:block;height:100%;--fb-bg:var(--primary-background-color,#fafafa);--fb-card:var(--card-background-color,#fff);--fb-text:var(--primary-text-color,#212121);--fb-sub:var(--secondary-text-color,#727272);--fb-line:var(--divider-color,#e0e0e0);--fb-accent:var(--primary-color,#03a9f4);color:var(--fb-text);font-family:var(--paper-font-body1_-_font-family,Roboto,sans-serif)}
*{box-sizing:border-box}
.app{display:flex;flex-direction:column;height:100%;background:var(--fb-bg)}
header{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--fb-card);border-bottom:1px solid var(--fb-line);flex-wrap:wrap}
header h1{font-size:18px;margin:0 8px 0 0;font-weight:500}
header .sp{flex:1}
button,select,input,textarea{font:inherit;color:inherit}
.btn{border:1px solid var(--fb-line);background:var(--fb-card);border-radius:8px;padding:6px 12px;cursor:pointer;display:inline-flex;gap:6px;align-items:center}
.btn:hover{border-color:var(--fb-accent)}
.btn.primary{background:var(--fb-accent);color:#fff;border-color:var(--fb-accent)}
.btn.danger{color:#e53935}
.btn:disabled{opacity:.5;cursor:default}
select,input[type=text],input[type=number],input[type=time],textarea,input:not([type]){background:var(--fb-bg);border:1px solid var(--fb-line);border-radius:6px;padding:6px 8px;width:100%}
input:focus,select:focus,textarea:focus{outline:2px solid var(--fb-accent);outline-offset:-1px}
header select{width:auto;min-width:180px}
.switch{display:inline-flex;align-items:center;gap:6px;cursor:pointer;user-select:none}
.status{color:var(--fb-sub);font-size:13px}
.ver{color:var(--fb-sub);font-size:11px}
.main{flex:1;display:flex;min-height:0}
.palette{width:210px;overflow:auto;padding:10px;background:var(--fb-card);border-right:1px solid var(--fb-line);flex:none}
.palette h3{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--fb-sub);margin:14px 0 6px}
.palette h3:first-child{margin-top:0}
.pitem{display:flex;align-items:center;gap:8px;padding:8px;margin-bottom:6px;border-radius:8px;border:1px solid var(--fb-line);cursor:grab;background:var(--fb-bg);font-size:14px}
.pitem:hover{border-color:var(--fb-accent)}
.pitem .ic{width:28px;height:28px;border-radius:6px;display:grid;place-items:center;color:#fff;flex:none}
.canvas{flex:1;position:relative;overflow:hidden;background-image:radial-gradient(var(--fb-line) 1px,transparent 1px);cursor:grab;touch-action:none}
.canvas.panning{cursor:grabbing}
.world{position:absolute;left:0;top:0;transform-origin:0 0}
svg.edges{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none}
svg.edges path{fill:none;stroke:var(--fb-sub);stroke-width:2.5;pointer-events:none}
svg.edges path.hit{stroke:transparent;stroke-width:16;pointer-events:stroke;cursor:pointer}
svg.edges path.sel{stroke:var(--fb-accent);stroke-width:3.5}
svg.edges path.tmp{stroke:var(--fb-accent);stroke-dasharray:6 4}
.node{position:absolute;width:230px;background:var(--fb-card);border:2px solid var(--fb-line);border-radius:12px;box-shadow:0 2px 6px rgba(0,0,0,.12);user-select:none}
.node.sel{border-color:var(--fb-accent)}
.node.run{border-color:#f59e0b;box-shadow:0 0 0 4px rgba(245,158,11,.5);animation:fbnode 1.3s ease-out infinite}
@keyframes fbnode{0%{box-shadow:0 0 0 0 rgba(245,158,11,.7)}70%{box-shadow:0 0 0 14px rgba(245,158,11,0)}100%{box-shadow:0 0 0 0 rgba(245,158,11,0)}}
svg.edges path.live{stroke:#f59e0b;stroke-width:3.5;stroke-dasharray:7 7;animation:fbflow .45s linear infinite}
@keyframes fbflow{to{stroke-dashoffset:-14}}
@media (prefers-reduced-motion:reduce){.node.run{animation:none}svg.edges path.live{animation:none}}
.node.ok{box-shadow:0 0 0 4px rgba(16,185,129,.55)}
.node.err{box-shadow:0 0 0 4px rgba(229,57,53,.6)}
.nh{display:flex;align-items:center;gap:8px;padding:8px 10px;color:#fff;border-radius:9px 9px 0 0;cursor:move;font-weight:500;font-size:14px}
.nb{padding:8px 10px;font-size:12.5px;color:var(--fb-sub);word-break:break-word;min-height:20px}
.ports{padding:0 0 6px}
.port{display:flex;justify-content:flex-end;align-items:center;gap:8px;font-size:12px;padding:3px 16px 3px 10px;position:relative;min-height:22px}
.dot{width:16px;height:16px;border-radius:50%;background:var(--fb-card);border:3px solid var(--fb-sub);position:absolute;cursor:crosshair}
.dot:hover,.dot.hot{border-color:var(--fb-accent);background:var(--fb-accent)}
.port .dot{right:-10px}
.in-dot{left:-10px;top:50%;margin-top:-8px}
.inspector{width:310px;overflow:auto;padding:12px;background:var(--fb-card);border-left:1px solid var(--fb-line);flex:none}
.inspector h2{font-size:16px;margin:0 0 4px}
.inspector .desc{color:var(--fb-sub);font-size:13px;margin-bottom:12px}
.field{margin-bottom:12px}
.field>label{display:block;font-size:12px;color:var(--fb-sub);margin-bottom:4px}
.hint{font-size:11.5px;color:var(--fb-sub);margin-top:3px}
.chips{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px}
.chip{background:var(--fb-bg);border:1px solid var(--fb-line);border-radius:14px;padding:2px 4px 2px 10px;font-size:12px;display:inline-flex;gap:4px;align-items:center}
.chip b{cursor:pointer;padding:0 6px;font-weight:400}
.days{display:flex;gap:4px;flex-wrap:wrap}
.day{padding:4px 8px;border-radius:14px;border:1px solid var(--fb-line);cursor:pointer;font-size:12px;user-select:none}
.day.on{background:var(--fb-accent);color:#fff;border-color:var(--fb-accent)}
.case{border:1px solid var(--fb-line);border-radius:8px;padding:8px;margin-bottom:8px;background:var(--fb-bg)}
.case .row{display:flex;gap:6px;margin-bottom:6px}
.overlay{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:50;display:flex;align-items:center;justify-content:center}
.dialog{background:var(--card-background-color,#fff);color:var(--primary-text-color,#222);border-radius:12px;padding:20px;width:min(560px,92vw);max-height:90vh;overflow:auto;display:flex;flex-direction:column;gap:10px}
.dialog h2{margin:0}.dialog p{margin:0}.dialog .row{display:flex;gap:8px;align-items:center}
.imp-drop{border:2px dashed var(--divider-color,#bbb);border-radius:10px;padding:18px;text-align:center;cursor:pointer;display:flex;gap:8px;align-items:center;justify-content:center}
.imp-drop.over{border-color:var(--primary-color,#03a9f4);background:rgba(3,169,244,.08)}
.imp-text{width:100%;box-sizing:border-box;font-family:monospace;font-size:12px}
.dashview header,.dashview .main{display:none}
.app:not(.dashview) .dash{display:none}
.dash{flex:1;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px}
.dtop{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.dtop h1{font-size:20px;margin:0}.dsearch{width:180px!important}
.tiles{display:flex;gap:10px;flex-wrap:wrap}
.tile{border:1px solid var(--fb-line);background:var(--fb-card);border-radius:12px;padding:10px 18px;min-width:120px;cursor:pointer;display:flex;flex-direction:column;align-items:flex-start;color:var(--fb-text)}
.tile b{font-size:26px}.tile span{font-size:12px;color:var(--fb-sub)}.tile.sel{border-color:var(--fb-accent);box-shadow:0 0 0 1px var(--fb-accent)}
.tile.on b{color:#10b981}.tile.off b{color:var(--fb-sub)}.tile.run b{color:#f59e0b}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(290px,100%),1fr));gap:12px}
.card{background:var(--fb-card);border:1px solid var(--fb-line);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:6px;min-width:0;overflow:hidden}
.card.inactive{opacity:.72}.card.running{border-color:#f59e0b;box-shadow:0 0 0 1px #f59e0b}
.chead{display:flex;justify-content:space-between;align-items:center;gap:8px}.cname{font-size:16px;min-width:0;overflow-wrap:anywhere}
.cstat{display:flex;gap:6px;flex-wrap:wrap}.chip{font-size:12px;border-radius:12px;padding:2px 10px;background:var(--fb-bg);border:1px solid var(--fb-line)}
.chip.on{color:#10b981;border-color:#10b981}.chip.run{color:#b45309;border-color:#f59e0b;animation:fbpulse 1.4s infinite}.chip.wait{color:#6366f1;border-color:#6366f1}
@keyframes fbpulse{50%{opacity:.45}}
.csub{font-size:12.5px;color:var(--fb-sub);min-width:0;overflow-wrap:anywhere}.cact{display:flex;gap:6px;margin-top:6px}
.dempty{text-align:center;color:var(--fb-sub);padding:60px 0}

.menu,.fab,.sheetx{display:none}
.app.narrow .menu{display:inline-flex}
.dot::after{content:'';position:absolute;inset:-10px}
@media (max-width:820px){
  .warn{font-size:11px;padding:3px 8px}
  header{flex-wrap:nowrap;overflow-x:auto;gap:6px;padding:6px 8px}
  header>*{flex:none}
  header .hm,.hm{display:none!important}
  header input[type=text]{width:140px!important}
  .btn{padding:8px 10px;min-height:40px}
  .btn .lbl{display:none}
  .back .lbl{display:inline}
  .status{display:none}
  .menu{display:inline-flex}
  .app:not(.narrow) .menu{display:none}
  .main{position:relative}
  .palette{position:fixed;left:0;right:0;bottom:0;width:auto;height:55vh;z-index:30;border-right:0;border-top:1px solid var(--fb-line);border-radius:16px 16px 0 0;box-shadow:0 -4px 16px rgba(0,0,0,.25);transform:translateY(105%);transition:transform .2s}
  .app.pal-open .palette{transform:none}
  .pitem{padding:12px 10px;font-size:15px}
  .inspector{position:fixed;left:0;right:0;bottom:0;width:auto;height:52vh;z-index:30;border-left:0;border-top:1px solid var(--fb-line);border-radius:16px 16px 0 0;box-shadow:0 -4px 16px rgba(0,0,0,.25);transform:translateY(105%);transition:transform .2s;padding-top:14px}
  .app.insp-open .inspector{transform:none}
  .fab{display:inline-flex;position:fixed;left:12px;bottom:14px;z-index:20;gap:6px;align-items:center;border:0;border-radius:28px;padding:12px 18px;background:var(--fb-accent);color:#fff;box-shadow:0 3px 10px rgba(0,0,0,.35);font-weight:500}
  .app.pal-open .fab,.app.insp-open .fab,.dashview .fab{display:none}
  .app.pal-open .sheetx{display:inline-flex;bottom:calc(55vh - 46px)}
  .app.insp-open .sheetx{display:inline-flex;bottom:calc(52vh - 46px)}
  .sheetx{position:fixed;right:10px;z-index:40;padding:6px 8px;min-height:0}
  .hintbar{display:none}
  .zoom{bottom:76px}
  .log{left:8px;bottom:76px;max-width:calc(100vw - 80px)}
  .dash{padding:10px}
  .dtop{gap:6px}.dtop h1{font-size:17px}.dsearch{width:100%!important;order:9}
  .dtop select{width:auto}
  .tiles{display:grid;grid-template-columns:1fr 1fr}.tile{min-width:0}
  .cards{grid-template-columns:1fr}
  .dialog{padding:14px}
}
.bad{border-color:#e53935!important}
.empty{color:var(--fb-sub);text-align:center;margin-top:40px;font-size:14px}
.zoom{position:absolute;right:12px;bottom:12px;display:flex;flex-direction:column;gap:4px}
.zoom .btn{padding:4px 10px;justify-content:center}
.log{position:absolute;left:12px;bottom:12px;max-width:420px;max-height:45%;overflow:auto;background:var(--fb-card);border:1px solid var(--fb-line);border-radius:10px;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.15)}
.log summary{padding:6px 10px;cursor:pointer;font-weight:500}
.log div{padding:3px 10px;border-top:1px solid var(--fb-line)}
.ok-t{color:#10b981}.err-t{color:#e53935}
.warn{background:#fff3cd;color:#664d03;border-bottom:1px solid #ffe69c;padding:4px 12px;font-size:12px}
.picker{position:relative}
.sec{font-weight:500;font-size:13px;margin:16px 0 8px;padding-top:10px;border-top:1px solid var(--fb-line)}
.field>label:empty{display:none}
.field>label.switch{display:flex;font-size:13px;color:var(--fb-text);margin-bottom:0}
.sc{flex:1;min-width:0}.sc select,.sc input{width:100%;margin-bottom:4px}
.case .row{align-items:flex-start}.case .row>select{flex:0 0 44%;width:auto;min-width:0}.case .row>input{flex:1;min-width:0;width:auto}.case .row>.sc select,.case .row>.sc input{margin-bottom:0}
.dd{position:absolute;left:0;right:0;top:100%;z-index:30;max-height:280px;overflow:auto;background:var(--fb-card);border:1px solid var(--fb-line);border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.25);margin-top:2px}
.dd h4{margin:0;padding:4px 10px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--fb-sub);background:var(--fb-bg)}
.dd .it{padding:6px 10px;cursor:pointer;font-size:13px}.dd .it:hover{background:var(--fb-bg)}
.dd small,.ents small{display:block;color:var(--fb-sub);font-size:11.5px;word-break:break-all}
.dd .none{padding:8px 10px;color:var(--fb-sub);font-size:13px}
.ents{border:1px solid var(--fb-line);border-radius:8px;margin-top:6px;max-height:260px;overflow:auto}
.ents .eh{display:flex;gap:6px;align-items:center;padding:6px 8px;background:var(--fb-bg);font-size:12.5px;font-weight:500;position:sticky;top:0}
.ents .eh .btn{padding:2px 8px;font-size:12px}
.ents label.row{display:flex;gap:8px;align-items:flex-start;padding:6px 8px;font-size:13px;border-top:1px solid var(--fb-line);cursor:pointer}
.ents label.row:hover{background:var(--fb-bg)}.ents label.row input{width:auto;margin-top:3px}
.badge{margin-left:auto;display:none;background:#fff;color:#b45309;border-radius:10px;padding:0 6px;font-size:12px;cursor:help}
.issues{background:#fff3cd;color:#664d03;border-radius:8px;padding:8px 10px;font-size:12.5px;margin-bottom:12px}
.ni{padding:0 10px 6px;font-size:12px;color:var(--fb-accent);word-break:break-word}.ni:empty{display:none}
.log details{border-top:1px solid var(--fb-line)}.log details summary{font-weight:400;padding:3px 10px}.log details div{padding-left:22px}
.hintbar{position:absolute;left:50%;top:10px;transform:translateX(-50%);background:var(--fb-card);border:1px solid var(--fb-line);border-radius:20px;padding:4px 14px;font-size:12px;color:var(--fb-sub);pointer-events:none}
@media(max-width:900px){.palette{width:64px}.pitem span.t{display:none}.inspector{width:240px}}
`;

/* ------------------------------------------------------------------ Panel */
class FlowBuilderPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.flows = [];
    this.flow = null;
    this.sel = null; // {kind:'node'|'edge', id}
    this.pan = { x: 40, y: 40 };
    this.zoom = 1;
    this.dirty = false;
    this._ready = false;
    this._runs = [];
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) this._init();
  }
  get hass() { return this._hass; }
  set narrow(n) { this._narrow = !!n; const app = this.shadowRoot && this.shadowRoot.querySelector('.app'); if (app) app.classList.toggle('narrow', this._narrow); }
  set route(_) {}
  _isMobile() { return window.matchMedia('(max-width: 820px)').matches; }
  _toggleMenu() { this.dispatchEvent(new Event('hass-toggle-menu', { bubbles: true, composed: true })); }
  _menuBtn() { return h('button', { class: 'btn menu', title: 'Seitenleiste', onClick: () => this._toggleMenu() }, h('ha-icon', { icon: 'mdi:menu' })); }
  set panel(p) { this._panel = p; this._renderVersion(); }
  _renderVersion() {
    if (!this.$ver) return;
    const sync = () => { this.$ver2.textContent = this.$ver.textContent; this.$ver2.title = this.$ver.title; this.$ver2.style.color = this.$ver.style.color; };
    const backend = this._panel && this._panel.config && this._panel.config.version;
    this.$ver.textContent = `v${FRONTEND_VERSION}`;
    this.$ver.title = 'Version des Editors';
    this.$ver.style.color = '';
    if (backend && backend !== FRONTEND_VERSION) {
      this.$ver.textContent = `⚠ Editor v${FRONTEND_VERSION}, Integration v${backend} – Seite neu laden (Strg+F5)`;
      this.$ver.style.color = '#e53935';
    }
    sync();
  }

  disconnectedCallback() {
    if (this._unsubEvents) this._unsubEvents.then((u) => u()).catch(() => {});
    document.removeEventListener('keydown', this._onKey);
  }

  async _init() {
    this._buildShell();
    this._onKey = (e) => this._keydown(e);
    document.addEventListener('keydown', this._onKey);
    this._unsubEvents = this._hass.connection.subscribeEvents((ev) => this._onEvent(ev.data), 'flowbuilder_event');
    await this._loadFlows();
    this._newFlow();
    await this._showDash();
  }

  /* ---------------- Daten ---------------- */
  async _loadFlows() {
    this.flows = await this._hass.callWS({ type: 'flowbuilder/flows' });
    this._renderFlowSelect();
  }
  _newFlow() {
    if (!this._confirmDiscard()) return;
    this.flow = { id: null, name: 'Neuer Flow', enabled: false, nodes: [], edges: [] };
    this.sel = null; this.dirty = false; this._live = new Map();
    this._afterFlowChange();
  }
  _openFlow(id) {
    if (!this._confirmDiscard()) { this._renderFlowSelect(); return; }
    this.flow = JSON.parse(JSON.stringify(this.flows.find((f) => f.id === id)));
    this.flow.nodes.forEach(migrateLoop);
    this.sel = null; this.dirty = false; this._live = new Map();
    this._afterFlowChange();
    this._fit();
    this._seedLive();
  }
  _confirmDiscard() { return !this.dirty || confirm('Ungespeicherte Änderungen verwerfen?'); }
  _afterFlowChange() {
    this._setView('editor');
    this.$name.value = this.flow.name;
    this.$enabled.checked = this.flow.enabled;
    this._renderFlowSelect(); this._renderAll(); this._histReset(); this._status(); this._refreshRuns();
  }
  /** immediate = Strukturänderung (eigener Undo-Schritt); sonst werden Tipp-Eingaben gebündelt. */
  _markDirty(immediate = false) {
    this.dirty = true; this._status(); this._updateBadges();
    clearTimeout(this._ht);
    if (immediate) this._histPush(); else this._ht = setTimeout(() => this._histPush(), 400);
  }
  _status(text) {
    let msg = text;
    const f = this.flow;
    if (!msg && f) {
      const n = f.nodes.reduce((a, x) => a + this._issues(x).length, 0);
      const noTrig = f.nodes.length && !f.nodes.some((x) => isTrigger(x.type));
      msg = this.dirty ? '● Ungespeichert' : (f.id ? 'Gespeichert' : '');
      if (noTrig) msg += ' · ⚠ Kein Auslöser';
      else if (n) msg += ` · ⚠ ${n} Hinweis${n > 1 ? 'e' : ''}`;
    }
    this.$status.textContent = msg || '';
  }
  async _save() {
    this.flow.name = this.$name.value.trim() || 'Neuer Flow';
    this.flow.enabled = this.$enabled.checked;
    try {
      const saved = await this._hass.callWS({ type: 'flowbuilder/save', flow: this.flow });
      this.flow = JSON.parse(JSON.stringify(saved));
      this.dirty = false;
      await this._loadFlows();
      this._afterFlowChange(); this._status('✓ Gespeichert');
      return true;
    } catch (e) { this._status('Fehler: ' + (e.message || e.code)); alert('Speichern fehlgeschlagen: ' + (e.message || e.code)); return false; }
  }
  async _delete() {
    if (!this.flow.id) { this.dirty = false; return this._newFlow(); }
    if (!confirm(`Flow „${this.flow.name}“ wirklich löschen?`)) return;
    await this._hass.callWS({ type: 'flowbuilder/delete', flow_id: this.flow.id });
    this.dirty = false; await this._loadFlows();
    this._newFlow(); await this._showDash();
  }
  async _run() {
    if (this.dirty || !this.flow.id) { if (!(await this._save())) return; }
    const nodeId = this.sel && this.sel.kind === 'node' && isTrigger(this._node(this.sel.id).type) ? this.sel.id : undefined;
    const res = await this._hass.callWS({ type: 'flowbuilder/run', flow_id: this.flow.id, node_id: nodeId });
    this._status(res.started ? '▶ Gestartet' : 'Kein Auslöser zum Starten vorhanden');
  }

  /* ---------------- Live-Ereignisse ---------------- */
  _onEvent(d) {
    if (d.status === 'started' || d.status === 'finished') this._dashSoon();
    if (!this.flow || d.flow_id !== this.flow.id) return;
    if (d.status === 'finished') { this._clearLive(d.run); this._refreshRuns(); return; }
    if (d.status === 'start') {
      const cur = this._nodeElById(d.node_id); const ni0 = cur && cur.querySelector('.ni'); if (ni0) ni0.textContent = '';
      this._setLive(d.node_id, d.run, true); return;
    }
    this._setLive(d.node_id, d.run, false);
    const el = this._nodeElById(d.node_id);
    if (!el) return;
    el.classList.remove('ok', 'err');
    el.classList.add(d.status === 'done' ? 'ok' : 'err');
    const ni = el.querySelector('.ni');
    if (ni) ni.textContent = d.status === 'done' ? (d.info || '') : '⚠ ' + d.message;
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('ok', 'err'), 2500);
    if (d.status === 'done') this._flashEdges(d.node_id, d.ports || []);
    if (d.status === 'error') this._status('Fehler: ' + d.message);
  }
  /* Laufende Bausteine pulsieren, bis sie fertig sind (auch bei langen Pausen und Schleifen). */
  _nodeElById(id) {
    for (const el of this.$world.querySelectorAll('.node')) if (el.dataset.id === String(id)) return el;
    return null;
  }
  _setLive(nodeId, runId, on) {
    if (!this._live) this._live = new Map();
    const key = String(nodeId); const set = this._live.get(key) || new Set();
    if (on) set.add(String(runId)); else set.delete(String(runId));
    if (set.size) this._live.set(key, set); else this._live.delete(key);
    this._paintLive();
  }
  _clearLive(runId) {
    if (!this._live) return;
    for (const [k, set] of [...this._live]) { set.delete(String(runId)); if (!set.size) this._live.delete(k); }
    this._paintLive();
  }
  _paintLive() {
    for (const el of this.$world.querySelectorAll('.node')) el.classList.toggle('run', !!(this._live && this._live.has(el.dataset.id)));
  }
  _flashEdges(nodeId, ports) {
    if (!this._edgeLive) this._edgeLive = new Map();
    for (const e of this.flow.edges) {
      if (e.from !== nodeId || !ports.includes(e.fromPort)) continue;
      clearTimeout(this._edgeLive.get(e.id));
      this._edgeLive.set(e.id, setTimeout(() => { this._edgeLive.delete(e.id); this._paintEdges(); }, 1200));
    }
    this._paintEdges();
  }
  _paintEdges() {
    for (const p of this.$edges.querySelectorAll('path[data-eid]')) p.classList.toggle('live', !!(this._edgeLive && this._edgeLive.has(p.dataset.eid)));
  }
  /* Beim Öffnen eines Flows den Zustand bereits laufender Läufe übernehmen. */
  async _seedLive() {
    this._live = new Map();
    if (!this.flow || !this.flow.id) { this._paintLive(); return; }
    const id = this.flow.id;
    try {
      const ov = await this._hass.callWS({ type: 'flowbuilder/overview' });
      if (!this.flow || this.flow.id !== id) return;
      for (const run of (ov.find((o) => o.flow_id === id) || { running: [] }).running) {
        for (const n of run.nodes || []) { const set = this._live.get(n) || new Set(); set.add(String(run.id)); this._live.set(n, set); }
      }
    } catch (err) { /* Anzeige ist optional */ }
    this._paintLive();
  }
  async _refreshRuns() {
    if (!this.flow || !this.flow.id) return;
    this._runs = await this._hass.callWS({ type: 'flowbuilder/runs', flow_id: this.flow.id });
    this._renderLog();
  }
  _renderLog() {
    const wasOpen = this.$log.open;
    const label = (id) => { const n = this._node(id); return n ? typeDef(n.type).label : id; };
    this.$log.replaceChildren(h('summary', {}, `Letzte Läufe (${this._runs.length})`),
      ...this._runs.slice(0, 15).map((r) => {
        const t = r.trigger || {};
        return h('details', {},
          h('summary', {}, new Date(r.started).toLocaleTimeString(), ' · ',
            h('span', { class: r.status === 'ok' ? 'ok-t' : r.status === 'error' ? 'err-t' : '' }, r.status),
            t.entity_id ? ` · ${t.entity_id}${t.to != null ? ' → ' + t.to : ''}` : (t.platform ? ` · ${t.platform}` : '')),
          ...r.steps.map((s) => h('div', { class: s.status === 'error' ? 'err-t' : '' }, `${label(s.node)}: ${s.msg}`)),
          r.error ? h('div', { class: 'err-t' }, r.error) : null);
      }));
    this.$log.open = wasOpen;
  }

  /* ---------------- Shell ---------------- */
  _buildShell() {
    const root = this.shadowRoot;
    root.innerHTML = '';
    root.append(h('style', {}, STYLE));
    this.$name = h('input', { type: 'text', placeholder: 'Name des Flows', style: 'width:200px', onInput: () => this._markDirty() });
    this.$enabled = h('input', { type: 'checkbox', onChange: () => { this._markDirty(); } });
    this.$select = h('select', { class: 'hm', onChange: (e) => (e.target.value === '__new' ? this._newFlow() : this._openFlow(e.target.value)) });
    this.$status = h('span', { class: 'status' });
    this.$ver = h('span', { class: 'ver hm' });
    this.$ver2 = h('span', { class: 'ver' });
    this.$undo = h('button', { class: 'btn', title: 'Rückgängig (Strg+Z)', onClick: () => this._undo() }, h('ha-icon', { icon: 'mdi:undo' }));
    this.$redo = h('button', { class: 'btn', title: 'Wiederholen (Strg+Y)', onClick: () => this._redo() }, h('ha-icon', { icon: 'mdi:redo' }));
    this.$tpl = h('select', { class: 'hm', title: 'Mit einer Vorlage starten', onChange: (e) => { const k = e.target.value; e.target.value = ''; if (k) this._useTemplate(k); } },
      h('option', { value: '' }, 'Vorlage …'), ...Object.entries(TEMPLATES).map(([k, t]) => h('option', { value: k }, t.label)));
    this.$file = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onChange: (e) => this._import(e.target.files[0], e.target) });
    const header = h('header', {},
      this._menuBtn(),
      h('button', { class: 'btn back', title: 'Zurück zur Übersicht', onClick: () => this._showDash() }, h('ha-icon', { icon: 'mdi:view-dashboard-outline' }), h('span', { class: 'lbl' }, 'Übersicht')),
      h('h1', { class: 'hm' }, 'Flow Builder'), this.$ver, this.$select, this.$name,
      h('label', { class: 'switch' }, this.$enabled, 'Aktiv'), this.$undo, this.$redo, this.$tpl,
      h('button', { class: 'btn', title: 'Flow als Datei exportieren', onClick: () => this._export() }, h('ha-icon', { icon: 'mdi:export' })),
      h('button', { class: 'btn imp', title: 'Flow importieren – Dateityp: .json (Format „flowbuilder“). Klicken für Details und KI-Prompt', onClick: () => this._importDialog() }, h('ha-icon', { icon: 'mdi:import' }), h('span', { class: 'lbl' }, 'Import (.json)')), this.$file,
      h('span', { class: 'sp' }), this.$status,
      h('button', { class: 'btn', onClick: () => this._run() }, h('ha-icon', { icon: 'mdi:play' }), h('span', { class: 'lbl' }, 'Jetzt ausführen')),
      h('button', { class: 'btn primary', onClick: () => this._save() }, h('ha-icon', { icon: 'mdi:content-save' }), h('span', { class: 'lbl' }, 'Speichern')),
      h('button', { class: 'btn danger', onClick: () => this._delete() }, h('ha-icon', { icon: 'mdi:delete' })));
    this.$palette = h('div', { class: 'palette' });
    this.$world = h('div', { class: 'world' });
    this.$edges = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.$edges.setAttribute('class', 'edges');
    this.$world.append(this.$edges);
    this.$log = h('details', { class: 'log' });
    this.$empty = h('div', { class: 'empty' }, 'Ziehe links einen Baustein hierher – starte mit einem Auslöser (gelb).');
    this.$canvas = h('div', { class: 'canvas' }, this.$world, this.$empty,
      h('div', { class: 'hintbar' }, 'Verbinden: vom Kreis rechts am Baustein zum nächsten Baustein ziehen · Entf löscht'),
      this.$log,
      h('div', { class: 'zoom' },
        h('button', { class: 'btn', onClick: () => this._zoomBy(1.2) }, '+'),
        h('button', { class: 'btn', onClick: () => this._zoomBy(1 / 1.2) }, '−'),
        h('button', { class: 'btn', title: 'Alles anzeigen', onClick: () => this._fit() }, '⤢')));
    this.$inspector = h('div', { class: 'inspector' });
    this.$dash = h('div', { class: 'dash' });
    this.$fab = h('button', { class: 'fab', title: 'Baustein hinzufügen', onClick: () => this._mobilePanel(this.shadowRoot.querySelector('.app').classList.contains('pal-open') ? null : 'pal') }, h('ha-icon', { icon: 'mdi:plus' }), 'Baustein');
    this.$sheetx = h('button', { class: 'btn sheetx', title: 'Schließen', onClick: () => this._mobilePanel(null) }, h('ha-icon', { icon: 'mdi:close' }));
    root.append(h('div', { class: 'app dashview' }, h('div', { class: 'warn' }, '⚠️ Mit KI „vibe coded“ und nicht von Menschen geprüft – Nutzung auf eigene Gefahr. Keine sicherheitskritischen Abläufe damit bauen.'), header, this.$dash, h('div', { class: 'main' }, this.$palette, this.$canvas, this.$inspector, this.$fab, this.$sheetx)));
    this.shadowRoot.querySelector('.app').classList.toggle('narrow', !!this._narrow);
    this._buildPalette();
    this._bindCanvas();
    this._renderVersion();
  }

  _buildPalette() {
    const groups = [['trigger', 'Auslöser – wann?'], ['logic', 'Logik – wenn?'], ['action', 'Aktionen – was?']];
    for (const [cat, title] of groups) {
      this.$palette.append(h('h3', {}, title));
      for (const [key, d] of Object.entries(NODE_TYPES).filter(([, d]) => d.cat === cat)) {
        const item = h('div', { class: 'pitem', draggable: 'true', title: d.desc },
          h('div', { class: 'ic', style: `background:${d.color}` }, h('ha-icon', { icon: d.icon, style: '--mdc-icon-size:18px' })),
          h('span', { class: 't' }, d.label));
        item.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'copy'; });
        item.addEventListener('click', () => {
          const r = this.$canvas.getBoundingClientRect();
          const p = this._toWorld(r.left + r.width / 2 - 100 + Math.random() * 40, r.top + r.height / 2 - 40 + Math.random() * 40);
          this._addNode(key, p.x, p.y);
        });
        this.$palette.append(item);
      }
    }
  }

  /* ---------------- Canvas-Interaktion ---------------- */
  _toWorld(cx, cy) {
    const r = this.$canvas.getBoundingClientRect();
    return { x: (cx - r.left - this.pan.x) / this.zoom, y: (cy - r.top - this.pan.y) / this.zoom };
  }
  _applyView() {
    this.$world.style.transform = `translate(${this.pan.x}px,${this.pan.y}px) scale(${this.zoom})`;
    const c = this.$canvas.style;
    c.backgroundSize = `${24 * this.zoom}px ${24 * this.zoom}px`;
    c.backgroundPosition = `${this.pan.x}px ${this.pan.y}px`;
  }
  _zoomBy(f, cx, cy) {
    const r = this.$canvas.getBoundingClientRect();
    cx = cx ?? r.left + r.width / 2; cy = cy ?? r.top + r.height / 2;
    const nz = Math.min(2, Math.max(0.3, this.zoom * f));
    const k = nz / this.zoom;
    this.pan.x = (cx - r.left) - ((cx - r.left) - this.pan.x) * k;
    this.pan.y = (cy - r.top) - ((cy - r.top) - this.pan.y) * k;
    this.zoom = nz; this._applyView();
  }
  _fit() {
    const ns = this.flow.nodes;
    if (!ns.length) { this.pan = { x: 40, y: 40 }; this.zoom = 1; return this._applyView(); }
    const r = this.$canvas.getBoundingClientRect();
    const minX = Math.min(...ns.map((n) => n.x)), maxX = Math.max(...ns.map((n) => n.x + 230));
    const minY = Math.min(...ns.map((n) => n.y)), maxY = Math.max(...ns.map((n) => n.y + 160));
    this.zoom = Math.min(1, Math.max(0.3, Math.min((r.width - 80) / (maxX - minX), (r.height - 80) / (maxY - minY))));
    this.pan = { x: 40 - minX * this.zoom, y: 40 - minY * this.zoom };
    this._applyView();
  }
  _bindCanvas() {
    const cv = this.$canvas;
    cv.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    cv.addEventListener('drop', (e) => {
      e.preventDefault();
      const key = e.dataTransfer.getData('text/plain');
      if (!NODE_TYPES[key]) return;
      const p = this._toWorld(e.clientX, e.clientY);
      this._addNode(key, p.x - 115, p.y - 20);
    });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); this._zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY); }, { passive: false });
    // Zwei Finger: Zoomen und Verschieben
    const ptrs = new Map(); let pinch = null;
    const mid = () => { const [a, b] = [...ptrs.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    cv.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch') return; ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (ptrs.size === 2) pinch = mid(); });
    cv.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2 && pinch) {
        const m = mid();
        this.pan.x += m.x - pinch.x; this.pan.y += m.y - pinch.y;
        this._zoomBy(m.d / pinch.d, m.x, m.y);
        pinch = m; this._applyView();
      }
    });
    const lift = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; };
    cv.addEventListener('pointerup', lift); cv.addEventListener('pointercancel', lift);
    cv.addEventListener('pointerdown', (e) => {
      if (e.target !== cv && e.target !== this.$world && e.target !== this.$empty) return;
      this._select(null);
      const start = { x: e.clientX, y: e.clientY, px: this.pan.x, py: this.pan.y };
      cv.classList.add('panning');
      const move = (m) => { if (ptrs.size > 1) return; this.pan.x = start.px + m.clientX - start.x; this.pan.y = start.py + m.clientY - start.y; this._applyView(); };
      const up = () => { cv.classList.remove('panning'); document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  }
  _keydown(e) {
    const a = this.shadowRoot.activeElement;
    if (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName)) return;
    if (!this.isConnected || !this.offsetParent) return;
    const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? this._redo() : this._undo(); }
    else if (mod && k === 'y') { e.preventDefault(); this._redo(); }
    else if (mod && k === 'c' && this.sel && this.sel.kind === 'node') { this._clip = JSON.parse(JSON.stringify(this._node(this.sel.id))); }
    else if (mod && k === 'v' && this._clip) { e.preventDefault(); this._dup(this._clip); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel) { e.preventDefault(); this._deleteSelection(); }
  }

  /* ---------------- Modell-Operationen ---------------- */
  _node(id) { return this.flow.nodes.find((n) => n.id === id); }
  _addNode(key, x, y) {
    const d = NODE_TYPES[key];
    const node = { id: uid(), type: realType(key), x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10, config: d.defaults() };
    this.flow.nodes.push(node);
    this._markDirty(true); this._renderAll(); this._select({ kind: 'node', id: node.id });
  }
  _deleteSelection() {
    if (!this.sel) return;
    if (this.sel.kind === 'node') {
      this.flow.nodes = this.flow.nodes.filter((n) => n.id !== this.sel.id);
      this.flow.edges = this.flow.edges.filter((e) => e.from !== this.sel.id && e.to !== this.sel.id);
    } else this.flow.edges = this.flow.edges.filter((e) => e.id !== this.sel.id);
    this.sel = null; this._markDirty(true); this._renderAll();
  }
  /** Handy: unteres Blatt für Palette ('pal') oder Einstellungen ('insp'); null = schließen */
  _mobilePanel(which) {
    const app = this.shadowRoot.querySelector('.app');
    app.classList.toggle('pal-open', which === 'pal');
    app.classList.toggle('insp-open', which === 'insp');
  }
  _select(sel) {
    this.sel = sel;
    if (this._isMobile()) this._mobilePanel(sel ? 'insp' : (this.shadowRoot.querySelector('.app').classList.contains('pal-open') ? 'pal' : null));
    this.$world.querySelectorAll('.node').forEach((n) => n.classList.toggle('sel', !!sel && sel.kind === 'node' && n.dataset.id === sel.id));
    this._renderEdges(); this._renderInspector();
  }
  _connect(from, fromPort, to) {
    if (from === to) return;
    if (this.flow.edges.some((e) => e.from === from && e.fromPort === fromPort && e.to === to)) return;
    const target = this._node(to);
    if (!target || isTrigger(target.type)) return;
    this.flow.edges.push({ id: uid(), from, fromPort, to });
    this._markDirty(true); this._renderEdges();
  }
  /** Nach Konfigurationsänderung: Zusammenfassung und ggf. Ports aktualisieren. */
  _touch(node, structural = false) {
    this._markDirty();
    if (structural) {
      const valid = new Set(portsOf(node).map((p) => p.id));
      this.flow.edges = this.flow.edges.filter((e) => e.from !== node.id || valid.has(e.fromPort));
      this._renderNodes(); this._renderEdges();
      const el = this.$world.querySelector(`[data-id="${CSS.escape(String(node.id))}"]`); if (el && this.sel && this.sel.id === node.id) el.classList.add('sel');
    } else {
      const el = this.$world.querySelector(`[data-id="${CSS.escape(String(node.id))}"] .nb`);
      if (el) el.textContent = typeDef(node.type).summary(node.config);
    }
  }

  /* ---------------- Rendering ---------------- */
  _renderAll() { this._renderNodes(); this._renderEdges(); this._renderInspector(); this._applyView(); this.$empty.style.display = this.flow.nodes.length ? 'none' : ''; }
  _renderFlowSelect() {
    this.$select.replaceChildren(
      ...this.flows.map((f) => h('option', { value: f.id, ...(this.flow && this.flow.id === f.id ? { selected: true } : {}) }, (f.enabled ? '● ' : '○ ') + f.name)),
      ...(this.flow && !this.flow.id ? [h('option', { value: '', selected: true }, '(neu, nicht gespeichert)')] : []),
      h('option', { value: '__new' }, '＋ Neuer Flow'));
  }
  _renderNodes() {
    this.$world.querySelectorAll('.node').forEach((n) => n.remove());
    this.$empty.style.display = this.flow.nodes.length ? 'none' : '';
    for (const node of this.flow.nodes) this.$world.append(this._nodeEl(node));
    this._updateBadges();
    this._paintLive();
  }
  _nodeEl(node) {
    const d = typeDef(node.type);
    const el = h('div', { class: 'node' + (this.sel && this.sel.id === node.id ? ' sel' : ''), 'data-id': node.id, style: `left:${node.x}px;top:${node.y}px` });
    const head = h('div', { class: 'nh', style: `background:${d.color}` }, h('ha-icon', { icon: d.icon, style: '--mdc-icon-size:18px' }), d.label, h('span', { class: 'badge' }, '⚠'));
    head.addEventListener('pointerdown', (e) => this._dragNode(e, node, el));
    el.append(head, h('div', { class: 'nb' }, d.summary(node.config)), h('div', { class: 'ni' }));
    if (!isTrigger(node.type)) {
      const inDot = h('div', { class: 'dot in-dot', 'data-in': node.id });
      el.append(inDot);
    }
    const ports = h('div', { class: 'ports' });
    for (const p of portsOf(node)) {
      const dot = h('div', { class: 'dot', 'data-port': p.id });
      dot.addEventListener('pointerdown', (e) => this._dragEdge(e, node, p.id, dot));
      ports.append(h('div', { class: 'port' }, p.label, dot));
    }
    el.append(ports);
    el.addEventListener('pointerdown', (e) => { if (!e.target.closest('.nh') && !e.target.closest('.dot')) this._select({ kind: 'node', id: node.id }); });
    return el;
  }
  _dragNode(e, node, el) {
    e.preventDefault();
    this._select({ kind: 'node', id: node.id });
    const start = { x: e.clientX, y: e.clientY, nx: node.x, ny: node.y };
    let moved = false;
    const move = (m) => {
      moved = true;
      node.x = Math.round((start.nx + (m.clientX - start.x) / this.zoom) / 10) * 10;
      node.y = Math.round((start.ny + (m.clientY - start.y) / this.zoom) / 10) * 10;
      el.style.left = node.x + 'px'; el.style.top = node.y + 'px'; this._renderEdges();
    };
    const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); if (moved) this._markDirty(true); };
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
  }
  _dragEdge(e, node, port, dot) {
    e.preventDefault(); e.stopPropagation();
    const a = this._dotPos(dot);
    const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    tmp.setAttribute('class', 'tmp'); this.$edges.append(tmp);
    const move = (m) => {
      const p = this._toWorld(m.clientX, m.clientY);
      tmp.setAttribute('d', this._curve(a.x, a.y, p.x, p.y));
      this.$world.querySelectorAll('.in-dot').forEach((d) => d.classList.remove('hot'));
      const t = this._nodeAt(m.clientX, m.clientY);
      if (t && t.id !== node.id) { const d = t.el.querySelector('.in-dot'); if (d) d.classList.add('hot'); }
    };
    const up = (m) => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      tmp.remove(); this.$world.querySelectorAll('.in-dot').forEach((d) => d.classList.remove('hot'));
      const t = this._nodeAt(m.clientX, m.clientY);
      if (t) this._connect(node.id, port, t.id);
    };
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
  }
  _nodeAt(cx, cy) {
    for (const el of this.$world.querySelectorAll('.node')) {
      const r = el.getBoundingClientRect(); const pad = 14;
      if (cx >= r.left - pad && cx <= r.right + pad && cy >= r.top && cy <= r.bottom) return { id: el.dataset.id, el };
    }
    return null;
  }
  _dotPos(dot) {
    const w = this.$world.getBoundingClientRect(), r = dot.getBoundingClientRect();
    return { x: (r.left + r.width / 2 - w.left) / this.zoom, y: (r.top + r.height / 2 - w.top) / this.zoom };
  }
  _curve(x1, y1, x2, y2) {
    const dx = Math.max(50, Math.abs(x2 - x1) / 2);
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
  }
  _renderEdges() {
    this.$edges.replaceChildren();
    const ns = 'http://www.w3.org/2000/svg';
    for (const e of this.flow.edges) {
      const from = this.$world.querySelector(`[data-id="${CSS.escape(String(e.from))}"] [data-port="${CSS.escape(String(e.fromPort))}"]`);
      const to = this.$world.querySelector(`[data-id="${CSS.escape(String(e.to))}"] .in-dot`);
      if (!from || !to) continue;
      const a = this._dotPos(from), b = this._dotPos(to);
      const d = this._curve(a.x, a.y, b.x, b.y);
      const sel = this.sel && this.sel.kind === 'edge' && this.sel.id === e.id;
      const vis = document.createElementNS(ns, 'path'); vis.setAttribute('d', d); vis.dataset.eid = e.id;
      vis.setAttribute('class', [sel ? 'sel' : '', this._edgeLive && this._edgeLive.has(e.id) ? 'live' : ''].filter(Boolean).join(' '));
      const hit = document.createElementNS(ns, 'path'); hit.setAttribute('d', d); hit.setAttribute('class', 'hit');
      hit.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); this._select({ kind: 'edge', id: e.id }); });
      this.$edges.append(vis, hit);
    }
    this._updateBadges();
  }

  /* ---------------- Verlauf (Rückgängig/Wiederholen), Kopieren ---------------- */
  _snap() { return JSON.stringify({ nodes: this.flow.nodes, edges: this.flow.edges }); }
  _histReset() { clearTimeout(this._ht); this._hist = [this._snap()]; this._hpos = 0; this._updateUndo(); }
  _histPush() {
    clearTimeout(this._ht);
    if (!this.flow) return;
    const snap = this._snap();
    if (snap === this._hist[this._hpos]) return;
    this._hist = this._hist.slice(0, this._hpos + 1); this._hist.push(snap);
    if (this._hist.length > 100) this._hist.shift();
    this._hpos = this._hist.length - 1; this._updateUndo();
  }
  _updateUndo() {
    if (!this.$undo) return;
    this.$undo.disabled = this._hpos <= 0; this.$redo.disabled = this._hpos >= this._hist.length - 1;
  }
  _undo() { this._histPush(); if (this._hpos > 0) { this._hpos--; this._restore(); } }
  _redo() { clearTimeout(this._ht); if (this._hpos < this._hist.length - 1) { this._hpos++; this._restore(); } }
  _restore() {
    const st = JSON.parse(this._hist[this._hpos]);
    this.flow.nodes = st.nodes; this.flow.edges = st.edges;
    if (this.sel && !(this.sel.kind === 'node' ? this._node(this.sel.id) : this.flow.edges.some((e) => e.id === this.sel.id))) this.sel = null;
    this.dirty = true; this._renderAll(); this._status(); this._updateUndo();
  }
  _dup(src) {
    const n = JSON.parse(JSON.stringify(src));
    n.id = uid(); n.x += 40; n.y += 40;
    if (n.config.cases) n.config.cases.forEach((k) => { k.id = uid(); });
    this.flow.nodes.push(n);
    this._markDirty(true); this._renderAll(); this._select({ kind: 'node', id: n.id });
  }

  /* ---------------- Geräte-Modell für die Auswahl ---------------- */
  _deviceModel() {
    const hs = this._hass; const states = hs.states || {}; const ents = hs.entities || {}; const devs = hs.devices || {}; const areas = hs.areas || {};
    const name = (id) => (states[id] && states[id].attributes.friendly_name) || id;
    const cat = (id) => (ents[id] && ents[id].entity_category) || null;
    const byName = (a, b) => name(a).localeCompare(name(b), 'de');
    const sortE = (a, b) => (!!cat(a) - !!cat(b)) || byName(a, b);
    const byDev = {}; const orphan = [];
    for (const id of Object.keys(states)) {
      const reg = ents[id];
      if (reg && reg.hidden) continue;
      if (reg && reg.device_id && devs[reg.device_id]) (byDev[reg.device_id] = byDev[reg.device_id] || []).push(id); else orphan.push(id);
    }
    const devices = Object.entries(byDev).map(([did, list]) => {
      const d = devs[did];
      const aid = d.area_id || (list.map((i) => ents[i] && ents[i].area_id).find((a) => a && areas[a]));
      return { id: did, name: d.name_by_user || d.name || did, area: aid && areas[aid] ? areas[aid].name : '', entities: list.sort(sortE) };
    }).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    return { devices, orphan: orphan.sort(sortE), name, cat, all: Object.keys(states) };
  }

  /** Mögliche Zustände der Entitäten: [{value, label, special}] – leer, wenn es keine feste Liste gibt (z. B. Zahlen-Sensoren). */
  _possibleStates(ids) {
    const states = (this._hass && this._hass.states) || {};
    const regular = new Map(); const special = new Map();
    const add = (map, value, label) => { value = String(value); if (value && !map.has(value)) map.set(value, label || STATE_LABELS[value] || ''); };
    let any = false;
    for (const id of ids) {
      const st = states[id]; if (!st) continue;
      any = true;
      const dom = id.split('.')[0]; const a = st.attributes || {};
      if (dom === 'binary_sensor') {
        const bl = BINARY_LABELS[a.device_class];
        add(regular, 'on', bl && bl[0]); add(regular, 'off', bl && bl[1]);
      } else if (dom === 'climate') {
        add(regular, 'off'); (a.hvac_modes || ['heat', 'cool', 'auto']).forEach((m) => add(regular, m));
      } else if (Array.isArray(a.options) && a.options.length) {
        a.options.forEach((o) => add(regular, o, STATE_LABELS[o] && dom !== 'select' && dom !== 'input_select' ? STATE_LABELS[o] : ''));
      } else if (FIXED_STATES[dom]) {
        FIXED_STATES[dom].forEach((v) => add(regular, v));
      } else if (!isFinite(parseFloat(st.state)) && !['unavailable', 'unknown'].includes(st.state)) {
        add(regular, st.state);   // Text-Sensor: wenigstens der aktuelle Wert
      }
    }
    if (any) { add(special, 'unavailable'); add(special, 'unknown'); }
    const mapOut = (m, sp) => [...m].map(([value, label]) => ({ value, label, special: sp }));
    return [...mapOut(regular, false), ...mapOut(special, true)];
  }

  /* ---------------- Hinweise (Validierung) ---------------- */
  _issues(node) {
    const out = []; const c = node.config || {}; const t = node.type;
    const states = (this._hass && this._hass.states) || {}; const services = (this._hass && this._hass.services) || {};
    const known = (id) => !id || states[id];
    const hasIn = this.flow.edges.some((e) => e.to === node.id);
    const outs = (port) => this.flow.edges.some((e) => e.from === node.id && e.fromPort === port);
    if (isTrigger(t)) { if (!this.flow.edges.some((e) => e.from === node.id)) out.push('Noch nichts verbunden – der Auslöser startet keine Aktion'); }
    else if (!hasIn) out.push('Nicht verbunden – wird nie ausgeführt');
    if (t === 'trigger_state') {
      if (!(c.entities || []).length) out.push('Kein Gerät gewählt');
      (c.entities || []).filter((e) => !known(e)).forEach((e) => out.push(`Gerät „${e}“ existiert nicht`));
    }
    if (t === 'trigger_time' && !(c.weekdays || []).length) out.push('Kein Wochentag gewählt');
    if (t === 'split') {
      if (c.source !== 'template') { if (!c.entity_id) out.push('Kein Gerät gewählt'); else if (!known(c.entity_id)) out.push(`Gerät „${c.entity_id}“ existiert nicht`); }
      if (c.source === 'attribute' && !c.attribute) out.push('Attribut fehlt');
      if (c.source === 'template' && !c.template) out.push('Vorlage fehlt');
      if (!c.cases.length) out.push('Kein Fall definiert');
      portsOf(node).filter((p) => p.id !== 'else' && !outs(p.id)).forEach((p) => out.push(`Pfad „${p.label}“ ist nicht verbunden`));
    }
    if (t === 'wait_state') { if (!c.entity_id) out.push('Kein Gerät gewählt'); else if (!known(c.entity_id)) out.push(`Gerät „${c.entity_id}“ existiert nicht`); }
    if (t === 'action_service') {
      const [dom, svc] = String(c.service || '').split('.');
      if (!c.service) out.push('Kein Dienst gewählt');
      else if (!(services[dom] && services[dom][svc])) out.push(`Dienst „${c.service}“ existiert nicht`);
      if (/^homeassistant\./.test(c.service || '') && !(c.entities || []).length && !(c.areas || []).length && !(c.labels || []).length) out.push('Kein Gerät gewählt');
      (c.entities || []).filter((e) => !known(e)).forEach((e) => out.push(`Gerät „${e}“ existiert nicht`));
    }
    if (t === 'action_notify' && !c.message) out.push('Nachricht ist leer');
    if (t === 'trigger_event') {
      if (!c.event_type) out.push('Ereignistyp fehlt');
      if (typeof c.event_data === 'string' && c.event_data.trim()) { try { JSON.parse(c.event_data); } catch { out.push('Ereignisdaten sind kein gültiges JSON'); } }
    }
    if (t === 'repeat' && c.mode === 'items' && !c.items) out.push('Liste ist leer');
    if (t === 'loop_until') {
      const conds = c.conditions || [];
      if (!conds.length) out.push('Keine Abbruchbedingung – die Schleife läuft endlos');
      if (!outs('each')) out.push('Pfad „Jeder Durchlauf“ ist nicht verbunden');
      conds.forEach((k) => {
        const nm = k.label || LOOP_TYPES[k.type];
        if (k.type === 'state') {
          if (!k.entity) out.push(`„${nm}“: Kein Gerät gewählt`);
          else if (!known(k.entity)) out.push(`„${nm}“: Gerät „${k.entity}“ existiert nicht`);
          if (k.entity && !k.state) out.push(`„${nm}“: Zustand fehlt`);
        }
        if (k.type === 'template' && !k.template) out.push(`„${nm}“: Vorlage fehlt`);
        if (k.type === 'timeout' && !(k.seconds > 0)) out.push(`„${nm}“: Sekunden fehlen`);
        if (k.type === 'max' && !(k.count > 0)) out.push(`„${nm}“: Anzahl fehlt`);
      });
    }
    return out;
  }
  _updateIssues() {
    if (!this.$issues) return;
    const node = this._node(this.$issues.id); if (!node) return;
    const items = this._issues(node);
    this.$issues.el.replaceChildren(...items.map((i) => h('div', {}, '⚠ ' + i)));
    this.$issues.el.style.display = items.length ? '' : 'none';
  }
  _updateBadges() {
    this._updateIssues();
    if (!this.flow || !this.$world) return;
    for (const node of this.flow.nodes) {
      const b = this.$world.querySelector(`[data-id="${CSS.escape(String(node.id))}"] .badge`); if (!b) continue;
      const issues = this._issues(node);
      b.style.display = issues.length ? 'inline-block' : 'none'; b.title = issues.join('\n');
    }
  }


  /* ---------------- Dashboard (Übersicht) ---------------- */
  _setView(v) {
    this._view = v;
    const app = this.shadowRoot.querySelector('.app');
    if (app) app.classList.toggle('dashview', v === 'dash');
  }
  async _showDash() {
    if (this._view === 'editor' && !this._confirmDiscard()) return;
    this.dirty = false;
    this._setView('dash');
    await this._refreshDash();
  }
  _dashSoon() {
    if (this._view !== 'dash') return;
    clearTimeout(this._dt);
    this._dt = setTimeout(() => this._refreshDash(), 250);
  }
  async _refreshDash() {
    try {
      const [flows, ov] = await Promise.all([this._hass.callWS({ type: 'flowbuilder/flows' }), this._hass.callWS({ type: 'flowbuilder/overview' })]);
      this.flows = flows;
      this._ov = Object.fromEntries(ov.map((o) => [o.flow_id, o]));
      this._renderFlowSelect();
    } catch (e) { this._dashError = e.message || String(e); }
    this._renderDash();
  }
  _renderDash() {
    if (this._view !== 'dash') return;
    const ov = this._ov || {};
    const filter = this._dashFilter || 'all';
    const q = (this._dashQuery || '').toLowerCase();
    const st = (f) => ({ running: (ov[f.id] && ov[f.id].running.length) || 0, enabled: !!f.enabled });
    const counts = { all: this.flows.length, on: 0, off: 0, run: 0 };
    this.flows.forEach((f) => { const s = st(f); if (s.enabled) counts.on++; else counts.off++; if (s.running) counts.run++; });
    const shown = this.flows.filter((f) => {
      const s = st(f);
      if (q && !f.name.toLowerCase().includes(q)) return false;
      return filter === 'all' || (filter === 'on' && s.enabled) || (filter === 'off' && !s.enabled) || (filter === 'run' && s.running);
    });
    const tile = (key, label, n, cls) => h('button', { class: `tile ${cls} ${filter === key ? 'sel' : ''}`, 'data-filter': key, onClick: () => { this._dashFilter = key; this._renderDash(); } }, h('b', {}, String(n)), h('span', {}, label));
    const tpl = h('select', { title: 'Mit einer Vorlage starten', onChange: (e) => { const k = e.target.value; e.target.value = ''; if (k) this._useTemplate(k); } },
      h('option', { value: '' }, 'Vorlage …'), ...Object.entries(TEMPLATES).map(([k, t]) => h('option', { value: k }, t.label)));
    const search = h('input', { type: 'text', placeholder: 'Suchen …', class: 'dsearch', onInput: (e) => { this._dashQuery = e.target.value; this._renderDash(); const el = this.$dash.querySelector('.dsearch'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    search.value = this._dashQuery || '';
    const top = h('div', { class: 'dtop' },
      this._menuBtn(), h('h1', {}, 'Flow Builder'), this.$ver2, h('span', { class: 'sp' }), search, tpl,
      h('button', { class: 'btn', onClick: () => this._importDialog() }, h('ha-icon', { icon: 'mdi:import' }), h('span', { class: 'lbl' }, 'Import (.json)')),
      h('button', { class: 'btn primary', onClick: () => this._newFlow() }, h('ha-icon', { icon: 'mdi:plus' }), h('span', { class: 'lbl' }, 'Neuer Flow')));
    const tiles = h('div', { class: 'tiles' }, tile('all', 'Flows', counts.all, ''), tile('on', 'Aktiv', counts.on, 'on'), tile('off', 'Inaktiv', counts.off, 'off'), tile('run', 'Laufen gerade', counts.run, 'run'));
    const body = !this.flows.length
      ? h('div', { class: 'dempty' }, h('ha-icon', { icon: 'mdi:graph-outline' }), h('p', {}, 'Noch keine Flows. Lege mit „Neuer Flow“ los, wähle eine Vorlage oder importiere eine .json-Datei.'))
      : shown.length ? h('div', { class: 'cards' }, ...shown.map((f) => this._dashCard(f, ov[f.id])))
        : h('div', { class: 'dempty' }, h('p', {}, 'Keine Flows für diesen Filter.'));
    this.$dash.replaceChildren(...[top, tiles, this._dashError ? h('div', { class: 'err-t' }, this._dashError) : null, body].filter(Boolean));
  }
  _dashCard(f, o) {
    o = o || { running: [], waiting: 0, last: null };
    const run = o.running.length;
    const triggers = f.nodes.filter((n) => isTrigger(n.type)).map((n) => { const d = typeDef(n.type); return `${d.label}: ${d.summary ? d.summary(n.config) : ''}`; });
    const time = (iso) => new Date(iso).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const sw = h('input', { type: 'checkbox', title: f.enabled ? 'Deaktivieren' : 'Aktivieren', onChange: async (e) => {
      try { await this._hass.callWS({ type: 'flowbuilder/enable', flow_id: f.id, enabled: e.target.checked }); } catch (err) { alert('Fehler: ' + (err.message || err.code)); }
      this._refreshDash();
    } });
    sw.checked = !!f.enabled;
    const stat = h('div', { class: 'cstat' },
      h('span', { class: `chip ${f.enabled ? 'on' : 'off'}` }, f.enabled ? 'Aktiv' : 'Inaktiv'),
      run ? h('span', { class: 'chip run', title: o.running.map((r) => 'seit ' + time(r.started)).join(', ') }, `● läuft${run > 1 ? ` (${run}×)` : ''}`) : null,
      o.waiting ? h('span', { class: 'chip wait', title: 'Pausiert (Warten ab 30 Sek. übersteht Neustarts)' }, `⏳ ${o.waiting} wartend`) : null);
    const last = o.last ? h('div', { class: 'csub' }, 'Letzter Lauf: ', time(o.last.started), ' · ', h('span', { class: o.last.status === 'ok' ? 'ok-t' : o.last.status === 'error' ? 'err-t' : '' }, o.last.status)) : h('div', { class: 'csub' }, 'Noch nie gelaufen');
    return h('div', { class: `card ${run ? 'running' : ''} ${f.enabled ? '' : 'inactive'}`, 'data-flow': f.id },
      h('div', { class: 'chead' }, h('b', { class: 'cname' }, f.name), h('label', { class: 'switch', title: 'Aktiv' }, sw)),
      stat,
      h('div', { class: 'csub' }, triggers.length ? triggers.map((t) => h('div', {}, '⚡ ' + t)) : '⚠ Kein Auslöser'),
      h('div', { class: 'csub' }, `${f.nodes.length} Bausteine`),
      last,
      h('div', { class: 'cact' },
        h('button', { class: 'btn', onClick: () => this._openFlow(f.id) }, h('ha-icon', { icon: 'mdi:pencil' }), 'Bearbeiten'),
        h('button', { class: 'btn', title: 'Jetzt ausführen', onClick: async () => { await this._hass.callWS({ type: 'flowbuilder/run', flow_id: f.id }); } }, h('ha-icon', { icon: 'mdi:play' }))));
  }

  /* ---------------- Vorlagen, Export, Import ---------------- */
  _useTemplate(key) {
    if (!this._confirmDiscard()) return;
    const t = TEMPLATES[key]; const f = t.build();
    this.flow = { id: null, name: f.name, enabled: false, nodes: f.nodes, edges: f.edges };
    this.sel = null; this._afterFlowChange(); this._fit();
    this.dirty = true; this._status('Vorlage geladen – Geräte auswählen und speichern');
  }
  _export() {
    const data = { format: 'flowbuilder', version: 1, name: this.$name.value, nodes: this.flow.nodes, edges: this.flow.edges };
    const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: `${(this.$name.value || 'flow').replace(/[^\w-]+/g, '_')}.json` });
    this.shadowRoot.append(a); a.click(); a.remove();
  }
  async _import(file, input) {
    if (input) input.value = '';
    if (!file) return;
    if (!/\.json$/i.test(file.name) && file.type !== 'application/json') {
      return alert('Falscher Dateityp: „' + file.name + '“.\nDer Import erwartet eine .json-Datei (Text im JSON-Format, UTF-8).');
    }
    this._importText(await file.text());
  }
  /* Prüft und lädt einen Flow aus JSON-Text. Gibt true zurück, wenn importiert wurde. */
  _importText(text) {
    try {
      // KI-Antworten stehen oft in einem ```json … ```-Block
      const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
      const d = JSON.parse((fence ? fence[1] : text).replace(/^﻿/, '').trim());
      if (!d || typeof d !== 'object' || !Array.isArray(d.nodes)) throw new Error('Keine gültige Flow-Datei: das Feld „nodes“ (Liste) fehlt');
      if (d.edges != null && !Array.isArray(d.edges)) throw new Error('„edges“ muss eine Liste sein');
      const problems = [];
      const ids = new Set();
      for (const n of d.nodes) {
        if (!n || typeof n !== 'object') throw new Error('Ein Eintrag in „nodes“ ist kein Objekt');
        if (!NODE_TYPES[n.type] || NODE_TYPES[n.type].alias) throw new Error('Unbekannter Baustein: ' + n.type);
        n.id = String(n.id || uid());
        if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(n.id)) throw new Error('Ungültige Baustein-ID (erlaubt: Buchstaben, Ziffern, _ . : -): ' + n.id.slice(0, 40));
        if (ids.has(n.id)) throw new Error('Doppelte Baustein-ID: ' + n.id);
        ids.add(n.id);
        n.x = Number(n.x) || 0; n.y = Number(n.y) || 0;
        migrateLoop(n);
        n.config = { ...NODE_TYPES[n.type].defaults(), ...((n.config && typeof n.config === 'object') ? n.config : {}) };
      }
      const byId = Object.fromEntries(d.nodes.map((n) => [n.id, n]));
      const edges = (d.edges || []).map((e) => ({ id: String(e.id || uid()), from: String(e.from), fromPort: String(e.fromPort || 'out'), to: String(e.to) }));
      for (const e of edges) {
        if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(e.fromPort)) throw new Error('Ungültiger Ausgangsname: ' + e.fromPort.slice(0, 40));
        if (!byId[e.from] || !byId[e.to]) { problems.push(`Verbindung ${e.from} → ${e.to}: Baustein existiert nicht`); continue; }
        if (!portsOf(byId[e.from]).some((pt) => pt.id === e.fromPort)) {
          problems.push(`Verbindung ${e.from} → ${e.to}: Ausgang „${e.fromPort}“ gibt es bei „${NODE_TYPES[byId[e.from].type].label}“ nicht (möglich: ${portsOf(byId[e.from]).map((pt) => pt.id).join(', ') || 'keine'})`);
        }
      }
      if (problems.length) throw new Error(problems.slice(0, 6).join('\n') + (problems.length > 6 ? `\n… und ${problems.length - 6} weitere` : ''));
      if (!this._confirmDiscard()) return false;
      this.flow = { id: null, name: String(d.name || 'Import'), enabled: false, nodes: d.nodes, edges };
      this.sel = null; this._afterFlowChange(); this._fit();
      this.dirty = true; this._status('Importiert – Geräte prüfen und speichern');
      return true;
    } catch (e) {
      alert('Import fehlgeschlagen: ' + (e instanceof SyntaxError ? 'Das ist kein gültiges JSON (' + e.message + ')' : e.message));
      return false;
    }
  }
  /* Beschreibung des Formats für KI-Assistenten – wird aus den Bausteinen erzeugt */
  _aiPrompt() {
    const lines = Object.entries(NODE_TYPES).filter(([, d]) => !d.alias).map(([t, d]) => {
      const c = d.defaults();
      return `- "${t}" (${d.label}): ${d.desc || ''}\n  config-Standard: ${JSON.stringify(c)}\n  Ausgänge (fromPort): ${(d.ports ? d.ports(c) : [{ id: 'out' }]).map((x) => x.id).join(', ') || 'keine (Sackgasse)'}`;
    });
    return `Erzeuge einen Ablauf für die Home-Assistant-Integration „Flow Builder“ als JSON-Datei (Dateiendung .json, UTF-8, nur das JSON ausgeben).

Format:
{"format":"flowbuilder","version":1,"name":"Name des Ablaufs",
 "nodes":[{"id":"a","type":"trigger_state","x":40,"y":40,"config":{…}}],
 "edges":[{"from":"a","fromPort":"out","to":"b"}]}

Regeln:
- Jeder Ablauf beginnt mit einem Auslöser (type beginnt mit "trigger_"). Auslöser haben keinen Eingang.
- "id" ist je Baustein eindeutig. "x"/"y" sind Positionen auf der Fläche (Abstand ca. 300 px nach rechts, 150 px nach unten).
- Eine Verbindung geht von einem Ausgang ("fromPort") eines Bausteins zum Eingang des Bausteins "to". Mehrere Verbindungen vom selben Ausgang laufen parallel.
- "config" muss nur die Felder enthalten, die vom Standard abweichen.
- Beim Baustein "split" (Splitter) und "loop_until" (Schleife) hängen die Ausgänge von der config ab: jeder Eintrag in config.cases bzw. config.conditions hat eine "id", und genau diese id ist der Ausgang (fromPort). "split" hat zusätzlich "else", "loop_until" zusätzlich "each" und "done".
- Geräte werden als entity_id angegeben (z. B. "light.wohnzimmer"). Texte dürfen Home-Assistant-Vorlagen enthalten, z. B. {{ states('sensor.temp') }}.

Verfügbare Bausteine:
${lines.join('\n')}`;
  }
  _importDialog() {
    const close = () => ov.remove();
    const ta = h('textarea', { class: 'imp-text', rows: 6, placeholder: 'Oder JSON-Text hier einfügen (z. B. die Antwort der KI) …', spellcheck: 'false' });
    const msg = h('div', { class: 'hint' });
    const doText = () => { if (!ta.value.trim()) { msg.textContent = 'Bitte erst JSON einfügen oder eine Datei wählen.'; return; } if (this._importText(ta.value) !== false) close(); };
    const pick = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onChange: async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (!/\.json$/i.test(f.name) && f.type !== 'application/json') { msg.textContent = `„${f.name}“ ist keine .json-Datei.`; return; } if (this._importText(await f.text())) close(); } });
    const drop = h('div', { class: 'imp-drop', onClick: () => pick.click() }, h('ha-icon', { icon: 'mdi:file-upload-outline' }), h('b', {}, '.json-Datei hierher ziehen oder klicken'));
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', async (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (!f) return; if (!/\.json$/i.test(f.name)) { msg.textContent = `„${f.name}“ ist keine .json-Datei.`; return; } if (this._importText(await f.text())) close(); });
    const copy = h('button', { class: 'btn', onClick: async () => { try { await navigator.clipboard.writeText(this._aiPrompt()); msg.textContent = 'Prompt kopiert – in den KI-Chat einfügen und deinen Wunsch dazuschreiben.'; } catch { ta.value = this._aiPrompt(); msg.textContent = 'Kopieren nicht möglich – der Prompt steht im Textfeld.'; } } }, h('ha-icon', { icon: 'mdi:robot-outline' }), 'KI-Prompt kopieren');
    const ov = h('div', { class: 'overlay', onClick: (e) => { if (e.target === ov) close(); } },
      h('div', { class: 'dialog' },
        h('h2', {}, 'Flow importieren'),
        h('p', {}, 'Dateityp: ', h('b', {}, '.json'), ' (Textdatei im JSON-Format, UTF-8) mit dem Format „flowbuilder“ – so wie ihn „Exportieren“ erzeugt oder eine KI ihn schreibt.'),
        drop, pick, ta,
        h('p', { class: 'hint' }, 'Eine KI kennt das Format nicht von selbst: Mit „KI-Prompt kopieren“ bekommt sie alle Bausteine und Regeln. Importierte Abläufe sind zunächst ', h('b', {}, 'deaktiviert'), ' und müssen geprüft, mit echten Geräten verknüpft und gespeichert werden.'),
        msg,
        h('div', { class: 'row' }, copy, h('span', { class: 'sp' }), h('button', { class: 'btn', onClick: close }, 'Abbrechen'), h('button', { class: 'btn primary', onClick: doText }, 'Text importieren'))));
    this.shadowRoot.append(ov);
  }

  /* ---------------- Inspector ---------------- */
  _renderInspector() {
    const box = this.$inspector; box.replaceChildren(); this.$issues = null;
    if (!this.sel) { box.append(h('div', { class: 'empty' }, 'Wähle einen Baustein aus, um ihn zu konfigurieren.')); return; }
    if (this.sel.kind === 'edge') {
      box.append(h('h2', {}, 'Verbindung'), h('div', { class: 'desc' }, 'Diese Verbindung ausgewählt.'),
        h('button', { class: 'btn danger', onClick: () => this._deleteSelection() }, 'Verbindung löschen'));
      return;
    }
    const node = this._node(this.sel.id); if (!node) return;
    const d = typeDef(node.type);
    this.$issues = { el: h('div', { class: 'issues' }), id: node.id };
    this._updateIssues();
    box.append(h('h2', {}, d.label), h('div', { class: 'desc' }, d.desc), this.$issues.el,
      ...d.form(this._ui(node), node.config, node),
      h('div', { style: 'display:flex;gap:8px;margin-top:8px' },
        h('button', { class: 'btn', onClick: () => this._dup(node) }, h('ha-icon', { icon: 'mdi:content-copy' }), 'Duplizieren'),
        h('button', { class: 'btn danger', onClick: () => this._deleteSelection() }, h('ha-icon', { icon: 'mdi:delete' }), 'Löschen')));
  }

  _ui(node) {
    const self = this;
    const hass = () => self._hass;
    const field = (label, input, hint) => h('div', { class: 'field' }, h('label', {}, label), input, hint ? h('div', { class: 'hint' }, hint) : null);
    const dl = (id, items) => h('datalist', { id }, ...items.map(([v, l]) => h('option', { value: v }, l)));
    const entityList = () => Object.keys(hass().states).sort().map((id) => [id, hass().states[id].attributes.friendly_name || '']);
    let refreshers = [];
    const refreshAll = () => { refreshers = refreshers.filter((w) => w.isConnected); refreshers.forEach((w) => w._draw()); };
    /** Dropdown mit den möglichen Zuständen der Geräte (ents()); „Eigener Wert …“ ist die Ausnahme. */
    const stateCtl = (cfg, key, ents, o = {}) => {
      const wrap = h('div', { class: 'sc' });
      let custom = null;
      const changed = () => (o.onChange ? o.onChange() : self._touch(node));
      const draw = () => {
        const list = self._possibleStates(ents().filter(Boolean));
        const cur = String(cfg[key] ?? '');
        const text = () => h('input', { type: 'text', value: cur, placeholder: o.placeholder || 'Eigener Wert', onInput: (e) => { cfg[key] = e.target.value; changed(); } });
        wrap.replaceChildren();
        if (!list.length) { wrap.append(text()); return; }
        const known = cur === '' || list.some((x) => x.value === cur);
        const isCustom = custom === null ? !known : custom;
        const opt = (x) => h('option', { value: x.value }, x.label && x.label !== x.value ? `${x.label} (${x.value})` : x.value);
        const regular = list.filter((x) => !x.special); const special = list.filter((x) => x.special);
        const sel = h('select', { value: isCustom ? '__custom' : cur, onChange: (e) => {
          const v = e.target.value;
          if (v === '__custom') { custom = true; if (known) { cfg[key] = ''; changed(); } draw(); const i = wrap.querySelector('input'); if (i) i.focus(); }
          else { custom = false; cfg[key] = v; changed(); draw(); }
        } },
        o.optional ? h('option', { value: '' }, '— beliebig —') : (cur === '' ? h('option', { value: '', disabled: true }, '— Zustand wählen —') : null),
        h('optgroup', { label: 'Mögliche Zustände' }, ...regular.map(opt)),
        special.length ? h('optgroup', { label: 'Sonderzustände' }, ...special.map(opt)) : null,
        h('option', { value: '__custom' }, 'Eigener Wert …'));
        wrap.append(sel, ...(isCustom ? [text()] : []));
      };
      wrap._draw = draw; draw(); refreshers.push(wrap);
      return wrap;
    };
    const hasReg = () => !!(hass().devices && hass().entities && Object.keys(hass().devices).length);
    /** Zweistufige Auswahl: erst Gerät suchen, dann dessen Entitäten ankreuzen (oder Entität direkt suchen). */
    const picker = (label, c, key, multi) => {
      if (multi && !Array.isArray(c[key])) c[key] = [];
      const model = self._deviceModel(); const states = hass().states;
      const get = () => (multi ? c[key] : (c[key] ? [c[key]] : []));
      const set = (list) => { c[key] = multi ? list : (list[0] || ''); self._touch(node); drawChips(); drawEnts(); refreshAll(); };
      const toggle = (id, on) => { const rest = get().filter((x) => x !== id); set(on ? (multi ? [...rest, id] : [id]) : rest); };
      const chips = h('div', { class: 'chips' });
      const drawChips = () => chips.replaceChildren(...get().map((id) => h('span', { class: 'chip', title: id }, model.name(id),
        h('b', { onClick: () => set(get().filter((x) => x !== id)) }, '×'))));
      const input = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Gerät oder Entität suchen …' });
      const dd = h('div', { class: 'dd', style: 'display:none' });
      const panel = h('div', {});
      let current = null;
      const hide = () => { dd.style.display = 'none'; };
      const pick = (dev) => { current = dev; input.value = ''; hide(); drawEnts(); };
      const rel = (id) => { const n = model.name(id); const dn = current && current.name; return dn && n.startsWith(dn) && n.length > dn.length ? n.slice(dn.length).trim() : n; };
      function drawEnts() {
        panel.replaceChildren();
        if (!current) return;
        const prim = current.entities.filter((id) => !model.cat(id));
        const head = h('div', { class: 'eh' }, h('span', { style: 'flex:1' }, current.name + (current.area ? ' · ' + current.area : '')),
          multi ? h('button', { class: 'btn', title: 'Alle Haupt-Entitäten dieses Geräts', onClick: () => set([...new Set([...get(), ...prim])]) }, 'Alle') : null,
          h('button', { class: 'btn', title: 'Anderes Gerät wählen', onClick: () => { current = null; drawEnts(); input.focus(); } }, '×'));
        panel.append(h('div', { class: 'ents' }, head, ...current.entities.map((id) => {
          const on = get().includes(id); const tag = model.cat(id);
          const cb = h('input', { type: multi ? 'checkbox' : 'radio', name: 'pk' + key, ...(on ? { checked: true } : {}) });
          cb.addEventListener('change', () => toggle(id, cb.checked));
          return h('label', { class: 'row' }, cb, h('span', {}, rel(id) + (tag ? ` (${tag === 'diagnostic' ? 'Diagnose' : 'Konfiguration'})` : ''),
            h('small', {}, `${id} · ${states[id].state}`)));
        })));
      }
      const item = (title, sub, fn) => h('div', { class: 'it', onMousedown: (e) => e.preventDefault(), onClick: fn }, title, sub ? h('small', {}, sub) : null);
      const drawDD = () => {
        const q = input.value.trim().toLowerCase();
        const has = (...parts) => !q || parts.some((x) => String(x).toLowerCase().includes(q));
        const devs = model.devices.filter((d) => has(d.name, d.area) || d.entities.some((e) => has(e))).slice(0, 40);
        const none = { id: '__none', name: 'Ohne Gerät (Helfer, Gruppen, Vorlagen …)', area: '', entities: model.orphan };
        const rows = [];
        if (devs.length || (model.orphan.length && has(none.name))) rows.push(h('h4', {}, 'Geräte'));
        devs.forEach((d) => rows.push(item(d.name, `${d.area ? d.area + ' · ' : ''}${d.entities.length} Entitäten`, () => pick(d))));
        if (model.orphan.length && has(none.name, 'helfer', 'gruppe')) rows.push(item(none.name, `${model.orphan.length} Entitäten`, () => pick(none)));
        if (q.length >= 2) {
          const hits = model.all.filter((id) => id.toLowerCase().includes(q) || model.name(id).toLowerCase().includes(q)).slice(0, 12);
          if (hits.length) {
            rows.push(h('h4', {}, 'Einzelne Entitäten'));
            hits.forEach((id) => rows.push(item(model.name(id), id, () => { toggle(id, true); input.value = ''; hide(); })));
          }
        }
        dd.replaceChildren(...(rows.length ? rows : [h('div', { class: 'none' }, 'Nichts gefunden')]));
        dd.style.display = 'block';
      };
      let hideTimer = null;
      const show = () => { clearTimeout(hideTimer); drawDD(); };
      input.addEventListener('focus', show); input.addEventListener('input', show);
      input.addEventListener('blur', () => { clearTimeout(hideTimer); hideTimer = setTimeout(hide, 150); });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hide();
        if (e.key === 'Enter') { const v = input.value.trim(); if (states[v]) { toggle(v, true); input.value = ''; hide(); } }
      });
      drawChips();
      return field(label, h('div', { class: 'picker' }, chips, input, dd, panel));
    };
    const ui = {
      refresh: refreshAll,
      section: (text) => h('div', { class: 'sec' }, text),
      checkbox: (label, c, key, o = {}) => field('', h('label', { class: 'switch' },
        h('input', { type: 'checkbox', style: 'width:auto', ...(c[key] ? { checked: true } : {}), onChange: (e) => { c[key] = e.target.checked; self._touch(node); } }), label), o.hint),
      stateCtl,
      stateSelect: (label, c, key, ents, o = {}) => field(label, stateCtl(c, key, ents, o), o.hint),
      text: (label, c, key, o = {}) => field(label, h('input', { type: 'text', value: c[key] ?? '', placeholder: o.placeholder || '', onInput: (e) => { c[key] = e.target.value; self._touch(node); if (o.onChange) o.onChange(); } }), o.hint),
      textarea: (label, c, key, o = {}) => field(label, h('textarea', { rows: 3, value: c[key] ?? '', onInput: (e) => { c[key] = e.target.value; self._touch(node); } }), o.hint),
      number: (label, c, key, o = {}) => field(label, h('input', { type: 'number', value: c[key] ?? 0, min: o.min, onInput: (e) => { c[key] = e.target.value === '' ? 0 : Number(e.target.value); self._touch(node); } }), o.hint),
      time: (label, c, key) => field(label, h('input', { type: 'time', step: 1, value: c[key] || '00:00:00', onInput: (e) => { c[key] = e.target.value.length === 5 ? e.target.value + ':00' : e.target.value; self._touch(node); } })),
      select: (label, c, key, opts, after) => field(label, h('select', { value: c[key], onChange: (e) => { c[key] = e.target.value; self._touch(node, !!after); if (after) self._renderInspector(); } }, ...opts.map(([v, l]) => h('option', { value: v }, l)))),
      weekdays: (label, c, key) => {
        const wrap = h('div', { class: 'days' });
        DAYS.forEach((name, i) => {
          const b = h('span', { class: 'day' + (c[key].includes(i) ? ' on' : '') }, name);
          b.addEventListener('click', () => { const s = new Set(c[key]); s.has(i) ? s.delete(i) : s.add(i); c[key] = [...s].sort(); b.classList.toggle('on'); self._touch(node); });
          wrap.append(b);
        });
        return field(label, wrap);
      },
      entityFlat: (label, c, key) => {
        const id = 'dl' + uid();
        return field(label, h('div', {}, dl(id, entityList()), h('input', { type: 'text', list: id, value: c[key] || '', placeholder: 'z. B. light.wohnzimmer', onInput: (e) => { c[key] = e.target.value.trim(); self._touch(node); } })));
      },
      entity: (label, c, key) => (hasReg() ? picker(label, c, key, false) : ui.entityFlat(label, c, key)),
      entities: (label, c, key) => (hasReg() ? picker(label, c, key, true) : ui.entitiesFlat(label, c, key)),
      entitiesFlat: (label, c, key) => {
        if (!Array.isArray(c[key])) c[key] = [];
        const id = 'dl' + uid();
        const chips = h('div', { class: 'chips' });
        const draw = () => chips.replaceChildren(...c[key].map((en) => h('span', { class: 'chip', title: (hass().states[en] || { attributes: {} }).attributes.friendly_name || '' }, en,
          h('b', { onClick: () => { c[key] = c[key].filter((x) => x !== en); draw(); self._touch(node); } }, '×'))));
        const input = h('input', { type: 'text', list: id, placeholder: 'Gerät suchen und auswählen …' });
        const add = () => { const v = input.value.trim(); if (v && !c[key].includes(v)) { c[key] = [...c[key], v]; draw(); self._touch(node); } input.value = ''; };
        input.addEventListener('change', add);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
        draw();
        return field(label, h('div', {}, chips, dl(id, entityList()), input));
      },
      ids: (label, c, key, source) => {
        if (!Array.isArray(c[key])) c[key] = [];
        const reg = hass()[source] || {};
        const items = Object.entries(reg).map(([id, o]) => [id, o.name || o.label || id]);
        if (!items.length) return document.createComment('keine ' + source);
        const id = 'dl' + uid(); const chips = h('div', { class: 'chips' });
        const nameOf = (v) => (reg[v] && (reg[v].name || reg[v].label)) || v;
        const draw = () => chips.replaceChildren(...c[key].map((v) => h('span', { class: 'chip' }, nameOf(v),
          h('b', { onClick: () => { c[key] = c[key].filter((x) => x !== v); draw(); self._touch(node); } }, '×'))));
        const input = h('input', { type: 'text', list: id, placeholder: 'Auswählen …' });
        const add = () => {
          const typed = input.value.trim().toLowerCase();
          const hit = items.find(([i, n]) => i.toLowerCase() === typed || String(n).toLowerCase() === typed);
          if (hit && !c[key].includes(hit[0])) { c[key] = [...c[key], hit[0]]; draw(); self._touch(node); }
          input.value = '';
        };
        input.addEventListener('change', add); input.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
        draw();
        return field(label, h('div', {}, chips, dl(id, items.map(([i, n]) => [n, i])), input));
      },
      service: (label, c, key) => {
        const id = 'dl' + uid();
        const items = []; const sv = hass().services || {};
        for (const dom of Object.keys(sv).sort()) for (const s of Object.keys(sv[dom]).sort()) items.push([`${dom}.${s}`, sv[dom][s].name || '']);
        return field(label, h('div', {}, dl(id, items), h('input', { type: 'text', list: id, value: c[key] || '', placeholder: 'light.turn_on', onInput: (e) => { c[key] = e.target.value.trim(); self._touch(node); } })),
          'Tipp: homeassistant.turn_on funktioniert für fast alle Geräte');
      },
      notifyService: (label, c, key) => {
        const sv = hass().services || {};
        const opts = [['persistent_notification.create', 'Hinweis in Home Assistant']];
        for (const s of Object.keys(sv.notify || {}).sort()) opts.push([`notify.${s}`, `notify.${s}`]);
        return field(label, h('select', { value: c[key], onChange: (e) => { c[key] = e.target.value; self._touch(node); } }, ...opts.map(([v, l]) => h('option', { value: v }, l))));
      },
      json: (label, c, key, o = {}) => {
        const ta = h('textarea', { rows: 4, value: Object.keys(c[key] || {}).length ? JSON.stringify(c[key], null, 2) : '', placeholder: '{ }', style: 'font-family:monospace' });
        ta.addEventListener('input', () => {
          if (!ta.value.trim()) { c[key] = {}; ta.classList.remove('bad'); return self._touch(node); }
          try { const v = JSON.parse(ta.value); if (typeof v !== 'object' || Array.isArray(v)) throw 0; c[key] = v; ta.classList.remove('bad'); self._touch(node); } catch { ta.classList.add('bad'); }
        });
        return field(label, ta, o.hint);
      },
      loopForm: (c, node) => {
        if (!Array.isArray(c.conditions)) c.conditions = [];
        const list = h('div', {});
        const mkCond = (type) => ({ id: uid(), type, label: LOOP_DEFAULT_LABELS[type], ...(type === 'state' ? { entity: '', state: '' } : {}), ...(type === 'template' ? { template: '' } : {}), ...(type === 'timeout' ? { seconds: 60 } : {}), ...(type === 'max' ? { count: 10 } : {}) });
        const redraw = () => list.replaceChildren(...c.conditions.map((k, i) => h('div', { class: 'case' },
          h('div', { class: 'row' },
            h('input', { type: 'text', value: k.label || '', placeholder: 'Name des Ausgangs', onInput: (e) => { k.label = e.target.value; self._touch(node, true); } }),
            h('button', { class: 'btn danger', title: 'Bedingung entfernen', onClick: () => { c.conditions.splice(i, 1); self._touch(node, true); redraw(); } }, '×')),
          h('select', { style: 'margin-bottom:8px', value: k.type, onChange: (e) => {
            const old = k.type; k.type = e.target.value;
            if (!k.label || k.label === LOOP_DEFAULT_LABELS[old]) k.label = LOOP_DEFAULT_LABELS[k.type];
            Object.assign(k, { ...mkCond(k.type), id: k.id, label: k.label });
            self._touch(node, true); redraw();
          } }, ...Object.entries(LOOP_TYPES).map(([v, l]) => h('option', { value: v }, l))),
          k.type === 'retrigger' ? h('div', { class: 'hint' }, 'Der Auslöser dieses Flows löst erneut aus.') : null,
          k.type === 'state' ? [ui.entity('Gerät', k, 'entity'), ui.stateSelect('Zustand', k, 'state', () => [k.entity])] : null,
          k.type === 'template' ? ui.textarea('Vorlage', k, 'template', { hint: "z. B. is_state('binary_sensor.tuer', 'off') – wird vor jedem Durchlauf geprüft" }) : null,
          k.type === 'timeout' ? ui.number('Nach … Sekunden insgesamt', k, 'seconds', { min: 1 }) : null,
          k.type === 'max' ? ui.number('Nach … Durchläufen', k, 'count', { min: 1 }) : null)));
        redraw();
        const adder = h('select', { onChange: (e) => {
          const t = e.target.value; e.target.value = '';
          if (!t) return;
          c.conditions.push(mkCond(t)); self._touch(node, true); redraw();
        } }, h('option', { value: '' }, '＋ Abbruchbedingung hinzufügen …'), ...Object.entries(LOOP_TYPES).map(([v, l]) => h('option', { value: v }, l)));
        return [
          ui.number('Pause zwischen den Durchläufen (Sek.)', c, 'interval_seconds', { min: 1, hint: 'Der erste Durchlauf startet sofort.' }),
          ui.section('Beenden, sobald … (je Bedingung ein eigener Ausgang)'),
          list, h('div', { class: 'field' }, adder,
            h('div', { class: 'hint' }, 'Jede Bedingung bekommt rechts am Baustein einen eigenen Ausgang „↳ Name“. So kann z. B. „Auslöser erneut“ einfach enden, während „Bewegung“ einen Alarm auslöst. Ohne Verbindung endet der Ablauf dort still.')),
          ui.section('Verhalten beim Beenden'),
          ui.checkbox('laufenden Durchlauf sofort abbrechen', c, 'interrupt', { hint: 'Sonst wird der aktuelle Durchlauf noch zu Ende geführt.' }),
          ui.checkbox('Ausgang „Danach (immer)“ auch bei erneutem Auslöser ausführen', c, 'done_on_retrigger', { hint: 'Aus: Bei einem Neustart des Flows läuft „Danach (immer)“ nicht (sonst könnte es mit dem neuen Lauf kollidieren). Die benannten Ausgänge laufen immer.' }),
        ];
      },
      splitForm: (c, node) => {
        const out = [
          ui.select('Worauf soll reagiert werden?', c, 'source', [['state', 'Zustand eines Geräts (z. B. Sensorwert)'], ['attribute', 'Attribut eines Geräts'], ['template', 'Eigene Vorlage (Template)']], true),
        ];
        if (c.source !== 'template') out.push(ui.entity('Gerät / Sensor', c, 'entity_id'));
        if (c.source === 'attribute') out.push(ui.text('Attribut', c, 'attribute', { hint: 'z. B. temperature, brightness, battery' }));
        if (c.source === 'template') out.push(ui.textarea('Vorlage', c, 'template', { hint: 'z. B. {{ states("sensor.temp") }}' }));
        out.push(ui.select('Wenn mehrere Fälle passen', c, 'mode', [['first', 'Nur den ersten nehmen'], ['all', 'Alle passenden parallel']]));
        const list = h('div', {});
        const redraw = () => {
          list.replaceChildren(...c.cases.map((k, i) => h('div', { class: 'case' },
            h('div', { class: 'row' },
              h('input', { type: 'text', value: k.label, placeholder: 'Name des Pfads', onInput: (e) => { k.label = e.target.value; self._touch(node, true); } }),
              h('button', { class: 'btn danger', title: 'Fall entfernen', onClick: () => { c.cases.splice(i, 1); self._touch(node, true); redraw(); } }, '×')),
            h('div', { class: 'row' },
              h('select', { value: k.op, onChange: (e) => { k.op = e.target.value; self._touch(node, true); redraw(); } }, ...OPS.map(([v, l]) => h('option', { value: v }, l))),
              ['eq', 'ne'].includes(k.op) && c.source === 'state'
                ? ui.stateCtl(k, 'value', () => [c.entity_id], { placeholder: 'Wert', onChange: () => self._touch(node, true) })
                : h('input', { type: 'text', value: k.value, placeholder: 'Wert', onInput: (e) => { k.value = e.target.value; self._touch(node, true); } }),
              k.op === 'between' ? h('input', { type: 'text', value: k.value2 || '', placeholder: 'bis', onInput: (e) => { k.value2 = e.target.value; self._touch(node, true); } }) : null))));
        };
        redraw();
        out.push(h('div', { class: 'field' }, h('label', {}, 'Fälle (je ein Ausgang)'), list,
          h('button', { class: 'btn', onClick: () => { c.cases.push({ id: uid(), label: `Fall ${c.cases.length + 1}`, op: 'eq', value: '', value2: '' }); self._touch(node, true); redraw(); } }, '＋ Fall hinzufügen'),
          h('div', { class: 'hint' }, 'Trifft kein Fall zu, läuft der Pfad „Sonst“.')));
        return out;
      },
    };
    return ui;
  }
}

customElements.define('flowbuilder-panel', FlowBuilderPanel);
