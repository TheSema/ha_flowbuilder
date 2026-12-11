"""Tests für Flow-Engine, Trigger und WebSocket-API."""
from datetime import time as dtime, timedelta

import pytest
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_capture_events,
    async_fire_time_changed,
    async_mock_service,
)

from custom_components.flowbuilder.const import DOMAIN, EVENT_NODE
from custom_components.flowbuilder.engine import in_time_window, match_case


def flow(nodes, edges, enabled=True, name="T"):
    return {"name": name, "enabled": enabled, "nodes": nodes, "edges": edges}


def node(nid, ntype, **config):
    return {"id": nid, "type": ntype, "x": 0, "y": 0, "config": config}


def edge(a, b, port="out"):
    return {"from": a, "fromPort": port, "to": b}


@pytest.fixture
async def manager(hass):
    await hass.config.async_set_time_zone("UTC")
    entry = MockConfigEntry(domain=DOMAIN, data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    return hass.data[DOMAIN]


# ---- reine Logik --------------------------------------------------------
@pytest.mark.parametrize(
    ("op", "actual", "a", "b", "expected"),
    [
        ("eq", "on", "ON", None, True),
        ("eq", "21.0", "21", None, True),
        ("ne", "on", "off", None, True),
        ("gt", "25", "24", None, True),
        ("gt", "abc", "24", None, False),
        ("lt", 10, "18", None, True),
        ("between", "20", "18", "24", True),
        ("between", "30", "18", "24", False),
        ("between", "20", "24", "18", True),
        ("contains", "partly cloudy", "cloud", None, True),
        ("in", "home", "away, home", None, True),
        ("eq", None, "on", None, False),
    ],
)
def test_match_case(op, actual, a, b, expected):
    assert match_case(op, actual, a, b) is expected


def test_time_window_overnight():
    assert in_time_window(dtime(23, 0), dtime(22, 0), dtime(6, 0))
    assert in_time_window(dtime(5, 0), dtime(22, 0), dtime(6, 0))
    assert not in_time_window(dtime(12, 0), dtime(22, 0), dtime(6, 0))
    assert in_time_window(dtime(12, 0), dtime(8, 0), dtime(18, 0))


# ---- Engine -------------------------------------------------------------
async def test_state_trigger_split_branches(hass, manager):
    """Sensor-Trigger -> Splitter -> je nach Wert anderer Pfad."""
    on = async_mock_service(hass, "light", "turn_on")
    off = async_mock_service(hass, "light", "turn_off")
    note = async_mock_service(hass, "notify", "test")
    saved = await manager.async_save_flow(
        flow(
            [
                node("t", "trigger_state", entities=["sensor.temp"]),
                node(
                    "s",
                    "split",
                    source="state",
                    entity_id="sensor.temp",
                    mode="first",
                    cases=[
                        {"id": "cold", "op": "lt", "value": "18"},
                        {"id": "hot", "op": "gt", "value": "24"},
                    ],
                ),
                node("a", "action_service", service="light.turn_on", entities=["light.x"], data={"brightness": 50}),
                node("b", "action_service", service="light.turn_off", entities=["light.x"]),
                node("c", "action_notify", service="notify.test", message="Temp {{ trigger.to_state.state }}"),
            ],
            [edge("t", "s"), edge("s", "a", "cold"), edge("s", "b", "hot"), edge("s", "c", "else")],
        )
    )
    hass.states.async_set("sensor.temp", "20")  # Anfangswert (neue Entität löst nichts aus)
    await hass.async_block_till_done()
    assert not on
    hass.states.async_set("sensor.temp", "15")
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(on) == 1 and on[0].data == {"brightness": 50, "entity_id": ["light.x"]}
    assert not off and not note

    hass.states.async_set("sensor.temp", "30")
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(off) == 1 and not note

    hass.states.async_set("sensor.temp", "21")
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(note) == 1 and note[0].data["message"] == "Temp 21"
    assert manager.runs[0]["status"] == "ok"

    # deaktiviert -> keine weiteren Läufe
    await manager.async_set_enabled(saved["id"], False)
    hass.states.async_set("sensor.temp", "10")
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(on) == 1


async def test_parallel_branches_and_variables(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow(
            [
                node("t", "trigger_manual"),
                node("v", "set_var", name="x", value="{{ 20 + 1 }}"),
                node("a", "action_notify", service="notify.test", message="A{{ x }}"),
                node("b", "action_notify", service="notify.test", message="B{{ x }}"),
            ],
            [edge("t", "v"), edge("v", "a"), edge("v", "b")],
            enabled=False,
        )
    )
    f = next(iter(manager.flows.values()))
    assert manager.async_run_flow(f) == 1
    await hass.async_block_till_done(wait_background_tasks=True)
    assert sorted(c.data["message"] for c in calls) == ["A21", "B21"]


async def test_time_trigger_and_interval(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    freezer.move_to("2026-01-05 06:59:50+00:00")  # Montag
    wd = dt_util.now().weekday()
    await manager.async_save_flow(
        flow(
            [
                node("t", "trigger_time", time="07:00:00", weekdays=[wd]),
                node("n", "action_notify", service="notify.test", message="zeit"),
                node("i", "trigger_interval", every=30, unit="seconds"),
                node("m", "action_notify", service="notify.test", message="intervall"),
            ],
            [edge("t", "n"), edge("i", "m")],
        )
    )
    freezer.tick(timedelta(seconds=15))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert [c.data["message"] for c in calls].count("zeit") == 1
    freezer.tick(timedelta(seconds=31))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert [c.data["message"] for c in calls].count("intervall") >= 1


async def test_time_trigger_wrong_weekday(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    freezer.move_to("2026-01-05 06:59:50+00:00")
    other = (dt_util.now().weekday() + 1) % 7
    await manager.async_save_flow(
        flow(
            [node("t", "trigger_time", time="07:00:00", weekdays=[other]),
             node("n", "action_notify", service="notify.test", message="x")],
            [edge("t", "n")],
        )
    )
    freezer.tick(timedelta(seconds=15))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert not calls


async def test_wait_state_and_timeout(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.door", "on")
    await manager.async_save_flow(
        flow(
            [
                node("t", "trigger_manual"),
                node("w", "wait_state", entity_id="binary_sensor.door", to="off", timeout_seconds=60),
                node("ok", "action_notify", service="notify.test", message="zu"),
                node("to", "action_notify", service="notify.test", message="timeout"),
            ],
            [edge("t", "w"), edge("w", "ok", "out"), edge("w", "to", "timeout")],
            enabled=False,
        )
    )
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await hass.async_block_till_done()
    hass.states.async_set("binary_sensor.door", "off")
    await hass.async_block_till_done(wait_background_tasks=True)
    assert [c.data["message"] for c in calls] == ["zu"]

    # Timeout-Pfad
    hass.states.async_set("binary_sensor.door", "on")
    calls.clear()
    manager.async_run_flow(f)
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=61))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert [c.data["message"] for c in calls] == ["timeout"]


async def test_state_hold_for(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow(
            [node("t", "trigger_state", entities=["binary_sensor.d"], to="on", for_seconds=30),
             node("n", "action_notify", service="notify.test", message="offen")],
            [edge("t", "n")],
        )
    )
    hass.states.async_set("binary_sensor.d", "off")
    hass.states.async_set("binary_sensor.d", "on")
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=10))
    async_fire_time_changed(hass)
    hass.states.async_set("binary_sensor.d", "off")  # zurückgesetzt -> kein Auslösen
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=40))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert not calls
    hass.states.async_set("binary_sensor.d", "on")
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=31))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(calls) == 1


async def test_error_does_not_break_other_branch_and_cycle_guard(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    events = async_capture_events(hass, EVENT_NODE)
    await manager.async_save_flow(
        flow(
            [
                node("t", "trigger_manual"),
                node("bad", "action_service", service="nope.nothing"),
                node("good", "action_notify", service="notify.test", message="ok"),
            ],
            [edge("t", "bad"), edge("t", "good")],
            enabled=False,
        )
    )
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert len(calls) == 1
    assert any(e.data["status"] == "error" and e.data["node_id"] == "bad" for e in events)
    assert manager.runs[0]["status"] == "error"

    # Endlosschleife wird gestoppt
    await manager.async_save_flow(
        flow(
            [node("t", "trigger_manual"), node("a", "set_var", name="x", value="1"), node("b", "set_var", name="y", value="1")],
            [edge("t", "a"), edge("a", "b"), edge("b", "a")],
            enabled=False,
            name="Loop",
        )
    )
    loop = manager.find_flow("Loop")
    manager.async_run_flow(loop)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert manager.runs[0]["status"] == "error"


async def test_cond_time(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    freezer.move_to("2026-01-05 23:30:00+00:00")
    await manager.async_save_flow(
        flow(
            [node("t", "trigger_manual"), node("c", "cond_time", after="22:00:00", before="06:00:00"),
             node("y", "action_notify", service="notify.test", message="nacht"),
             node("n", "action_notify", service="notify.test", message="tag")],
            [edge("t", "c"), edge("c", "y", "yes"), edge("c", "n", "no")],
            enabled=False,
        )
    )
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert [c.data["message"] for c in calls] == ["nacht"]


async def test_sanitize_rejects_bad_input(hass, manager):
    with pytest.raises(ValueError):
        await manager.async_save_flow(flow([node("a", "evil")], []))
    with pytest.raises(ValueError):
        await manager.async_save_flow(flow([node("a", "delay"), node("a", "delay")], []))
    saved = await manager.async_save_flow(
        flow([node("a", "delay")], [edge("a", "ghost"), edge("a", "a")])
    )
    assert saved["edges"] == []


async def test_persistence(hass, manager, hass_storage):
    saved = await manager.async_save_flow(flow([node("t", "trigger_manual")], [], enabled=False))
    await hass.async_block_till_done(wait_background_tasks=True)
    assert hass_storage["flowbuilder.flows"]["data"]["flows"][0]["id"] == saved["id"]


async def test_websocket_and_service(hass, manager, hass_ws_client, hass_admin_user):
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "flowbuilder/save", "flow": flow([node("t", "trigger_manual")], [], enabled=False, name="WS")})
    res = await client.receive_json()
    assert res["success"] and res["result"]["name"] == "WS"
    fid = res["result"]["id"]
    await client.send_json({"id": 2, "type": "flowbuilder/flows"})
    assert len((await client.receive_json())["result"]) == 1
    await client.send_json({"id": 3, "type": "flowbuilder/run", "flow_id": fid})
    assert (await client.receive_json())["result"] == {"started": 1}
    await client.send_json({"id": 4, "type": "flowbuilder/enable", "flow_id": fid, "enabled": True})
    assert (await client.receive_json())["result"]["enabled"] is True
    await client.send_json({"id": 5, "type": "flowbuilder/save", "flow": {"nodes": [{"id": "x", "type": "bad"}]}})
    assert (await client.receive_json())["success"] is False
    await hass.services.async_call(DOMAIN, "run_flow", {"flow": "WS"}, blocking=True)
    await hass.async_block_till_done(wait_background_tasks=True)
    await client.send_json({"id": 6, "type": "flowbuilder/runs", "flow_id": fid})
    assert len((await client.receive_json())["result"]) == 2
    await client.send_json({"id": 7, "type": "flowbuilder/delete", "flow_id": fid})
    assert (await client.receive_json())["success"]
    assert not manager.flows
