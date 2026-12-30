"""Writes THIRD_PARTY_NOTICES.txt for an app: whose work is in it, and their licences.

It reads them from what is really there: the Python it brings along, the packages
installed into that, and the built page. It fails if it finds a licence that nobody
has looked at yet, or a part without one.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from email.parser import HeaderParser
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from crate_licences import crates_of  # noqa: E402

# All of these allow passing the work on inside a program under any licence, as long as
# their text goes with it. Sleepycat, of Berkeley DB, asks for more and isn't here.
FINE = {
    "0BSD",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "BSL-1.0",
    "CC0-1.0",
    "CNRI-Python",
    "ISC",
    "MIT",
    "MIT-0",
    "OpenSSL",
    "PSF-2.0",
    "Python-2.0",
    "TCL",
    "Unicode-3.0",
    "Unicode-DFS-2016",
    "Unlicense",
    "X11",
    "ZPL-2.1",
    "Zlib",
    "bzip2-1.0.6",
    "blessing",
    "public domain",
}
RULE = "=" * 78
_UV = (
    "FreeWheel's Python packages are not listed: FreeWheel contains no copies of them. uv\n"
    "fetches each from its own publisher, together with its licence.\n"
)


def is_fine(expression: str) -> bool:
    """Of an SPDX expression: every part of an AND, any part of an OR."""
    text = re.sub(r"\s+WITH\s+[\w.-]+", "", expression).strip()
    text = re.sub(r"\(([^()]*)\)", lambda m: "MIT" if is_fine(m[1]) else "unknown", text)
    return all(
        any(each.strip() in FINE for each in part.split(" OR ")) for part in text.split(" AND ")
    )


class Notices:
    def __init__(self) -> None:
        self.table: list[tuple[str, str]] = []
        self.texts: list[tuple[str, str]] = []
        self.problems: list[str] = []

    def add(self, name: str, licence: str, texts: list[Path], *, known: bool = False) -> None:
        self.table.append((name, licence))
        if not known and not is_fine(licence):
            self.problems.append(f"{name}: nobody has looked at the licence {licence!r}")
        text = "\n\n".join(path.read_text("utf-8", "replace").strip() for path in texts)
        if not text:
            self.problems.append(f"{name}: no licence text")
        self.texts.append((name, text))


def python_parts(notices: Notices, build: Path, installed: Path) -> None:
    """Python, and the libraries in those of its modules that are still there."""
    info = json.loads((build / "PYTHON.json").read_text())
    texts = [build / info["license_path"]]
    notices.add(f"Python {info['python_version']}", " AND ".join(info["licenses"]), texts)
    # Looked through by hand: all of them let their work be passed on inside a program.
    others = HERE / "python-licences.txt"
    if f"Python-{info['python_version']}," not in others.read_text("utf-8")[:200]:
        notices.problems.append(f"{others.name} is of another Python: run python_licences.py")
    notices.add(
        "HACL*, mimalloc and others, in Python's source", "permissive", [others], known=True
    )
    parts: dict[str, tuple[set[str], set[str]]] = {}
    for module, variants in info["build_info"]["extensions"].items():
        for variant in variants:
            shared = variant.get("shared_lib")
            if shared and not list(installed.rglob(Path(shared).name)):
                continue  # taken out by the build
            for path in variant.get("license_paths") or []:
                licences, users = parts.setdefault(path, (set(), set()))
                licences.update(variant.get("licenses") or [])
                if variant.get("license_public_domain"):
                    licences.add("public domain")
                users.add(module)
    for path, (licences, users) in sorted(parts.items()):
        name = Path(path).name.removeprefix("LICENSE.").removesuffix(".txt")
        licence = " AND ".join(sorted(licences)) or "see its text"
        notices.add(f"{name}, in Python ({', '.join(sorted(users))})", licence, [build / path])


def packages(notices: Notices, installed: Path) -> None:
    for folder in sorted(installed.rglob("*.dist-info")):
        about = HeaderParser().parsestr((folder / "METADATA").read_text("utf-8"))
        name = about["Name"]
        if name == "freewheel":
            continue
        texts = [p for p in sorted((folder / "licenses").rglob("*")) if p.is_file()]
        texts = texts or sorted(folder.glob("LICEN*"))
        if not texts and name.startswith("pyobjc-"):
            # One project in many packages, with one licence, and some forget to bring it.
            texts = sorted(installed.rglob(f"pyobjc_*-{about['Version']}.dist-info/licenses/*"))[:1]
        licence = about["License-Expression"] or about["License"] or "not named"
        notices.add(f"{name} {about['Version']}", licence, texts)
        for sbom in folder.glob("sboms/*.cyclonedx.json"):
            inside = crates_of(json.loads(sbom.read_text()))
            crates(notices, name, inside)


def crates(notices: Notices, package: str, inside: dict[str, str]) -> None:
    file = HERE / "crate-licences.txt"
    known = file.read_text("utf-8").split("\n\n", 1)[0].splitlines()
    if known != [f"{crate}: {licence}" for crate, licence in inside.items()]:
        notices.problems.append(f"{package}: run apps/crate_licences.py, its parts have changed")
    for crate, licence in inside.items():
        if not is_fine(licence):
            notices.problems.append(f"{crate}: nobody has looked at the licence {licence!r}")
    notices.add(
        f"{len(inside)} Rust packages and Rust's library, in {package}",
        "permissive",
        [file],
        known=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python-build", type=Path, required=True, help="has PYTHON.json")
    parser.add_argument("--installed", type=Path, required=True, help="that Python in the app")
    parser.add_argument("--page", type=Path, required=True, help="the page's own notices")
    parser.add_argument(
        "--also", nargs=3, action="append", default=[], metavar=("NAME", "LICENCE", "FILE")
    )
    parser.add_argument("--source", default="", help="where source code that is owed can be had")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()

    notices = Notices()
    python_parts(notices, args.python_build, args.installed)
    packages(notices, args.installed)
    for name, licence, file in args.also:
        notices.add(name, licence, [Path(file)], known=licence.startswith("LGPL"))
    page = args.page.read_text("utf-8")
    if _UV not in page:
        notices.problems.append(f"{args.page} no longer says {_UV!r}")

    width = max(len(name) for name, _ in notices.table) + 2
    table = "".join(f"    {name:<{width}}{licence}\n" for name, licence in notices.table)
    args.output.write_text(
        "This app is FreeWheel, under the MIT License, Copyright (c) 2026 Sebastian\n"
        "(capturetheventure), together with the work of others under their own licences. This\n"
        "file goes with it, and has to go with every copy of it.\n\n"
        f"{table}{args.source}\n"
        "The page that it shows contains more, listed in the second half.\n\n"
        + "".join(f"{RULE}\n{name}\n{RULE}\n\n{text}\n\n" for name, text in notices.texts)
        + f"{RULE}\nThe page\n{RULE}\n\n{page.replace(_UV, '').strip()}\n",
        encoding="utf-8",
    )
    print(table)
    if notices.problems:
        sys.exit("\n".join(notices.problems))


if __name__ == "__main__":
    main()
