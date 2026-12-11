"""Konstanten für Flow Builder."""

DOMAIN = "flowbuilder"
STORAGE_KEY = "flowbuilder.flows"
STORAGE_VERSION = 1

EVENT_NODE = "flowbuilder_event"
PANEL_URL = "flowbuilder"
STATIC_URL = "/flowbuilder_static"

MAX_STEPS_PER_RUN = 500
MAX_RUN_LOG = 50

TRIGGER_TYPES = {
    "trigger_state",
    "trigger_time",
    "trigger_interval",
    "trigger_sun",
    "trigger_manual",
}
NODE_TYPES = TRIGGER_TYPES | {
    "split",
    "cond_time",
    "delay",
    "wait_state",
    "set_var",
    "action_service",
    "action_notify",
}
