"""Speicherung, Trigger-Verwaltung und Ablauf-Engine für Flows."""

from __future__ import annotations

import asyncio
from collections import deque
import contextlib
from collections.abc import Callable, Coroutine
from datetime import time as dtime, timedelta
import json
import logging
import math
import re
import time
from typing import Any
import uuid

from homeassistant.core import Event, HomeAssistant, State, callback
from homeassistant.helpers.event import (
    async_call_later,
    async_track_state_change_event,
    async_track_sunrise,
    async_track_sunset,
    async_track_time_change,
    async_track_time_interval,
)
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.storage import Store
from homeassistant.helpers.template import Template
from homeassistant.util import dt as dt_util

from .const import (
    DEFAULT_ACTION_TIMEOUT,
    EVENT_NODE,
    FORBIDDEN_EVENT_TYPES,
    MAX_FIRES_PER_WINDOW,
    MAX_FLOW_BYTES,
    MAX_REPEAT,
    MAX_RUN_LOG,
    MAX_STEPS_PER_RUN,
    NODE_TYPES,
    PENDING_KEY,
    PERSIST_DELAY_MIN,
    RUNS_KEY,
    STORAGE_KEY,
    STORAGE_VERSION,
    FIRE_WINDOW_SECONDS,
    TRIGGER_TYPES,
)

_LOGGER = logging.getLogger(__name__)

SAFE_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")

UNIT_SECONDS = {"seconds": 1, "minutes": 60, "hours": 3600}


# --------------------------------------------------------------------------
# Hilfsfunktionen (rein, gut testbar)
# --------------------------------------------------------------------------
def parse_time(value: Any, default: str = "00:00:00") -> dtime:
    """'HH:MM' oder 'HH:MM:SS' -> datetime.time."""
    parts = str(value or default).split(":")
    nums = [int(p) for p in parts[:3]] + [0] * (3 - len(parts[:3]))
    return dtime(nums[0], nums[1], nums[2])


def to_float(value: Any) -> float | None:
    try:
        num = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def match_case(op: str, actual: Any, a: Any, b: Any = None) -> bool:
    """Vergleicht einen Wert (z. B. Sensorstand) mit der Regel eines Splitters."""
    if actual is None:
        return op == "ne"
    sa = str(actual).strip().lower()
    na = to_float(actual)
    ref = str(a).strip().lower()
    nr = to_float(a)

    if op in ("eq", "ne"):
        equal = (na is not None and nr is not None and na == nr) or sa == ref
        return equal if op == "eq" else not equal
    if op == "contains":
        return ref in sa
    if op == "in":
        return sa in [x.strip().lower() for x in str(a).split(",")]
    if na is None or nr is None:
        return False
    if op == "gt":
        return na > nr
    if op == "gte":
        return na >= nr
    if op == "lt":
        return na < nr
    if op == "lte":
        return na <= nr
    if op == "between":
        nb = to_float(b)
        if nb is None:
            return False
        lo, hi = min(nr, nb), max(nr, nb)
        return lo <= na <= hi
    return False


def in_time_window(now_time: dtime, after: dtime, before: dtime) -> bool:
    """Zeitfenster, auch über Mitternacht (z. B. 22:00 -> 06:00)."""
    if after == before:
        return True
    if after < before:
        return after <= now_time < before
    return now_time >= after or now_time < before


def _encode(obj: Any) -> Any:
    if isinstance(obj, State):
        return {
            "entity_id": obj.entity_id,
            "state": obj.state,
            "attributes": dict(obj.attributes),
        }
    return str(obj)


def json_safe(value: Any) -> Any:
    """Macht Variablen speicherbar (State-Objekte werden zu Dicts)."""
    return json.loads(json.dumps(value, default=_encode))


def trigger_info(variables: dict[str, Any]) -> dict[str, Any]:
    trig = variables.get("trigger") or {}
    to_state = trig.get("to_state")
    return {
        "platform": trig.get("platform"),
        "entity_id": trig.get("entity_id"),
        "to": to_state.get("state") if isinstance(to_state, dict) else getattr(to_state, "state", None),
    }


class _Run:
    """Zustand eines einzelnen Durchlaufs."""

    def __init__(self, flow: dict, record: dict) -> None:
        self.flow = flow
        self.nodes = {n["id"]: n for n in flow["nodes"]}
        self.record = record
        self.steps = 0
        self.failed = False
        self.joined: set[str] = set()
        self.interrupting = False  # True, solange gezielt abgebrochen wird (Schleife/Ende)
        self.ended = False  # „Ende“-Baustein hat den ganzen Lauf beendet
        self.main: asyncio.Future | None = None


# --------------------------------------------------------------------------
# Manager
# --------------------------------------------------------------------------
class FlowManager:
    """Hält alle Flows, registriert Trigger und führt Abläufe aus."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._runs_store: Store = Store(hass, 1, RUNS_KEY)
        self._pending_store: Store = Store(hass, 1, PENDING_KEY)
        self.flows: dict[str, dict] = {}
        self.runs: deque[dict] = deque(maxlen=MAX_RUN_LOG)
        self._live: dict[str, set[str]] = {}  # Lauf-ID -> Bausteine, die gerade ausgeführt werden
        self._active: dict[str, dict] = {}  # gerade laufende Läufe (Lauf-ID -> Protokolleintrag)
        self.pending: dict[str, dict] = {}
        self._unsubs: dict[str, list[Callable[[], None]]] = {}
        self._tasks: dict[str, set[asyncio.Task]] = {}
        self._listeners: list[Callable[[str, dict], None]] = []
        self._cancel_start: Callable[[], None] | None = None
        self._loops: dict[str, set[Callable[[str], None]]] = {}
        self._ha_started = False
        self._fires: dict[str, deque[float]] = {}  # Zeitstempel der letzten Starts je Flow

    # ---- Lebenszyklus ----------------------------------------------------
    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        self.flows = {f["id"]: f for f in data.get("flows", [])}
        runs = (await self._runs_store.async_load() or {}).get("runs", [])
        for run in runs:
            if run.get("status") == "running":
                run["status"] = "interrupted"
        self.runs.extend(runs)
        self.pending = (await self._pending_store.async_load() or {}).get("pending", {})

    async def _async_persist(self) -> None:
        await self._store.async_save({"flows": list(self.flows.values())})

    @callback
    def async_start(self) -> None:
        """Trigger erst scharf schalten, wenn Home Assistant vollständig gestartet ist."""
        self._cancel_start = async_at_started(self.hass, self._started)

    @callback
    def _started(self, _hass: HomeAssistant) -> None:
        self._ha_started = True
        self._cancel_start = None
        for flow in self.flows.values():
            self._arm(flow)
        for pid, rec in list(self.pending.items()):
            if rec["flow_id"] in self.flows:
                self._spawn(
                    rec["flow_id"], self._resume(pid, rec), f"flowbuilder resume {pid}"
                )
            else:
                self.pending.pop(pid, None)
        self._save_pending()

    @callback
    def async_stop(self) -> None:
        if self._cancel_start:
            self._cancel_start()
            self._cancel_start = None
        for fid in list(self._unsubs):
            self._disarm(fid)
        for fid in list(self._tasks):
            self._cancel_tasks(fid, drop_pending=False)

    # ---- Listener (Schalter-Entitäten) ------------------------------------
    @callback
    def add_listener(self, cb: Callable[[str, dict], None]) -> Callable[[], None]:
        self._listeners.append(cb)
        return lambda: self._listeners.remove(cb)

    @callback
    def _notify(self, event: str, flow: dict) -> None:
        for cb in list(self._listeners):
            cb(event, flow)

    # ---- CRUD ------------------------------------------------------------
    def _sanitize(self, flow: dict) -> dict:
        if not isinstance(flow, dict):
            raise ValueError("Flow muss ein Objekt sein")
        if len(json.dumps(flow, default=str)) > MAX_FLOW_BYTES:
            raise ValueError("Flow ist zu groß")
        for key in ("nodes", "edges"):
            items = flow.get(key) or []
            if not isinstance(items, list) or not all(isinstance(i, dict) for i in items):
                raise ValueError(f"„{key}“ muss eine Liste von Objekten sein")
        nodes: list[dict] = []
        seen: set[str] = set()
        for raw in flow.get("nodes") or []:
            ntype = raw.get("type")
            nid = str(raw.get("id") or "")
            if ntype not in NODE_TYPES:
                raise ValueError(f"Unbekannter Knotentyp: {ntype}")
            if not nid or nid in seen:
                raise ValueError("Knoten-IDs müssen eindeutig sein")
            if not SAFE_ID.match(nid):
                raise ValueError("Knoten-ID enthält unzulässige Zeichen")
            seen.add(nid)
            cfg = raw.get("config") or {}
            if not isinstance(cfg, dict):
                raise ValueError("Knoten-Konfiguration ungültig")
            if ntype == "trigger_event":
                etype = str(cfg.get("event_type") or "").strip()
                if etype in FORBIDDEN_EVENT_TYPES:
                    raise ValueError(
                        f"Ereignistyp „{etype}“ ist nicht erlaubt (würde den Flow endlos selbst auslösen)"
                    )
            nodes.append(
                {
                    "id": nid,
                    "type": ntype,
                    "x": to_float(raw.get("x")) or 0.0,
                    "y": to_float(raw.get("y")) or 0.0,
                    "config": cfg,
                }
            )
        edges: list[dict] = []
        edge_keys: set[tuple] = set()
        for raw in flow.get("edges") or []:
            key = (raw.get("from"), raw.get("fromPort", "out"), raw.get("to"))
            if key[0] not in seen or key[2] not in seen or key[0] == key[2]:
                continue
            if not SAFE_ID.match(str(key[1])):
                raise ValueError("Ausgangsname enthält unzulässige Zeichen")
            if key in edge_keys:
                continue
            edge_keys.add(key)
            edges.append(
                {
                    "id": str(raw.get("id") or uuid.uuid4().hex[:8]),
                    "from": key[0],
                    "fromPort": key[1],
                    "to": key[2],
                }
            )
        return {
            "id": str(flow.get("id") or uuid.uuid4().hex[:12]),
            "name": str(flow.get("name") or "Neuer Flow")[:100],
            "enabled": bool(flow.get("enabled", False)),
            "nodes": nodes,
            "edges": edges,
        }

    async def async_save_flow(self, flow: dict) -> dict:
        clean = self._sanitize(flow)
        is_new = clean["id"] not in self.flows
        self.flows[clean["id"]] = clean
        await self._async_persist()
        self._cancel_tasks(clean["id"])
        self._arm(clean)
        self._notify("added" if is_new else "updated", clean)
        return clean

    async def async_delete_flow(self, flow_id: str) -> None:
        self._disarm(flow_id)
        self._cancel_tasks(flow_id)
        if (flow := self.flows.pop(flow_id, None)) is not None:
            await self._async_persist()
            self._notify("removed", flow)

    async def async_set_enabled(self, flow_id: str, enabled: bool) -> dict:
        flow = self.flows[flow_id]
        flow["enabled"] = enabled
        await self._async_persist()
        if not enabled:
            self._cancel_tasks(flow_id)
        self._arm(flow)
        self._notify("updated", flow)
        return flow

    def find_flow(self, ident: str) -> dict | None:
        if ident in self.flows:
            return self.flows[ident]
        for flow in self.flows.values():
            if flow["name"].lower() == ident.lower():
                return flow
        return None

    def async_overview(self) -> list[dict]:
        """Für das Dashboard: je Flow die laufenden Läufe und der letzte beendete Lauf."""
        out = []
        for fid, flow in self.flows.items():
            running = [
                {
                    "id": r["id"],
                    "started": r["started"],
                    "trigger": r.get("trigger"),
                    "nodes": sorted(self._live.get(r["id"], ())),
                }
                for r in self._active.values()
                if r["flow_id"] == fid
            ]
            last = next(
                (
                    {"started": r["started"], "status": r["status"]}
                    for r in self.runs
                    if r["flow_id"] == fid and r["id"] not in self._active
                ),
                None,
            )
            out.append(
                {
                    "flow_id": fid,
                    "enabled": bool(flow.get("enabled")),
                    "running": running,
                    "waiting": sum(1 for p in self.pending.values() if p.get("flow_id") == fid),
                    "last": last,
                }
            )
        return out

    # ---- Trigger ---------------------------------------------------------
    def _disarm(self, fid: str) -> None:
        for unsub in self._unsubs.pop(fid, []):
            try:
                unsub()
            except Exception:  # noqa: BLE001
                _LOGGER.exception("Fehler beim Abmelden eines Triggers")

    def _cancel_tasks(self, fid: str, drop_pending: bool = True) -> None:
        for task in list(self._tasks.pop(fid, set())):
            task.cancel()
        if drop_pending:
            gone = [p for p, r in self.pending.items() if r["flow_id"] == fid]
            for pid in gone:
                self.pending.pop(pid, None)
            if gone:
                self._save_pending()

    def _arm(self, flow: dict) -> None:
        fid = flow["id"]
        self._disarm(fid)
        if not flow.get("enabled") or not self._ha_started:
            return  # solange HA startet, übernimmt _started() das Scharfschalten
        unsubs: list[Callable[[], None]] = []
        for node in flow["nodes"]:
            if node["type"] not in TRIGGER_TYPES:
                continue
            try:
                unsub = self._arm_node(fid, node)
            except Exception:  # noqa: BLE001
                _LOGGER.exception(
                    "Trigger %s in Flow %s konnte nicht aktiviert werden",
                    node["id"],
                    flow["name"],
                )
                continue
            if unsub:
                unsubs.append(unsub)
        self._unsubs[fid] = unsubs

    def _arm_node(self, fid: str, node: dict) -> Callable[[], None] | None:
        hass = self.hass
        ntype = node["type"]
        cfg = node.get("config") or {}
        nid = node["id"]

        if ntype == "trigger_state":
            entities = [e for e in cfg.get("entities") or [] if e]
            if not entities:
                return None
            attr = str(cfg.get("attribute") or "").strip()
            want_from = str(cfg.get("from") or "").strip()
            want_to = str(cfg.get("to") or "").strip()
            above = to_float(cfg.get("above")) if cfg.get("above") not in (None, "") else None
            below = to_float(cfg.get("below")) if cfg.get("below") not in (None, "") else None
            hold = to_float(cfg.get("for_seconds")) or 0
            pending: dict[str, Callable[[], None]] = {}

            def _value(st: State) -> Any:
                return st.attributes.get(attr) if attr else st.state

            def _in_range(val: Any) -> bool:
                num = to_float(val)
                if num is None:
                    return False
                return (above is None or num > above) and (below is None or num < below)

            @callback
            def _state_changed(event: Event) -> None:
                entity_id = event.data["entity_id"]
                old = event.data.get("old_state")
                new = event.data.get("new_state")
                # Neu auftauchende Entitäten (z. B. beim Start) sind keine Änderung.
                if new is None or old is None:
                    return
                old_val, new_val = _value(old), _value(new)
                if old_val == new_val:
                    return
                if cancel := pending.pop(entity_id, None):
                    cancel()
                if above is not None or below is not None:
                    if not _in_range(new_val) or _in_range(old_val):
                        return
                if want_from and str(old_val) != want_from:
                    return
                if want_to and str(new_val) != want_to:
                    return
                variables = {
                    "trigger": {
                        "platform": "state",
                        "entity_id": entity_id,
                        "from_state": old,
                        "to_state": new,
                    }
                }
                if hold > 0:

                    @callback
                    def _later(_now) -> None:
                        pending.pop(entity_id, None)
                        self._fire(fid, nid, variables)

                    pending[entity_id] = async_call_later(hass, hold, _later)
                else:
                    self._fire(fid, nid, variables)

            untrack = async_track_state_change_event(hass, entities, _state_changed)

            def _unsub() -> None:
                untrack()
                for cancel in list(pending.values()):
                    cancel()
                pending.clear()

            return _unsub

        if ntype == "trigger_event":
            event_type = str(cfg.get("event_type") or "").strip()
            if not event_type:
                return None
            if event_type in FORBIDDEN_EVENT_TYPES:
                _LOGGER.warning(
                    "Ereignis-Trigger %s: Ereignistyp %s ist nicht erlaubt", nid, event_type
                )
                return None
            wanted = cfg.get("event_data") or {}
            if isinstance(wanted, str):
                try:
                    wanted = json.loads(wanted) if wanted.strip() else {}
                except ValueError:
                    _LOGGER.warning("Ereignis-Trigger %s: Ereignisdaten sind kein gültiges JSON", nid)
                    return None
            if not isinstance(wanted, dict):
                return None

            def _contains(have: Any, want: Any) -> bool:
                if isinstance(want, dict):
                    return isinstance(have, dict) and all(
                        k in have and _contains(have[k], v) for k, v in want.items()
                    )
                return have == want or str(have) == str(want)

            @callback
            def _on_event(event: Event) -> None:
                if not _contains(dict(event.data), wanted):
                    return
                self._fire(
                    fid,
                    nid,
                    {"trigger": {"platform": "event", "event_type": event.event_type, "event": {"event_type": event.event_type, "data": dict(event.data)}}},
                )

            return hass.bus.async_listen(event_type, _on_event)

        if ntype == "trigger_time":
            at = parse_time(cfg.get("time"), "07:00:00")
            weekdays = {int(d) for d in cfg.get("weekdays") or range(7)}

            @callback
            def _tick(now) -> None:
                if dt_util.as_local(now).weekday() in weekdays:
                    self._fire(fid, nid, {"trigger": {"platform": "time"}})

            return async_track_time_change(
                hass, _tick, hour=at.hour, minute=at.minute, second=at.second
            )

        if ntype == "trigger_interval":
            every = max(1.0, to_float(cfg.get("every")) or 1.0)
            seconds = every * UNIT_SECONDS.get(cfg.get("unit", "minutes"), 60)

            @callback
            def _interval(_now) -> None:
                self._fire(fid, nid, {"trigger": {"platform": "interval"}})

            return async_track_time_interval(hass, _interval, timedelta(seconds=seconds))

        if ntype == "trigger_sun":
            offset = timedelta(minutes=to_float(cfg.get("offset_min")) or 0)
            event = cfg.get("event", "sunset")

            @callback
            def _sun() -> None:
                self._fire(fid, nid, {"trigger": {"platform": "sun", "event": event}})

            tracker = async_track_sunrise if event == "sunrise" else async_track_sunset
            return tracker(hass, _sun, offset)

        return None  # trigger_manual

    # ---- Ausführung ------------------------------------------------------
    @callback
    def _spawn(self, fid: str, coro: Coroutine, name: str) -> asyncio.Task:
        task = self.hass.async_create_background_task(coro, name)
        bucket = self._tasks.setdefault(fid, set())
        bucket.add(task)
        task.add_done_callback(bucket.discard)
        return task

    @callback
    def _fire(self, fid: str, nid: str, variables: dict[str, Any]) -> asyncio.Task | None:
        # Schutz vor Endlosschleifen (Flow löst sich über Ereignisse selbst aus).
        now = time.monotonic()
        fires = self._fires.setdefault(fid, deque())
        while fires and now - fires[0] > FIRE_WINDOW_SECONDS:
            fires.popleft()
        if len(fires) >= MAX_FIRES_PER_WINDOW:
            _LOGGER.warning(
                "Flow %s wird zu oft ausgelöst (>%d in %ds) – Start verworfen",
                fid, MAX_FIRES_PER_WINDOW, FIRE_WINDOW_SECONDS,
            )
            return None
        fires.append(now)
        # Löst ein Auslöser erneut aus, beenden laufende „Schleife bis …“-Bausteine dieses Flows.
        running = list(self._loops.get(fid, ()))
        # Der neue Lauf erfährt, ob vorher Schleifen liefen (z. B. für „Ein/Aus mit demselben Taster“).
        variables = {**variables, "loops_were_running": len(running)}
        for stop in running:
            stop("retrigger")
        return self._spawn(
            fid, self._run(fid, nid, variables), f"flowbuilder {fid}/{nid}"
        )

    @callback
    def async_run_flow(self, flow: dict, node_id: str | None = None) -> int:
        """Manueller Start: gewählter Trigger oder alle Trigger des Flows."""
        starts = [
            n["id"]
            for n in flow["nodes"]
            if n["type"] in TRIGGER_TYPES and (node_id is None or n["id"] == node_id)
        ]
        for nid in starts:
            self._fire(flow["id"], nid, {"trigger": {"platform": "manual"}})
        return len(starts)

    # ---- Persistenz von Läufen und Pausen --------------------------------
    @callback
    def _save_pending(self) -> None:
        self._pending_store.async_delay_save(lambda: {"pending": self.pending}, 1)

    @callback
    def _save_runs(self) -> None:
        self._runs_store.async_delay_save(lambda: {"runs": list(self.runs)}, 10)

    async def _resume(self, pid: str, rec: dict) -> None:
        """Setzt eine vor einem Neustart unterbrochene Pause fort."""
        await asyncio.sleep(max(0.0, rec["resume_at"] - time.time()))
        self.pending.pop(pid, None)
        self._save_pending()
        await self._run(rec["flow_id"], rec["node_id"], rec["variables"], announce=False)

    async def _run(
        self, fid: str, start: str, variables: dict[str, Any], *, announce: bool = True
    ) -> None:
        flow = self.flows.get(fid)
        if flow is None:
            return
        record = {
            "id": uuid.uuid4().hex[:8],
            "flow_id": fid,
            "flow_name": flow["name"],
            "started": dt_util.utcnow().isoformat(),
            "status": "running",
            "trigger": trigger_info(variables),
            "steps": [],
        }
        self.runs.appendleft(record)
        self._active[record["id"]] = record
        self._live[record["id"]] = set()
        self._emit(fid, "", "started", run=record["id"])
        run = _Run(flow, record)
        if announce:
            self._emit(fid, start, "done", ports=["out"], run=record["id"])
        try:
            run.main = asyncio.get_running_loop().create_task(
                self._follow(run, start, ["out"], variables), eager_start=True
            )
            await run.main
            record["status"] = "error" if run.failed else "ok"
        except asyncio.CancelledError:
            if run.ended:  # „Ende“-Baustein hat den ganzen Lauf beendet – das ist kein Abbruch von außen
                record["status"] = "error" if run.failed else "ok"
            else:
                record["status"] = "cancelled"
                if run.main is not None and not run.main.done():
                    run.main.cancel()
                raise
        except Exception as err:  # noqa: BLE001
            _LOGGER.exception("Flow %s abgebrochen", flow["name"])
            record["status"] = "error"
            record["error"] = str(err)
        finally:
            self._active.pop(record["id"], None)
            self._live.pop(record["id"], None)
            self._save_runs()
            self._emit(fid, "", "finished", run=record["id"], run_status=record["status"])

    async def _follow(
        self, run: _Run, node_id: str, ports: list[str], variables: dict[str, Any]
    ) -> None:
        targets = list(
            dict.fromkeys(
                e["to"]
                for e in run.flow["edges"]
                if e["from"] == node_id and e["fromPort"] in ports
            )
        )
        if targets:
            await asyncio.gather(
                *(self._exec(run, t, dict(variables)) for t in targets)
            )

    async def _exec(self, run: _Run, nid: str, variables: dict[str, Any]) -> None:
        fid = run.flow["id"]
        node = run.nodes.get(nid)
        if node is None:
            return
        run.steps += 1
        if run.steps > MAX_STEPS_PER_RUN:
            self._step(run, node, "error", "Schleifenschutz: zu viele Schritte")
            run.failed = True
            return
        rid = run.record["id"]
        live = self._live.setdefault(rid, set())
        live.add(nid)
        self._emit(fid, nid, "start", run=rid)
        try:
            ports = await self._execute_node(run, node, variables)
        except asyncio.CancelledError:
            raise
        except Exception as err:  # noqa: BLE001
            message = str(err) or type(err).__name__
            _LOGGER.warning("Knoten %s (%s) fehlgeschlagen: %s", nid, node["type"], message)
            self._emit(fid, nid, "error", message=message, run=rid)
            self._step(run, node, "error", message)
            run.failed = True
            return
        finally:
            live.discard(nid)
        info = variables.pop("__info", "")
        self._emit(fid, nid, "done", ports=ports, info=info, run=rid)
        self._step(run, node, "ok", info or ", ".join(ports))
        await self._follow(run, nid, ports, variables)

    def _step(self, run: _Run, node: dict, status: str, msg: str) -> None:
        if len(run.record["steps"]) < 100:
            run.record["steps"].append(
                {"node": node["id"], "type": node["type"], "status": status, "msg": msg}
            )

    @callback
    def _emit(self, fid: str, nid: str, status: str, **extra: Any) -> None:
        self.hass.bus.async_fire(
            EVENT_NODE, {"flow_id": fid, "node_id": nid, "status": status, **extra}
        )

    # ---- Knoten ----------------------------------------------------------
    def _render(self, value: Any, variables: dict[str, Any]) -> Any:
        if isinstance(value, str):
            if "{{" in value or "{%" in value:
                return Template(value, self.hass).async_render(
                    variables, parse_result=True
                )
            return value
        if isinstance(value, dict):
            return {k: self._render(v, variables) for k, v in value.items()}
        if isinstance(value, list):
            return [self._render(v, variables) for v in value]
        return value

    def _split_source(self, cfg: dict, variables: dict[str, Any]) -> Any:
        source = cfg.get("source", "state")
        if source == "template":
            return self._render(str(cfg.get("template") or ""), variables)
        state = self.hass.states.get(str(cfg.get("entity_id") or ""))
        if state is None:
            return None
        if source == "attribute":
            return state.attributes.get(cfg.get("attribute"))
        return state.state

    async def _call_service(self, domain: str, name: str, data: dict, cfg: dict) -> None:
        timeout = to_float(cfg.get("timeout_seconds")) or DEFAULT_ACTION_TIMEOUT
        try:
            async with asyncio.timeout(timeout):
                await self.hass.services.async_call(domain, name, data, blocking=True)
        except TimeoutError as err:
            raise TimeoutError(f"Zeitlimit von {timeout:g}s überschritten") from err

    def _repeat_items(self, cfg: dict, variables: dict[str, Any]) -> list[Any]:
        if cfg.get("mode", "count") == "count":
            count = to_float(self._render(cfg.get("count", 1), variables)) or 0
            return list(range(int(count)))
        items = cfg.get("items")
        if isinstance(items, str):
            items = self._render(items, variables)
        if isinstance(items, str):
            items = [i.strip() for i in items.split(",") if i.strip()]
        return list(items or [])

    async def _execute_node(
        self, run: _Run, node: dict, variables: dict[str, Any]
    ) -> list[str]:
        """Führt einen Knoten aus und liefert die Ausgangs-Ports, denen gefolgt wird."""
        ntype = node["type"]
        cfg = node.get("config") or {}

        if ntype in TRIGGER_TYPES:
            return ["out"]

        if ntype == "end":
            reason = str(self._render(str(cfg.get("reason") or ""), variables) or "").strip()
            whole = cfg.get("scope") == "flow"
            info = ("Lauf beendet" if whole else "Pfad beendet") + (f": {reason}" if reason else "")
            if not whole:
                variables["__info"] = info
                return []  # Sackgasse: nichts folgt
            # Gesamten Lauf beenden: Schritt sofort festhalten, dann alle Pfade abbrechen.
            self._emit(run.flow["id"], node["id"], "done", ports=[], info=info, run=run.record["id"])
            self._step(run, node, "ok", info)
            run.ended = True
            run.interrupting = True  # laufende Pausen nicht nach einem Neustart fortsetzen
            if run.main is not None:
                run.main.cancel()
            raise asyncio.CancelledError

        if ntype == "join":
            # Nur der erste ankommende Pfad läuft weiter.
            if node["id"] in run.joined:
                return []
            run.joined.add(node["id"])
            return ["out"]

        if ntype == "repeat":
            items = self._repeat_items(cfg, variables)[:MAX_REPEAT]
            for index, item in enumerate(items):
                loop_vars = dict(variables)
                loop_vars["repeat_index"] = index
                loop_vars["item"] = item
                await self._follow(run, node["id"], ["each"], loop_vars)
            variables["__info"] = f"{len(items)}× durchlaufen"
            return ["done"]

        if ntype == "loop_until":
            reason_id, reason_type = await self._loop_until(run, node, variables)
            ports = [reason_id] if reason_id else []
            # „Danach (immer)“: bei erneutem Auslöser nur auf Wunsch (sonst Kollision mit dem neuen Lauf)
            if not (reason_type == "retrigger" and not cfg.get("done_on_retrigger")):
                ports.append("done")
            return ports

        if ntype == "split":
            actual = self._split_source(cfg, variables)
            matched: list[str] = []
            for case in cfg.get("cases") or []:
                a = self._render(case.get("value", ""), variables)
                b = self._render(case.get("value2", ""), variables)
                if match_case(case.get("op", "eq"), actual, a, b):
                    matched.append(case["id"])
                    if cfg.get("mode", "first") == "first":
                        break
            variables["__info"] = f"Wert: {actual}"
            return matched or ["else"]

        if ntype == "cond_time":
            now = dt_util.now()
            weekdays = {int(d) for d in cfg.get("weekdays") or range(7)}
            ok = now.weekday() in weekdays and in_time_window(
                now.time(),
                parse_time(cfg.get("after"), "00:00:00"),
                parse_time(cfg.get("before"), "23:59:59"),
            )
            return ["yes" if ok else "no"]

        if ntype == "delay":
            amount = to_float(self._render(cfg.get("amount", 0), variables)) or 0
            seconds = amount * UNIT_SECONDS.get(cfg.get("unit", "seconds"), 1)
            if seconds < PERSIST_DELAY_MIN:
                await asyncio.sleep(seconds)
                return ["out"]
            # Längere Pausen überstehen einen Neustart von Home Assistant.
            pid = uuid.uuid4().hex[:10]
            safe_vars = {k: v for k, v in json_safe(variables).items() if not k.startswith("__")}
            self.pending[pid] = {
                "flow_id": run.flow["id"],
                "node_id": node["id"],
                "resume_at": time.time() + seconds,
                "variables": safe_vars,
            }
            self._save_pending()
            try:
                await asyncio.sleep(seconds)
            except asyncio.CancelledError:
                if run.interrupting:  # gezielter Abbruch (Schleife) – nicht nach Neustart fortsetzen
                    self.pending.pop(pid, None)
                    self._save_pending()
                raise
            self.pending.pop(pid, None)
            self._save_pending()
            return ["out"]

        if ntype == "wait_state":
            return await self._wait_state(cfg)

        if ntype == "set_var":
            name = str(cfg.get("name") or "").strip()
            if not name:
                raise ValueError("Variablenname fehlt")
            variables[name] = self._render(cfg.get("value", ""), variables)
            return ["out"]

        if ntype == "action_service":
            service = str(cfg.get("service") or "").strip()
            domain, _, name = service.partition(".")
            if not domain or not name:
                raise ValueError("Dienst fehlt (Format: domain.dienst)")
            data = self._render(dict(cfg.get("data") or {}), variables)
            for key, field in (("entities", "entity_id"), ("areas", "area_id"), ("labels", "label_id")):
                if values := cfg.get(key):
                    data[field] = self._render(list(values), variables)
            await self._call_service(domain, name, data, cfg)
            return ["out"]

        if ntype == "action_notify":
            service = str(cfg.get("service") or "persistent_notification.create")
            domain, _, name = service.partition(".")
            if not name:
                raise ValueError("Benachrichtigungsdienst fehlt")
            data = {"message": self._render(str(cfg.get("message") or ""), variables)}
            if cfg.get("title"):
                data["title"] = self._render(str(cfg["title"]), variables)
            await self._call_service(domain, name, data, cfg)
            return ["out"]

        raise ValueError(f"Unbekannter Knotentyp {ntype}")

    @staticmethod
    def _truthy(value: Any) -> bool:
        if isinstance(value, str):
            return value.strip().lower() in ("true", "1", "on", "yes", "ja")
        return bool(value)

    async def _run_interruptible(
        self, run: _Run, coro: Coroutine, stop: asyncio.Event, interrupt: bool
    ) -> None:
        """Führt einen Schleifendurchlauf aus; bricht ihn bei stop ab (wenn interrupt)."""
        body = asyncio.ensure_future(coro)
        if not interrupt:
            await body
            return
        waiter = asyncio.ensure_future(stop.wait())
        try:
            await asyncio.wait({body, waiter}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            waiter.cancel()
            if not body.done():
                run.interrupting = True
                body.cancel()
                try:
                    with contextlib.suppress(asyncio.CancelledError):
                        await body
                finally:
                    run.interrupting = False
        if body.done() and not body.cancelled():
            body.result()

    @staticmethod
    def _loop_conditions(cfg: dict) -> list[dict]:
        """Abbruchbedingungen der Schleife (mit Übernahme des alten Formats aus v0.3.0)."""
        if isinstance(cfg.get("conditions"), list):
            return [
                c for c in cfg["conditions"]
                if isinstance(c, dict) and c.get("id") and c["id"] not in ("each", "done")
            ]
        out: list[dict] = []
        if cfg.get("until_retrigger", True):
            out.append({"id": "retrigger", "type": "retrigger", "label": "Auslöser erneut"})
        if cfg.get("until_entity") and cfg.get("until_state"):
            out.append({"id": "state", "type": "state", "label": "Zustand erreicht",
                        "entity": cfg["until_entity"], "state": cfg["until_state"]})
        if cfg.get("until_template"):
            out.append({"id": "template", "type": "template", "label": "Bedingung erfüllt",
                        "template": cfg["until_template"]})
        if (to_float(cfg.get("timeout_seconds")) or 0) > 0:
            out.append({"id": "timeout", "type": "timeout", "label": "Zeit abgelaufen",
                        "seconds": cfg["timeout_seconds"]})
        if (to_float(cfg.get("max_iterations")) or 0) > 0:
            out.append({"id": "max", "type": "max", "label": "Max. Durchläufe",
                        "count": cfg["max_iterations"]})
        return out

    async def _loop_until(
        self, run: _Run, node: dict, variables: dict[str, Any]
    ) -> tuple[str, str]:
        """Wiederholt „each“, bis eine Bedingung eintritt. Gibt (Bedingungs-ID, Typ) zurück."""
        cfg = node.get("config") or {}
        fid, nid = run.flow["id"], node["id"]
        interval = max(0.5, to_float(cfg.get("interval_seconds")) or 10.0)
        conditions = self._loop_conditions(cfg)
        by_id = {c["id"]: c for c in conditions}
        stop = asyncio.Event()
        reason = ""

        def request_stop(cid: str) -> None:
            nonlocal reason
            if not stop.is_set():
                reason = cid
                stop.set()

        cleanups: list[Callable[[], Any]] = []
        templates: list[tuple[str, str]] = []
        limits: list[tuple[str, int]] = []
        retrigger_ids = [c["id"] for c in conditions if c.get("type") == "retrigger"]
        if retrigger_ids:

            def on_retrigger(_why: str, cid: str = retrigger_ids[0]) -> None:
                request_stop(cid)

            self._loops.setdefault(fid, set()).add(on_retrigger)
            cleanups.append(lambda: self._loops.get(fid, set()).discard(on_retrigger))

        for cond in conditions:
            cid, ctype = cond["id"], cond.get("type")
            if ctype == "state":
                entity = str(cond.get("entity") or "")
                want = str(cond.get("state") or "")
                if not (entity and want):
                    continue
                current = self.hass.states.get(entity)
                if current is not None and current.state == want:
                    request_stop(cid)
                    continue

                @callback
                def _changed(event: Event, cid: str = cid, want: str = want) -> None:
                    new = event.data.get("new_state")
                    if new is not None and new.state == want:
                        request_stop(cid)

                cleanups.append(async_track_state_change_event(self.hass, [entity], _changed))
            elif ctype == "template":
                tmpl = str(cond.get("template") or "").strip()
                if tmpl:
                    if "{{" not in tmpl and "{%" not in tmpl:
                        tmpl = "{{ " + tmpl + " }}"
                    templates.append((cid, tmpl))
            elif ctype == "timeout":
                seconds = to_float(cond.get("seconds")) or 0
                if seconds > 0:
                    cleanups.append(self.hass.loop.call_later(seconds, request_stop, cid).cancel)
            elif ctype == "max":
                count = int(to_float(cond.get("count")) or 0)
                if count > 0:
                    limits.append((cid, count))

        iteration = 0
        try:
            while True:
                if not stop.is_set():
                    for cid, tmpl in templates:
                        if self._truthy(self._render(tmpl, variables)):
                            request_stop(cid)
                            break
                if not stop.is_set():
                    for cid, count in limits:
                        if iteration >= count:
                            request_stop(cid)
                            break
                if stop.is_set():
                    break
                loop_vars = dict(variables)
                loop_vars["repeat_index"] = iteration
                base = run.steps
                await self._run_interruptible(
                    run, self._follow(run, nid, ["each"], loop_vars), stop,
                    bool(cfg.get("interrupt", True)),
                )
                if run.ended:
                    raise asyncio.CancelledError
                run.steps = base  # Durchläufe zählen nicht gegen den Schleifenschutz
                iteration += 1
                if stop.is_set():
                    break
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(stop.wait(), interval)
        finally:
            for cleanup in cleanups:
                cleanup()
        cond = by_id.get(reason, {})
        label = cond.get("label") or cond.get("type") or reason
        variables["loop_stop_reason"] = cond.get("type", "")
        variables["loop_stop_label"] = label
        variables["__info"] = f"{iteration}× durchlaufen · Ende: {label}"
        return reason, cond.get("type", "")

    async def _wait_state(self, cfg: dict) -> list[str]:
        entity = str(cfg.get("entity_id") or "")
        target = str(cfg.get("to") or "")
        timeout = to_float(cfg.get("timeout_seconds")) or None
        if not entity:
            raise ValueError("Gerät fehlt")
        current = self.hass.states.get(entity)
        if current is not None and current.state == target:
            return ["out"]

        future: asyncio.Future[bool] = self.hass.loop.create_future()

        @callback
        def _changed(event: Event) -> None:
            new = event.data.get("new_state")
            if new is not None and new.state == target and not future.done():
                future.set_result(True)

        unsub = async_track_state_change_event(self.hass, [entity], _changed)
        try:
            await asyncio.wait_for(future, timeout)
            return ["out"]
        except TimeoutError:
            return ["timeout"]
        finally:
            unsub()
