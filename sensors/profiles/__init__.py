"""BLE profiles — one module per characteristic.

Each profile module exposes a `parse(data: bytes) -> <Reading>` function and a
`CHARACTERISTIC_UUID` / `SERVICE_UUID` pair so the BLE layer can subscribe to
the right notification. `ftms_control` is the exception: it also encodes the
requests we write to the trainer, and `sensors.control` does the talking.

We hand-roll the parsers (rather than leaning on a library) for two reasons:
  1. We want byte-level test coverage against the spec — easier when we own the parser.
  2. Parsing bugs in this domain ship quietly;
     the cost of getting these wrong is "nothing downstream works" and confusing
     bug reports, so the few hundred lines of careful code here pay off fast.
"""

from sensors.profiles import cadence, ftms, ftms_control, hr, power

__all__ = ["cadence", "ftms", "ftms_control", "hr", "power"]
