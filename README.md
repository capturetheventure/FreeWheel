# FreeWheel

FreeWheel turns a Bluetooth smart trainer into a ride through a 3D world in your
browser: the road rises and you feel it, workouts hold their power, and every ride is
saved as a FIT file. Everything runs on your own computer, with no account and no
subscription.

![A rider on a mountain road, with power, cadence, heart rate and the climb ahead in the lower corners](docs/images/alpine.jpg)

> **State: early.** It works from pairing to the saved file, but only one person has
> ridden with it, on one trainer. See [What has been tried](#what-has-been-tried).

## What it can do

- **Ride routes.** Ten made-up ones come with it, from a flat 10 km to a mountain pass,
  and you can add your own GPX files. The trainer follows the gradient.
- **Different landscapes:** countryside, high mountains, the Australian outback and a
  coast with white beaches, by day, in the morning or at sunset. You can choose one for
  each route.
- **Race yourself.** Climbs and laps are timed, and your best ride on a route comes along as
  a ghost.
- **Structured workouts.** Six are included, and you can add `.zwo` files. The trainer
  holds the targets (ERG).
- **Virtual gears**, shifted with keys or from the handlebar with a
  [Zwift Click, Play or Ride](docs/BIKECONTROL.md) through the BikeControl app.
- **Record rides** as FIT files, which Garmin Connect, intervals.icu, Strava and others
  import. A crash during a ride costs a second of it at most.
- **Several riders**, each with their own weight, FTP, kit and settings.
- **Auto-pause, trainer difficulty, sound** (wind, tyres, birds, surf), and a camera you
  can turn.

| | |
| --- | --- |
| ![Countryside: a road through woods and meadows on a misty morning](docs/images/countryside.jpg) | ![Outback: a red dome of rock at sunset](docs/images/outback.jpg) |
| Countryside, in the morning | Outback, at sunset |
| ![Coast: a road beside a white beach and a turquoise bay](docs/images/coast.jpg) | ![A workout: target, time left and what comes next](docs/images/workout.jpg) |
| Coast | A workout |
| ![The rider from the side, kangaroos hopping away in front of a red dome of rock](docs/images/kangaroos.jpg) | ![A pale blue rider a little ahead on the road, and the note: 1 s behind your ghost](docs/images/ghost.jpg) |
| Kangaroos, with the camera turned | Racing your own ghost |
| ![The start screen: the chosen route with its length, climbing and profile, below it workout, devices and Start ride](docs/images/start-screen.jpg) | ![The routes as pictures of their land, each with its profile, length, climbing and steepest part](docs/images/routes.jpg) |
| Before a ride | Choosing a route |

The pictures show the app with its simulated rider. Everything you see and hear is made
in code: there are no photographs, models or recordings in it. Only the kangaroo on the yellow
road sign is the outline from the real one, by Standards Australia (CC BY 3.0 AU). The small
pictures of the routes are the app's own views of its worlds.

## What you need

- **A smart trainer with Bluetooth** that speaks FTMS, the standard nearly all newer ones
  use. Optional: a heart rate strap, a cadence sensor or a power meter with Bluetooth.
  ANT+ isn't supported. [Which hardware works](docs/HARDWARE.md) has the details. Without
  a trainer you can still look around, see below.
- **A computer with Bluetooth** near the trainer: macOS, Windows 10 or newer, or Linux
  with BlueZ 5.55 or newer.
- **A browser with WebGPU or WebGL 2**, so any recent one, and a reasonable graphics chip.
  On Linux, WebGPU is mostly still turned off, and [can be finicky](docs/INSTALL.md#webgpu-on-linux).
- [**uv**](https://docs.astral.sh/uv/), which also fetches Python if it is missing.
- [**Node**](https://nodejs.org) 22.12 or newer, to build the page.

## Quick start

**On a Mac** with Apple silicon and **on Linux** there is an app to download and open, without
any of the below. See [the Mac app](docs/INSTALL.md#the-mac-app) and
[the Linux app](docs/INSTALL.md#the-linux-app).

```bash
git clone https://github.com/capturetheventure/FreeWheel.git
cd FreeWheel
npm --prefix web install
uv run freewheel
```

Open the address it prints, <http://127.0.0.1:8765/>. The last command is all you need
from the second time on; it builds the page when that is missing or out of date.

**No trainer?** Let a simulated rider do the work:

```bash
uv run freewheel --simulate
```

**With your trainer,** follow [the first ride](docs/FIRST_RIDE.md): pairing, what to try,
and what to do when something doesn't work. More about installing, updating and using a
page that somebody else hosts is in [docs/INSTALL.md](docs/INSTALL.md), and everything
about routes, landscapes, riders and workouts in [docs/RIDING.md](docs/RIDING.md).

## What has been tried

| | |
| --- | --- |
| Trainer | Two. A Thinkrider X2 Max, on 35 km without gears or ERG. A Van Rysel D500V2, on three short rides: gradient up to 6.6 %, gears and auto-pause with 0.1.2, then 15 minutes with ERG set to 75 W. The easier gears of 0.1.3 haven't been ridden yet. Others that speak FTMS should work, but nobody has tried: see [which hardware works](docs/HARDWARE.md) |
| Heart rate, cadence | A Google Pixel Watch and a CYCPLUS C3. Other sensors have only been simulated |
| Remote | A Zwift Click, through BikeControl on the same Mac |
| macOS | Ridden on, with Apple silicon and Safari, started from the repository. The Mac app has been ridden once, for 15 minutes, on macOS 26 |
| Linux | One person has ridden 35 km on it, on Ubuntu 26.04 with a Ryzen 5 5500U and WebGPU turned on by hand in Firefox. On an old computer with a Ryzen 2200 it ran only with WebGPU turned on too, and very slowly: see [WebGPU on Linux](docs/INSTALL.md#webgpu-on-linux). All automated tests run there, and those of the Linux app |
| Windows | All automated tests run there. **Nobody has ridden on it** |
| Long rides, steep climbs | Not yet on a real trainer |
| Your own GPX files | Only with tracks made in code, awkward ones among them. No real recording has been tried: see [what happens to yours](docs/RIDING.md#your-own-gpx-files) |
| The page on a website | Written from the browsers' documentation, not tried |

Speed is simulated from your power, weight and the gradient. There is no wind, drafting or
braking in it, and it hasn't been compared with real rides.

If you ride with something that isn't in this table, please
[say how it went](https://github.com/capturetheventure/FreeWheel/issues/new/choose),
also when everything worked.

## How it is built

```
  Bluetooth ◀────▶ sensors/ ◀──▶ bridge/ ──▶ recording/ ──▶ ~/FreeWheel/rides
  (trainer, heart rate,         │   │  │
   cadence, power)       physics/   │  workouts/
                                  routes/
  BikeControl ◀────────────────▶ bridge/
                                    │
                        WebSocket, 127.0.0.1:8765
                                    │
                          web/, in the browser
```

A Python program, the *bridge*, talks to the devices, simulates the speed and records the
ride. The page draws it, and holds no state that matters: reload it during a ride and
you go on where you were. Between them is a small JSON protocol, so either side can be
replaced.

| Folder | What is in it | More |
| --- | --- | --- |
| `sensors/` | Bluetooth: reads sensors, controls the trainer. Also a command-line tool | [README](sensors/README.md) |
| `bridge/` | The server: devices, telemetry, rides, riders | [README](bridge/README.md) |
| `physics/` | Power to speed, and virtual gears | [simulation.py](physics/simulation.py), [gears.py](physics/gears.py) |
| `routes/` | GPX files, gradients, and the routes that come with it | [route.py](routes/route.py) |
| `workouts/` | Workouts and `.zwo` files | [standard.py](workouts/standard.py) |
| `recording/` | Rides on disk: a crash-safe journal, FIT files | [fit.py](recording/fit.py) |
| `web/` | The page: 3D world, rider, sound and all screens | [README](web/README.md) |
| `docs/` | Guides, and the [protocol](docs/MESSAGE_PROTOCOL.md) | |
| `apps/` | Packages FreeWheel as an app, for macOS and Linux | [README](apps/README.md) |
| `tests/` | Tests of the Python side | |

## Tests

```bash
uv sync --extra dev
uv run pytest
npm --prefix web test
```

No Bluetooth needed. The same runs on GitHub for every pull request, on Linux, Windows and
macOS.

## Contributing

Reports from other trainers and systems help most right now. For code, see
[CONTRIBUTING.md](CONTRIBUTING.md). What has changed is in [CHANGELOG.md](CHANGELOG.md),
and [SECURITY.md](SECURITY.md) says how to report a security problem.

## Licence

[MIT](LICENSE). The built page contains work of others under their own licences, listed in
[THIRD_PARTY_NOTICES.txt](web/public/THIRD_PARTY_NOTICES.txt).

FreeWheel is an independent project. It is not affiliated with, endorsed by or supported
by Zwift, Garmin, Strava, BikeControl, Decathlon, Van Rysel, Google or any other company
named here or in the documents. Their names and trademarks belong to them, and are used
only to say what FreeWheel works with.
