"""Flow Builder – grafische Drag-&-Drop-Automationen für Home Assistant."""

from __future__ import annotations

import os

import voluptuous as vol

from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.loader import async_get_integration

from .const import DOMAIN, PANEL_URL, PLATFORMS, STATIC_URL
from .engine import FlowManager

_STATIC_KEY = f"{DOMAIN}_static_registered"


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    manager = FlowManager(hass)
    await manager.async_load()
    hass.data[DOMAIN] = manager

    websocket_api.async_register_command(hass, ws_list)
    websocket_api.async_register_command(hass, ws_save)
    websocket_api.async_register_command(hass, ws_delete)
    websocket_api.async_register_command(hass, ws_enable)
    websocket_api.async_register_command(hass, ws_run)
    websocket_api.async_register_command(hass, ws_runs)
    websocket_api.async_register_command(hass, ws_overview)

    frontend_dir = os.path.join(os.path.dirname(__file__), "frontend")
    if not hass.data.get(_STATIC_KEY):
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_URL, frontend_dir, cache_headers=False)]
        )
        hass.data[_STATIC_KEY] = True

    version = int(
        await hass.async_add_executor_job(
            os.path.getmtime, os.path.join(frontend_dir, "flowbuilder-panel.js")
        )
    )
    integration = await async_get_integration(hass, DOMAIN)
    await panel_custom.async_register_panel(
        hass,
        webcomponent_name="flowbuilder-panel",
        frontend_url_path=PANEL_URL,
        module_url=f"{STATIC_URL}/flowbuilder-panel.js?v={version}",
        sidebar_title="Flow Builder",
        sidebar_icon="mdi:graph-outline",
        require_admin=True,
        config={"version": str(integration.version)},
    )

    async def _run_flow(call: ServiceCall) -> None:
        # Flows handeln mit Systemrechten: Nutzer ohne Adminrechte dürfen sie nicht starten.
        if call.context.user_id:
            user = await hass.auth.async_get_user(call.context.user_id)
            if user is None or not user.is_admin:
                raise Unauthorized(context=call.context)
        flow = manager.find_flow(call.data["flow"])
        if flow is None:
            raise HomeAssistantError(f"Flow '{call.data['flow']}' nicht gefunden")
        manager.async_run_flow(flow)

    hass.services.async_register(
        DOMAIN, "run_flow", _run_flow, vol.Schema({vol.Required("flow"): str})
    )

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    manager.async_start()
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    manager: FlowManager | None = hass.data.pop(DOMAIN, None)
    if manager:
        manager.async_stop()
    frontend.async_remove_panel(hass, PANEL_URL)
    hass.services.async_remove(DOMAIN, "run_flow")
    return True


# --------------------------------------------------------------------------
# WebSocket-API (nur Administratoren)
# --------------------------------------------------------------------------
def _mgr(hass: HomeAssistant) -> FlowManager:
    return hass.data[DOMAIN]


@websocket_api.websocket_command({vol.Required("type"): "flowbuilder/flows"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_list(hass, connection, msg):
    connection.send_result(msg["id"], list(_mgr(hass).flows.values()))


@websocket_api.websocket_command(
    {vol.Required("type"): "flowbuilder/save", vol.Required("flow"): dict}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_save(hass, connection, msg):
    try:
        flow = await _mgr(hass).async_save_flow(msg["flow"])
    except (ValueError, TypeError) as err:
        connection.send_error(msg["id"], "invalid_format", str(err))
        return
    connection.send_result(msg["id"], flow)


@websocket_api.websocket_command(
    {vol.Required("type"): "flowbuilder/delete", vol.Required("flow_id"): str}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_delete(hass, connection, msg):
    await _mgr(hass).async_delete_flow(msg["flow_id"])
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "flowbuilder/enable",
        vol.Required("flow_id"): str,
        vol.Required("enabled"): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_enable(hass, connection, msg):
    if msg["flow_id"] not in _mgr(hass).flows:
        connection.send_error(msg["id"], "not_found", "Flow nicht gefunden")
        return
    flow = await _mgr(hass).async_set_enabled(msg["flow_id"], msg["enabled"])
    connection.send_result(msg["id"], flow)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "flowbuilder/run",
        vol.Required("flow_id"): str,
        vol.Optional("node_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_run(hass, connection, msg):
    flow = _mgr(hass).flows.get(msg["flow_id"])
    if flow is None:
        connection.send_error(msg["id"], "not_found", "Flow nicht gefunden")
        return
    started = _mgr(hass).async_run_flow(flow, msg.get("node_id"))
    connection.send_result(msg["id"], {"started": started})


@websocket_api.websocket_command(
    {vol.Required("type"): "flowbuilder/runs", vol.Optional("flow_id"): str}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_runs(hass, connection, msg):
    runs = [
        r
        for r in _mgr(hass).runs
        if msg.get("flow_id") in (None, r["flow_id"])
    ]
    connection.send_result(msg["id"], runs)


@websocket_api.websocket_command({vol.Required("type"): "flowbuilder/overview"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_overview(hass, connection, msg):
    connection.send_result(msg["id"], _mgr(hass).async_overview())
