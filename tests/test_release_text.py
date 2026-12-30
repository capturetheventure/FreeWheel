"""The words on the page of a release, from the changelog."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).parents[1]
SCRIPT = REPO / "apps" / "release_text.py"

CHANGELOG = """# Changelog

## Unreleased

- Not yet.

## 0.2.0 - 2027-01-01

Two lines that
belong together.

- One point, which goes on
  in the next line.
- Another:
  - a smaller one

## 0.1.0

## 0.0.9 - 2026-01-01

- Old.
"""


def text_of(version: str, folder: Path | None = None) -> subprocess.CompletedProcess:
    script = SCRIPT
    if folder is not None:
        (folder / "apps").mkdir()
        (folder / "CHANGELOG.md").write_text(CHANGELOG, "utf-8")
        script = folder / "apps" / SCRIPT.name
        script.write_bytes(SCRIPT.read_bytes())
    return subprocess.run(
        [sys.executable, "-X", "utf8", script, version], capture_output=True, encoding="utf-8"
    )


def test_takes_one_version_and_joins_its_lines(tmp_path):
    assert text_of("0.2.0", tmp_path).stdout == (
        "Two lines that belong together.\n\n"
        "- One point, which goes on in the next line.\n- Another:\n  - a smaller one\n"
    )


def test_a_version_without_a_word_is_refused(tmp_path):
    said = text_of("0.1.0", tmp_path)
    assert said.returncode == 1
    assert "says nothing about 0.1.0" in said.stderr


def test_a_version_that_is_missing_is_refused(tmp_path):
    assert text_of("0.2", tmp_path).returncode == 1


def test_the_real_changelog_can_be_read():
    said = text_of("0.1.0")
    assert said.returncode == 0
    assert said.stdout.startswith("The first release:")
