"""What is in the disk image, without starting it."""

from __future__ import annotations

import plistlib
import subprocess
from pathlib import Path

import pytest
from conftest import OUT, REPO


def said(*command) -> str:
    done = subprocess.run(command, capture_output=True, text=True, check=True)
    return done.stdout + done.stderr


@pytest.fixture(scope="module")
def info(bundle) -> dict:
    return plistlib.loads((bundle / "Contents/Info.plist").read_bytes())


@pytest.fixture(scope="module")
def programs(bundle) -> list[Path]:
    files = [p for p in bundle.rglob("*") if p.is_file() and not p.is_symlink()]
    magic = b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe"
    found = [p for p in files if p.open("rb").read(4) in magic]
    assert len(found) > 30
    return found


def test_the_disk_shows_what_to_do(disk):
    assert (disk / "Applications").readlink() == Path("/Applications")
    assert "Open Anyway" in (disk / "How to open FreeWheel.txt").read_text()
    names = {p.name for p in disk.iterdir() if not p.name.startswith(".")}
    assert names == {"Applications", "FreeWheel.app", "How to open FreeWheel.txt"}


def test_the_sum_belongs_to_the_file():
    [file] = OUT.glob("*.dmg.sha256")
    subprocess.run(["shasum", "-a", "256", "-c", file.name], cwd=OUT, check=True)


def test_says_who_it_is_and_what_it_asks_for(info):
    version = said("uv", "version", "--short", "--project", REPO).strip()
    assert info["CFBundleShortVersionString"] == info["CFBundleVersion"] == version
    assert "trainer" in info["NSBluetoothAlwaysUsageDescription"]
    assert "BikeControl" in info["NSLocalNetworkUsageDescription"]
    assert info["NSBonjourServices"] == ["_openbikecontrol._tcp"]


def test_is_signed_without_a_name(bundle):
    said("codesign", "--verify", "--strict", "--deep", bundle)
    about = said("codesign", "-dv", bundle)
    assert "Signature=adhoc" in about
    assert "Identifier=io.github.capturetheventure.freewheel\n" in about


def test_runs_on_the_oldest_macos_it_claims(info, programs):
    def number(text: str) -> tuple[int, ...]:
        return tuple(int(part) for part in text.split("."))

    oldest = number(info["LSMinimumSystemVersion"])
    for program in programs:
        assert said("lipo", "-archs", program).split() == ["arm64"], program
        lines = [line.split() for line in said("otool", "-l", program).splitlines()]
        [needs] = [words[1] for words in lines if words[:1] == ["minos"]] or ["11.0"]
        assert number(needs) <= oldest, program


def test_brings_all_it_needs(bundle, programs):
    """Nothing from Homebrew or from the Mac that built it."""
    for program in programs:
        for line in said("otool", "-L", program).splitlines()[1:]:
            library = line.split()[0]
            own = library.startswith("@") or library.startswith(str(bundle))
            assert own or library.startswith(("/usr/lib/", "/System/")), (program, library)


def test_names_everybody_whose_work_is_in_it(bundle):
    notices = (bundle / "Contents/Resources/THIRD_PARTY_NOTICES.txt").read_text()
    for part in ("Python 3.", "bleak", "pydantic_core", "pyobjc-core", "three.js"):
        assert part in notices
    for holder in ("Ronald Oussoren", "HACL* Contributors", "Stefan Krah", "Standards Australia"):
        assert holder in notices
    assert "libfuse" not in notices
    assert "MIT License" in (bundle / "Contents/Resources/LICENSE.txt").read_text()
