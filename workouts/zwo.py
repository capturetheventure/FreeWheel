"""Reading `.zwo` files, the XML in which many programs export workouts.

    <workout_file>
      <name>...</name> <description>...</description>
      <workout>
        <Warmup Duration="600" PowerLow="0.4" PowerHigh="0.7"/>
        <SteadyState Duration="300" Power="0.9" Cadence="90"/>
        <IntervalsT Repeat="4" OnDuration="60" OffDuration="60"
                    OnPower="1.1" OffPower="0.5"/>
        ...

There is no specification, so this is lenient about spelling and strict about
meaning: a part it doesn't understand is an error rather than left out, because
the rider would get a different workout without knowing.

The file may come from anywhere. As for GPX files, a document type declaration,
where XML keeps its expensive tricks, isn't accepted.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from dataclasses import replace
from math import isfinite
from pathlib import Path

from workouts.model import (
    MAX_CADENCE_RPM,
    MAX_DURATION_S,
    MAX_SEGMENTS,
    Note,
    Segment,
    Workout,
    WorkoutError,
    intervals,
)

MAX_NAME = 100
_MAX_DESCRIPTION = 300
_MAX_TEXT = 200
_MAX_NOTES = 200

_NOT_ZWO = "This isn't a .zwo workout file, or it is damaged."
_CYCLING = ("", "bike", "cycling")


def load_workout(path: Path, workout_id: str | None = None) -> Workout:
    """Raises `WorkoutError` or `OSError`."""
    return parse(path.read_bytes(), workout_id or path.stem, path.stem)


def parse(data: bytes, workout_id: str, fallback_name: str) -> Workout:
    """Raises `WorkoutError`."""
    root = _read_xml(data)
    body = _child(root, "workout")
    if _tag(root) != "workout_file" or body is None:
        raise WorkoutError(_NOT_ZWO)
    sport = (_text(root, "sporttype") or "").lower()
    if sport not in _CYCLING or (_text(root, "durationtype") or "time").lower() != "time":
        raise WorkoutError("This workout isn't for cycling by time.")

    segments: list[Segment] = []
    notes: list[Note] = []
    for element in body:
        tag = _tag(element)
        if tag == "textevent":
            notes += _notes([element], 0)
            continue
        # Before it is added: a file can ask for a billion repetitions.
        parts = _segments(tag, _Attributes(element))
        start = sum(s.duration_s for s in segments)
        notes += _notes([e for e in element if _tag(e) == "textevent"], start)
        segments += parts
        if len(segments) > MAX_SEGMENTS:
            break  # `Workout` says what is wrong
    return Workout(
        id=workout_id,
        name=(_text(root, "name") or fallback_name)[:MAX_NAME],
        description=(_text(root, "description") or "")[:_MAX_DESCRIPTION] or None,
        segments=_with_notes(segments, notes[:_MAX_NOTES]),
    )


class _Attributes:
    """An element's numbers, whatever the case of their names."""

    def __init__(self, element: ET.Element) -> None:
        self._element = element
        self._values = {name.lower(): value for name, value in element.attrib.items()}

    def number(self, *names: str) -> float | None:
        """The first of `names` that is there."""
        for name in names:
            text = self._values.get(name)
            if text is None:
                continue
            try:
                value = float(text)
            except ValueError:
                value = float("nan")
            if not isfinite(value):
                raise WorkoutError(
                    f"{self._element.tag} in this workout has “{text[:20]}” where a number belongs."
                )
            return value
        return None

    def needed(self, *names: str) -> float:
        value = self.number(*names)
        if value is None:
            raise WorkoutError(f"{self._element.tag} in this workout has no {names[0]}.")
        return value

    def power(self, name: str, low: str, high: str) -> float:
        """Older files give a range where newer ones have one number."""
        if self.number(name) is None and self.number(low) is not None:
            return (self.needed(low) + self.needed(high)) / 2
        return self.needed(name)

    def seconds(self, name: str) -> int:
        value = self.needed(name)
        if not 0.5 < value <= MAX_DURATION_S:
            raise WorkoutError(
                f"{self._element.tag} in this workout has an impossible length: {value:g} seconds."
            )
        return round(value)

    def cadence(self, name: str = "cadence") -> int | None:
        """Only for show, so a strange one is left out."""
        value = self.number(name)
        return round(value) if value is not None and 1 <= value <= MAX_CADENCE_RPM else None


def _segments(tag: str, a: _Attributes) -> tuple[Segment, ...]:
    match tag:
        case "warmup" | "cooldown" | "ramp":
            low = a.needed("powerlow", "power")
            high = a.needed("powerhigh", "power")
            # Programs disagree on whether "low" is the lower one or the first.
            if (tag == "warmup" and low > high) or (tag == "cooldown" and low < high):
                low, high = high, low
            return (Segment("ramp", a.seconds("duration"), low, high, a.cadence()),)
        case "steadystate":
            power = a.power("power", "powerlow", "powerhigh")
            return (Segment("steady", a.seconds("duration"), power, power, a.cadence()),)
        case "intervalst":
            return intervals(
                # Compared as a number first: `int` of 1e300 is a long one.
                int(min(a.needed("repeat"), MAX_SEGMENTS)),
                (a.seconds("onduration"), a.power("onpower", "poweronlow", "poweronhigh")),
                (a.seconds("offduration"), a.power("offpower", "powerofflow", "poweroffhigh")),
                cadence=a.cadence(),
                off_cadence=a.cadence("cadenceresting"),
            )
        case "freeride":
            return (Segment("free", a.seconds("duration"), cadence_rpm=a.cadence()),)
        case "maxeffort":
            # No trainer can say how hard that is.
            note = (Note(0, "As hard as you can"),)
            return (Segment("free", a.seconds("duration"), notes=note),)
    raise WorkoutError(f"This workout has a part FreeWheel doesn't know: {tag[:40]}.")


def _notes(elements: list[ET.Element], start_s: int) -> list[Note]:
    """With times from the beginning of the workout."""
    notes = []
    for element in elements:
        a = _Attributes(element)
        text = next((v for k, v in element.attrib.items() if k.lower() == "message"), "")
        text = " ".join(text.split())[:_MAX_TEXT]
        offset = a.number("timeoffset") or 0.0
        if text and 0 <= offset <= MAX_DURATION_S:
            notes.append(Note(start_s + round(offset), text))
    return notes


def _with_notes(segments: list[Segment], notes: list[Note]) -> tuple[Segment, ...]:
    """Each note goes to the segment it falls into; an interval has many."""
    placed = []
    start = 0
    for segment in segments:
        end = start + segment.duration_s
        mine = [Note(n.at_s - start, n.text) for n in notes if start <= n.at_s < end]
        both = sorted((*segment.notes, *mine), key=lambda n: n.at_s)
        placed.append(replace(segment, notes=tuple(both)))
        start = end
    return tuple(placed)


# --- XML -----------------------------------------------------------------------


class _Builder(ET.TreeBuilder):
    def doctype(self, name: str, pubid: str | None, system: str | None) -> None:
        raise WorkoutError(_NOT_ZWO)


def _read_xml(data: bytes) -> ET.Element:
    parser = ET.XMLParser(target=_Builder())
    try:
        parser.feed(data)
        return parser.close()
    except WorkoutError:
        raise
    except (ET.ParseError, LookupError, ValueError) as e:
        raise WorkoutError(_NOT_ZWO) from e


def _tag(element: ET.Element) -> str:
    return element.tag.rpartition("}")[2].lower()


def _child(element: ET.Element, tag: str) -> ET.Element | None:
    return next((child for child in element if _tag(child) == tag), None)


def _text(element: ET.Element, tag: str) -> str | None:
    child = _child(element, tag)
    return None if child is None else " ".join((child.text or "").split()) or None
