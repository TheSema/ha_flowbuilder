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


# ---- Schleife bis … -------------------------------------------------------
def loop_flow(**cfg):
    cfg = {"interval_seconds": 5, **cfg}
    return flow(
        [node("t", "trigger_manual"), node("l", "loop_until", **cfg),
         notify("tick", "tick {{ repeat_index }}"), notify("fin", "fertig")],
        [edge("t", "l"), edge("l", "tick", "each"), edge("l", "fin", "done")],
        enabled=False,
    )


async def advance(hass, freezer, seconds):
    freezer.tick(timedelta(seconds=seconds))
    async_fire_time_changed(hass)
    await settle(hass)


async def test_loop_until_state(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.door", "on")
    await manager.async_save_flow(loop_flow(until_retrigger=False, until_entity="binary_sensor.door", until_state="off"))
    manager.async_run_flow(next(iter(manager.flows.values())))
    await settle(hass)
    assert msgs(calls) == ["tick 0"]
    await advance(hass, freezer, 5.1)
    assert msgs(calls) == ["tick 0", "tick 1"]
    hass.states.async_set("binary_sensor.door", "off")
    await settle(hass)
    assert msgs(calls)[-1] == "fertig"
    await advance(hass, freezer, 20)
    assert msgs(calls).count("fertig") == 1 and len([m for m in msgs(calls) if m.startswith("tick")]) == 2
    run = manager.runs[0]
    assert run["status"] == "ok" and any("Zustand erreicht" in s["msg"] for s in run["steps"])


async def test_loop_state_already_reached_skips_loop(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.door", "off")
    await manager.async_save_flow(loop_flow(until_retrigger=False, until_entity="binary_sensor.door", until_state="off"))
    manager.async_run_flow(next(iter(manager.flows.values())))
    await settle(hass)
    assert msgs(calls) == ["fertig"]


async def test_loop_until_retrigger(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(loop_flow())
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await settle(hass)
    assert msgs(calls) == ["tick 0"]
    manager.async_run_flow(f)  # Auslöser erneut -> alte Schleife endet, neue startet
    await settle(hass)
    assert msgs(calls) == ["tick 0", "tick 0"]  # kein "fertig" der alten Schleife
    await advance(hass, freezer, 5.1)
    assert msgs(calls) == ["tick 0", "tick 0", "tick 1"]  # nur noch eine Schleife läuft
    assert any(r["status"] == "ok" for r in manager.runs)


async def test_loop_retrigger_runs_done_when_enabled(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(loop_flow(done_on_retrigger=True))
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await settle(hass)
    manager.async_run_flow(f)
    await settle(hass)
    assert "fertig" in msgs(calls)


async def test_loop_retrigger_interrupts_long_body(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow([node("t", "trigger_manual"), node("l", "loop_until", interval_seconds=5),
              node("d", "delay", amount=10, unit="minutes"), notify("after", "nach Pause")],
             [edge("t", "l"), edge("l", "d", "each"), edge("d", "after")], enabled=False)
    )
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await settle(hass)
    assert len(manager.pending) == 1
    manager.async_run_flow(f)  # bricht die laufende Pause ab
    await settle(hass)
    assert len(manager.pending) == 1  # nur die der neuen Schleife; die alte wurde entfernt
    assert not calls


async def test_loop_template_max_and_timeout(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("input_boolean.stop", "off")
    await manager.async_save_flow(loop_flow(until_retrigger=False, until_template="is_state('input_boolean.stop','on')", name="x"))
    manager.async_run_flow(next(iter(manager.flows.values())))
    await settle(hass)
    hass.states.async_set("input_boolean.stop", "on")
    await advance(hass, freezer, 5.1)
    assert msgs(calls) == ["tick 0", "fertig"]

    calls.clear()
    await manager.async_save_flow({**loop_flow(until_retrigger=False, interval_seconds=1, max_iterations=3), "name": "Max"})
    manager.async_run_flow(manager.find_flow("Max"))
    for _ in range(5):
        await advance(hass, freezer, 1.1)
    assert msgs(calls) == ["tick 0", "tick 1", "tick 2", "fertig"]

    calls.clear()
    await manager.async_save_flow({**loop_flow(until_retrigger=False, interval_seconds=10, timeout_seconds=25), "name": "Zeit"})
    manager.async_run_flow(manager.find_flow("Zeit"))
    for _ in range(5):
        await advance(hass, freezer, 10)
    assert msgs(calls)[-1] == "fertig" and msgs(calls).count("fertig") == 1
    assert manager.runs[0]["steps"][-1]["status"] == "ok"


async def test_loop_iterations_do_not_hit_step_limit(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow({**loop_flow(until_retrigger=False, interval_seconds=1, max_iterations=600), "name": "Viele"})
    manager.async_run_flow(manager.find_flow("Viele"))
    await settle(hass)
    for _ in range(520):
        freezer.tick(timedelta(seconds=1.1))
        async_fire_time_changed(hass)
        await settle(hass)
    assert len(calls) >= 510
    assert manager.runs[0]["status"] == "running"


async def test_panel_gets_integration_version(hass, manager):
    import json
    import pathlib

    panel = hass.data["frontend_panels"]["flowbuilder"]
    manifest = json.loads((pathlib.Path(__file__).parents[1] / "custom_components/flowbuilder/manifest.json").read_text())
    assert panel.config["version"] == manifest["version"]
    assert f"?v=" in panel.config["_panel_custom"]["module_url"]


# ---- Schleife mit getrennten Ausgängen je Abbruchgrund ----------------------
def monitor_flow(**extra):
    """Überwachung: Auslöser erneut -> still beenden; Bewegung -> Alarm; Tür -> Hinweis."""
    return flow(
        [node("t", "trigger_manual"),
         node("l", "loop_until", interval_seconds=5, conditions=[
             {"id": "neu", "type": "retrigger", "label": "Neu gestartet"},
             {"id": "move", "type": "state", "label": "Bewegung", "entity": "binary_sensor.motion", "state": "on"},
             {"id": "door", "type": "state", "label": "Tür", "entity": "binary_sensor.door", "state": "on"}], **extra),
         notify("tick", "prüfe"), notify("neu_n", "neu gestartet"), notify("alarm", "ALARM"),
         notify("tuer", "Tür offen"), notify("fin", "fertig")],
        [edge("t", "l"), edge("l", "tick", "each"), edge("l", "neu_n", "neu"), edge("l", "alarm", "move"),
         edge("l", "tuer", "door"), edge("l", "fin", "done")],
        enabled=False, name="Überwachung",
    )


async def test_loop_distinct_exits_motion_goes_to_alarm(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.motion", "off")
    hass.states.async_set("binary_sensor.door", "off")
    await manager.async_save_flow(monitor_flow())
    manager.async_run_flow(manager.find_flow("Überwachung"))
    await settle(hass)
    await advance(hass, freezer, 5.1)
    assert msgs(calls) == ["prüfe", "prüfe"]
    hass.states.async_set("binary_sensor.motion", "on")
    await settle(hass)
    assert "ALARM" in msgs(calls) and "fertig" in msgs(calls)
    assert "neu gestartet" not in msgs(calls) and "Tür offen" not in msgs(calls)
    assert manager.runs[0]["status"] == "ok"
    assert any("Ende: Bewegung" in s["msg"] for s in manager.runs[0]["steps"])


async def test_loop_distinct_exits_retrigger_just_ends(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.motion", "off")
    hass.states.async_set("binary_sensor.door", "off")
    await manager.async_save_flow(monitor_flow())
    f = manager.find_flow("Überwachung")
    manager.async_run_flow(f)
    await settle(hass)
    manager.async_run_flow(f)  # Auslöser erneut
    await settle(hass)
    assert "neu gestartet" in msgs(calls)          # eigener Ausgang der alten Schleife
    assert "ALARM" not in msgs(calls)
    assert "fertig" not in msgs(calls)             # „Danach (immer)“ läuft bei Neustart nicht
    assert msgs(calls).count("prüfe") == 2         # neue Schleife läuft


async def test_loop_second_state_exit_is_independent(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.motion", "off")
    hass.states.async_set("binary_sensor.door", "off")
    await manager.async_save_flow(monitor_flow())
    manager.async_run_flow(manager.find_flow("Überwachung"))
    await settle(hass)
    hass.states.async_set("binary_sensor.door", "on")
    await settle(hass)
    assert "Tür offen" in msgs(calls) and "ALARM" not in msgs(calls)


async def test_loop_condition_precedence_and_no_conditions_runs_until_limit(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.motion", "on")  # beim Start bereits erfüllt -> keine Durchläufe
    hass.states.async_set("binary_sensor.door", "off")
    await manager.async_save_flow(monitor_flow())
    manager.async_run_flow(manager.find_flow("Überwachung"))
    await settle(hass)
    assert msgs(calls) == ["ALARM", "fertig"]


async def test_old_loop_config_still_works(hass, manager):
    """Flows aus v0.3.0 (until_*-Felder, Ausgang „done“) laufen unverändert."""
    calls = async_mock_service(hass, "notify", "test")
    hass.states.async_set("binary_sensor.door", "off")
    await manager.async_save_flow(loop_flow(until_retrigger=False, until_entity="binary_sensor.door", until_state="off"))
    manager.async_run_flow(next(iter(manager.flows.values())))
    await settle(hass)
    assert msgs(calls) == ["fertig"]


# ---- Ende (Sackgasse) -------------------------------------------------------
async def test_end_branch_is_dead_end(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow([node("t", "trigger_manual"), node("e", "end", scope="branch", reason="nichts zu tun"),
              notify("n", "weiter"), notify("never", "nie")],
             [edge("t", "e"), edge("t", "n")], enabled=False)
    )
    manager.async_run_flow(next(iter(manager.flows.values())))
    await settle(hass)
    assert msgs(calls) == ["weiter"]  # anderer Pfad läuft unbeeinträchtigt
    run = manager.runs[0]
    assert run["status"] == "ok"
    assert any(s["type"] == "end" and s["msg"] == "Pfad beendet: nichts zu tun" for s in run["steps"])


async def test_end_flow_stops_parallel_branches(hass, manager):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow([node("t", "trigger_manual"),
              node("d", "delay", amount=10, unit="minutes"), notify("late", "spät"),
              notify("early", "früh"), node("e", "end", scope="flow", reason="Abbruch {{ 1 + 1 }}"),
              notify("after", "nach Ende")],
             [edge("t", "d"), edge("d", "late"), edge("t", "early"), edge("early", "e"), edge("e", "after")],
             enabled=False)
    )
    manager.async_run_flow(next(iter(manager.flows.values())))
    await settle(hass)
    assert msgs(calls) == ["früh"]
    assert not manager.pending                      # die Pause des anderen Pfads ist abgebrochen und nicht vorgemerkt
    run = manager.runs[0]
    assert run["status"] == "ok"
    assert run["steps"][-1]["msg"] == "Lauf beendet: Abbruch 2"
    assert not manager._tasks.get(next(iter(manager.flows)), set())  # nichts läuft mehr
    await settle(hass)
    assert msgs(calls) == ["früh"]


async def test_end_flow_inside_loop_body_ends_whole_run(hass, manager, freezer):
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow(
        flow([node("t", "trigger_manual"),
              node("l", "loop_until", interval_seconds=5, conditions=[{"id": "m", "type": "max", "count": 100}]),
              notify("tick", "tick"), node("e", "end", scope="flow"), notify("fin", "fertig")],
             [edge("t", "l"), edge("l", "tick", "each"), edge("tick", "e"), edge("l", "fin", "done")],
             enabled=False)
    )
    manager.async_run_flow(next(iter(manager.flows.values())))
    await settle(hass)
    await advance(hass, freezer, 20)
    assert msgs(calls) == ["tick"]                  # genau ein Durchlauf, keine „Danach“-Aktion
    assert manager.runs[0]["status"] == "ok"


async def test_end_after_cancel_by_save_still_reports_cancel(hass, manager):
    """Ein von außen abgebrochener Lauf (Speichern) bleibt „cancelled“, auch wenn der Flow Ende-Bausteine enthält."""
    await manager.async_save_flow(
        flow([node("t", "trigger_manual"), node("d", "delay", amount=5, unit="minutes"), node("e", "end", scope="flow")],
             [edge("t", "d"), edge("d", "e")], enabled=False)
    )
    f = next(iter(manager.flows.values()))
    manager.async_run_flow(f)
    await settle(hass)
    await manager.async_save_flow(dict(f))
    await settle(hass)
    assert manager.runs[0]["status"] == "cancelled"
    assert not manager.pending


# ---- Alarmschaltung (examples/alarmschaltung.json) ----------------------------
async def test_alarm_example_flow(hass, manager, freezer):
    import json
    from pathlib import Path

    data = json.loads(Path("examples/alarmschaltung.json").read_text(encoding="utf-8"))
    for n in data["nodes"]:
        if n["type"] == "action_notify":
            n["config"]["service"] = "notify.test"
    calls = async_mock_service(hass, "notify", "test")
    for ent in ("tur", "fenster", "bewegungsmelder_gr", "bewegungsmelder_kl"):
        hass.states.async_set(f"binary_sensor.sensor_{ent}" if ent in ("tur", "fenster") else f"binary_sensor.{ent}", "off")
    await manager.async_save_flow({"name": data["name"], "enabled": True, "nodes": data["nodes"], "edges": data["edges"]})

    hass.bus.async_fire("zha_event", {"press_type": 1})  # falscher Tastendruck
    await settle(hass)
    assert msgs(calls) == []
    hass.bus.async_fire("zha_event", {"press_type": 2, "device_id": "x"})
    await settle(hass)
    assert msgs(calls) == []  # 30 s Verzögerung
    await advance(hass, freezer, 31)
    assert msgs(calls) == ["Alarmschaltung scharf – Überwachung läuft"]
    calls.clear()

    hass.states.async_set("binary_sensor.sensor_tur", "on")
    await settle(hass)
    assert len(calls) == 1 and "Sensor Tür" in msgs(calls)[0]
    hass.states.async_set("binary_sensor.bewegungsmelder_kl", "on")  # überwacht weiter
    await settle(hass)
    assert len(calls) == 2 and "Bewegungsmelder Kl." in msgs(calls)[1]
    hass.states.async_set("binary_sensor.bewegungsmelder_kl", "off")
    await settle(hass)
    await advance(hass, freezer, 2)
    hass.states.async_set("binary_sensor.bewegungsmelder_kl", "on")  # erneute Auslösung
    await settle(hass)
    assert len(calls) == 3
    calls.clear()

    hass.bus.async_fire("zha_event", {"press_type": 2})  # erneut -> deaktivieren
    await settle(hass)
    assert msgs(calls) == ["Alarmschaltung deaktiviert"]
    calls.clear()
    hass.states.async_set("binary_sensor.sensor_fenster", "on")
    await advance(hass, freezer, 5)
    assert msgs(calls) == []  # nichts mehr überwacht

    hass.bus.async_fire("zha_event", {"press_type": 2})  # wieder scharf stellen
    await settle(hass)
    await advance(hass, freezer, 31)
    assert any("scharf" in m for m in msgs(calls))  # offene Sensoren melden sich sofort


async def test_alarm_disarm_during_arming_delay(hass, manager, freezer):
    import json
    from pathlib import Path

    data = json.loads(Path("examples/alarmschaltung.json").read_text(encoding="utf-8"))
    for n in data["nodes"]:
        if n["type"] == "action_notify":
            n["config"]["service"] = "notify.test"
    calls = async_mock_service(hass, "notify", "test")
    await manager.async_save_flow({"name": "A", "enabled": True, "nodes": data["nodes"], "edges": data["edges"]})
    hass.bus.async_fire("zha_event", {"press_type": 2})
    await settle(hass)
    await advance(hass, freezer, 10)
    hass.bus.async_fire("zha_event", {"press_type": 2})  # noch in der Verzögerung
    await settle(hass)
    assert msgs(calls) == ["Alarmschaltung deaktiviert"]
    await advance(hass, freezer, 40)
    assert msgs(calls) == ["Alarmschaltung deaktiviert"]  # wird nicht doch noch scharf
