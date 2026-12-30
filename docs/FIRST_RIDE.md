# The first ride with a real trainer

This leads from pairing to the saved file, in the order that finds problems early. The
short version takes a quarter of an hour: steps 1 to 3, then ride. Step 4 checks
the rest, one thing at a time, and is worth doing with a trainer that nobody has
[tried before](../README.md#what-has-been-tried).

FreeWheel is installed and starts? If not, see [INSTALL.md](INSTALL.md) first.

## 1. Before you start

- **Close every app that may hold the trainer**, on all devices: other training apps, the
  maker's app, a bike computer. Most trainers let only one app control them. Turning off
  Bluetooth on the phone is the surest way, unless it runs BikeControl.
- **Update the trainer's firmware** in the maker's app, and calibrate it there if the
  maker says so. Problems with ERG are often fixed that way. Then close that app.
- Plug the trainer in. Put on the heart rate strap, damp, if you have one.

Start FreeWheel and open the address it prints:

```bash
uv run freewheel
```

With [the Mac app](INSTALL.md#the-mac-app) or [the Linux app](INSTALL.md#the-linux-app), open that instead. If you came [from a link](INSTALL.md#from-a-link), start the bridge with
the command on the page.

## 2. Pair the devices

FreeWheel uses no device that you haven't chosen, so the first time the big button says
**Find your devices**. Later press `D`, or **Devices** on the start screen. The search starts at once
and stops after 45 seconds; **Search again** repeats it. Under each device
are buttons for the jobs it can do.

| Device | Do | The app shows |
| --- | --- | --- |
| Trainer | Pedal to wake it. Press **Trainer** under its name | *Connected*, and **Power** says *Measured by the trainer* with your watts |
| Heart rate strap | Wear it. Press **Heart rate** | *Connected*, and a plausible pulse |
| Cadence sensor | Turn the crank to wake it. Press **Cadence** | Your rpm, and 0 within a few seconds of stopping |
| Power meter | Turn the crank to wake it. Press **Power meter** | Your watts, in place of the trainer's |

Under *In your ride* the panel says what your trainer can do: whether you feel hills, and
whether ERG works. Not every trainer can do both, see [HARDWARE.md](HARDWARE.md). If there
are several trainers in the room, yours most likely has the strongest signal.

You do this once. FreeWheel remembers the devices and connects them by itself the next
time. Close the panel with `Esc`.

## 3. Ride

1. Press the rider at the top of the start screen, then **Edit**: your name, your weight
   and the bike's. They decide how fast you are uphill.
2. Leave the route on **FreeWheel Demo Loop** for now: 5 km, flat for the first 600 m,
   then uphill to 2.5 km with 8.7 % at the steepest, down again, and a short hill.
3. Press **Start ride**, or `Enter`. At 600 m the road rises, and you feel it.
4. Too heavy or too light? Shift with `K` and `I`. If hills are too much altogether,
   press `O` and lower the **Trainer difficulty**.
5. Stop pedalling on the flat. After about ten seconds the ride pauses. Pedal, and it goes on.
   While you ride, the buttons fade. Move the mouse or touch the screen to see them.
6. Press `S`, then **Save ride**. The trainer goes flat, and the summary shows the figures
   and the folder. **Download FIT** gives you a copy for other services.

When you are done, press `Ctrl+C` in the terminal, or quit the app. The trainer is let go.

[RIDING.md](RIDING.md) has the rest: routes, landscapes, workouts, riders.

## 4. Check your trainer thoroughly

Set the gradient yourself for this, and keep the log in a file:

```bash
uv run freewheel --no-route 2>&1 | tee -i ~/freewheel.log
```

(That is for macOS and Linux. In PowerShell: `uv run freewheel --no-route 2>&1 | Tee-Object
freewheel.log`.)

**What the trainer can do.** The log has a line `trainer_capabilities` with `power=True` if
it can hold a power (ERG) and `road=gradient` if it can simulate gradients (`level`: only
roughly; `none`: not at all, so skip the parts about gradient and gears), its power range,
model and firmware. After it comes `trainer_control_acquired`. That is the line that
matters: without it the trainer only measures. `start=no answer` in it is fine.

**Gradient.** Start a ride and keep a steady, easy cadence. `↑` and `↓` change the
gradient by 0.5 %. Each change has a `trainer_target_applied` in the log.

- 0 % feels like a flat road, and 3 % and 6 % clearly harder within a second or two.
- −3 % is easier still, or no different from 0 %. Both are normal, few trainers can push.
- Somewhere it stops getting harder. That is your trainer's limit.

**Gears.** `K` shifts up, `I` down. A ride starts in gear 12 of 24, which feels like the
trainer without gears.

- At 0 %, each gear up to 24 is harder than the last, until the trainer's limit. Towards
  gear 1 it hardly changes any more: those gears are for steep climbs.
- Hold `K` for two seconds: the resistance follows without jerks.
- In the log a shift changes the gradient that is sent, while the one on screen stays.
  That is how the gears work.

**ERG.** Back to gear 12 and 0 %, then press `E`. The target is 150 W at first.

- After some seconds at a steady cadence the power settles near the target, and comes
  back to it at 70 rpm as at 95.
- `K` and `I` move the target by 5 W.
- `E` again: back on the gradient, in the same gear.
- **Leave ERG before you stop pedalling.** At a very low cadence it pushes back ever
  harder. If the pedals lock up, stop, press `E`, and start again.

**Lost and found.** Unplug the trainer for ten seconds during ERG, plug it in again and
pedal. Within about half a minute the target is back by itself.

**Letting go.** Set 6 % and stop FreeWheel with `Ctrl+C` during the ride. The ride is saved
(`session_finished` in the log), and the trainer feels flat, not stuck at 6 %.

**A workout.** Set your FTP low, 120 W, choose *Short and Sharp* and start. The
resistance rises slowly, without jerks. Skip to the hard parts with `N` and see how long the
power takes to reach the target: ten seconds are normal. Pausing makes it flat at once.

**The remote.** [BIKECONTROL.md](BIKECONTROL.md) has the steps.

**The file.** Import the ride's `.fit` from `~/FreeWheel/rides` into a service you use. Time,
distance and averages match the summary, and it is marked as a virtual ride. On a map,
FreeWheel's own routes lie in the region their landscape is like, such as the Dolomites or
the coast near Esperance in Australia. The roads themselves are made up.

Did it all work, or something not? [Tell us](https://github.com/capturetheventure/FreeWheel/issues/new/choose),
with the trainer's model and firmware. Both help the next person with the same trainer.

## If something goes wrong

If you report it, add the lines of the log around that moment and the models of your
devices. The log has names and addresses of Bluetooth devices nearby, so read it through
before you post it. Adding `-v` to the command logs every reading and every button. To look
for problems in a saved log:

```bash
grep -hE "warning|error|crashed|Traceback" ~/freewheel.log
```

A `disconnected` or `connect_failed` is expected where you switched a device off.

| What went wrong | What to do or look at |
| --- | --- |
| Nothing is found when searching | Is Bluetooth on, and [may FreeWheel or the terminal use it](INSTALL.md#what-your-system-may-ask)? Is another app connected to the trainer? Pedal, so that it wakes up |
| A device is found but doesn't connect | The message under its name, and `connect_failed` in the log |
| A device is found without the button for its job | It doesn't offer a standard FreeWheel knows. Report its name and the buttons it has |
| Connected, but no figures, or they stop | **Press to remove**, then choose it again |
| The trainer measures but can't be controlled | Another app or phone may still be connected to it. Otherwise `trainer_capabilities` and all lines starting with `trainer_control`. FreeWheel keeps trying, at intervals of up to 30 seconds |
| A gradient isn't felt | The last `trainer_target_applied`: its `raw=` starts with `11` for a gradient, or `04` for a resistance level. If it is there, the trainer accepted it and didn't act on it: try 6 % and 10 %, pedalling faster, and whether ERG is felt. If it is missing, look for `trainer_target_failed`, `trainer_target_refused` or `trainer_control_retry_in` |
| ERG isn't felt, or is far from the target | Try the latest firmware. In the log, `raw=` starts with `05` for ERG; also any `erg_failed` |
| The resistance comes late or sticks | `trainer_control_failed` and `trainer_control_retry_in`. After one missed answer it is back within about five seconds. If the trainer never confirms, `trainer_never_answers` appears after three tries and FreeWheel goes on as if it obeyed: please report it with the whole log |
| The app says that something else changed the resistance | The trainer's own buttons or another app. If it was neither: `trainer_changed_by_something_else` and the lines before it |
| The trainer stays hard after the end | Unplug it for a moment. That happens when the connection broke just before |
| The ride pauses while you pedal, or doesn't when you stop | `O` turns auto-pause off. For a report: power and cadence on the screen at that moment |
| A remote's button does nothing or counts twice | The `remote_button` lines, and the remote's model |
| A route can't be added or chosen | The message in the panel, and `route_refused` or `routes_request_refused` in the log |
| The page freezes or stutters | **Graphics** in the settings (`V`): does **Low** help? For a report: the browser and its version, and what its JavaScript console shows in red |
| The bridge stopped during a ride | Start it again: it saves the interrupted ride (`ride_recovered` in the log) |
| The ride wasn't saved | Look into `~/FreeWheel/rides`. Don't delete any `.journal`: the ride is in it |
