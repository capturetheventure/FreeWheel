"""Collects the notices of the many hands in Python's own source: python-licences.txt.

Python comes with a list of the work of others in it, Doc/license.rst, which calls itself
incomplete. HACL*, which computes all of its hashes, is missing there, for example. So
this takes that list, and the notices in the source files themselves.

    python apps/python_licences.py Python-3.14.11.tar.xz

Run it when Python changes, and look at what is new. With `--check` it only compares:
the build stops if the file belongs to another Python.
"""

from __future__ import annotations

import argparse
import re
import sys
import tarfile
from pathlib import Path

FILE = Path(__file__).with_name("python-licences.txt")

FOLDERS = ("Modules", "Python", "Objects", "Parser", "Include", "Lib", "Programs")
# Not in the app: taken out by the build, or not for this system.
LEFT_OUT = re.compile(
    r"Lib/(test|idlelib|tkinter|turtledemo|ensurepip)/|Lib/turtle\.py|/_?tests?/|"
    r"Modules/(_test|_xx|xx|_tkinter|tk|_winapi|_dbm)"
)
NOTICE = re.compile(
    r"copyright\s*(\(c\)|\d{4}|[^\n]{0,40}(\d{4}|inc\.|cnri))|SPDX-|public\s+domain|"
    r"licen[sc]ed\s+(to|under)",
    re.IGNORECASE,
)
COMMENTS = {
    ".c": re.compile(r"/\*.*?\*/|(?:^[ \t]*//[^\n]*\n)+", re.DOTALL | re.MULTILINE),
    ".py": re.compile(r'""".*?"""|(?:^[ \t]*#[^\n]*\n)+', re.DOTALL | re.MULTILINE),
}
COMMENTS[".h"] = COMMENTS[".c"]
RULE = "-" * 78


def plain(comment: str) -> str:
    """Without the signs that make it a comment."""
    lines = comment.strip().strip('"').splitlines()
    lines = [re.sub(r"^\s*(/\*+|\*+/|\*(?!\*)|//+|#+)?\s?", "", line) for line in lines]
    lines = [re.sub(r"\s*\*+/\s*$", "", line).rstrip() for line in lines]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def notices(source: tarfile.TarFile) -> str:
    texts: dict[str, list[str]] = {}
    listed = ""
    for member in sorted(source.getmembers(), key=lambda each: each.name):
        top, _, name = member.name.partition("/")
        if name == "Doc/license.rst":
            whole = source.extractfile(member).read().decode()
            listed = whole[whole.index("Licenses and Acknowledgements for Inc") :]
        pattern = COMMENTS.get(Path(name).suffix)
        if pattern is None or not name.startswith(FOLDERS) or LEFT_OUT.search(name):
            continue
        code = source.extractfile(member).read().decode("utf-8", "replace")
        for comment in pattern.findall(code):
            if NOTICE.search(comment):
                texts.setdefault(plain(comment), []).append(name)
    found = "\n\n".join(
        f"{RULE}\n{', '.join(names[:4])}{f' and {len(names) - 4} more' * (len(names) > 4)}\n\n{text}"
        for text, names in texts.items()
    )
    return (
        f"The work of others in {top}, by Python's own list and then by the notices in its\n"
        f"source files.\n\n{listed.strip()}\n\n{found}\n"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    with tarfile.open(args.source) as source:
        text = "\n".join(line.rstrip() for line in notices(source).splitlines()) + "\n"
    if not args.check:
        FILE.write_text(text, "utf-8")
    elif FILE.read_text("utf-8") != text:
        sys.exit(f"{FILE.name} is of another Python: run apps/python_licences.py")


if __name__ == "__main__":
    main()
