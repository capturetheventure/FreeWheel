"""The licences of what is compiled into pydantic-core.

It is written in Rust, and its wheel names the parts it was made of (`sboms/`), but
doesn't bring their licences along. This fetches them from crates.io into
`crate-licences.txt`. Run it by hand when `apps/notices.py` says that they are out of
date, after an update of pydantic:

    uv run python apps/crate_licences.py
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import tarfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from importlib.metadata import distribution
from pathlib import Path

OUTPUT = Path(__file__).with_name("crate-licences.txt")
_LICENCE = re.compile(r"[^/]+/(licen[cs]e|copying|copyright|notice|unlicense)[^/]*", re.IGNORECASE)


def crates_of(sbom: dict) -> dict[str, str]:
    """`name version`, and the licence each is under."""
    return {
        f"{each['name']} {each['version']}": " AND ".join(
            entry.get("expression") or entry["license"].get("id") or entry["license"]["name"]
            for entry in each.get("licenses", [])
        )
        for each in sbom["components"]
    }


def installed_sbom(name: str) -> dict:
    [file] = [f for f in distribution(name).files if f.name.endswith(".cyclonedx.json")]
    return json.loads(file.read_text())


def _get(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "licence-collector"})
    with urllib.request.urlopen(request, timeout=30) as answer:
        return answer.read()


def _index_path(name: str) -> str:
    name = name.lower()
    if len(name) <= 3:
        return f"{len(name)}/{name}" if len(name) < 3 else f"3/{name[0]}/{name}"
    return f"{name[:2]}/{name[2:4]}/{name}"


def _texts(crate: str) -> list[str]:
    name, version = crate.split()
    lines = _get(f"https://index.crates.io/{_index_path(name)}").splitlines()
    [entry] = [e for e in map(json.loads, lines) if e["vers"] == version]
    archive = _get(f"https://static.crates.io/crates/{name}/{name}-{version}.crate")
    if hashlib.sha256(archive).hexdigest() != entry["cksum"]:
        raise SystemExit(f"{crate}: wrong checksum")
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        files = sorted(
            (m for m in tar.getmembers() if m.isfile() and _LICENCE.fullmatch(m.name)),
            key=lambda m: m.name,
        )
        return [tar.extractfile(m).read().decode("utf-8", "replace").strip() for m in files]


def main() -> None:
    crates = crates_of(installed_sbom("pydantic-core"))
    with ThreadPoolExecutor(6) as pool:
        found = dict(zip(crates, pool.map(_texts, crates), strict=True))
    # Many share the same text, word for word.
    who: dict[str, list[str]] = {}
    for crate, texts in found.items():
        for text in texts:
            who.setdefault(text, []).append(crate)
    missing = [crate for crate, texts in found.items() if not texts]
    parts = ["".join(f"{crate}: {licence}\n" for crate, licence in crates.items())]
    if missing:
        parts.append("Without a licence file of their own: " + ", ".join(missing) + "\n")
    parts += [f"{'-' * 78}\n{', '.join(names)}\n\n{text}\n" for text, names in who.items()]
    OUTPUT.write_text("\n".join(parts), encoding="utf-8")
    print(f"{len(crates)} crates, {len(who)} texts, without one: {missing}")


if __name__ == "__main__":
    main()
