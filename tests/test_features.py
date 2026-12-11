"""Tests für neue Funktionen: Start-Verhalten, Attribute, Schleifen, Pausen, Schalter."""
from datetime import timedelta

from homeassistant.components.switch import DOMAIN as SWITCH
from homeassistant.helpers import entity_registry as er
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import (
    async_fire_time_changed,
    async_mock_service,
)

from custom_components.flowbuilder.const import DOMAIN
from custom_components.flowbuilder.engine import FlowManager

from .test_engine import edge, flow, manager, node  # noqa: F401


async def settle(hass):
    """Lässt Hintergrund-Läufe bis zur nächsten Pause/Warteposition laufen."""
    import asyncio

    for _ in range(20):
        await asyncio.sleep(0)
    await hass.async_block_till_done()


def msgs(calls):
    return [c.data["message"] for c in calls]


def notify(nid, message="x"):
    return node(nid, "action_notify", service="notify.test", message=message)


async def test_new_entity_does_not_fire(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(flow([node("t", "trigger_state", entities=["sensor.new"]), notify("n")], [edge("t", "n")]))
    hass.states.async_set("sensor.new", "5")
    await hass.async_block_till_done(wait_background_tasks=True)
    assert not calls
    hass.states.async_set("sensor.new", "6")
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(calls) == 1


async def test_attribute_and_threshold_triggers(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("sensor.bat", "50", {"battery": 80})
    await manager.async_save_flow(
        flow(
            [
                node("t", "trigger_state", entities=["sensor.bat"], attribute="battery", below=20),
                notify("n", "batterie leer"),
                node("u", "trigger_state", entities=["sensor.bat"], above=100),
                notify("m", "zu hoch"),
            ],
            [edge("t", "n"), edge("u", "m")],
        )
    )
    hass.states.async_set("sensor.bat", "60", {"battery": 80})  # Attribut unverändert
    await hass.async_block_till_done()
    hass.states.async_set("sensor.bat", "60", {"battery": 30})  # Änderung, aber nicht unter 20
    await hass.async_block_till_done()
    assert not calls
    hass.states.async_set("sensor.bat", "60", {"battery": 15})  # kreuzt die Schwelle
    await hass.async_block_till_done(wait_background_tasks=True)
    hass.states.async_set("sensor.bat", "60", {"battery": 10})  # bereits darunter -> kein erneutes Auslösen
    await hass.async_block_till_done(wait_background_tasks=True)
    assert msgs(calls) == ["batterie leer"]
    hass.states.async_set("sensor.bat", "150", {"battery": 10})
    await hass.async_block_till_done(wait_background_tasks=True)
    assert msgs(calls) == ["batterie leer", "zu hoch"]


async def test_join_runs_once(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow(
            [node("t", "trigger_manual"), node("a", "set_var", name="a", value="1"), node("b", "set_var", name="b", value="1"),
             node("j", "join"), notify("n", "einmal")],
            [edge("t", "a"), edge("t", "b"), edge("a", "j"), edge("b", "j"), edge("j", "n")],
            enabled=False,
        )
    )
    manager.async_run_flow(next(iter(manager.flows.values())))
    await hass.async_block_till_done(wait_background_tasks=True)
    assert msgs(calls) == ["einmal"]


async def test_repeat_count_and_items(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow(
            [node("t", "trigger_manual"),
             node("r", "repeat", mode="count", count=3),
             node("e", "action_notify", service="notify.test", message="#{{ repeat_index }}"),
             node("d", "action_notify", service="notify.test", message="fertig"),
             node("r2", "repeat", mode="items", items="a, b"),
             node("e2", "action_notify", service="notify.test", message="item {{ item }}")],
            [edge("t", "r"), edge("r", "e", "each"), edge("r", "d", "done"), edge("d", "r2"), edge("r2", "e2", "each")],
            enabled=False,
        )
    )
    manager.async_run_flow(next(iter(manager.flows.values())))
    await hass.async_block_till_done(wait_background_tasks=True)
    assert msgs(calls) == ["#0", "#1", "#2", "fertig", "item a", "item b"]


async def test_action_targets_and_timeout(hass, manager, freezer):
    import asyncio

    calls = async_mock_service(hass, "light", "turn_on")

    async def slow(call):
        await asyncio.sleep(1000)

    hass.services.async_register("test", "slow", slow)
    await manager.async_save_flow(
        flow(
            [node("t", "trigger_manual"),
             node("a", "action_service", service="light.turn_on", areas=["kitchen"], labels=["lbl"], entities=["light.x"]),
             node("s", "action_service", service="test.slow", timeout_seconds=5)],
            [edge("t", "a"), edge("t", "s")],
            enabled=False,
        )
    )
    manager.async_run_flow(next(iter(manager.flows.values())))
    await hass.async_block_till_done()
    assert calls[0].data == {"area_id": ["kitchen"], "label_id": ["lbl"], "entity_id": ["light.x"]}
    freezer.tick(timedelta(seconds=6))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    run = manager.runs[0]
    assert run["status"] == "error"
    assert any("Zeitlimit" in s["msg"] for s in run["steps"])


async def test_long_delay_survives_restart(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow([node("t", "trigger_manual"), node("d", "delay", amount=10, unit="minutes"), notify("n", "nach Pause {{ v }}"),
              node("v", "set_var", name="v", value="42")],
             [edge("t", "v"), edge("v", "d"), edge("d", "n")], enabled=False)
    )
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await settle(hass)
    assert len(manager.pending) == 1

    # "Neustart": alter Manager wird gestoppt, neuer übernimmt den gespeicherten Stand
    saved_pending = dict(manager.pending)
    manager.async_stop()
    await hass.async_block_till_done()
    assert not calls
    new = FlowManager(hass)
    new.flows = manager.flows
    new.pending = saved_pending
    new._started(hass)
    freezer.tick(timedelta(minutes=11))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert msgs(calls) == ["nach Pause 42"]
    assert not new.pending


async def test_cancel_by_save_drops_pending(hass, manager):
    await manager.async_save_flow(flow([node("t", "trigger_manual"), node("d", "delay", amount=5, unit="minutes")], [edge("t", "d")], enabled=False))
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await settle(hass)
    assert len(manager.pending) == 1
    await manager.async_save_flow(dict(f))
    assert not manager.pending


async def test_switch_entity_lifecycle(hass, manager):
    saved = await manager.async_save_flow(flow([node("t", "trigger_manual")], [], enabled=False, name="Nachtlicht"))
    await hass.async_block_till_done()
    state = hass.states.get("switch.flow_nachtlicht")
    assert state and state.state == "off"
    await hass.services.async_call(SWITCH, "turn_on", {"entity_id": "switch.flow_nachtlicht"}, blocking=True)
    assert manager.flows[saved["id"]]["enabled"] is True
    await manager.async_set_enabled(saved["id"], False)
    await hass.async_block_till_done()
    assert hass.states.get("switch.flow_nachtlicht").state == "off"
    await manager.async_delete_flow(saved["id"])
    await hass.async_block_till_done()
    assert hass.states.get("switch.flow_nachtlicht") is None
    assert not er.async_get(hass).entities


async def test_runs_record_info(hass, manager):
    async_mock_service(hass, "notify", "test")
    hass.states.async_set("sensor.t", "21")
    await manager.async_save_flow(
        flow([node("t", "trigger_manual"),
              node("s", "split", source="state", entity_id="sensor.t", cases=[{"id": "c", "op": "gt", "value": "20"}]),
              notify("n")],
             [edge("t", "s"), edge("s", "n", "c")], enabled=False)
    )
    manager.async_run_flow(next(iter(manager.flows.values())))
    await hass.async_block_till_done(wait_background_tasks=True)
    run = manager.runs[0]
    assert run["trigger"]["platform"] == "manual"
    assert run["steps"][0]["msg"] == "Wert: 21"
