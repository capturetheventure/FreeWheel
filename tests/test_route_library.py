"""Tests for `bridge.route_library`: what is on offer, files from clients, and
the remembered choice."""

from __future__ import annotations

import errno
from pathlib import Path

import pytest

from bridge import route_library
from bridge.route_library import MAX_FILE_BYTES, RouteLibrary, RouteRequestError
from routes import DEMO_ROUTE_PATH, STANDARD_ROUTE_PATHS, load_route

STANDARD_IDS = [path.stem for path in STANDARD_ROUTE_PATHS]


def gpx(length_m: float = 1000, name: str | None = "Sunday", points: int = 21) -> bytes:
    """A straight road along the equator, climbing 5 %."""
    step = length_m / (points - 1)
    body = "".join(
        f'<trkpt lat="0" lon="{i * step / 111_319.5:.7f}"><ele>{i * step * 0.05:.2f}</ele></trkpt>'
        for i in range(points)
    )
    title = f"<name>{name}</name>" if name else ""
    return f"<gpx><trk>{title}<trkseg>{body}</trkseg></trk></gpx>".encode()


@pytest.fixture
def library(tmp_path) -> RouteLibrary:
    return RouteLibrary(tmp_path / "routes")


class TestList:
    def test_standard_routes_in_order(self, library):
        routes = library.routes()
        assert [r.id for r in routes] == STANDARD_IDS
        assert {r.source for r in routes} == {"standard"}
        assert not library.directory.exists()  # looking leaves no trace

    def test_figures_are_those_of_the_route(self, library):
        info = library.routes()[0]
        route = load_route(DEMO_ROUTE_PATH)
        assert (info.name, info.is_loop) == (route.name, True)
        assert info.total_distance_m == route.total_distance_m
        assert info.climbing_m == pytest.approx(108, abs=3)
        assert info.steepest_pct == pytest.approx(8.8, abs=0.3)
        assert info.profile[0] == info.profile[-1] == pytest.approx(40, abs=0.5)
        assert max(info.profile) == pytest.approx(143, abs=1)

    def test_files_put_there_by_hand(self, library):
        library.directory.mkdir()
        (library.directory / "Zoo ride.GPX").write_bytes(gpx(name="Zoo"))
        (library.directory / "b.gpx").write_bytes(gpx(name="alps"))
        (library.directory / "broken.gpx").write_text("oops")
        (library.directory / "._b.gpx").write_bytes(b"\0")
        (library.directory / "notes.txt").write_text("not a route")
        own = library.routes()[len(STANDARD_IDS) :]
        assert [(r.id, r.name, r.source) for r in own] == [
            ("own:b", "alps", "own"),
            ("own:Zoo ride", "Zoo", "own"),
        ]
        assert library.load("own:Zoo ride").id == "own:Zoo ride"

    def test_reads_only_what_is_new(self, library, monkeypatch):
        library.directory.mkdir()
        path = library.directory / "a.gpx"
        path.write_bytes(gpx(1000))
        library.routes()
        read: list[str] = []

        def counting(file: Path):
            read.append(file.name)
            return load_route(file)

        monkeypatch.setattr(route_library, "load_route", counting)
        library.routes()
        assert read == []
        path.write_bytes(gpx(2000))
        assert library.routes()[-1].total_distance_m == pytest.approx(2000, abs=1)
        assert read == ["a.gpx"]
        path.unlink()
        assert len(library.routes()) == len(STANDARD_IDS)

    def test_given_file(self, library, tmp_path):
        path = tmp_path / "race.gpx"
        path.write_bytes(gpx(name="Race"))
        assert library.give(path) == "given:race"
        assert [r.id for r in library.routes()] == [*STANDARD_IDS, "given:race"]
        assert library.load("given:race").name == "Race"
        with pytest.raises(RouteRequestError):
            library.remove("given:race")
        assert path.exists()

    def test_given_file_that_is_in_the_library_anyway(self, library):
        assert library.give(DEMO_ROUTE_PATH) == "demo-loop"
        assert [r.id for r in library.routes()] == STANDARD_IDS


class TestAdd:
    def test_add_ride_remove(self, library):
        data = gpx()
        route_id, already_there = library.add("Sunday Ride.gpx", data)
        assert route_id.startswith("own:sunday-ride-") and not already_there
        [file] = library.directory.iterdir()
        assert file.read_bytes() == data
        info = library.routes()[-1]
        assert (info.id, info.name, info.source) == (route_id, "Sunday", "own")
        assert info.steepest_pct == pytest.approx(5, abs=0.1)
        library.remove(route_id)
        assert list(library.directory.iterdir()) == []
        with pytest.raises(RouteRequestError, match="isn't there"):
            library.load(route_id)

    def test_same_file_twice(self, library):
        first, _ = library.add("a.gpx", gpx())
        assert library.add("another name.gpx", gpx()) == (first, True)
        other, already_there = library.add("a.gpx", gpx(2000))
        assert other != first and not already_there

    def test_file_without_a_name_is_called_after_itself(self, library):
        library.add("Col de la Croix.gpx", gpx(name=None))
        assert library.routes()[-1].name == "col de la croix"

    @pytest.mark.parametrize(
        "name",
        [
            "../../evil.gpx",
            "/etc/cron.d/evil.gpx",
            "..\\..\\evil.gpx",
            "C:evil.gpx",
            "..",
            "",
            ".gpx",
            "\0evil\n.gpx",
            "chosen-route.json",
            "ÜÖ 東京.gpx",
            "x" * 300,
            "con.gpx",
        ],
    )
    def test_names_cannot_lead_anywhere(self, library, tmp_path, name):
        library.add(name, gpx())
        [file] = library.directory.iterdir()
        assert file.suffix == ".gpx" and len(file.name) < 80
        assert file.name.isascii() and file.stem.replace("-", "").isalnum()
        assert [p.name for p in tmp_path.iterdir()] == ["routes"]

    @pytest.mark.parametrize(
        ("data", "advice"),
        [
            (b"", "isn't a GPX file"),
            (b"\x89PNG\r\n\x1a\n", "isn't a GPX file"),
            (b"<html><body/></html>", "isn't a GPX file"),
            (gpx()[:-40], "isn't a GPX file"),
            (b'<!DOCTYPE gpx [<!ENTITY a "a">]><gpx/>', "isn't a GPX file"),
            (b'<gpx><wpt lat="1" lon="1"/></gpx>', "no track"),
            (gpx(60), "too short"),
            (gpx(400_000), "too long"),
            (b" " * (MAX_FILE_BYTES + 1), "over 10 MB"),
        ],
    )
    def test_unusable_files_are_refused_with_advice(self, library, data, advice):
        with pytest.raises(RouteRequestError, match=advice):
            library.add("x.gpx", data)
        assert not library.directory.exists() or list(library.directory.iterdir()) == []

    def test_entities_are_never_expanded(self, library):
        laughs = "".join(
            f'<!ENTITY {b} "{f"&{a};" * 10}">' for a, b in zip("abcdefgh", "bcdefghi", strict=True)
        )
        bomb = f'<!DOCTYPE g [<!ENTITY a "ha">{laughs}]><gpx><name>&i;</name></gpx>'
        with pytest.raises(RouteRequestError):
            library.add("x.gpx", bomb.encode())

    def test_long_texts_are_cut(self, library):
        library.add("x.gpx", gpx(name="n" * 5000))
        assert len(library.routes()[-1].name) == 100

    def test_number_of_routes_is_bounded(self, library, monkeypatch):
        monkeypatch.setattr(route_library, "MAX_OWN_ROUTES", 1)
        library.add("a.gpx", gpx())
        with pytest.raises(RouteRequestError, match="Remove one"):
            library.add("b.gpx", gpx(2000))


@pytest.mark.parametrize(
    "route_id", ["demo-loop", "own:../secret", "own:nothing", "../secret", "", "own:"]
)
def test_remove_only_touches_own_routes(library, tmp_path, route_id):
    library.add("a.gpx", gpx())
    (tmp_path / "secret.gpx").write_bytes(gpx())
    with pytest.raises(RouteRequestError):
        library.remove(route_id)
    assert (tmp_path / "secret.gpx").exists()
    assert DEMO_ROUTE_PATH.exists()
    assert len(library.routes()) == len(STANDARD_IDS) + 1


class TestChoice:
    def test_first_start(self, library):
        assert library.load_chosen().id == "demo-loop"

    def test_survives_a_restart(self, library):
        own, _ = library.add("a.gpx", gpx())
        for route_id in ("larch-pass", own):
            library.remember(route_id)
            assert RouteLibrary(library.directory).load_chosen().id == route_id
        library.remember(None)
        assert RouteLibrary(library.directory).load_chosen() is None

    def test_route_that_is_gone(self, library):
        own, _ = library.add("a.gpx", gpx())
        library.remember(own)
        library.remove(own)
        assert library.load_chosen().id == "demo-loop"

    @pytest.mark.parametrize("content", ["{oops", "[]", '{"route_id": 5}', "{}"])
    def test_unreadable_choice(self, library, content):
        library.directory.mkdir()
        (library.directory / "chosen-route.json").write_text(content)
        assert library.load_chosen().id == "demo-loop"

    def test_given_file_is_not_remembered(self, library):
        library.remember("polder-ring")
        library.remember("given:race")
        assert library.load_chosen().id == "polder-ring"

    def test_unwritable_folder_is_no_reason_not_to_ride(self, library):
        library.directory.write_text("a file where the folder should be")
        library.remember("polder-ring")
        assert library.load_chosen().id == "demo-loop"


class TestLandscape:
    def biomes(self, library, route_id):
        [info] = [r for r in library.routes() if r.id == route_id]
        return info.biome, info.chosen_biome

    def test_choice_survives_a_restart_and_can_be_taken_back(self, library):
        own, _ = library.add("a.gpx", gpx())
        assert self.biomes(library, own) == ("countryside", None)
        assert library.set_biome(own, "outback") == "outback"
        library.set_biome("larch-pass", "countryside")
        for lib in (library, RouteLibrary(library.directory)):
            assert self.biomes(lib, own) == ("outback", "outback")
            assert self.biomes(lib, "larch-pass") == ("countryside", "countryside")
            assert (lib.load(own).biome, lib.load("larch-pass").biome) == ("outback", "countryside")
        assert library.set_biome("larch-pass", None) == "alpine"
        assert library.set_biome(own, None) == "countryside"
        again = RouteLibrary(library.directory)
        assert self.biomes(again, "larch-pass") == ("alpine", None)
        assert again.load(own).biome == "countryside"

    def test_a_removed_route_takes_its_choice_along(self, library):
        own, _ = library.add("a.gpx", gpx())
        library.set_biome(own, "alpine")
        library.remove(own)
        library.add("a.gpx", gpx())
        assert self.biomes(library, own) == ("countryside", None)

    def test_a_route_can_be_removed_when_the_disk_is_full(self, library, monkeypatch):
        own, _ = library.add("a.gpx", gpx())
        library.set_biome(own, "alpine")

        def full(*_args):
            raise OSError(errno.ENOSPC, "No space left on device")

        monkeypatch.setattr(library, "_write", full)
        library.remove(own)
        assert own not in [r.id for r in library.routes()]

    def test_given_file_has_one_for_this_run(self, library, tmp_path):
        path = tmp_path / "race.gpx"
        path.write_bytes(gpx())
        library.give(path)
        library.set_biome("given:race", "outback")
        assert library.load("given:race").biome == "outback"
        again = RouteLibrary(library.directory)
        again.give(path)
        assert again.load("given:race").biome == "countryside"

    def test_unknown_route(self, library):
        with pytest.raises(RouteRequestError, match="isn't there"):
            library.set_biome("own:nothing", "alpine")
        assert not library.directory.exists()

    @pytest.mark.parametrize(
        "content", ["{oops", "[]", '{"routes": 5}', '{"routes": {"larch-pass": "moon"}}']
    )
    def test_unreadable_choices(self, library, content):
        library.directory.mkdir()
        (library.directory / "landscapes.json").write_text(content)
        assert self.biomes(library, "larch-pass") == ("alpine", None)

    def test_what_cannot_be_kept_is_not_changed(self, library):
        library.directory.write_text("a file where the folder should be")
        with pytest.raises(OSError):
            library.set_biome("larch-pass", "outback")
        assert self.biomes(library, "larch-pass") == ("alpine", None)
