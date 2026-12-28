"""The riders of this installation, and the file that remembers them.

A profile is a rider's name and settings: a set of preferences, not a login.
The masses and the FTP a ride is computed with still come with its
`session.start`; what the bridge itself needs from here is whose ride it is, and
whether it pauses by itself and how much of the hills the trainer lets them feel.

The file is read again before every change, and nothing waits in between, so
changes from several clients simply apply one after the other. A file that can't
be understood is put aside, never written over: nobody should be kept from
riding by it, and nobody's settings should be lost by it either.

No asyncio here. The file is small; reading it takes no time worth mentioning.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path
from typing import Any, Literal

import structlog
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from bridge.messages import ProfileData

log = structlog.get_logger(__name__)

MAX_PROFILES = 50


class ProfileRequestError(Exception):
    """The request can't be met. The message is for the rider."""


class Profile(ProfileData):
    """As it is kept. A setting that is new in `ProfileData` needs a default, for
    the files from before it."""

    # A newer version may have added something.
    model_config = ConfigDict(extra="ignore", frozen=True)

    # Rides from before there were profiles only have a label. They stay with
    # the rider of that name, also when the rider is called something else now.
    former_names: list[str] = Field(default_factory=list)

    def is_called(self, name: str) -> bool:
        return self.name.casefold() == name.casefold()

    def has_ridden(self, profile_id: str | None, label: str | None) -> bool:
        """Whether a ride with this owner and label is one of theirs."""
        if profile_id is not None:
            return profile_id == self.id
        known = {name.casefold() for name in (self.name, *self.former_names)}
        return label is not None and label.strip().casefold() in known


class _File(BaseModel):
    version: Literal[1] = 1
    profiles: list[Any]


class ProfileStore:
    def __init__(self, path: Path) -> None:
        self.path = path

    def profiles(self) -> list[Profile]:
        """In the order they were added. Raises `ProfileRequestError` if there is
        a file that can't be read, as opposed to understood."""
        try:
            content = self.path.read_bytes()
        except FileNotFoundError:
            return []
        except OSError as e:
            raise ProfileRequestError(f"Can't read the riders in {self.path}: {e.strerror}.") from e
        try:
            entries = _File.model_validate(json.loads(content)).profiles
        except (ValueError, RecursionError):  # not JSON, not ours, or not UTF-8
            self._put_aside(content, move=True)
            return []
        profiles: dict[str, Profile] = {}
        for entry in entries:
            try:
                profile = Profile.model_validate(entry)
            except ValidationError:
                continue
            profiles.setdefault(profile.id, profile)
        if len(profiles) < len(entries):
            self._put_aside(content, move=False)
            self._save(list(profiles.values()))
        return list(profiles.values())

    def find(self, profile_id: str) -> Profile:
        return _pick(profile_id, self.profiles())

    # These raise `ProfileRequestError`, or `OSError` if the file can't be written.

    def add(self, settings: dict[str, Any]) -> Profile:
        profiles = self.profiles()
        if len(profiles) >= MAX_PROFILES:
            raise ProfileRequestError(f"There are {MAX_PROFILES} riders already.")
        profile = Profile(**settings, id=secrets.token_hex(4))
        self._require_free(profile.name, profiles)
        self._save([*_give_up(profile.name, profiles), profile])
        return profile

    def change(self, profile_id: str, settings: dict[str, Any]) -> None:
        """Changes only what is in `settings`, so that two clients changing
        different things don't undo each other."""
        profiles = self.profiles()
        before = _pick(profile_id, profiles)
        others = [p for p in profiles if p.id != profile_id]
        name = settings.get("name", before.name)
        former = [n for n in before.former_names if n.casefold() != name.casefold()]
        if not before.is_called(name):
            self._require_free(name, others)
            others = _give_up(name, others)
            former.append(before.name)
        after = before.model_copy(update={**settings, "former_names": former})
        if after == before:
            return
        changed = {p.id: p for p in (*others, after)}
        self._save([changed[p.id] for p in profiles])

    def remove(self, profile_id: str) -> None:
        profiles = self.profiles()
        _pick(profile_id, profiles)
        others = [p for p in profiles if p.id != profile_id]
        if not others:
            raise ProfileRequestError("The last rider can't be removed. Add another one first.")
        self._save(others)

    # ---- inside ----------------------------------------------------------

    def _require_free(self, name: str, others: list[Profile]) -> None:
        if any(p.is_called(name) for p in others):
            raise ProfileRequestError(f"There already is a rider called {name}.")

    def _save(self, profiles: list[Profile]) -> None:
        """In one step, so that nobody ever sees half a file."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        content = _File(profiles=[p.model_dump() for p in profiles]).model_dump_json(indent=2)
        temporary = self.path.with_name(f"{self.path.name}.{os.getpid()}.tmp")
        try:
            temporary.write_text(content + "\n", encoding="utf-8")
            temporary.replace(self.path)
        finally:
            temporary.unlink(missing_ok=True)

    def _put_aside(self, content: bytes, *, move: bool) -> None:
        kept = self.path.with_name(f"{self.path.stem}.damaged-{time.time_ns()}{self.path.suffix}")
        try:
            if move:
                self.path.replace(kept)
            else:
                kept.write_bytes(content)
        except OSError as e:
            # Whatever is saved next would be written over it.
            raise ProfileRequestError(
                f"The riders in {self.path} are damaged and can't be put aside: {e.strerror}."
            ) from e
        log.warning("profiles_file_damaged", kept_as=str(kept))


def _pick(profile_id: str, profiles: list[Profile]) -> Profile:
    profile = next((p for p in profiles if p.id == profile_id), None)
    if profile is None:
        raise ProfileRequestError("This rider isn't there any more. Choose another one.")
    return profile


def _give_up(name: str, profiles: list[Profile]) -> list[Profile]:
    """Whoever is called that now has a better claim to it than those who once were."""
    return [
        p.model_copy(
            update={"former_names": [n for n in p.former_names if n.casefold() != name.casefold()]}
        )
        for p in profiles
    ]
