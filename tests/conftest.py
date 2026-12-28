from __future__ import annotations

import pytest

from bridge import desktop, server


@pytest.fixture(autouse=True)
def _rides_stay_out_of_the_home_directory(monkeypatch, tmp_path):
    monkeypatch.setattr(server, "DEFAULT_RIDES_DIR", tmp_path / "default-rides")


@pytest.fixture(autouse=True)
def routes_dir(monkeypatch, tmp_path):
    """Keep every test away from this computer's own routes and chosen route."""
    path = tmp_path / "default-routes"
    monkeypatch.setattr(server, "DEFAULT_ROUTES_DIR", path)
    return path


@pytest.fixture(autouse=True)
def workouts_dir(monkeypatch, tmp_path):
    """Keep every test away from this computer's own workouts."""
    path = tmp_path / "default-workouts"
    monkeypatch.setattr(server, "DEFAULT_WORKOUTS_DIR", path)
    return path


@pytest.fixture(autouse=True)
def profiles_file(monkeypatch, tmp_path):
    """Keep every test away from this computer's own riders."""
    path = tmp_path / "default-profiles.json"
    monkeypatch.setattr(server, "DEFAULT_PROFILES_FILE", path)
    return path


@pytest.fixture(autouse=True)
def no_real_pairings(monkeypatch, tmp_path):
    """Keep every test away from the devices this computer's user has paired."""
    path = tmp_path / "app-data" / "paired-devices.json"
    monkeypatch.setattr(server, "default_pairings_path", lambda: path)
    return path


@pytest.fixture(autouse=True)
def quick_telemetry(monkeypatch, request):
    """Most tests wait for the next frame or two; don't let that be 50 ms each.
    Tests about the real rate are marked `real_rate`."""
    if request.node.get_closest_marker("real_rate") is None:
        monkeypatch.setattr(server, "BROADCAST_PERIOD_S", 0.01)
        monkeypatch.setattr(server, "STATE_PERIOD_S", 0.01)


@pytest.fixture
def page_dir(tmp_path):
    folder = tmp_path / "page"
    folder.mkdir()
    (folder / "index.html").write_text("<html><head></head></html>")
    return folder


@pytest.fixture
def said(monkeypatch):
    """What the app shows, instead of a browser and dialogs of this computer's."""
    seen = []
    monkeypatch.setattr(desktop, "open_page", lambda address: seen.append(address) or True)
    monkeypatch.setattr(desktop, "tell", lambda *words: seen.append(words) or True)
    return seen
