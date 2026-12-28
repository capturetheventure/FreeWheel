"""Tests for `sensors.config.load_devices` — the devices.toml loader shared by
`sensors monitor` and the bridge."""

from __future__ import annotations

from pathlib import Path

import pytest

from sensors.config import DeviceConfigError, load_devices


def _write(tmp_path: Path, text: str) -> Path:
    path = tmp_path / "devices.toml"
    path.write_text(text)
    return path


def test_valid_file(tmp_path):
    path = _write(
        tmp_path,
        """
        [[device]]
        address = "AA:BB:CC:DD:EE:FF"
        service = "trainer"
        name    = "Wahoo KICKR"

        [[device]]
        address = "11:22:33:44:55:66"
        service = "hr"
        """,
    )
    devices = load_devices(path)
    assert [(d["address"], d["service"]) for d in devices] == [
        ("AA:BB:CC:DD:EE:FF", "trainer"),
        ("11:22:33:44:55:66", "hr"),
    ]


@pytest.mark.parametrize(
    ("text", "match"),
    [
        ("", "No \\[\\[device\\]\\] entries"),
        ('[[device]]\nservice = "hr"\n', "needs `address` and `service`"),
        ('[[device]]\naddress = "AA"\n', "needs `address` and `service`"),
        ('[[device]]\naddress = "AA"\nservice = "heart_rate"\n', "service must be one of"),
        ("[[device]\n", "not valid TOML"),
    ],
)
def test_invalid_file(tmp_path, text, match):
    with pytest.raises(DeviceConfigError, match=match):
        load_devices(_write(tmp_path, text))
