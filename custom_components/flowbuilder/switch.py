"""Pro Flow ein Schalter: Flow aktivieren/deaktivieren, auch aus Dashboards und Automationen."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .engine import FlowManager


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    manager: FlowManager = hass.data[DOMAIN]
    entities: dict[str, FlowSwitch] = {}

    @callback
    def _handle(event: str, flow: dict) -> None:
        fid = flow["id"]
        if event == "added" and fid not in entities:
            entities[fid] = FlowSwitch(manager, fid)
            async_add_entities([entities[fid]])
        elif event == "updated":
            if (ent := entities.get(fid)) is not None and ent.hass is not None:
                ent.async_write_ha_state()
        elif event == "removed":
            entities.pop(fid, None)
            registry = er.async_get(hass)
            if entity_id := registry.async_get_entity_id("switch", DOMAIN, f"{DOMAIN}_{fid}"):
                registry.async_remove(entity_id)

    entry.async_on_unload(manager.add_listener(_handle))
    for fid in manager.flows:
        entities[fid] = FlowSwitch(manager, fid)
    async_add_entities(list(entities.values()))


class FlowSwitch(SwitchEntity):
    """Aktiv-Schalter eines Flows."""

    _attr_should_poll = False
    _attr_icon = "mdi:graph-outline"

    def __init__(self, manager: FlowManager, flow_id: str) -> None:
        self._manager = manager
        self._flow_id = flow_id
        self._attr_unique_id = f"{DOMAIN}_{flow_id}"

    @property
    def _flow(self) -> dict | None:
        return self._manager.flows.get(self._flow_id)

    @property
    def name(self) -> str:
        flow = self._flow
        return f"Flow: {flow['name']}" if flow else "Flow"

    @property
    def available(self) -> bool:
        return self._flow is not None

    @property
    def is_on(self) -> bool:
        return bool(self._flow and self._flow.get("enabled"))

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        last = next((r for r in self._manager.runs if r["flow_id"] == self._flow_id), None)
        return {
            "flow_id": self._flow_id,
            "last_run": last["started"] if last else None,
            "last_status": last["status"] if last else None,
        }

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self._manager.async_set_enabled(self._flow_id, True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self._manager.async_set_enabled(self._flow_id, False)
