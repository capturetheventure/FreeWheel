"""Says what is new in a version, for the page of its release: its part of CHANGELOG.md.

    python apps/release_text.py 0.1.2

Fails if there is none, so that no version goes out without a word.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

CHANGELOG = Path(__file__).parents[1] / "CHANGELOG.md"


def release_text(changelog: str, version: str) -> str:
    """Raises ValueError. A release's page would keep the line ends of the file, so what
    belongs together becomes one line."""
    parts = re.split(r"^## +(.*)$", changelog, flags=re.MULTILINE)[1:]
    for title, text in zip(parts[::2], parts[1::2], strict=True):
        if title.split()[0] != version:
            continue
        if not text.strip():
            raise ValueError(f"CHANGELOG.md says nothing about {version}")
        return re.sub(r"(?<=\S)\n(?!\n| *[-*#>|]| *\d+\. )\s*", " ", text.strip())
    raise ValueError(f'CHANGELOG.md has no part "## {version}"')


if __name__ == "__main__":
    try:
        print(release_text(CHANGELOG.read_text("utf-8"), sys.argv[1]))
    except ValueError as e:
        sys.exit(str(e))
