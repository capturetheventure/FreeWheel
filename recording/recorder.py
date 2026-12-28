"""Getting a ride onto disk without ever losing it.

While riding, every sample is appended to a journal, one JSON object per
line, and handed to the operating system at once. So a crashed or killed
bridge loses at most the last second. (A power cut can take what the system
hadn't written out yet, typically up to half a minute. We don't force that
with fsync: it can block for a long time, and the caller drives the trainer.)

When the ride ends, the samples become a FIT file next to the journal, and
only once that is safely on disk is the journal deleted. A journal that is
still there at the next start is therefore a ride that was cut short, and
`recover_rides` turns it into a FIT file the same way.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Iterator
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import BinaryIO

import structlog

from recording import fit
from recording.ride import Sample

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None

log = structlog.get_logger(__name__)

JOURNAL_SUFFIX = ".journal"


class Recorder:
    """One ride being recorded. Creating it creates the journal, and raises
    `OSError` if that isn't possible; nothing after that does."""

    def __init__(self, directory: Path, started_at: datetime, label: str | None = None) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        self._journal, self._file = _create_journal(directory, _file_stem(started_at, label))
        self.samples: list[Sample] = []
        self._unwritten: list[Sample] = []
        self._torn = False  # the last write failed, maybe halfway through a line

    @property
    def journal(self) -> Path:
        return self._journal

    def add(self, sample: Sample) -> None:
        """Append a sample. One with the same timestamp as the last replaces it.

        If the disk is full or gone, the ride goes on in memory and the
        missing samples are written as soon as that works again."""
        _append(self.samples, sample)
        self._unwritten.append(sample)
        lines = "".join(json.dumps(asdict(s)) + "\n" for s in self._unwritten).encode()
        try:
            written = self._file.write(b"\n" + lines if self._torn else lines)
            if written < len(lines):
                raise OSError("disk full?")
        except OSError as e:
            if not self._torn:
                log.warning("journal_write_failed", path=str(self._journal), error=str(e))
            self._torn = True
        else:
            self._unwritten.clear()
            self._torn = False

    def save(self) -> Path:
        """End the recording and write the FIT file. If that raises `OSError`,
        the journal is kept and `recover_rides` can try again."""
        self._file.close()
        return _save(self.samples, self._journal)

    def discard(self) -> None:
        """End the recording and delete it."""
        self._file.close()
        self._journal.unlink(missing_ok=True)


def recover_rides(directory: Path) -> list[Path]:
    """Finish what a crashed bridge left behind. Returns the files written.

    A journal that can't be recovered is reported and left alone, and one that
    another running bridge is writing to is skipped."""
    recovered = []
    for journal in sorted(directory.glob("*" + JOURNAL_SUFFIX)):
        try:
            with journal.open("rb") as file:
                if not _lock(file):
                    continue
                samples = _read_journal(file)
            # Closed first: Windows doesn't delete a file that is open, not even
            # for the one who has it open. Its owner is gone, so nobody writes to it.
            if samples:
                recovered.append(_save(samples, journal))
            elif journal.stat().st_size == 0:
                journal.unlink()  # crashed before the first sample
            else:
                log.warning("journal_unreadable", path=str(journal))
        except Exception:
            # One bad journal must not keep the others, or the bridge, down.
            log.exception("journal_recovery_failed", path=str(journal))
    return recovered


def _save(samples: list[Sample], journal: Path) -> Path:
    path = journal.with_suffix(".fit")
    # Written under another name first, so that a file ending in .fit is
    # always complete. Repeating this after a crash gives the same file.
    partial = journal.with_suffix(".fit.partial")
    with partial.open("wb") as file:
        file.write(fit.encode(samples))
        file.flush()
        os.fsync(file.fileno())
    partial.replace(path)
    try:
        journal.unlink(missing_ok=True)
    except OSError as e:
        # The ride is saved; at worst it is saved again at the next start.
        log.warning("journal_not_deleted", path=str(journal), error=str(e))
    return path


def _append(samples: list[Sample], sample: Sample) -> None:
    if samples and samples[-1].timestamp_s == sample.timestamp_s:
        samples[-1] = sample
    else:
        samples.append(sample)


def _read_journal(file: BinaryIO) -> list[Sample]:
    samples: list[Sample] = []
    for line in file:
        try:
            sample = Sample(**json.loads(line))
        except (ValueError, TypeError):
            continue  # cut off mid-write
        # After a failed write, lines that did make it are written again.
        if not samples or sample.timestamp_s >= samples[-1].timestamp_s:
            _append(samples, sample)
    return samples


def _lock(file: BinaryIO) -> bool:
    """Mark a journal as in use, until it is closed or our process dies.
    False if somebody else has. Windows needs no lock: there, a file that is
    open elsewhere can't be deleted anyway."""
    if fcntl is None:
        return True
    try:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def _create_journal(directory: Path, stem: str) -> tuple[Path, BinaryIO]:
    for name in _candidates(stem):
        if (directory / f"{name}.fit").exists():
            continue
        path = directory / (name + JOURNAL_SUFFIX)
        try:
            # Unbuffered: what is written survives the death of our process.
            file = path.open("xb", buffering=0)
        except FileExistsError:
            continue
        _lock(file)
        return path, file
    raise AssertionError("unreachable: there is always another candidate")


def _candidates(stem: str) -> Iterator[str]:
    yield stem
    n = 2
    while True:
        yield f"{stem}-{n}"
        n += 1


def _file_stem(started_at: datetime, label: str | None) -> str:
    """Date first, so that names sort by it. The label comes from a client:
    only letters and digits get through, so it can't leave the directory."""
    slug = re.sub(r"[\W_]+", "-", label or "").strip("-").lower()[:50].rstrip("-")
    stem = started_at.strftime("%Y-%m-%d_%H-%M-%S")
    return f"{stem}_{slug}" if slug else stem
