/* Flow Builder – grafischer Drag-&-Drop-Editor (ohne Build-Schritt, reines Web Component) */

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
    desc: 'Startet, wenn ein Gerät oder Sensor seinen Zustand wechselt',
    defaults: () => ({ entities: [], from: '', to: '', for_seconds: 0 }),
    summary: (c) => (c.entities.length ? c.entities.join(', ') : 'Gerät wählen …') +
      (c.to ? ` → ${c.to}` : '') + (c.for_seconds > 0 ? ` (${c.for_seconds}s)` : ''),
    form: (u, c) => [
      u.entities('Geräte / Sensoren', c, 'entities'),
      u.text('Von Zustand (optional)', c, 'from', { hint: 'leer = beliebig' }),
      u.text('Zu Zustand (optional)', c, 'to', { hint: 'z. B. on, off, home, open' }),
      u.number('Zustand halten für … Sekunden', c, 'for_seconds', { hint: '0 = sofort auslösen' }),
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
    form: (u, c) => [u.text('Dauer', c, 'amount', { hint: 'Zahl oder Vorlage' }), u.select('Einheit', c, 'unit', [['seconds', 'Sekunden'], ['minutes', 'Minuten'], ['hours', 'Stunden']])],
  },
  wait_state: {
    cat: 'logic', label: 'Auf Zustand warten', icon: 'mdi:timer-sand-complete', color: '#8b5cf6',
    desc: 'Wartet, bis ein Gerät einen Zustand erreicht (mit Zeitlimit)',
    defaults: () => ({ entity_id: '', to: 'off', timeout_seconds: 300 }),
    ports: () => [{ id: 'out', label: 'Erreicht' }, { id: 'timeout', label: 'Zeit um' }],
    summary: (c) => `${c.entity_id || '…'} = ${c.to}`,
    form: (u, c) => [u.entity('Gerät', c, 'entity_id'), u.text('Zustand', c, 'to'), u.number('Zeitlimit (Sek., 0 = unendlich)', c, 'timeout_seconds')],
  },
  set_var: {
    cat: 'logic', label: 'Variable setzen', icon: 'mdi:variable', color: '#8b5cf6',
    desc: 'Merkt sich einen Wert für nachfolgende Schritte',
    defaults: () => ({ name: 'wert', value: '' }),
    summary: (c) => `${c.name} = ${c.value}`,
    form: (u, c) => [u.text('Name', c, 'name'), u.textarea('Wert (Vorlage möglich)', c, 'value', { hint: 'z. B. {{ states("sensor.temp") }}' })],
  },

  action_service: {
    cat: 'action', label: 'Gerät steuern', icon: 'mdi:lightbulb-on-outline', color: '#10b981',
    desc: 'Ruft einen beliebigen Home-Assistant-Dienst auf',
    defaults: () => ({ service: 'homeassistant.turn_on', entities: [], data: {} }),
    summary: (c) => `${c.service || '…'}${c.entities.length ? ` → ${c.entities.join(', ')}` : ''}`,
    form: (u, c) => [
      u.service('Dienst', c, 'service'),
      u.entities('Geräte', c, 'entities'),
      u.json('Zusätzliche Daten (JSON)', c, 'data', { hint: 'z. B. {"brightness_pct": 40}' }),
    ],
  },
  on: { alias: 'action_service', cat: 'action', label: 'Einschalten', icon: 'mdi:toggle-switch', color: '#10b981', desc: 'Schaltet Geräte ein',
    defaults: () => ({ service: 'homeassistant.turn_on', entities: [], data: {} }) },
  off: { alias: 'action_service', cat: 'action', label: 'Ausschalten', icon: 'mdi:toggle-switch-off-outline', color: '#10b981', desc: 'Schaltet Geräte aus',
    defaults: () => ({ service: 'homeassistant.turn_off', entities: [], data: {} }) },
  toggle: { alias: 'action_service', cat: 'action', label: 'Umschalten', icon: 'mdi:swap-horizontal', color: '#10b981', desc: 'Wechselt zwischen an und aus',
    defaults: () => ({ service: 'homeassistant.toggle', entities: [], data: {} }) },
  action_notify: {
    cat: 'action', label: 'Benachrichtigung', icon: 'mdi:bell-ring-outline', color: '#10b981',
    desc: 'Sendet eine Nachricht (Handy-App, Telegram, …)',
    defaults: () => ({ service: 'persistent_notification.create', title: '', message: 'Hallo!' }),
    summary: (c) => c.message || '…',
    form: (u, c) => [u.notifyService('Ziel', c, 'service'), u.text('Titel (optional)', c, 'title'), u.textarea('Nachricht', c, 'message', { hint: 'Vorlagen möglich: {{ trigger.to_state.state }}' })],
  },
};
// Aliase (Palette-Einträge, die auf einen echten Typ zeigen)
const realType = (key) => NODE_TYPES[key].alias || key;
const typeDef = (type) => NODE_TYPES[type];
const portsOf = (node) => { const d = typeDef(node.type); return d.ports ? d.ports(node.config) : ONE; };
const isTrigger = (type) => type.startsWith('trigger_');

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
.node.run{box-shadow:0 0 0 4px rgba(245,158,11,.5)}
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
.bad{border-color:#e53935!important}
.empty{color:var(--fb-sub);text-align:center;margin-top:40px;font-size:14px}
.zoom{position:absolute;right:12px;bottom:12px;display:flex;flex-direction:column;gap:4px}
.zoom .btn{padding:4px 10px;justify-content:center}
.log{position:absolute;left:12px;bottom:12px;max-width:420px;max-height:45%;overflow:auto;background:var(--fb-card);border:1px solid var(--fb-line);border-radius:10px;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.15)}
.log summary{padding:6px 10px;cursor:pointer;font-weight:500}
.log div{padding:3px 10px;border-top:1px solid var(--fb-line)}
.ok-t{color:#10b981}.err-t{color:#e53935}
.warn{background:#fff3cd;color:#664d03;border-bottom:1px solid #ffe69c;padding:4px 12px;font-size:12px}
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
  set narrow(_) {} set route(_) {} set panel(_) {}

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
    if (this.flows.length) this._openFlow(this.flows[0].id); else this._newFlow();
  }

  /* ---------------- Daten ---------------- */
  async _loadFlows() {
    this.flows = await this._hass.callWS({ type: 'flowbuilder/flows' });
    this._renderFlowSelect();
  }
  _newFlow() {
    if (!this._confirmDiscard()) return;
    this.flow = { id: null, name: 'Neuer Flow', enabled: false, nodes: [], edges: [] };
    this.sel = null; this.dirty = false;
    this._afterFlowChange();
  }
  _openFlow(id) {
    if (!this._confirmDiscard()) { this._renderFlowSelect(); return; }
    this.flow = JSON.parse(JSON.stringify(this.flows.find((f) => f.id === id)));
    this.sel = null; this.dirty = false;
    this._afterFlowChange();
    this._fit();
  }
  _confirmDiscard() { return !this.dirty || confirm('Ungespeicherte Änderungen verwerfen?'); }
  _afterFlowChange() {
    this.$name.value = this.flow.name;
    this.$enabled.checked = this.flow.enabled;
    this._renderFlowSelect(); this._renderAll(); this._status();
  }
  _markDirty() { this.dirty = true; this._status(); }
  _status(text) {
    const noTrig = this.flow && this.flow.nodes.length && !this.flow.nodes.some((n) => isTrigger(n.type));
    this.$status.textContent = text || (this.dirty ? '● Ungespeichert' : (noTrig ? '⚠ Kein Auslöser im Flow' : (this.flow && this.flow.id ? 'Gespeichert' : '')));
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
    if (this.flows.length) this._openFlow(this.flows[0].id); else this._newFlow();
  }
  async _run() {
    if (this.dirty || !this.flow.id) { if (!(await this._save())) return; }
    const nodeId = this.sel && this.sel.kind === 'node' && isTrigger(this._node(this.sel.id).type) ? this.sel.id : undefined;
    const res = await this._hass.callWS({ type: 'flowbuilder/run', flow_id: this.flow.id, node_id: nodeId });
    this._status(res.started ? '▶ Gestartet' : 'Kein Auslöser zum Starten vorhanden');
  }

  /* ---------------- Live-Ereignisse ---------------- */
  _onEvent(d) {
    if (!this.flow || d.flow_id !== this.flow.id) return;
    if (d.status === 'finished') { this._refreshRuns(); return; }
    const el = this.$world.querySelector(`[data-id="${d.node_id}"]`);
    if (!el) return;
    el.classList.remove('run', 'ok', 'err');
    el.classList.add({ start: 'run', done: 'ok', error: 'err' }[d.status]);
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('run', 'ok', 'err'), d.status === 'start' ? 60000 : 2500);
    if (d.status === 'error') this._status('Fehler: ' + d.message);
  }
  async _refreshRuns() {
    if (!this.flow || !this.flow.id) return;
    this._runs = await this._hass.callWS({ type: 'flowbuilder/runs', flow_id: this.flow.id });
    this._renderLog();
  }
  _renderLog() {
    const wasOpen = this.$log.open;
    this.$log.replaceChildren(h('summary', {}, `Letzte Läufe (${this._runs.length})`),
      ...this._runs.slice(0, 15).map((r) => {
        const err = r.steps.find((s) => s.status === 'error');
        return h('div', {}, new Date(r.started).toLocaleTimeString(), ' · ',
          h('span', { class: r.status === 'ok' ? 'ok-t' : r.status === 'error' ? 'err-t' : '' }, r.status),
          ` · ${r.steps.length} Schritte`, err ? ` · ${err.msg}` : '');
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
    this.$select = h('select', { onChange: (e) => (e.target.value === '__new' ? this._newFlow() : this._openFlow(e.target.value)) });
    this.$status = h('span', { class: 'status' });
    const header = h('header', {},
      h('h1', {}, 'Flow Builder'), this.$select, this.$name,
      h('label', { class: 'switch' }, this.$enabled, 'Aktiv'),
      h('span', { class: 'sp' }), this.$status,
      h('button', { class: 'btn', onClick: () => this._run() }, h('ha-icon', { icon: 'mdi:play' }), 'Jetzt ausführen'),
      h('button', { class: 'btn primary', onClick: () => this._save() }, h('ha-icon', { icon: 'mdi:content-save' }), 'Speichern'),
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
    root.append(h('div', { class: 'app' }, h('div', { class: 'warn' }, '⚠️ Mit KI „vibe coded“ und nicht von Menschen geprüft – Nutzung auf eigene Gefahr. Keine sicherheitskritischen Abläufe damit bauen.'), header, h('div', { class: 'main' }, this.$palette, this.$canvas, this.$inspector)));
    this._buildPalette();
    this._bindCanvas();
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
    cv.addEventListener('pointerdown', (e) => {
      if (e.target !== cv && e.target !== this.$world && e.target !== this.$empty) return;
      this._select(null);
      const start = { x: e.clientX, y: e.clientY, px: this.pan.x, py: this.pan.y };
      cv.classList.add('panning');
      const move = (m) => { this.pan.x = start.px + m.clientX - start.x; this.pan.y = start.py + m.clientY - start.y; this._applyView(); };
      const up = () => { cv.classList.remove('panning'); document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  }
  _keydown(e) {
    const a = this.shadowRoot.activeElement;
    if (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName)) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel) { e.preventDefault(); this._deleteSelection(); }
  }

  /* ---------------- Modell-Operationen ---------------- */
  _node(id) { return this.flow.nodes.find((n) => n.id === id); }
  _addNode(key, x, y) {
    const d = NODE_TYPES[key];
    const node = { id: uid(), type: realType(key), x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10, config: d.defaults() };
    this.flow.nodes.push(node);
    this._markDirty(); this._renderAll(); this._select({ kind: 'node', id: node.id });
  }
  _deleteSelection() {
    if (!this.sel) return;
    if (this.sel.kind === 'node') {
      this.flow.nodes = this.flow.nodes.filter((n) => n.id !== this.sel.id);
      this.flow.edges = this.flow.edges.filter((e) => e.from !== this.sel.id && e.to !== this.sel.id);
    } else this.flow.edges = this.flow.edges.filter((e) => e.id !== this.sel.id);
    this.sel = null; this._markDirty(); this._renderAll();
  }
  _select(sel) {
    this.sel = sel;
    this.$world.querySelectorAll('.node').forEach((n) => n.classList.toggle('sel', !!sel && sel.kind === 'node' && n.dataset.id === sel.id));
    this._renderEdges(); this._renderInspector();
  }
  _connect(from, fromPort, to) {
    if (from === to) return;
    if (this.flow.edges.some((e) => e.from === from && e.fromPort === fromPort && e.to === to)) return;
    const target = this._node(to);
    if (!target || isTrigger(target.type)) return;
    this.flow.edges.push({ id: uid(), from, fromPort, to });
    this._markDirty(); this._renderEdges();
  }
  /** Nach Konfigurationsänderung: Zusammenfassung und ggf. Ports aktualisieren. */
  _touch(node, structural = false) {
    this._markDirty();
    if (structural) {
      const valid = new Set(portsOf(node).map((p) => p.id));
      this.flow.edges = this.flow.edges.filter((e) => e.from !== node.id || valid.has(e.fromPort));
      this._renderNodes(); this._renderEdges();
      const el = this.$world.querySelector(`[data-id="${node.id}"]`); if (el && this.sel && this.sel.id === node.id) el.classList.add('sel');
    } else {
      const el = this.$world.querySelector(`[data-id="${node.id}"] .nb`);
      if (el) el.textContent = typeDef(node.type).summary(node.config);
    }
  }

  /* ---------------- Rendering ---------------- */
  _renderAll() { this._renderNodes(); this._renderEdges(); this._renderInspector(); this._applyView(); this.$empty.style.display = this.flow.nodes.length ? 'none' : ''; this._refreshRuns(); }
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
  }
  _nodeEl(node) {
    const d = typeDef(node.type);
    const el = h('div', { class: 'node' + (this.sel && this.sel.id === node.id ? ' sel' : ''), 'data-id': node.id, style: `left:${node.x}px;top:${node.y}px` });
    const head = h('div', { class: 'nh', style: `background:${d.color}` }, h('ha-icon', { icon: d.icon, style: '--mdc-icon-size:18px' }), d.label);
    head.addEventListener('pointerdown', (e) => this._dragNode(e, node, el));
    el.append(head, h('div', { class: 'nb' }, d.summary(node.config)));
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
    const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); if (moved) this._markDirty(); };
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
      const from = this.$world.querySelector(`[data-id="${e.from}"] [data-port="${e.fromPort}"]`);
      const to = this.$world.querySelector(`[data-id="${e.to}"] .in-dot`);
      if (!from || !to) continue;
      const a = this._dotPos(from), b = this._dotPos(to);
      const d = this._curve(a.x, a.y, b.x, b.y);
      const sel = this.sel && this.sel.kind === 'edge' && this.sel.id === e.id;
      const vis = document.createElementNS(ns, 'path'); vis.setAttribute('d', d); if (sel) vis.setAttribute('class', 'sel');
      const hit = document.createElementNS(ns, 'path'); hit.setAttribute('d', d); hit.setAttribute('class', 'hit');
      hit.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); this._select({ kind: 'edge', id: e.id }); });
      this.$edges.append(vis, hit);
    }
  }

  /* ---------------- Inspector ---------------- */
  _renderInspector() {
    const box = this.$inspector; box.replaceChildren();
    if (!this.sel) { box.append(h('div', { class: 'empty' }, 'Wähle einen Baustein aus, um ihn zu konfigurieren.')); return; }
    if (this.sel.kind === 'edge') {
      box.append(h('h2', {}, 'Verbindung'), h('div', { class: 'desc' }, 'Diese Verbindung ausgewählt.'),
        h('button', { class: 'btn danger', onClick: () => this._deleteSelection() }, 'Verbindung löschen'));
      return;
    }
    const node = this._node(this.sel.id); if (!node) return;
    const d = typeDef(node.type);
    box.append(h('h2', {}, d.label), h('div', { class: 'desc' }, d.desc), ...d.form(this._ui(node), node.config, node),
      h('button', { class: 'btn danger', onClick: () => this._deleteSelection() }, h('ha-icon', { icon: 'mdi:delete' }), 'Baustein löschen'));
  }

  _ui(node) {
    const self = this;
    const hass = () => self._hass;
    const field = (label, input, hint) => h('div', { class: 'field' }, h('label', {}, label), input, hint ? h('div', { class: 'hint' }, hint) : null);
    const dl = (id, items) => h('datalist', { id }, ...items.map(([v, l]) => h('option', { value: v }, l)));
    const entityList = () => Object.keys(hass().states).sort().map((id) => [id, hass().states[id].attributes.friendly_name || '']);
    const ui = {
      text: (label, c, key, o = {}) => field(label, h('input', { type: 'text', value: c[key] ?? '', placeholder: o.placeholder || '', onInput: (e) => { c[key] = e.target.value; self._touch(node); } }), o.hint),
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
      entity: (label, c, key) => {
        const id = 'dl' + uid();
        return field(label, h('div', {}, dl(id, entityList()), h('input', { type: 'text', list: id, value: c[key] || '', placeholder: 'z. B. light.wohnzimmer', onInput: (e) => { c[key] = e.target.value.trim(); self._touch(node); } })));
      },
      entities: (label, c, key) => {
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
              h('input', { type: 'text', value: k.value, placeholder: 'Wert', onInput: (e) => { k.value = e.target.value; self._touch(node, true); } }),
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
