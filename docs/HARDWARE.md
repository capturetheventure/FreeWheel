# Which hardware works

FreeWheel talks to trainers and sensors over the services that the Bluetooth standard
defines for them, and goes by what each device says it can do. It has no list of
supported models. But "should work" and "has been ridden" are different things, so
every claim here says which it is:

- **ridden**: on the real device, by a person
- **simulated**: with a simulated device that behaves like this, in the automated tests
- **read**: from the maker, a review or somebody's bug report, linked; not tried by us

Nothing is ever chosen for you. A fresh installation uses no device until you have
pressed what it should do under **Devices**, and then only that one. It remembers your
choices on this computer.

## What has been ridden

| Device | As | On |
| ------ | -- | -- |
| Van Rysel D500V2 | Trainer, with its power and cadence, on three short rides | macOS |
| Thinkrider X2 Max, firmware V3.3.1 | Trainer, with its power, on one ride of 35 km ([report](https://github.com/capturetheventure/FreeWheel/issues/1)) | Linux |
| Google Pixel Watch | Heart rate | macOS |
| CYCPLUS C3 | Cadence, in place of the trainer's | macOS |
| XOSS Arena | Cadence, in place of the trainer's | Linux |
| Zwift Click, through the BikeControl app | Shifter, see [BIKECONTROL.md](BIKECONTROL.md) | macOS |

That is all. Since FreeWheel learned to tell trainers apart as described below, the Van Rysel
has been ridden twice: for five minutes on gradients up to 6.6 % with gears and auto-pause, and
for 15 minutes in ERG at 75 W. That second ride came less far than 75 W should have taken it,
and we don't know yet whether the legs or the trainer were below the target. Workouts and a lost
connection haven't been tried on it again. The Thinkrider's ride was on a
nearly level route: gradient, power and pairing again worked, and gears, ERG, a lost
connection and whether it is flat after the ride weren't tried. Windows uses the same code on
top of another Bluetooth system and hasn't been ridden on. If something else works for you, please
[say so](https://github.com/capturetheventure/FreeWheel/issues/new/choose).

## What should work

### Trainers and bikes

A trainer needs the **Fitness Machine Service** (FTMS). Look for "FTMS" or "Bluetooth
FTMS" in its specifications. What you get depends on what it offers (all of this is
simulated):

| The trainer takes | Course | Virtual gears | ERG and workouts |
| ----------------- | ------ | ------------- | ---------------- |
| gradients and a target power, as most smart trainers | Hills are felt | Yes | Yes |
| a target power only | Hills aren't felt; the trainer does what it does by itself | No | Yes |
| resistance levels only | Hills are felt roughly. A level has no unit, so 15 % of the range stands for a flat road, and about 4 % more for each percent of gradient | Yes, as roughly | No |
| nothing, or another app has control of it | Hills aren't felt; use its own gears or knob | No | No, you hold a workout's targets yourself |

The ride itself is the same with all of them: speed comes from your power, your weight
and the road. The devices panel says which of these your trainer is.

A trainer with only the **Cycling Power** service, or a bike with a power meter, works
as *Power meter*, like the last row. A trainer that something else controls can be used for its
power alone: *Power only*.

FreeWheel copes with trainers that (all simulated):

- don't say what they can do: it tries, and remembers what was refused;
- take less than they are asked for: a power is limited to the range the trainer
  reports, and the steepest gradient it accepts is found by trying;
- lose control, or are changed by their own buttons or another app: FreeWheel takes
  control back or sets its own target again, and says so. After three times for the
  same target it lets it be;
- answer late, never, or with a shortened answer;
- drop the connection when written to often: writes are spaced out from the second time
  in a row;
- report no cadence, or split a record in two;
- report about 30 rpm when nobody is pedalling: below 10 W that doesn't keep a ride from
  pausing by itself.

### Sensors

| Sensor | Needs | |
| ------ | ----- | - |
| Heart rate strap, or a watch that broadcasts | Heart Rate service | ridden with one watch |
| Power meter: pedals, crank, hub | Cycling Power service | simulated |
| Cadence, or speed and cadence in one | Cycling Speed and Cadence service | simulated |

- **If several measure the same**, one is used and they are never added up. Power: the
  power meter, else the trainer. Cadence: the cadence sensor, else a power meter that
  counts turns of the crank, else the trainer. If one falls silent, the next takes over.
- **A pure speed sensor** has nothing to do here, since speed is worked out from your
  power. FreeWheel says so if you choose one. Some can be switched to cadence.
- **A watch** may have a new Bluetooth address each time. FreeWheel follows it if a
  search finds exactly one with the same name.
- **Left and right pedals** are one device to FreeWheel if one of them speaks for both,
  as is usual. Two that each report half have not been tried.

## What does not work

- **ANT+** without Bluetooth.
- **Trainers that are controlled only with a protocol of their maker.** They may still
  measure your power. FreeWheel says so when it recognizes one (Tacx's FE-C over
  Bluetooth, older Wahoo and Saris). New firmware sometimes adds FTMS.
- **Bikes that only broadcast** without letting anything connect.
- **Bikes that show up only with a service of their maker.** The search looks for the
  standard ones.

## One connection at a time

Many devices connect to one app or computer at a time, and don't show up in a search
while they are connected. If yours isn't found, or FreeWheel can't take control:

1. Close the other apps that use it, also on your phone and tablet: the maker's own app,
   Zwift, Rouvy, MyWhoosh, TrainerRoad and so on. Closing means quitting, not switching
   to another app.
2. If it is in the Bluetooth list of your computer's or phone's settings, remove it
   there. FreeWheel connects by itself.
3. Wake it: turn the pedals, put the strap on. On a watch, start the broadcast.
4. If all that fails, unplug the trainer for ten seconds.

A device is remembered by the address the computer knows it by. macOS makes up its own,
[valid on that Mac only](https://bleak.readthedocs.io/en/latest/backends/macos.html).
So choose your devices again on another computer.

## What others report

Read, not tried. It may have changed with newer firmware.

**Speak FTMS**

- Tacx: NEO 3M, NEO Bike Plus, NEO Bike Smart from firmware 4.5.0, FLUX S and FLUX 2.
  Not the NEO, NEO 2, NEO 2T, Flow, Vortex, Bushido, Genius and Magnum
  ([Tacx](https://developer.garmin.com/tacx-trainer/overview)).
- Wahoo: KICKR (2018) [from 3.5.1](https://www.trainerroad.com/forum/t/missing-standard-mode-after-upgrading-software/60057.md);
  according to Wahoo's release notes, of which we saw only excerpts, KICKR v5 from 4.2.1,
  KICKR CORE from 1.1.1 and KICKR BIKE from 1.22.0. The KICKR CORE has answered
  requests [in one byte instead of three](https://github.com/zacharyedwardbull/pycycling/issues/52),
  which FreeWheel takes as an answer.
- Van Rysel D100: one connection, up to 600 W and 6 %, and
  [a cadence of its own invention](https://dcrainmaker.com/2025/02/decathlon-van-rysel-d100-smart-trainer-review.html).
- JetBlack Victory: [up to 16 %](https://dcrainmaker.com/2024/11/jetblack-victory-trainer-review.html).
  Zwift Hub: [up to 16 %](https://zwiftinsider.com/zwift-hub-review).

Gradients beyond a trainer's limit feel like the limit.

**Only measure, or are not controlled in the standard way**

- Schwinn IC4 and similar bikes send data and have a knob
  ([report](https://github.com/cagnulein/qdomyos-zwift/issues/2371)).
- Bowflex IC SE [stops sending when asked for control](https://github.com/cagnulein/qdomyos-zwift/issues/2058).
  FreeWheel doesn't ask bikes that say they have nothing to set.
- Keiser M3i [only broadcasts](https://dev.keiser.com/mseries/direct): doesn't work.
- KICKR BIKE v2 [shows only a service of its maker](https://github.com/incyclist/devices/issues/51)
  in a search, so FreeWheel doesn't list it.

**Sensors**

- Garmin Rally pedals: open Bluetooth connections have to be allowed in Garmin's app.
- Polar H10: a second Bluetooth connection has to be allowed in Polar's app.
- Pixel Watch: [changes its address about every 15 minutes](https://support.google.com/product-documentation/answer/16923066).

We have found nothing reliable about most other makes. That means neither yes nor no.

## Your device misbehaves?

[The first ride](FIRST_RIDE.md#if-something-goes-wrong) goes through what can go wrong. If
that doesn't help, please [open an issue](https://github.com/capturetheventure/FreeWheel/issues/new/choose)
with:

- the make and model, its firmware, your computer's system, and what you saw;
- the log. Start `uv run freewheel`, connect the device, ride for a minute in the
  mode that goes wrong, and copy what the terminal shows. If a figure is wrong, do it
  with `uv run freewheel -v`, which shows every reading.

These lines matter most:

| Line | Says |
| ---- | ---- |
| `device_found`, `connected` | what the device offers |
| `trainer_capabilities` | what the trainer says it can do, its limits, model and firmware |
| `trainer_control_acquired`, `trainer_control_failed`, `trainer_control_unsupported` | whether it lets itself be controlled |
| `trainer_target_applied`, `trainer_target_refused` | what it was told, as raw bytes in `raw` |
| `trainer_cannot`, `trainer_gradient_limit_found`, `trainer_never_answers`, `trainer_drops_when_written_to`, `trainer_changed_by_something_else` | a peculiarity FreeWheel has noticed and works around |

The log contains the addresses and names of Bluetooth devices around you. Remove those
that aren't yours.

To see how FreeWheel treats a kind of device without owning one, start it with
`uv run freewheel-bridge --simulate --fleet all`; see [the bridge's README](../bridge/README.md).
