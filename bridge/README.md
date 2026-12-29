# `bridge/` — WebSocket telemetry bridge

The bridge is the only network surface of the backend. It ingests sensor data
from BLE, fuses readings from multiple sources into one canonical state, and
broadcasts `telemetry.state` messages to every connected client at 20 Hz over
a WebSocket on `127.0.0.1:8765`. Clients (the [web client](../web/README.md),
`bridge.probe`, anything else later) talk back to the bridge with `control.*` and `session.*` messages.

Speed and distance are simulated by [`physics/`](../physics/simulation.py) from the
fused power and the current gradient, so a power meter alone is enough.

## Run it

`uv run freewheel` is this bridge with the built web client on the same port
([`page.py`](page.py)); it takes the same options. `uv run freewheel-bridge`, used
below, is the bridge alone. Both keep the computer awake while a ride is on, and for up to
half an hour of a pause ([`awake.py`](awake.py); `--no-keep-awake` turns it off).

### Without hardware

```bash
uv run freewheel-bridge --simulate             # a different ride each time
uv run freewheel-bridge --simulate --seed 42   # the same moods every time
```

No Bluetooth needed. `sensors/sim.py` plays a fake smart
trainer (4 readings per second, where most real ones send one or two) and heart rate
strap (1 per second) with a rider on it. The readings go through the same fusion and decay as
real ones, so clients can't tell the difference; the bridge logs
`telemetry_is_simulated` at startup, with the seed.

The rider has moods, which come from the seed: a one-minute warm-up, then steady
riding around 200 W broken up by surges and short coasting spells. The road
bends them ([`sensors/sim_rider.py`](../sensors/sim_rider.py)):

- **Uphill** they push harder, about 4 % per percent of gradient while the legs are
  fresh and less as they tire, and never coast. **Downhill and at speed** they
  ease off and then stop pedalling.
- **Cadence follows from the resistance**, that is from the gradient and gear the
  bridge sends to the trainer. When it is heading out of 70 to 98 rpm the
  rider shifts, as you would, and `gear` in `trainer.state` changes.
- **A gear you choose stays for 30 seconds**, and you see what it does to the legs.
  Then the rider goes back to what suits them. They only do so sooner if they
  can hardly turn the pedals.
- **In ERG** they hold the target (0 to 800 W) at about 88 rpm, without ever
  tiring, and leave the shifter alone.

The seed fixes the moods and the noise. The ride they make also depends on what the
bridge does and when, so two runs are alike but not equal to the last digit.
`SimulatedRider` by itself repeats exactly.

- `--simulate` and `--devices` are mutually exclusive. A fake and a real trainer
  would keep overwriting each other's values.
- The paired devices are ignored with `--simulate`.
- The two fake devices, "Simulated trainer" and "Simulated HR strap", are listed
  as connected from the start. Scanning, connecting and disconnecting work on
  them as on real ones, with visible effect on telemetry, so a pairing screen
  can be built without hardware. Nothing is remembered. The trainer also offers
  power and cadence, as many real ones do, and is controlled over the same
  control point as a real one.
- **`--fleet`** puts other people's hardware in range instead and starts with nothing
  paired, as on a first start: trainers that only hold a power, only know levels, only
  measure, are controlled by another app, answer late or never, and sensors of every
  kind. `--fleet all`, or some of them: `--fleet erg-only,pedals,watch`. A wrong name
  lists them. They are in [`sensors/sim_fleet.py`](../sensors/sim_fleet.py), and
  `tests/test_fleet.py` rides each trainer.
- `--seed` without `--simulate` is an error.
- No remote is searched for with `--simulate`, unless you add `--remote auto`.

### With real sensors

```bash
uv run freewheel-bridge                        # the devices paired earlier, if any
uv run freewheel-bridge --port 9000
uv run freewheel-bridge -v                     # verbose logs
```

## Devices

Clients find and choose devices with `control.start_scan`,
`control.connect_device` and `control.disconnect_device`, and see the result in
`sensor.discovered`. From the command line:

```bash
uv run python -m bridge.probe --quiet --scan 20
uv run python -m bridge.probe --quiet --connect <id> heart_rate
uv run python -m bridge.probe --quiet --disconnect <id>
```

- **One device per role** (`trainer`, `power_meter`, `heart_rate`, `cadence`).
  Connecting another one replaces it. One device can have several roles.
- **The device in role `trainer` is the one that is controlled.** When it is
  replaced, the old one is let go before the new one is taken over, and the new
  one gets the target the old one had.
- **Scanning only happens on request** and ends by itself after at most two
  minutes, because it costs the connected sensors radio time.
- **Lost connections are retried forever**, at intervals growing to 30 s. One
  failing device doesn't affect the others.

### Where they are remembered

In `paired-devices.json`, in the folder where your system keeps application
data (macOS: `~/Library/Application Support/freewheel/`, Linux:
`~/.config/freewheel/`, Windows: `%APPDATA%\freewheel\`; `--paired-devices`
picks another file). The bridge writes it after every change, so don't edit it
by hand. Delete it to start over.

Each run takes its devices from exactly one place:

| Started with     | Devices come from      | Changes made by clients      |
| ---------------- | ---------------------- | ---------------------------- |
| (nothing)        | `paired-devices.json`  | are remembered               |
| `--devices FILE` | that file, only        | last until the bridge stops  |
| `--simulate`     | the simulated ones     | last until the bridge stops  |

### A devices file

Nothing is connected that you haven't chosen: not a trainer that happens to be in
range, and not what a file lying around says. Whoever wants a fixed set of devices, for
example on a computer without a screen, writes a file and names it at the start. The
bridge never changes it. A `devices.toml` that isn't named is ignored; as long
as no device has been chosen, the log says so.

Pass `--devices devices.toml`. The format:

```toml
[[device]]
address = "11111111-2222-3333-4444-555555555555"
service = "hr"
name    = "Heart rate strap"

[[device]]
address = "22222222-3333-4444-5555-666666666666"
service = "cadence"
name    = "Cadence pod"

[[device]]
address = "33333333-4444-5555-6666-777777777777"
service = "trainer"
name    = "Trainer"
```

If two entries have the same `service`, the first one is used
(`device_role_taken` in the log).

## Auto-pause and trainer difficulty

Both are settings of the rider, in their profile (see *Who is riding*): how steep a hill
should feel depends on the legs, not on the trainer. The bridge takes over those of
whoever starts a ride, and a change during it at once. A ride of nobody it knows has the
ones a new rider starts with.

- **Auto-pause** ([`autopause.py`](autopause.py)) is on at first. The ride pauses after
  ten seconds without cadence and power and goes on after one second of pedalling.
  A cadence that only the trainer reports doesn't count below 40 rpm and 10 W, since some
  report one when nobody is pedalling.
  A rider who rolls downhill or goes faster than 30 km/h is coasting, not stopping, also
  with ERG on, but not while a workout has a target. A trainer that reports nothing
  doesn't count as a stop.
- **Trainer difficulty** is 100 % at first. At 50 % the trainer simulates half of a
  course's gradient. Speed, position and recording go by the real one.

## Choose a route

```bash
uv run freewheel-bridge                        # the one chosen last, at first the demo loop
uv run freewheel-bridge --route my-ride.gpx    # any GPX track, or planned route
uv run freewheel-bridge --no-route             # free ride, the client sets the gradient
```

Clients can change the route while the bridge runs (`routes.select`), from
`routes.list`: the ones that ship with FreeWheel, the rider's own, and the file
given with `--route`.

- **Only between rides.** During a ride, paused or not, the bridge answers
  `not_ready`. The rider then stands at the start of the new road, the trainer
  gets its gradient within half a second, and gear and ERG target stay.
- **The choice is remembered** and applies at the next start. `--route` and
  `--no-route` win for that run and are not remembered.
- **Own routes** are GPX files in `~/FreeWheel/routes` (`--routes-dir` changes
  that). Clients send them with `routes.add`; files put there by hand show up
  the next time a client asks for the list. One that can't be ridden is left
  out, and `route_not_listed` in the log says why. `routes.remove` deletes the file.
- **Limits:** 10 MB a file, 300 km a route, 500 own routes. The name of an added
  file is made by the bridge and never used as a path.

The bridge sends the course to every client as `route.loaded` and reports the
rider's position on it as `route_position_m`, which follows from `distance_m`.

- **Start:** always the first point of the file.
- **Loops:** if the track ends within 50 m of its start (and within 15 m of
  its height), the bridge closes the gap and the ride goes round and round.
- **End of the road:** on any other route the rider stops at the last point and
  the gradient drops to 0, so they can spin out their legs.
- **Gradient:** comes from the road. `control.set_resistance` in `sim` mode
  only sets it in a free ride.

GPX elevation is noisy, so it is smoothed over 50 m in both directions before
gradients are computed. Slopes shorter than about 100 m come out gentler than
they are. The details and the reasons for the numbers are in
[`routes/route.py`](../routes/route.py).

What recorders and planners get wrong is taken out first
([`routes/cleaning.py`](../routes/cleaning.py)): positions that jump away and
back, points recorded while standing, heights from a lost signal, and hills that
the road goes through in a tunnel. Heights that are metres off at every point are
smoothed over up to 200 m.

The routes that ship are made up. To change them, edit and run
`routes/data/generate_demo.py` (the demo loop) or
`routes/data/generate_standard.py` (the others).

## Ride a workout

A workout is a list of segments (steady, ramp, free) with powers as shares of the
rider's FTP. Clients choose one for the next ride with `workouts.select`, and the
bridge takes the ride through it, so a page that is reloaded loses nothing.

- **The ones that ship** are written down in
  [`workouts/standard.py`](../workouts/standard.py). Add yours there, or as a file.
- **Own workouts** are `.zwo` files in `~/FreeWheel/workouts` (`--workouts-dir`
  changes that), 1 MB each and at most 200. Clients send them with `workouts.add`.
  Files put there by hand show up the next time a client asks for the list; one that
  can't be read is left out, and `workout_not_listed` in the log says why.
- **What `.zwo` files may contain:** `Warmup`, `Cooldown`, `Ramp`, `SteadyState`,
  `IntervalsT` and `FreeRide`, with cadence and `textevent` notes. `MaxEffort` becomes
  a free segment. A file with anything else is refused rather than ridden wrongly.
- **The clock is the ride's**, so a pause or a sleeping computer stops the workout.
- **Ramps go in steps** of about 5 W, never less than 5 s apart: an hour's ramp is a
  few dozen writes to the trainer.
- **Shifting scales the workout** by 2 % while a segment has a target, and changes
  gears in free ones.
- **Every segment is a lap** in the FIT file. How well the targets were held goes to
  `session.summary` and next to the ride, in `<ride>.json`.

`bridge/workout_player.py` is the workout under way, without any I/O;
`bridge/workouts_desk.py` connects it to the ride, the trainer and the clients. The
player only says what to hold. The trainer driver does it, by the same rules as for
ERG, so the trainer is flat in a pause and after the ride.

## Who is riding

Everybody who rides here has a profile: name, weight, bike weight, FTP, height,
kit, auto-pause, trainer difficulty and ghost.
They are in `~/FreeWheel/profiles.json` (`--profiles-file` changes that), so they are the
same in every browser. Clients change them with `profiles.*`; which rider is active is up
to each client. `bridge/profile_store.py` keeps the file and `bridge/profiles_desk.py`
answers the clients.

- A client changes single settings, and the file is read again before each change, so
  two browsers don't undo each other's.
- A file that can't be understood is put aside as `profiles.damaged-….json`, never
  overwritten. The next browser to connect brings its rider back.
- To add a setting, give it a default in `ProfileSettings` and add it to
  `ProfilesChangeData` in `bridge/messages.py`. Files from before then stay readable.

## Climbs and laps

Every route knows its climbs ([`routes/climbs.py`](../routes/climbs.py)): 400 m or longer,
15 m or more of gain, 3 % or more on average. On a ride with a route, each of them and each
lap gets a time, and the fastest of a rider is their record.

- **What counts.** A climb with a pause in it, by hand or automatic, has a time but is no
  record. A lap may have stops of up to a tenth of its time. Whoever jumps, changes the
  route or stops the ride on the way has no time there. Workouts and ERG count.
- **Where records are.** In the `<ride>.json` of the ride that set them, and nowhere else: delete
  a ride and its records go with it. That file has every climb and lap with its times along the
  way, about one every 100 m, and a fingerprint of the road. A route that was renamed or added
  again keeps its records, and one whose road has changed starts without any.
- **Rides from before 0.1.2 have none.** Nothing in them says whether a simulated rider
  rode them, so they aren't worked out later.
- **With `--simulate`** rides are marked as simulated. They never count among real ones, but
  a simulating bridge compares them with each other, so all of this can be tried.

`bridge/records.py` does the timing without any I/O, and `bridge/records_desk.py` connects
it to the ride, the files and the clients.

## The ghost

On a route that the rider has ridden before, an earlier ride of theirs rides along
(`ghosts.list`, `ghost.loaded`).

- **Which one** is a setting of the rider: `off`, `best` (the default) or a certain ride. The
  best is the one with the fastest first lap that counts, by the same times as the records.
  Many rides end before the first lap does, so without one it is the ride that got furthest.
- **The same road** counts, not the route's id, as for records. Simulated rides are ghosts
  only with `--simulate`.
- **Its way comes from the FIT file** (`recording.read_track`), one value for each second of
  riding time. The file has whole seconds of the day and marks for the breaks. What was
  ridden around a break and at the end is told from the distance and the speed. That is
  mostly right within some tenths of a second, but may be a second or two out around a stop,
  where the distance says nothing. A pause of less than two seconds leaves no mark in the
  file, so the ghost loses up to that much there.
- **Everything is read in threads**: eight hours take about 0.1 s. If the best ride can't be
  read, the next best takes its place, and without any there is no ghost.

`bridge/ghosts.py` makes the choice without any I/O, and `bridge/ghost_desk.py` connects it to
the ride, the files and the clients.

## Record a ride

Before a session starts you can pedal around freely; nothing is recorded.
`session.start` puts you at the start of the route and records from there,
`session.pause` and `session.resume` do what they say, and `session.stop` saves
the ride. With the bundled probe:

```bash
uv run python -m bridge.probe --start          # each keeps listening; Ctrl+C to leave
uv run python -m bridge.probe --pause
uv run python -m bridge.probe --resume
uv run python -m bridge.probe --stop           # or --discard
```

Rides are saved in `~/FreeWheel/rides`, or wherever `--rides-dir` says, as
`2026-12-27_18-30-00_anna-tuesday-z2.fit`: local start time, then the rider's name and
the label, if there are any. The default isn't inside the repository, so that deleting or
cleaning a checkout doesn't take your rides with it.

**A ride survives a crash.** While you ride, every second is appended to a
`.journal` file next to the saved rides. It becomes a `.fit` file when the
ride ends, whether by `session.stop`, by Ctrl+C, or by closing the terminal
window. If the bridge crashes, that happens at the next start (look for `ride_recovered` in the log),
and at most the last second is missing. Leave `.journal` files alone.

**The trainer is let go** in all of these cases but the crash: it goes back to flat. On
Windows, closing the window, logging off and shutting down take a way of their own
([`stopping.py`](stopping.py)), which has only been tested with a stand-in for Windows. It
allows about five seconds. After a crash, or an end in the Task Manager, the trainer keeps
its last resistance until it notices that nobody is connected.

**The file** is a FIT activity: Strava, Garmin Connect and intervals.icu all
import it, and unlike TCX it can say that a ride was virtual. On a route it is
marked as a virtual activity, with the position and elevation of the GPX track;
a free ride is marked as indoor cycling and has neither. The routes that ship with
FreeWheel are made up, but lie in the region their landscape is like: *Saltbush
Straight* in central Australia, *Larch Pass* in the Dolomites.

The rules for commands that arrive at an odd moment are in the
[protocol](../docs/MESSAGE_PROTOCOL.md#session--the-life-of-a-ride). They are
implemented in `bridge/session.py`, and the recording in
[`recording/`](../recording/__init__.py).

Next to `<ride>.fit` there can be:

- `<ride>.json`: the ride's name, its rider, its course, its workout and its times of
  climbs and laps.
- `<ride>.start.jpg`, `.steepest.jpg`, `.highest.jpg`, `.top-speed.jpg` and
  `.finish.jpg`: pictures a client took. The bridge accepts one per moment, only
  for the ride in progress or up to a minute after it, only JPEG, and at most
  700 KiB each.

Discarding a ride deletes these too. `rides.get_list` reads the figures from the
FIT files, so rides from before these files existed are listed as well.
`rides.get_file` sends a ride's FIT file, up to 5 MiB, to a client that can't
open the folder itself.

## Who can connect

Binding to `127.0.0.1` keeps other machines out, but a browser will let *any
website* open a WebSocket to localhost. So the bridge checks the handshake's
`Origin` header and accepts only:

- clients that send no `Origin` — native programs such as
  `bridge.probe` or `websocat`;
- pages served from this machine: `http(s)://localhost`, `127.0.0.1` or
  `[::1]`, on any port.

Everything else gets HTTP 403 (`origin_refused` in the log). A web client from
anywhere else, another machine or a website, has to be named:

```bash
uv run freewheel-bridge --allow-origin http://192.168.1.20:5173
uv run freewheel-bridge --allow-origin https://someone.github.io
```

- The address of the page will do; the bridge takes the origin from it. That is the
  smallest thing a browser tells it: **every page of that site may then connect**, so
  also all other projects of the same `github.io` account.
- Compared are whole origins, letter by letter. There are no wildcards, and `null` can't
  be allowed.
- A website whose name suddenly points to this machine (DNS rebinding) still sends its
  own name as the origin and is refused. `freewheel` doesn't serve it the page either.
- Native programs could send any origin they like. They don't need to: whatever runs
  on this machine is trusted.

Whether the *browser* lets a hosted page try at all is another matter, see
[The page on a website](../web/README.md#the-page-on-a-website).

## Poke it without the web client

The most reliable way is the bundled probe — it uses the same `websockets`
library as the server, so there's nothing browser-specific to go wrong:

```bash
# Just listen to telemetry (pretty-print one line per message)
uv run python -m bridge.probe

# Also send a session.start, then keep listening
uv run python -m bridge.probe --start

# Also push a sim-gradient set_resistance (then watch gradient_pct change;
# needs a bridge started with --no-route, otherwise the route decides).
# The trainer only gets it during a ride.
uv run python -m bridge.probe --gradient 4.5

# Put the trainer in ERG mode at 150 W (send --gradient to leave it again).
# Needs a ride too.
uv run python -m bridge.probe --erg 150
```

A browser console works too, but only from a page served on `localhost` —
the bridge refuses every other origin (see "Who can connect"), including
`about:blank` and `file://` pages:

```javascript
const ws = new WebSocket("ws://127.0.0.1:8765");
ws.onmessage = (e) => console.log(JSON.parse(e.data));
ws.onopen = () => ws.send(JSON.stringify({
  type: "session.start", v: 1, ts: 0,
  data: { rider_mass_kg: 78, bike_mass_kg: 8.5 }
}));
```

[`websocat`](https://github.com/vi/websocat) and `wscat` work too if you
already have them installed.

## Troubleshooting

**`port 8765 is already in use`** — a bridge is still running, maybe in another
terminal window. Stop that one with Ctrl+C. The second one hasn't touched your
devices. To find it: `lsof -nP -iTCP:8765 -sTCP:LISTEN`.

**`opening handshake failed: did not receive a valid HTTP request`** — a TCP
client connected and closed without speaking WebSocket. Almost always one of:
a security scanner / browser extension probing localhost, or a typo in the
URL on the client side. The bridge itself is fine; the connection just never made it
past the TCP layer. The server suppresses this specific message in its own
log; you'd only see it if you ran `websockets` at DEBUG explicitly.

## Wire format

The full protocol lives in [`docs/MESSAGE_PROTOCOL.md`](../docs/MESSAGE_PROTOCOL.md);
the Pydantic models in [`bridge/messages.py`](messages.py) are the runtime
source of truth and validate every inbound message.

The bridge sends:

- `telemetry.state` — 20 Hz, latest fused values (power, cadence, speed, HR,
  distance, gradient, position on the route, timestamp).
- `route.loaded` — the course, to each client when it connects and to all when it
  changes. Not sent in a free ride.
- `routes.list`, `routes.added` — what there is to choose from, and what became of
  an added file. See "Choose a route".
- `session.summary` — duration, distance, averages and the saved file, to
  every client when a ride ends.
- `sensor.discovered` — the devices in use and those found by a scan, with their
  state. Once to each client when it connects, then on every change.
- `rides.list`, `rides.updated`, `rides.screenshot`, `rides.file` — saved rides,
  their pictures and their FIT files.
- `error` — code `unknown_type` for a message type the bridge doesn't know,
  `validation` for a malformed one, `not_ready` for a request that can't be
  met (an ERG target the trainer didn't take, an unknown device, a scan with
  Bluetooth off, a `session.*` command that doesn't fit the state of the
  ride), `internal` for a
  failure on our side.

The bridge accepts:

- `control.set_resistance` — `mode=sim` lets the trainer follow
  `gradient_pct`; in a free ride it also sets that gradient, while with a
  route loaded the route's gradient stays in force. `mode=erg` makes the
  trainer hold a power. See "Trainer control".
- `control.shift` — a gear, 5 W in ERG, or 2 % of a workout. See "Virtual gears".
- `control.start_scan` / `control.stop_scan` — look for devices.
- `control.connect_device` / `control.disconnect_device` — use a device in a
  role, or stop using it. See "Devices".
- `session.start` — resets `distance_m`, applies the rider and bike mass to
  the simulation and starts recording. Until one arrives, the ride uses the
  defaults (75 kg + 8 kg).
- `session.pause` / `resume` / `stop` — see "Record a ride".
- `routes.get_list` / `select` / `add` / `remove` — see "Choose a route".
- `rides.get_list`, `rides.get_screenshot`, `rides.get_file`,
  `rides.add_screenshot` — see "Record a ride".

## Trainer control

`bridge/trainer.py:TrainerDriver` decides what the trainer should be doing;
`sensors/control.py:TrainerControl` gets it there over BLE. The device
in role `trainer` is the one that is controlled.

- **The bridge takes control as soon as the trainer connects**, and keeps it
  flat until a ride starts.
- **Without a ride the trainer is flat**, in the middle gear and out of ERG,
  whatever the road, a client or the remote says. Finishing or discarding a ride
  releases it within a fraction of a second. ERG is refused with `not_ready`
  then, and shifting does nothing.
- **A paused ride is flat too**, so that nobody has to hold a climb while
  standing still. Mode, ERG target and gear are kept, can be changed, and are
  felt again on resuming.
- **During a ride, the last `control.set_resistance` wins.** ERG lasts until a
  client sends `mode=sim` or the ride ends; disconnecting the client doesn't end
  it.
- **In simulation mode the trainer follows `FusedState.gradient_pct`**, whatever
  set it, converted to the current gear. The driver looks twice a second and
  sends the gradient if it differs by at least 0.1 % from the one the trainer
  has.
- **An ERG target counts only once the trainer acknowledges it.** Otherwise
  the requesting client gets `not_ready` with the reason, and the previous
  mode stays.
- **After a reconnect**, a missed answer or a loss of control the bridge takes
  control again at once and re-applies the target. If that fails, it keeps trying
  at intervals growing to 30 s.
- **When the bridge stops, or the trainer is disconnected in the app**, it is
  left on the flat instead of on the last climb or ERG target. That needs a
  working connection: a trainer that has dropped out keeps what it had, or
  whatever its firmware does then.

### Trainers that can do less

The driver sends a gradient or a power; `TrainerControl` makes of it what the connected
trainer takes. That is what it reports, corrected by what it answers, and starts anew
with every connection. [`docs/HARDWARE.md`](../docs/HARDWARE.md) has it from the rider's side.

- **No gradients, but resistance levels:** the gradient becomes a level.
- **Neither:** the trainer is left alone. After ERG it is reset, so that it doesn't go on
  holding the power. Holding the power that the road would take, instead, would let the
  road decide how hard you go.
- **No target power:** ERG is refused with a reason. The targets of a workout are shown,
  and the client is told once that the rider has to hold them.
- **Nothing to set, or no control point:** it is never asked for control, and measures.
- **Something else changes the target** (its buttons, another app): ours is sent again,
  at most every ten seconds, and the clients get an `error` that says so.

`trainer.state` tells every client what is in force: mode, target, the trainer's
limits, the gear, and the trainer's model and firmware if it says. The gear goes
back to the middle one at the start of every ride.

The log lines to look for are `trainer_control_acquired` and
`trainer_target_applied`; any `trainer_*` warning says what went wrong.

## Virtual gears

`control.shift` changes the gear. Only what the trainer is told changes: the bike's
speed still follows from power and the road, and `gradient_pct` in telemetry is
the road's. [`physics/gears.py`](../physics/gears.py) turns gear and road into the
gradient to send, and explains the formula. In short:

- **24 gears, ratios 0.39 to 5.49.** The bridge starts in the one closest to 2.4
  (gear 12), in which the trainer gets exactly the road's gradient.
- **On the flat**, a gear is worth about half a percent of gradient near the
  middle; the range is -2 % to +7 %. **On a climb** the gradient is multiplied
  as well, so 15 % feels like 0.4 % in the first gear.
- **A bigger gear is never easier**, also downhill. Gears alone never ask for more
  than 20 %, because some trainers refuse values beyond their range.
- **A shift is sent at once**, not at the next half-second. Shifts within 150 ms
  of each other are sent as one.
- **In ERG** a shift moves the target by 5 W and leaves the gear alone. In a
  workout it scales all of its targets by 2 %.

`--gear-ratios 34/30,34/25,50/17,50/11` sets other gears, as teeth or as numbers.

## Remote

`bridge/remote.py` connects to the BikeControl app, which passes on the buttons of
Zwift Click, Play, Ride and other handlebar controllers. For riders, see
[`docs/BIKECONTROL.md`](../docs/BIKECONTROL.md).

- **Protocol:** [OpenBikeControl](https://github.com/OpenBikeControl/openbikecontrol-protocol)
  over TCP. BikeControl is the server; the bridge looks for it on this computer
  and by mDNS, every few seconds, and connects. The bytes are in
  `openbikecontrol.py`, the search in `mdns.py`.
- **`--remote`** is `auto` by default, `off` with `--simulate`. `--remote HOST` or
  `HOST:PORT` connects to one address only.
- **The bridge acts on shifting, pausing and changing the mode itself**, so they
  work with the browser in the background, and once however many clients there
  are. Buttons for the screen go to the clients as `remote.button`.
- The protocol's Bluetooth variant isn't implemented. It can't work between two
  programs on one computer, and from a phone the network does the same job.

Every button is logged as `remote_button`; `-v` adds the raw bytes.

## Fusion priority

When two sensors report the same field, the bridge picks one with this rule:

| Field         | Preferred         | Fallback (when preferred goes stale ≥ 2 s) |
| ------------- | ----------------- | ------------------------------------------ |
| `power_w`     | CPS power meter   | FTMS trainer                               |
| `cadence_rpm` | CSC cadence pod   | Crank turns of the power meter, then FTMS trainer |
| `speed_mps`   | Simulated from `power_w` and `gradient_pct` | —                |
| `hr_bpm`      | Heart Rate strap  | (no fallback)                              |

Values are never added up. A source that sends rarely gets more time than 2 s before it
counts as stale: two and a half times its usual interval, up to 8 s.

See `bridge/state.py:FusedState.ingest` and `tests/test_state.py`.

The trainer's own speed reading is ignored: it is the flywheel's speed, which
knows nothing about the rider's mass, the slope or the air.

## Simulated speed and distance

`FusedState.advance` moves the ride forward by the time elapsed since the last
call, and the broadcast loop calls it on every tick, whether or not a client is
connected. Only a paused ride stands still. A gap of more than `MAX_ADVANCE_GAP_S` (1) second means the bridge
wasn't running (the laptop slept), so that time isn't ridden.

The model, its assumptions and the default parameters are in
[`physics/simulation.py`](../physics/simulation.py).

## Staleness and decay

`power_w` and `cadence_rpm` decay to `0` if no source has updated them in the last
`DECAY_S` (3) seconds. This catches two stuck-value cases:

1. **Coasting.** When you stop pedaling, your CSC cadence pod keeps sending
   notifications but with the *same* crank-event values. The parser
   correctly returns `rpm: null` (no new event), so `ingest` doesn't update
   anything. Without decay, `cadence_rpm` would stick at the last good
   value forever. With decay, it falls to 0 within 3 s of the last real
   crank event.
2. **A trainer's BLE link drops silently.** Without decay, `power_w` would
   freeze at whatever the last packet said until the reconnect succeeds, and
   the simulated rider would keep riding on it.

`speed_mps` doesn't decay: once power reaches 0 the rider coasts, slowing down
as a real bike would.

`hr_bpm` becomes `null`, not `0`, `HR_LOST_S` (10) seconds after the strap's last
reading: your heart still beats, but how fast is unknown, and the last value
would otherwise be recorded for the rest of the ride. A strap that reports 0 has
lost contact with the skin, which is unknown too.

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                            bridge.server                             │
│                                                                      │
│   DeviceManager  ─────────►  FusedState.ingest                       │
│       (one sensors.ble.stream_device per device in use, auto-        │
│        reconnect; scans; remembers. With --simulate it runs on       │
│        sensors.sim.SimulatedRadio) │                                 │
│                                    ▼                                 │
│                                FusedState                            │
│                                    │                                 │
│   _broadcast_loop  ◄───────────────┘                                 │
│       (20 Hz: FusedState.advance ──► physics, then snapshot,         │
│        and once a second RideSession.tick ──► recording)             │
│       │                                                              │
│       ▼                                                              │
│   websockets.serve  ──►  every connected client                      │
│       ▲                                                              │
│       │                                                              │
│   handler (per client)  ──►  parse_incoming  ──►  state.set_gradient │
│                                                   RideSession        │
│                                                   TrainerDriver      │
│                                                   DeviceManager      │
│                                                                      │
│   TrainerDriver.run  ──►  TrainerControl.apply  ──►  trainer (BLE)   │
│       (2 Hz, and at once after a shift: gradient from FusedState     │
│        in the current gear, or the ERG target)                       │
│                                                                      │
│   RemoteLink.run  ──►  _press_button  ──►  TrainerDriver, RideSession│
│       (BikeControl over TCP)          └─►  every connected client    │
└──────────────────────────────────────────────────────────────────────┘
```

`FusedState` is a plain Python class — no asyncio, no I/O, no threading.
That's deliberate: keeps the merge logic deterministically testable. The
server is a shell around it.

`sensors/`, readings and the devices files say `hr` and `power` where the
protocol says `heart_rate` and `power_meter`. The bridge uses the former and
translates at the protocol's edge, only in [`bridge/roles.py`](roles.py).

## Tests

```bash
uv run pytest tests/ -v
```
