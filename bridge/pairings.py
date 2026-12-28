"""Which devices the rider has chosen, and the file that remembers them.

The bridge owns that file and rewrites it whenever a client connects or
disconnects a device. A devices file (`--devices`) belongs to the user: it is only
ever read, and only when asked for.
"""

from __future__ import annotations

import os
from collections.abc import Iterable
from pathlib import Path
from typing import Any, Literal

import click
from pydantic import BaseModel, ConfigDict, ValidationError

from sensors.ble import ServiceKey


class Pairing(BaseModel):
    """A device the bridge keeps connected."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    address: str
    name: str | None = None
    # What it is used for, and everything it could be used for.
    roles: list[ServiceKey]
    services: list[ServiceKey]


class PairingFileError(Exception):
    """The paired-devices file can't be used."""


class _File(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    devices: list[Pairing]


def default_pairings_path() -> Path:
    # Per user rather than in the working directory, so that it doesn't matter
    # where the bridge is started from.
    return Path(click.get_app_dir("freewheel")) / "paired-devices.json"


class PairingStore:
    def __init__(self, path: Path) -> None:
        self.path = path

    def exists(self) -> bool:
        return self.path.exists()

    def load(self) -> list[Pairing]:
        """The remembered devices; none if nothing was ever saved. Raises
        `PairingFileError` rather than starting over, because the next save
        would wipe what is there."""
        try:
            return _File.model_validate_json(self.path.read_bytes()).devices
        except FileNotFoundError:
            return []
        except (OSError, ValidationError) as e:
            raise PairingFileError(
                f"Can't read the paired devices in {self.path}. Delete the file to start over "
                f"and pair your devices again.\n{e}"
            ) from e

    def save(self, pairings: list[Pairing]) -> None:
        """Raises OSError. Replaces the file in one step, so that a crash
        can't leave half of it."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_name(f"{self.path.name}.{os.getpid()}.tmp")
        temporary.write_text(
            _File(devices=pairings).model_dump_json(indent=2) + "\n", encoding="utf-8"
        )
        temporary.replace(self.path)


def from_devices_file(devices: Iterable[dict[str, Any]]) -> list[Pairing]:
    """Convert what `sensors.config.load_devices` returns. That format has one
    entry per service, so a device can be in it several times."""
    names: dict[str, str | None] = {}
    services: dict[str, list[ServiceKey]] = {}
    for d in devices:
        # The operating systems report addresses in upper case.
        address = str(d["address"]).upper()
        names[address] = names.get(address) or d.get("name")
        used = services.setdefault(address, [])
        if d["service"] not in used:
            used.append(d["service"])
    return [
        Pairing(address=address, name=names[address], roles=used, services=used)
        for address, used in services.items()
    ]
