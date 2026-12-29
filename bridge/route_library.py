"""The routes a rider can choose from, and which one they chose.

Three sources:

    standard   ship with FreeWheel (`routes/data/`)
    own        GPX files in the rider's routes folder, put there by a client or
               by hand
    given      the file named with `--route`, for this run only

A route's id is `<source>:<file name>`, without the source for the standard
ones. Ids from clients are only ever looked up among the files found, never
turned into a path. The names of new files are made here.

The choice is kept in the routes folder too, in `chosen-route.json`, and so are
the landscapes that the rider wants for routes, in `landscapes.json`.

No asyncio here. Reading a long route takes a good part of a second, so callers
run these methods in a thread, one at a time.
"""

from __future__ import annotations

import hashlib
import os
import re
from dataclasses import replace
from functools import cache
from pathlib import Path
from typing import Literal, get_args

import structlog
from pydantic import BaseModel, ConfigDict, ValidationError

from bridge.messages import RouteInfoData, RouteSource
from bridge.own_files import file_name_for
from routes import STANDARD_ROUTE_PATHS, Biome, Route, RouteError, RouteProblem, load_route

log = structlog.get_logger(__name__)

# A day's ride recorded every second, with heart rate and power, is 5 to 8 MB.
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_OWN_ROUTES = 500
PROFILE_POINTS = 120

_MAX_NAME = 100
_MAX_DESCRIPTION = 300

_ADVICE: dict[RouteProblem, str] = {
    "not_gpx": "This isn't a GPX file, or it is damaged. Export the route again and choose GPX "
    "as the format.",
    "no_track": "There is no track in this file, only things like waypoints. Export it as a "
    "track or a route.",
    "too_short": "This track is too short to ride: it needs at least 100 m.",
    "too_long": "This track is too long: 300 km are the most FreeWheel can build a road for. "
    "Split it into stages.",
}


# For the list, and the road's fingerprint.
_Described = tuple[RouteInfoData, str]


class RouteRequestError(Exception):
    """The request can't be met. The message is for the rider."""


class _Choice(BaseModel):
    model_config = ConfigDict(extra="ignore")

    version: Literal[1] = 1
    route_id: str | None  # None: a free ride


class _Landscapes(BaseModel):
    model_config = ConfigDict(extra="ignore")

    version: Literal[1] = 1
    routes: dict[str, str]  # by id. A newer version may know more landscapes


class RouteLibrary:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self._given: Path | None = None
        # The fingerprints of all routes in the list, by id.
        self.roads: dict[str, str] = {}
        # By path: the file's time and size, and what we made of it (None if
        # it can't be ridden).
        self._known: dict[Path, tuple[tuple[int, int], _Described | None]] = {}
        self._chosen_biomes: dict[str, Biome] | None = None  # None: not read yet

    # ---- looking ---------------------------------------------------------

    def give(self, path: Path) -> str:
        """Offer a file from elsewhere as well. Returns its id, which is the
        usual one if the file is in the library anyway."""
        path = path.resolve()
        for route_id, (_, known) in self._files().items():
            if known.resolve() == path:
                return route_id
        self._given = path
        return f"given:{path.stem}"

    def routes(self) -> list[RouteInfoData]:
        """Everything on offer: the standard routes, the given file, then the
        rider's own by name. Only reads files that are new or have changed."""
        files = self._files()
        found = []
        roads = {}
        for route_id, (source, path) in files.items():
            described = self._describe(route_id, source, path)
            if described is not None:
                info, roads[route_id] = described
                chosen = self._biomes.get(route_id)
                if chosen is not None:
                    info = info.model_copy(update={"biome": chosen, "chosen_biome": chosen})
                found.append(info)
        self.roads = roads
        paths = {path for _, path in files.values()}
        self._known = {path: known for path, known in self._known.items() if path in paths}
        own = sorted((r for r in found if r.source == "own"), key=lambda r: r.name.casefold())
        return [*(r for r in found if r.source != "own"), *own]

    def load(self, route_id: str) -> Route:
        entry = self._files().get(route_id)
        if entry is None:
            raise RouteRequestError("This route isn't there any more.")
        try:
            route = self._read(route_id, entry[1])
            return replace(route, biome=self._biomes.get(route_id, route.biome))
        except RouteError as e:
            raise RouteRequestError(_ADVICE[e.problem]) from e
        except OSError as e:
            raise RouteRequestError(f"The route's file can't be read: {e.strerror}.") from e

    def _files(self) -> dict[str, tuple[RouteSource, Path]]:
        files: dict[str, tuple[RouteSource, Path]] = {
            path.stem: ("standard", path) for path in STANDARD_ROUTE_PATHS
        }
        if self._given is not None:
            files[f"given:{self._given.stem}"] = ("given", self._given)
        for path in self._own_files():
            files[f"own:{path.stem}"] = ("own", path)
        return files

    def _own_files(self) -> list[Path]:
        try:
            paths = sorted(self.directory.iterdir())
        except OSError:
            return []  # not there before the first route is added
        # macOS leaves "._name.gpx" files on foreign disks.
        return [p for p in paths if p.suffix.lower() == ".gpx" and not p.name.startswith(".")][
            :MAX_OWN_ROUTES
        ]

    def _describe(self, route_id: str, source: RouteSource, path: Path) -> _Described | None:
        if source == "standard":
            return _standard(path)
        try:
            stat = path.stat()
        except OSError:
            return None
        version = (stat.st_mtime_ns, stat.st_size)
        known = self._known.get(path)
        if known is None or known[0] != version:
            described = None
            try:
                if source == "own" and stat.st_size > MAX_FILE_BYTES:
                    raise RouteError(f"{path}: over {MAX_FILE_BYTES} bytes")
                described = _describe(self._read(route_id, path), source)
            except (RouteError, OSError) as e:
                log.warning("route_not_listed", file=str(path), reason=str(e))
            known = (version, described)
            self._known[path] = known
        return known[1]

    def _read(self, route_id: str, path: Path) -> Route:
        route = load_route(path)
        name = route.name
        if name == path.stem and route_id.startswith("own:"):
            # The file doesn't say; undo what `file_name_for` did to its name.
            name = re.sub(r"-[0-9a-f]{8}$", "", name).replace("-", " ").strip() or name
        return replace(
            route,
            id=route_id,
            name=name[:_MAX_NAME],
            description=route.description and route.description[:_MAX_DESCRIPTION],
        )

    # ---- the rider's own -------------------------------------------------

    def add(self, file_name: str, data: bytes) -> tuple[str, bool]:
        """Keep a GPX file. Returns the route's id, and whether it was there
        already. Raises `RouteRequestError`, or `OSError` if it can't be
        written."""
        if len(data) > MAX_FILE_BYTES:
            raise RouteRequestError(
                f"The file is over {MAX_FILE_BYTES // 1024 // 1024} MB. Leave heart rate and "
                "power out of the export, or split it."
            )
        digest = hashlib.sha256(data).hexdigest()[:8]
        own = self._own_files()
        for path in own:
            if path.stem.endswith(f"-{digest}") and path.read_bytes() == data:
                return f"own:{path.stem}", True
        if len(own) >= MAX_OWN_ROUTES:
            raise RouteRequestError(
                f"There are {MAX_OWN_ROUTES} routes already. Remove one you no longer ride."
            )

        path = self.directory / file_name_for(file_name, digest, ".gpx", "route")
        self.directory.mkdir(parents=True, exist_ok=True)
        # Under another name until it is known to be a route.
        temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        try:
            temporary.write_bytes(data)
            load_route(temporary)
            temporary.replace(path)
        except RouteError as e:
            log.info("route_refused", reason=str(e))
            raise RouteRequestError(_ADVICE[e.problem]) from e
        finally:
            temporary.unlink(missing_ok=True)
        return f"own:{path.stem}", False

    def remove(self, route_id: str) -> None:
        """Deletes one of the rider's own files. Raises `RouteRequestError` or
        `OSError`."""
        source, path = self._files().get(route_id, (None, None))
        if path is None:
            raise RouteRequestError("This route isn't there any more.")
        if source != "own":
            raise RouteRequestError("Only routes you added yourself can be removed.")
        path.unlink(missing_ok=True)
        if self._biomes.pop(route_id, None) is not None:
            try:
                self._save_biomes()
            except OSError as e:
                # The route is gone, which is what counts.
                log.warning("landscapes_not_saved", error=str(e))

    # ---- landscapes ------------------------------------------------------

    def set_biome(self, route_id: str, biome: Biome | None) -> Biome:
        """What the land looks like along this route from now on; None leaves it
        to the route. Returns what that makes it. Raises `RouteRequestError`, or
        `OSError` if it can't be written; then nothing has changed."""
        source, path = self._files().get(route_id, (None, None))
        described = source and path and self._describe(route_id, source, path)
        if not described or described[0].biome is None:
            raise RouteRequestError("This route isn't there any more.")
        before = self._biomes
        after = {key: value for key, value in before.items() if key != route_id}
        if biome is not None:
            after[route_id] = biome
        if after != before:
            self._chosen_biomes = after
            try:
                self._save_biomes()
            except OSError:
                self._chosen_biomes = before
                raise
        return biome or described[0].biome

    @property
    def _biomes_path(self) -> Path:
        return self.directory / "landscapes.json"

    @property
    def _biomes(self) -> dict[str, Biome]:
        if self._chosen_biomes is None:
            self._chosen_biomes = {}
            try:
                kept = _Landscapes.model_validate_json(self._biomes_path.read_bytes()).routes
                self._chosen_biomes = {k: v for k, v in kept.items() if v in get_args(Biome)}
            except FileNotFoundError:
                pass
            except (OSError, ValidationError) as e:
                log.warning("landscapes_unusable", error=str(e))
        return self._chosen_biomes

    def _save_biomes(self) -> None:
        # A given file is there for this run only.
        kept = {k: v for k, v in self._biomes.items() if not k.startswith("given:")}
        self._write(self._biomes_path, _Landscapes(routes=kept))

    # ---- the choice ------------------------------------------------------

    @property
    def _choice_path(self) -> Path:
        return self.directory / "chosen-route.json"

    def load_chosen(self) -> Route | None:
        """The route chosen last time, or None for a free ride. The first
        standard route if there was no choice or it can't be ridden any more."""
        default = STANDARD_ROUTE_PATHS[0].stem
        try:
            chosen = _Choice.model_validate_json(self._choice_path.read_bytes()).route_id
            return None if chosen is None else self.load(chosen)
        except FileNotFoundError:
            pass
        except (OSError, ValidationError, RouteRequestError) as e:
            # No reason not to ride.
            log.warning("chosen_route_unusable", error=str(e), using=default)
        return self.load(default)

    def remember(self, route_id: str | None) -> None:
        """For the next start of the bridge. A given file isn't remembered: it
        was meant for this run."""
        if route_id is not None and route_id.startswith("given:"):
            return
        try:
            self._write(self._choice_path, _Choice(route_id=route_id))
        except OSError as e:
            log.warning("chosen_route_not_saved", error=str(e))

    def _write(self, path: Path, content: BaseModel) -> None:
        temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        self.directory.mkdir(parents=True, exist_ok=True)
        temporary.write_text(content.model_dump_json(indent=2) + "\n", encoding="utf-8")
        temporary.replace(path)


@cache
def _standard(path: Path) -> _Described:
    """These don't change while the bridge runs."""
    return _describe(load_route(path), "standard")


def _describe(route: Route, source: RouteSource) -> _Described:
    info = RouteInfoData(
        id=route.id,
        name=route.name,
        description=route.description,
        source=source,
        total_distance_m=route.total_distance_m,
        is_loop=route.is_loop,
        biome=route.biome,
        climbing_m=round(route.climbing_m, 1),
        steepest_pct=round(route.steepest_pct, 1),
        profile=[round(e, 1) for e in route.profile(PROFILE_POINTS)],
    )
    return info, route.fingerprint
