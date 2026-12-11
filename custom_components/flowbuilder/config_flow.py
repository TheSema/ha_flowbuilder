"""Config Flow: eine einzige Instanz, keine Eingaben nötig."""

from __future__ import annotations

from homeassistant.config_entries import ConfigFlow

from .const import DOMAIN


class FlowBuilderConfigFlow(ConfigFlow, domain=DOMAIN):
    """Einrichtung per Klick."""

    VERSION = 1

    async def async_step_user(self, user_input=None):
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")
        if user_input is not None:
            return self.async_create_entry(title="Flow Builder", data={})
        return self.async_show_form(step_id="user")
