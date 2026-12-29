"""Tests for bridge.messages.

The last section parses every example in docs/MESSAGE_PROTOCOL.md through the
Pydantic models, so the doc and the code can't drift apart silently.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from bridge.messages import (
    ConnectDeviceMsg,
    SensorDiscoveredMsg,
    SessionPauseMsg,
    SessionResumeMsg,
    SessionStartMsg,
    SessionStopMsg,
    SetResistanceErgData,
    SetResistanceMsg,
    SetResistanceSimData,
    TelemetryStateMsg,
    parse_any,
    parse_incoming,
    unknown_type_of,
)


def test_telemetry_state_roundtrip():
    payload = {
        "type": "telemetry.state",
        "v": 1,
        "ts": 1714982400000,
        "data": {
            "power_w": 215.4,
            "cadence_rpm": 88.0,
            "speed_mps": 9.72,
            "hr_bpm": 142,
            "distance_m": 1284.55,
            "gradient_pct": 2.5,
            "timestamp_ms": 1714982400000,
        },
    }
    msg = parse_any(payload)
    assert isinstance(msg, TelemetryStateMsg)
    assert msg.data.power_w == pytest.approx(215.4)
    # null hr_bpm should be accepted
    payload["data"]["hr_bpm"] = None
    parse_any(payload)


def test_sensor_discovered_snapshot():
    payload = {
        "type": "sensor.discovered",
        "v": 1,
        "ts": 1,
        "data": {
            "devices": [
                {
                    "id": "AA:BB:CC:DD:EE:FF",
                    "name": "Wahoo KICKR ABC1",
                    "kind": "trainer",
                    "rssi": -54,
                    "connected": False,
                    "services": ["ftms", "cycling_power"],
                }
            ]
        },
    }
    msg = parse_any(payload)
    assert isinstance(msg, SensorDiscoveredMsg)
    assert msg.data.devices[0].kind == "trainer"


def test_set_resistance_sim_vs_erg_discriminator():
    sim = parse_incoming(
        json.dumps(
            {
                "type": "control.set_resistance",
                "v": 1,
                "ts": 1,
                "data": {"mode": "sim", "gradient_pct": 4.5},
            }
        )
    )
    erg = parse_incoming(
        json.dumps(
            {
                "type": "control.set_resistance",
                "v": 1,
                "ts": 1,
                "data": {"mode": "erg", "erg_watts": 220},
            }
        )
    )
    assert isinstance(sim, SetResistanceMsg)
    assert isinstance(sim.data, SetResistanceSimData)
    assert isinstance(erg.data, SetResistanceErgData)


def test_connect_device():
    msg = parse_incoming(
        {
            "type": "control.connect_device",
            "v": 1,
            "ts": 1,
            "data": {"id": "AA:BB:CC:DD:EE:FF", "role": "trainer"},
        }
    )
    assert isinstance(msg, ConnectDeviceMsg)


def test_session_lifecycle():
    start = parse_incoming(
        {
            "type": "session.start",
            "v": 1,
            "ts": 1,
            "data": {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5, "label": "Tuesday Z2"},
        }
    )
    pause = parse_incoming({"type": "session.pause", "v": 1, "ts": 1, "data": {}})
    resume = parse_incoming({"type": "session.resume", "v": 1, "ts": 1, "data": {}})
    stop = parse_incoming({"type": "session.stop", "v": 1, "ts": 1, "data": {"save": True}})
    assert isinstance(start, SessionStartMsg)
    assert isinstance(pause, SessionPauseMsg)
    assert isinstance(resume, SessionResumeMsg)
    assert isinstance(stop, SessionStopMsg)


def test_unknown_type_rejected():
    with pytest.raises(ValidationError):
        parse_incoming({"type": "control.does_not_exist", "v": 1, "ts": 1, "data": {}})


def test_extra_fields_rejected():
    # extra="forbid" should catch typos that would otherwise be silently dropped
    with pytest.raises(ValidationError):
        parse_incoming(
            {
                "type": "session.stop",
                "v": 1,
                "ts": 1,
                "data": {"save": True, "saev": True},
            }
        )


def test_erg_watts_bounds():
    with pytest.raises(ValidationError):
        parse_incoming(
            {
                "type": "control.set_resistance",
                "v": 1,
                "ts": 1,
                "data": {"mode": "erg", "erg_watts": -5},
            }
        )


def test_unknown_version_rejected():
    # Every message type is at v1; a v2 message has a shape we don't know.
    with pytest.raises(ValidationError):
        parse_incoming({"type": "session.pause", "v": 2, "ts": 1, "data": {}})


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity"])
def test_non_finite_numbers_rejected(literal):
    # The JSON parser accepts these literals, but they serialize back out as
    # `null` — one of them in gradient_pct would null a non-nullable field of
    # every later telemetry.state.
    raw = (
        '{"type": "control.set_resistance", "v": 1, "ts": 1,'
        f' "data": {{"mode": "sim", "gradient_pct": {literal}}}}}'
    )
    with pytest.raises(ValidationError):
        parse_incoming(raw)


class TestUnknownTypeOf:
    def _error(self, raw) -> ValidationError:
        with pytest.raises(ValidationError) as exc:
            parse_incoming(raw)
        return exc.value

    def test_unknown_type_is_named(self):
        e = self._error({"type": "control.does_not_exist", "v": 1, "ts": 1, "data": {}})
        assert unknown_type_of(e) == "control.does_not_exist"

    def test_backend_to_client_type_is_unknown_as_incoming(self):
        # telemetry.state is a real type, but not one a client may send.
        e = self._error({"type": "telemetry.state", "v": 1, "ts": 1, "data": {}})
        assert unknown_type_of(e) == "telemetry.state"

    def test_bad_nested_discriminator_is_not_an_unknown_type(self):
        e = self._error(
            {
                "type": "control.set_resistance",
                "v": 1,
                "ts": 1,
                "data": {"mode": "turbo", "gradient_pct": 1.0},
            }
        )
        assert unknown_type_of(e) is None

    def test_malformed_json_is_not_an_unknown_type(self):
        assert unknown_type_of(self._error("not json")) is None

    def test_errors_never_quote_what_was_sent(self):
        # They are logged and sent back.
        for data in ({"route_id": ["hush"]}, {"route_id": "hush" * 99}, "hush"):
            message = {"type": "routes.select", "v": 1, "ts": 1, "data": data}
            assert "hush" not in str(self._error(message))
        assert "hush" not in str(self._error('{"type": "routes.select", "hush'))

    def test_missing_type_is_not_an_unknown_type(self):
        assert unknown_type_of(self._error({"v": 1, "ts": 1, "data": {}})) is None


# ---------------------------------------------------------------------------
# docs/MESSAGE_PROTOCOL.md examples
# ---------------------------------------------------------------------------

_PROTOCOL_DOC = Path(__file__).parent.parent / "docs" / "MESSAGE_PROTOCOL.md"
# A JSON string, or a // comment. Matching strings first means a `//` inside
# one is never mistaken for a comment.
_STRING_OR_COMMENT = re.compile(r'"(?:\\.|[^"\\])*"|//[^\n]*')


def _doc_examples() -> list[dict]:
    blocks = re.findall(
        r"```jsonc\n(.*?)```", _PROTOCOL_DOC.read_text(encoding="utf-8"), flags=re.DOTALL
    )
    examples = []
    for block in blocks:
        if "{ ... }" in block:
            continue  # the envelope sketch, not a concrete message
        stripped = _STRING_OR_COMMENT.sub(
            lambda m: m.group(0) if m.group(0).startswith('"') else "", block
        )
        examples.append(json.loads(stripped))
    return examples


def test_doc_has_an_example_for_every_message_type():
    documented = {ex["type"] for ex in _doc_examples()}
    assert documented == {
        "telemetry.state",
        "route.loaded",
        "routes.list",
        "routes.added",
        "routes.get_list",
        "routes.select",
        "routes.add",
        "routes.remove",
        "routes.set_biome",
        "workouts.list",
        "workouts.added",
        "profiles.list",
        "profiles.added",
        "profiles.get_list",
        "profiles.add",
        "profiles.change",
        "profiles.remove",
        "workout.state",
        "efforts.state",
        "records.list",
        "ghosts.list",
        "ghost.loaded",
        "workouts.get_list",
        "workouts.select",
        "workouts.add",
        "workouts.remove",
        "workouts.skip",
        "workouts.leave",
        "sensor.discovered",
        "trainer.state",
        "remote.state",
        "remote.button",
        "app.state",
        "app.quit",
        "control.shift",
        "error",
        "control.set_resistance",
        "control.start_scan",
        "control.stop_scan",
        "control.connect_device",
        "control.disconnect_device",
        "session.start",
        "session.pause",
        "session.resume",
        "session.stop",
        "session.summary",
        "rides.list",
        "rides.updated",
        "rides.screenshot",
        "rides.get_list",
        "rides.get_screenshot",
        "rides.get_file",
        "rides.set_label",
        "rides.file",
        "rides.add_screenshot",
    }


@pytest.mark.parametrize("example", _doc_examples(), ids=lambda ex: ex["type"])
def test_doc_example_parses(example):
    # The doc promises that the Pydantic models are authoritative; this is
    # what actually holds the two together.
    assert parse_any(example).type == example["type"]
