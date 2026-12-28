# `sensors/` — BLE sensor reader

A standalone command-line tool. Reads cycling-related Bluetooth Low Energy
devices and prints their data. **No GUI, no WebSocket** — that's the bridge's
job. This module is the foundation: it talks to hardware and emits clean
JSON-lines.

## Install

```bash
uv sync --extra dev
```

## Commands

### `sensors scan`

Scan for ~10 seconds and print every BLE device that's advertising at least
one cycling-relevant service (FTMS `0x1826`, Cycling Power `0x1818`,
CSC `0x1816`, or Heart Rate `0x180D`).

```bash
uv run sensors scan
uv run sensors scan --seconds 20
```

Example output (macOS — address column auto-widens to fit the data):

```
Found 3 device(s):

  ADDRESS                               RSSI  SERVICES               NAME
  ------------------------------------  ----  ---------------------  --------------------
  11111111-2222-3333-4444-555555555555   -66  hr                     HR Strap 0001
  22222222-3333-4444-5555-666666666666   -63  cadence                Cadence Pod 0002
  33333333-4444-5555-6666-777777777777   -63  cadence,power,trainer  Trainer 0003
```

> **Tip:** some HR straps only advertise their service when in pairing mode.
> If a known device doesn't show up, put it in pairing mode and re-scan.

> **Address format depends on your OS.** macOS exposes a 36-character
> CoreBluetooth UUID (`11111111-…`) instead of the real Bluetooth MAC — Apple
> obscures the MAC for privacy. Linux and Windows show the actual MAC
> (`AA:BB:CC:DD:EE:FF`). Use whatever address `scan` gave you — both forms
> work as input to `connect` on their respective platforms.

### `sensors connect`

Connect to one device and stream its readings as JSON-lines (one parsed
update per line). Reconnects automatically with exponential backoff capped
at 30 seconds.

```bash
# macOS (CoreBluetooth UUID):
uv run sensors connect 11111111-2222-3333-4444-555555555555 --service hr

# Linux / Windows (MAC):
uv run sensors connect AA:BB:CC:DD:EE:FF --service trainer
```

Example output (an HR strap streaming once per second):

```jsonc
{"address":"11111111-2222-3333-4444-555555555555","service":"hr","bpm":72,"sensor_contact":null,"energy_expended_kj":null,"rr_intervals_s":[]}
{"address":"11111111-2222-3333-4444-555555555555","service":"hr","bpm":71,"sensor_contact":null,"energy_expended_kj":null,"rr_intervals_s":[]}
```

`--service` must be one of `hr`, `power`, `cadence`, or `trainer`.

Logs (connection events, reconnect attempts, parse errors) go to **stderr**,
so stdout stays a clean JSON-lines stream you can pipe straight into `jq`,
`tee`, or a CSV recorder:

```bash
uv run sensors connect <address> --service trainer | jq .instantaneous_power_w
uv run sensors connect <address> --service trainer > ride.jsonl
```

Add `-v` (before the subcommand) for DEBUG-level logs that include every
parsed reading. The CLI silences bleak's CoreBluetooth chatter so `-v` only
shows our own debug output:

```bash
uv run sensors -v connect <address> --service hr
```

If you ever need to debug bleak itself (e.g. a connection that mysteriously
fails), bump the per-library level in `sensors/cli.py:_configure_logging`.

### `sensors monitor`

Stream multiple devices concurrently from a TOML config file. All readings
are interleaved into a single JSON-lines stream on stdout.

```bash
uv run sensors monitor devices.toml
```

Example `devices.toml`:

```toml
[[device]]
address = "AA:BB:CC:DD:EE:FF"
service = "trainer"
name    = "Wahoo KICKR"

[[device]]
address = "11:22:33:44:55:66"
service = "hr"
name    = "Polar H10"
```

Each device gets its own auto-reconnect loop, so a flaky HR strap won't take
down the trainer stream.

The bridge only uses this file if you pass it with `--devices`; otherwise it remembers what
was chosen in the app, see [`bridge/README.md`](../bridge/README.md#devices).

### `sensors simulate`

Stream a simulated smart trainer and HR strap, in the same JSON-lines format as
`monitor`. Needs no Bluetooth. Pass `--seed` to get the same ride every time. The
rider is alone on a flat road; for hills, see
[`bridge/README.md`](../bridge/README.md#without-hardware).

```bash
uv run sensors simulate
uv run sensors simulate --seed 42
```

## Architecture

```
sensors/
├── cli.py             Click entry point — defines scan/connect/monitor/simulate.
├── ble.py             bleak plumbing: scan + auto-reconnect notify loop.
├── config.py          Reads devices.toml.
├── control.py         Trainer control over the connection ble.py holds.
├── sim_rider.py       Simulated rider and trainer: pure, no clock.
├── sim.py             Plays them in real time, and as Bluetooth devices.
├── sim_fleet.py       Many more simulated devices, unlike each other, byte by byte.
├── gatt.py            Finds a characteristic, also if a device has it twice.
└── profiles/          One module per BLE characteristic.
    ├── hr.py          Heart Rate Measurement       (0x2A37)
    ├── power.py       Cycling Power Measurement    (0x2A63)
    ├── cadence.py     CSC Measurement              (0x2A5B) + RPM tracker
    ├── ftms.py        Indoor Bike Data             (0x2AD2)
    └── ftms_control.py  Control Point: ERG, gradient (0x2AD9, written)
```

Each profile module exposes a pure `parse(data: bytes) -> Reading` function.
That purity matters — every parser is covered by byte-level tests
(`tests/test_profiles.py`) using known wire payloads from the Bluetooth GATT
Specification Supplement. Bit-flag parsing is the #1 source of bugs in this
domain; the test suite is the safety net.

### For programs that manage devices

The bridge doesn't use `scan` and `stream` but what is underneath:

- `ble.scanning(on_found)` scans for as long as the context is open.
- `ble.stream_device(target, services, on_reading, on_status=…)` carries several
  services over one connection and reports how it is doing as `LinkStatus`.
  It never gives up. A failure comes with a `BluetoothError`, which has a
  `reason` for code and a message that tells the rider what to do.

`sim.SimulatedRadio` offers the same two for the simulated devices. Its trainer
has a control point, so `TrainerControl` works on it unchanged. What the rider
sees of the road, and their shifter, is the `sim_rider.Road` they are given.

### Trainer control

The CLI commands only ever read. Writing is opt-in: whoever calls
`sensors.ble.stream` may pass a `TrainerControl`, and the bridge does.

```python
control = TrainerControl()
asyncio.create_task(stream(address, "trainer", on_reading, control=control))
await control.apply(TargetPower(220))  # or Simulation(gradient_pct=4.5)
```

`apply` returns once the trainer has acknowledged the target, and raises
`TrainerControlError` if it refuses, doesn't answer within 3 s, or isn't
connected. On every (re)connect `TrainerControl` requests control and
re-applies the last target. A control failure never ends the telemetry stream:
control starts over, at once and then at intervals growing to 30 s. A trainer
that doesn't answer "start" is controlled all the same.

Targets the trainer can't do are limited first: ERG watts to its Supported
Power Range (if it reports one), gradients to ±40 % or to the limit found when the
trainer refused more. A trainer that takes no gradients gets a resistance level, if it
has those. `state`, `road`, `holds_power` and `problem` say what the connected one can do.

### The FTMS bit-0 trap

Indoor Bike Data (FTMS) has one notorious gotcha: **bit 0 of the flags
field has inverted semantics**. Every other "Present" flag means "set ⇒
field present"; bit 0 is named "More Data" and means the opposite — when
**0**, the Instantaneous Speed field IS present (the default), when **1**,
it is NOT present and the sensor is splitting one logical record across
multiple notifications. Get this wrong and every downstream value misaligns
by two bytes. See `sensors/profiles/ftms.py` and the
`test_more_data_bit_suppresses_speed` test.

## Platform notes

### macOS

- **Bluetooth permission.** The first time you run `sensors scan` or the bridge
  scans or connects, macOS
  shows a "Terminal wants to use Bluetooth" dialog. Allow it, or scans
  return zero devices. If you missed the dialog, fix it under
  *System Settings → Privacy & Security → Bluetooth*.
- **Addresses are UUIDs, not MACs.** See the address-format note under
  `scan` above.

### Linux

- Requires BlueZ ≥ 5.55. `bleak` uses D-Bus under the hood. If `scan`
  returns nothing, check that `bluetoothd` is running.

### Windows

- WinRT-based BLE. Should work out of the box on Windows 10+; Bluetooth
  must be turned on at the OS level.

## Tests

```bash
uv run pytest tests/test_profiles.py tests/test_ftms_control.py tests/test_trainer_control.py -v
```

The byte sequences in those tests come straight from the spec — if a test
breaks, fix the parser, not the test.
