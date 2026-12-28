"""Naming the files a rider adds through a client."""

from __future__ import annotations

import re
import unicodedata


def file_name_for(client_name: str, digest: str, suffix: str, fallback: str) -> str:
    """A name for a new file: what is harmless in the client's, and a part of
    the content's hash, which makes it unique."""
    stem = re.split(r"[/\\]", client_name)[-1]
    if stem.lower().endswith(suffix):
        stem = stem[: -len(suffix)]
    plain = unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode().lower()
    slug = re.sub(r"[^a-z0-9]+", "-", plain)[:60].strip("-")
    return f"{slug or fallback}-{digest}{suffix}"
