"""Konstanten für Flow Builder."""

DOMAIN = "flowbuilder"
STORAGE_KEY = "flowbuilder.flows"
STORAGE_VERSION = 1

EVENT_NODE = "flowbuilder_event"
PANEL_URL = "flowbuilder"
STATIC_URL = "/flowbuilder_static"

MAX_STEPS_PER_RUN = 500
MAX_RUN_LOG = 50
DEFAULT_ACTION_TIMEOUT = 60  # Sekunden
PERSIST_DELAY_MIN = 30  # Pausen ab dieser Dauer überstehen einen Neustart
MAX_REPEAT = 100
MAX_FLOW_BYTES = 1_000_000
MAX_FIRES_PER_WINDOW = 60  # Starts je Flow ...
FIRE_WINDOW_SECONDS = 10  # ... innerhalb dieser Zeit
FORBIDDEN_EVENT_TYPES = {"*", EVENT_NODE}
PLATFORMS = ["switch"]
RUNS_KEY = "flowbuilder.runs"
PENDING_KEY = "flowbuilder.pending"

TRIGGER_TYPES = {
    "trigger_state",
    "trigger_time",
    "trigger_interval",
    "trigger_sun",
    "trigger_event",
    "trigger_manual",
}
NODE_TYPES = TRIGGER_TYPES | {
    "split",
    "join",
    "repeat",
    "loop_until",
    "end",
    "cond_time",
    "delay",
    "wait_state",
    "set_var",
    "action_service",
    "action_notify",
}
