"""Tests for the riders of an installation: the file, the `profiles.*` messages
over a real WebSocket, and rides that belong to someone."""

from __future__ import annotations

import asyncio
import json

import pytest
from click.testing import CliRunner
from pydantic import ValidationError

from bridge import server
from bridge.messages import ProfileData, ProfilesAddData
from bridge.profile_store import MAX_PROFILES, ProfileRequestError, ProfileStore
from bridge.rides import RideLibrary
from tests.test_rides import save_ride
from tests.test_rides_desk import Client, connect, rides_dir  # noqa: F401 (fixtures)

ANNA = {
    "name": "Anna",
    "rider_mass_kg": 61.5,
    "bike_mass_kg": 7.5,
    "ftp_w": 210,
    "height_cm": 168,
    "kit": "green",
    "auto_pause": False,
    "trainer_difficulty_pct": 60,
    "ghost": "off",
}


@pytest.fixture
def store(tmp_path) -> ProfileStore:
    return ProfileStore(tmp_path / "new" / "profiles.json")


class TestStore:
    def test_nothing_there_yet(self, store):
        assert store.profiles() == []
        assert not store.path.parent.exists()

    def test_survives_a_restart_in_the_order_added(self, store):
        anna = store.add(ANNA)
        store.add({"name": "Jörg"})
        again = ProfileStore(store.path).profiles()
        assert [p.name for p in again] == ["Anna", "Jörg"]
        assert again[0] == anna
        assert again[0].model_dump(include=set(ANNA)) == ANNA
        assert again[1].ftp_w == ProfileData(id="x", name="x").ftp_w
        assert list(store.path.parent.iterdir()) == [store.path]

    def test_two_browsers_change_different_things(self, store):
        anna = store.add(ANNA)
        laptop, tablet = ProfileStore(store.path), ProfileStore(store.path)
        laptop.profiles(), tablet.profiles()
        laptop.change(anna.id, {"ftp_w": 230})
        tablet.change(anna.id, {"rider_mass_kg": 60.0})
        [after] = store.profiles()
        assert (after.ftp_w, after.rider_mass_kg, after.kit) == (230, 60.0, "green")

    def test_names_are_taken_once(self, store):
        anna = store.add(ANNA)
        tom = store.add({"name": "Tom"})
        with pytest.raises(ProfileRequestError, match="already"):
            store.add({"name": "ANNA"})
        with pytest.raises(ProfileRequestError, match="already"):
            store.change(tom.id, {"name": "anna"})
        store.change(anna.id, {"name": "ANNA"})  # their own, spelled otherwise
        assert [p.name for p in store.profiles()] == ["ANNA", "Tom"]

    def test_the_last_one_stays(self, store):
        anna, tom = store.add(ANNA), store.add({"name": "Tom"})
        store.remove(anna.id)
        with pytest.raises(ProfileRequestError, match="last"):
            store.remove(tom.id)
        for gone in (store.remove, store.find, lambda i: store.change(i, {"ftp_w": 100})):
            with pytest.raises(ProfileRequestError, match="any more"):
                gone(anna.id)
        assert [p.name for p in store.profiles()] == ["Tom"]

    def test_there_is_a_limit(self, store):
        for i in range(MAX_PROFILES):
            store.add({"name": f"Rider {i}"})
        with pytest.raises(ProfileRequestError, match="50"):
            store.add(ANNA)

    @pytest.mark.parametrize(
        "content",
        [b"", b'{"version": 1, "prof', b"[]", b'{"version": 2, "profiles": []}', b"\xff\xfe\0"],
    )
    def test_a_damaged_file_is_put_aside(self, store, content):
        store.path.parent.mkdir()
        store.path.write_bytes(content)
        assert store.profiles() == []
        store.add(ANNA)
        assert [p.name for p in store.profiles()] == ["Anna"]
        [kept] = store.path.parent.glob("profiles.damaged-*.json")
        assert kept.read_bytes() == content

    def test_a_file_from_before_a_setting_gets_its_default(self, store):
        store.add(ANNA)
        saved = json.loads(store.path.read_text())
        for setting in (
            "auto_pause",
            "trainer_difficulty_pct",
            "height_cm",
            "ghost",
            "former_names",
        ):
            del saved["profiles"][0][setting]
        store.path.write_text(before := json.dumps(saved))
        [anna] = store.profiles()
        assert (anna.auto_pause, anna.trainer_difficulty_pct, anna.height_cm) == (True, 100, 180)
        assert (anna.name, anna.ftp_w, anna.kit) == ("Anna", 210, "green")
        assert anna.ghost == "best"
        assert store.path.read_text() == before
        assert list(store.path.parent.iterdir()) == [store.path]  # nothing put aside
        store.change(anna.id, {"trainer_difficulty_pct": 50})
        [anna] = store.profiles()
        assert (anna.auto_pause, anna.trainer_difficulty_pct, anna.ftp_w) == (True, 50, 210)

    def test_one_damaged_rider_leaves_the_others(self, store):
        store.add(ANNA)
        tom = store.add({"name": "Tom"})
        saved = json.loads(store.path.read_text())
        saved["profiles"][0]["rider_mass_kg"] = "heavy"
        saved["profiles"][1]["shoe_size"] = 44  # from a newer version
        damaged = json.dumps(saved)
        store.path.write_text(damaged)
        assert store.profiles() == [tom]
        assert store.profiles() == [tom]
        [kept] = store.path.parent.glob("profiles.damaged-*.json")
        assert kept.read_text() == damaged

    def test_a_file_that_cannot_be_read_is_not_taken_for_an_empty_one(self, store):
        store.path.mkdir(parents=True)
        with pytest.raises(ProfileRequestError, match="Can't read"):
            store.add(ANNA)

    def test_older_rides_go_by_label_and_stay_after_a_new_name(self, store):
        anna = store.add(ANNA)
        assert anna.has_ridden(None, " anna ")
        assert anna.has_ridden(anna.id, "Tom")
        assert not anna.has_ridden("other", "Anna")
        assert not anna.has_ridden(None, "Anna's best")
        assert not anna.has_ridden(None, None)
        store.change(anna.id, {"name": "Annika"})
        assert store.find(anna.id).has_ridden(None, "Anna")
        # Someone who is called that now has the better claim.
        other = store.add(ANNA)
        assert not store.find(anna.id).has_ridden(None, "Anna")
        assert other.has_ridden(None, "Anna")


@pytest.mark.parametrize(
    ("typed", "kept"),
    [
        (" Anna\n\u200bB ", "Anna B"),
        ("क्\u200dष", "क्\u200dष"),
        ("\u200b", None),
        ("\u200c \u200d", None),
    ],
)
def test_names_lose_what_nobody_can_see_or_needs(typed, kept):
    if kept is None:
        with pytest.raises(ValidationError, match="needs a name"):
            ProfilesAddData(name=typed)
    else:
        assert ProfilesAddData(name=typed).name == kept


class TestMessages:
    async def test_two_clients_share_the_riders(self, connect):  # noqa: F811
        async with connect() as one, connect() as two:
            laptop, tablet = Client(one), Client(two)
            assert await laptop.next("profiles.list") == {"profiles": []}
            await tablet.next("profiles.list")

            await laptop.send("profiles.add", **ANNA)
            [anna] = (await tablet.next("profiles.list"))["profiles"]
            assert {k: v for k, v in anna.items() if k != "id"} == ANNA
            assert await laptop.next("profiles.added") == {"profile_id": anna["id"]}

            # At once, each something else.
            await asyncio.gather(
                laptop.send("profiles.change", profile_id=anna["id"], ftp_w=250),
                tablet.send("profiles.change", profile_id=anna["id"], kit="white"),
            )
            for client in (laptop, tablet):
                await client.next(
                    "profiles.list",
                    lambda d: (
                        (d["profiles"][0]["ftp_w"], d["profiles"][0]["kit"]) == (250, "white")
                    ),
                )

            await asyncio.gather(
                laptop.send("profiles.add", name="Tom"), tablet.send("profiles.add", name="tom")
            )
            errors = [
                asyncio.create_task(c.next("error", lambda d: d["ref_type"] == "profiles.add"))
                for c in (laptop, tablet)
            ]
            done, waiting = await asyncio.wait(errors, return_when=asyncio.FIRST_COMPLETED)
            assert "already" in done.pop().result()["message"]
            [task.cancel() for task in waiting]
            await asyncio.gather(*waiting, return_exceptions=True)

    async def test_refusals_name_the_message(self, connect):  # noqa: F811
        async with connect() as ws:
            client = Client(ws)
            await client.send("profiles.add", **ANNA)
            anna = (await client.next("profiles.added"))["profile_id"]
            for type_, data in (
                ("profiles.remove", {"profile_id": anna}),
                ("profiles.remove", {"profile_id": "x"}),
                ("profiles.change", {"profile_id": "x", "ftp_w": 200}),
                ("rides.get_list", {"profile_id": "x"}),
            ):
                await client.send(type_, **data)
                error = await client.next("error")
                assert (error["ref_type"], error["code"]) == (type_, "not_ready")
            for data in ({"name": " \n "}, {"name": "x" * 41}, {"name": "A", "ftp_w": 10}, {}):
                await client.send("profiles.add", **data)
                assert (await client.next("error"))["code"] == "validation"
            await client.send("profiles.add", name="  Tom\n Smith ")
            await client.next("profiles.list", lambda d: d["profiles"][-1]["name"] == "Tom Smith")

    async def test_unreadable_file_leaves_riding_alone(self, connect, profiles_file):  # noqa: F811
        profiles_file.mkdir()
        async with connect() as ws:
            client = Client(ws)
            await client.send("profiles.get_list")
            assert "Can't read" in (await client.next("error"))["message"]
            assert await client.start_ride("Anyway")


class TestRides:
    async def test_a_ride_belongs_to_its_rider(self, connect, rides_dir):  # noqa: F811
        old = save_ride(rides_dir, 1_766_000_000, "Anna")
        nobodys = save_ride(rides_dir, 1_766_100_000)
        RideLibrary(rides_dir).begin(old, "Anna", None)
        async with connect() as ws:
            client = Client(ws)
            ids = {}
            for name in ("Anna", "Jörg"):
                await client.send("profiles.add", name=name)
                ids[name] = (await client.next("profiles.added"))["profile_id"]
            rides = {}
            for name, label in (("Anna", None), ("Jörg", "Tuesday")):
                await client.send(
                    "session.start",
                    rider_mass_kg=70,
                    bike_mass_kg=8,
                    label=label,
                    profile_id=ids[name],
                )
                riding = await client.next("telemetry.state", lambda t: t["ride_id"])
                assert riding["profile_id"] == ids[name]
                await client.send("profiles.remove", profile_id=ids[name])
                assert "is riding" in (await client.next("error"))["message"]
                await client.send("session.stop")
                summary = await client.next("session.summary")
                assert (summary["profile_id"], summary["rider_name"]) == (ids[name], name)
                assert summary["label"] == label
                rides[name] = (await client.next("rides.updated"))["id"]
                assert (await client.next("telemetry.state"))["profile_id"] is None
            assert rides["Anna"].endswith("_anna")
            assert rides["Jörg"].endswith("_jörg-tuesday")

            async def listed(**data) -> list[str]:
                await client.send("rides.get_list", **data)
                answer = await client.next("rides.list")
                assert answer["profile_id"] == data.get("profile_id")
                return [r["id"] for r in answer["rides"]]

            assert await listed(profile_id=ids["Anna"]) == [rides["Anna"], old]
            assert await listed(profile_id=ids["Jörg"]) == [rides["Jörg"]]
            assert set(await listed()) == {*rides.values(), nobodys, old}
            assert await listed(profile_id=ids["Anna"], limit=1) == [rides["Anna"]]
            assert await listed(profile_id=ids["Anna"], before=rides["Anna"]) == [old]

            # The ride stays, under the name it was ridden with.
            await client.send("profiles.remove", profile_id=ids["Jörg"])
            await client.send("rides.get_list", limit=1)
            [ride] = (await client.next("rides.list"))["rides"]
            assert ride["rider_name"] == "Jörg"

    async def test_no_ride_for_someone_who_is_gone(self, connect, rides_dir):  # noqa: F811
        async with connect() as ws:
            client = Client(ws)
            await client.send("session.start", rider_mass_kg=70, bike_mass_kg=8, profile_id="x")
            error = await client.next("error")
            assert (error["code"], error["ref_type"]) == ("validation", "session.start")
        assert list(rides_dir.iterdir()) == []

    async def test_an_older_page_rides_as_before(self, connect):  # noqa: F811
        async with connect() as ws:
            client = Client(ws)
            await client.send("profiles.add", **ANNA)
            ride_id = await client.start_ride("robin")
            assert ride_id.endswith("_robin")
            await client.send("session.stop")
            summary = await client.next("session.summary")
            assert (summary["profile_id"], summary["label"]) == (None, "robin")


async def test_command_line_says_where(monkeypatch, tmp_path):
    given: list = []

    async def fake_run_bridge(*_args, profiles_file, **_kwargs) -> None:
        given.append(profiles_file)

    monkeypatch.setattr(server, "_run_bridge", fake_run_bridge)
    path = tmp_path / "riders.json"
    for args in (["--simulate", "--profiles-file", str(path)], ["--simulate"]):
        result = await asyncio.to_thread(CliRunner().invoke, server.main, args)
        assert result.exit_code == 0
    assert given == [path, None]
