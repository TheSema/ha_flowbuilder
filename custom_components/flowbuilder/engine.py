"""Speicherung, Trigger-Verwaltung und Ablauf-Engine für Flows."""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Callable
from datetime import time as dtime, timedelta
import logging
from typing import Any
import uuid

from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.event import (
    async_call_later,
    async_track_state_change_event,
    async_track_sunrise,
    async_track_sunset,
    async_track_time_change,
    async_track_time_interval,
)
from homeassistant.helpers.storage import Store
from homeassistant.helpers.template import Template
from homeassistant.util import dt as dt_util

from .const import (
    EVENT_NODE,
    MAX_RUN_LOG,
    MAX_STEPS_PER_RUN,
    NODE_TYPES,
    STORAGE_KEY,
    STORAGE_VERSION,
    TRIGGER_TYPES,
)

_LOGGER = logging.getLogger(__name__)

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
        return float(str(value).strip())
    except (TypeError, ValueError):
        return None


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


class _Run:
    """Zustand eines einzelnen Durchlaufs."""

    def __init__(self, flow: dict, record: dict) -> None:
        self.flow = flow
        self.nodes = {n["id"]: n for n in flow["nodes"]}
        self.record = record
        self.steps = 0
        self.failed = False


# --------------------------------------------------------------------------
# Manager
# --------------------------------------------------------------------------
class FlowManager:
    """Hält alle Flows, registriert Trigger und führt Abläufe aus."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self.flows: dict[str, dict] = {}
        self.runs: deque[dict] = deque(maxlen=MAX_RUN_LOG)
        self._unsubs: dict[str, list[Callable[[], None]]] = {}
        self._tasks: dict[str, set[asyncio.Task]] = {}

    # ---- Lebenszyklus ----------------------------------------------------
    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        self.flows = {f["id"]: f for f in data.get("flows", [])}

    async def _async_persist(self) -> None:
        await self._store.async_save({"flows": list(self.flows.values())})

    @callback
    def async_start(self) -> None:
        for flow in self.flows.values():
            self._arm(flow)

    @callback
    def async_stop(self) -> None:
        for fid in list(self._unsubs):
            self._disarm(fid)
        for fid in list(self._tasks):
            self._cancel_tasks(fid)

    # ---- CRUD ------------------------------------------------------------
    def _sanitize(self, flow: dict) -> dict:
        if not isinstance(flow, dict):
            raise ValueError("Flow muss ein Objekt sein")
        nodes: list[dict] = []
        seen: set[str] = set()
        for raw in flow.get("nodes") or []:
            ntype = raw.get("type")
            nid = str(raw.get("id") or "")
            if ntype not in NODE_TYPES:
                raise ValueError(f"Unbekannter Knotentyp: {ntype}")
            if not nid or nid in seen:
                raise ValueError("Knoten-IDs müssen eindeutig sein")
            seen.add(nid)
            cfg = raw.get("config") or {}
            if not isinstance(cfg, dict):
                raise ValueError("Knoten-Konfiguration ungültig")
            nodes.append(
                {
                    "id": nid,
                    "type": ntype,
                    "x": float(raw.get("x") or 0),
                    "y": float(raw.get("y") or 0),
                    "config": cfg,
                }
            )
        edges: list[dict] = []
        edge_keys: set[tuple] = set()
        for raw in flow.get("edges") or []:
            key = (raw.get("from"), raw.get("fromPort", "out"), raw.get("to"))
            if key[0] not in seen or key[2] not in seen or key[0] == key[2]:
                continue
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
        self.flows[clean["id"]] = clean
        await self._async_persist()
        self._cancel_tasks(clean["id"])
        self._arm(clean)
        return clean

    async def async_delete_flow(self, flow_id: str) -> None:
        self._disarm(flow_id)
        self._cancel_tasks(flow_id)
        if self.flows.pop(flow_id, None) is not None:
            await self._async_persist()

    async def async_set_enabled(self, flow_id: str, enabled: bool) -> dict:
        flow = self.flows[flow_id]
        flow["enabled"] = enabled
        await self._async_persist()
        if not enabled:
            self._cancel_tasks(flow_id)
        self._arm(flow)
        return flow

    def find_flow(self, ident: str) -> dict | None:
        if ident in self.flows:
            return self.flows[ident]
        for flow in self.flows.values():
            if flow["name"].lower() == ident.lower():
                return flow
        return None

    # ---- Trigger ---------------------------------------------------------
    def _disarm(self, fid: str) -> None:
        for unsub in self._unsubs.pop(fid, []):
            try:
                unsub()
            except Exception:  # noqa: BLE001
                _LOGGER.exception("Fehler beim Abmelden eines Triggers")

    def _cancel_tasks(self, fid: str) -> None:
        for task in list(self._tasks.pop(fid, set())):
            task.cancel()

    def _arm(self, flow: dict) -> None:
        fid = flow["id"]
        self._disarm(fid)
        if not flow.get("enabled"):
            return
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
            want_from = str(cfg.get("from") or "").strip()
            want_to = str(cfg.get("to") or "").strip()
            hold = to_float(cfg.get("for_seconds")) or 0
            pending: dict[str, Callable[[], None]] = {}

            @callback
            def _state_changed(event: Event) -> None:
                entity_id = event.data["entity_id"]
                old = event.data.get("old_state")
                new = event.data.get("new_state")
                if new is None or (old is not None and old.state == new.state):
                    return
                if cancel := pending.pop(entity_id, None):
                    cancel()
                if want_from and (old is None or old.state != want_from):
                    return
                if want_to and new.state != want_to:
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
    def _fire(self, fid: str, nid: str, variables: dict[str, Any]) -> asyncio.Task:
        task = self.hass.async_create_background_task(
            self._run(fid, nid, variables), f"flowbuilder {fid}/{nid}"
        )
        bucket = self._tasks.setdefault(fid, set())
        bucket.add(task)
        task.add_done_callback(bucket.discard)
        return task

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

    async def _run(self, fid: str, start: str, variables: dict[str, Any]) -> None:
        flow = self.flows.get(fid)
        if flow is None:
            return
        record = {
            "id": uuid.uuid4().hex[:8],
            "flow_id": fid,
            "flow_name": flow["name"],
            "started": dt_util.utcnow().isoformat(),
            "status": "running",
            "steps": [],
        }
        self.runs.appendleft(record)
        run = _Run(flow, record)
        self._emit(fid, start, "done", ports=["out"])
        try:
            await self._follow(run, start, ["out"], variables)
            record["status"] = "error" if run.failed else "ok"
        except asyncio.CancelledError:
            record["status"] = "cancelled"
            raise
        except Exception as err:  # noqa: BLE001
            _LOGGER.exception("Flow %s abgebrochen", flow["name"])
            record["status"] = "error"
            record["error"] = str(err)
        finally:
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
        self._emit(fid, nid, "start")
        try:
            ports = await self._execute_node(node, variables)
        except asyncio.CancelledError:
            raise
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("Knoten %s (%s) fehlgeschlagen: %s", nid, node["type"], err)
            self._emit(fid, nid, "error", message=str(err))
            self._step(run, node, "error", str(err))
            run.failed = True
            return
        self._emit(fid, nid, "done", ports=ports)
        self._step(run, node, "ok", ", ".join(ports))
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

    async def _execute_node(self, node: dict, variables: dict[str, Any]) -> list[str]:
        """Führt einen Knoten aus und liefert die Ausgangs-Ports, denen gefolgt wird."""
        ntype = node["type"]
        cfg = node.get("config") or {}

        if ntype in TRIGGER_TYPES:
            return ["out"]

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
            await asyncio.sleep(amount * UNIT_SECONDS.get(cfg.get("unit", "seconds"), 1))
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
            if entities := cfg.get("entities"):
                data["entity_id"] = self._render(list(entities), variables)
            await self.hass.services.async_call(domain, name, data, blocking=True)
            return ["out"]

        if ntype == "action_notify":
            service = str(cfg.get("service") or "persistent_notification.create")
            domain, _, name = service.partition(".")
            if not name:
                raise ValueError("Benachrichtigungsdienst fehlt")
            data = {"message": self._render(str(cfg.get("message") or ""), variables)}
            if cfg.get("title"):
                data["title"] = self._render(str(cfg["title"]), variables)
            await self.hass.services.async_call(domain, name, data, blocking=True)
            return ["out"]

        raise ValueError(f"Unbekannter Knotentyp {ntype}")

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
