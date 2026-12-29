# Shift and steer the app with a Zwift remote

FreeWheel works with [BikeControl](https://bikecontrol.app) (formerly
SwiftControl), an app that connects to handlebar controllers such as Zwift
Click, Play and Ride and passes their buttons on. With it you can start, ride and
save without touching the computer.

> **What has been tried:** a Zwift Click over the network, with BikeControl on the same
> Mac as FreeWheel. The other remotes, a phone and the keyboard way have only been tested
> against an imitation of BikeControl, written after its version 8.3.0 (December 2026). What
> to check with yours is [at the end](#check-it-with-your-own-hardware).

There are two ways to connect. Use the first one if you can.

| | Over the network | As a keyboard |
| --- | --- | --- |
| BikeControl runs on | Phone, tablet, Mac or PC | The computer with the browser. Not iPhone or iPad |
| The browser window | Can be in the background for shifting and pausing | Must be in front |
| Buttons to set up | Usually none | All of them |

## Before you start

- **Close Zwift** and any other app that is connected to the remote.
- **Connect the trainer to FreeWheel, not to BikeControl.** BikeControl can do
  virtual shifting by itself, by placing itself between app and trainer. Leave
  that off: two sets of gears on top of each other can't work.
- **A Zwift Click V2 has to be unlocked** from time to time. BikeControl shows
  how when you connect it.
- **BikeControl limits how much you can do for free.** At the time of writing:
  120 button presses a day in the trial and 40 a day after it, which a ride uses
  up quickly. Its paid version has no such limit. FreeWheel has no part in this.

## Over the network

Phone and computer must be in the same Wi-Fi. Guest networks often keep devices
apart.

1. Start FreeWheel's bridge as usual, without extra options:

   ```bash
   uv run freewheel-bridge
   ```

2. In BikeControl, choose **OpenBikeControl Compatible** as the trainer app.
3. Switch on **Connect directly over Network**. If your phone or computer asks
   whether it may find devices in the local network, allow it.
4. Wait until BikeControl shows that an app is connected. In FreeWheel, press `D`:
   the list of devices has a line **Remote**, which says *Connected*.
5. Only now connect the remote to BikeControl. It gives the buttons their jobs
   when it first sees them, and can only do that once it knows what FreeWheel
   understands.

If a button does nothing, open the remote in BikeControl and choose **Restore
default button assignments**, or assign it by the tables below.

### What the buttons do

"Shift" means a gear on the road, or 5 W of the target in ERG.

**Zwift Click** (the first one, with `+` and `-`)

| Button | BikeControl's action | In FreeWheel |
| ------ | -------------------- | ------------ |
| `+`    | Shift Up             | Shift up     |
| `-`    | Shift Down           | Shift down   |

For more with only two buttons, give one of them a second action in BikeControl
for a long press, for example *Pause/Resume*. *Select* works well too: the main
button on screen is always the marked one, and while riding it first shows the buttons.

**Zwift Click V2**

| Button | BikeControl's action | While riding | On any other screen |
| ------ | -------------------- | ------------ | ------------------- |
| `+`    | Shift Up             | Shift up     | Shift up |
| `-`    | Shift Down           | Shift down   | Shift down |
| `↑` `↓` | Up, Down            | Shift; in a free ride, the gradient | To the button above or below |
| `←` `→` | Steer Left, Steer Right | Turn the camera: a little at each press, or for as long as you hold it | To the button on the left or right |
| `A`    | Select               | The same. Only a second press pauses | Press the marked button |
| `B`    | Back                 | Let the buttons fade again | Close; when paused, ride on |
| `Y`    | Menu                 | Pause        | Close or resume; before a ride, devices |
| `Z`    | *not used by FreeWheel* | | |

Give `Z` the action **Change Mode** to switch ERG on and off with it.

In a workout, shifting makes all of it 2 % harder or easier, and *Change Mode* does
nothing: the workout sets the power. Where it lets you ride freely, shifting
changes gears as usual.

**Zwift Play and Zwift Ride** have the same letters and arrows. Their other
buttons:

| Button | BikeControl's action | In FreeWheel |
| ------ | -------------------- | ------------ |
| Side buttons, paddles, Ride's extra shift buttons, left | Shift Down | Shift down |
| The same, right | Shift Up | Shift up |
| Power buttons | *Toggle UI* | Nothing. **Change Mode** or **Pause/Resume** would suit them |

**All actions FreeWheel understands**, for buttons you assign yourself:

| BikeControl's action | In FreeWheel |
| -------------------- | ------------ |
| Shift Up, Increase Resistance | Shift up |
| Shift Down, Decrease Resistance | Shift down |
| Pause/Resume | Pause, or ride on |
| Resume | Ride on |
| Change Mode | ERG on, at the latest target, or off |
| Steer Left, Steer Right | While riding, and when looking around on a route: turn the camera. Elsewhere: move the mark |
| Up, Down, Navigate Left, Navigate Right | Move the mark, see above |
| Select, Back, Menu | See above |

### A whole ride without the mouse

1. **Start:** `A`. The start button is marked already.
2. **Ride:** `+` and `-`.
3. **Pause:** `Y`. *Resume* is marked, so `A` rides on.
4. **Finish:** `Y`, then `↓` to *Finish*, `A`. *Save ride* is marked: `A`.
5. **Next ride:** `A`, and you are back at the start.

Throwing a ride away takes more than one press: *Discard ride*, and then moving to
*Discard for good*, because *Don't discard* is the one that is marked.

### If they don't find each other

- Some routers don't pass on the messages used to find devices. BikeControl on
  the same computer as the bridge doesn't need them. For a phone, look up its
  address in its Wi-Fi settings and start the bridge with it:

  ```bash
  uv run freewheel-bridge --remote 192.168.1.23
  ```

  36867 is the port BikeControl uses by default. For another one, add it:
  `--remote 192.168.1.23:36868`.
- `uv run freewheel-bridge -v` says what the bridge tries, and every button that
  arrives.
- Only one app can be connected to BikeControl at a time.

Whatever announces itself as a remote in your network gets connected, because
the protocol has no passwords. All it could do is press these buttons. If you
don't want that, use `--remote off`.

## As a keyboard

BikeControl runs on the same computer as the browser and presses keys for you.

1. Choose **Other** as the trainer app, and the **Local** method.
2. On a Mac, allow BikeControl under *System Settings → Privacy & Security →
   Accessibility*. Without that, macOS throws its key presses away.
3. Give each button a key: choose the button, then press the key on your
   keyboard.
4. While riding, keep the FreeWheel window in front. Where in the page you last
   clicked doesn't matter, unless it was a text field.

| Click V2 button | Key | | Click V2 button | Key |
| --- | --- | --- | --- | --- |
| `+` | `K` | | `A` | `Enter` |
| `-` | `I` | | `B` | `Esc` |
| `↑` `↓` `←` `→` | Arrow keys | | `Y` | `Space` |
| | | | `Z` | `E` (ERG on, off) |

`K` and `I` are also what BikeControl presses for MyWhoosh. All keys are in
[`web/README.md`](../web/README.md#keys). The keys can't be changed in
FreeWheel, because BikeControl already lets you put any of them on any button.

## The gears

There are 24, from easy to hard. Every ride starts in gear 12, which feels
exactly like the trainer without gears. The number is on the ride screen. Gears
change how hard it is to pedal, never your speed directly: that comes from your
power alone, as without gears. The first three are easier than any on a real road bike:
in gear 1 a climb of 15 % is as light as a flat road.

For your own bike's gears, give the bridge the teeth of chainring and sprocket:

```bash
uv run freewheel-bridge --gear-ratios 34/34,34/28,34/23,34/19,50/23,50/19,50/16,50/13,50/11
```

In ERG the trainer holds the power whatever the gear, so shifting moves the
target by 5 W instead.

How a gear is turned into resistance is explained in
[`physics/gears.py`](../physics/gears.py).

## Check it with your own hardware

- The Remote line under Devices says *Connected*, within ten seconds.
- Every button does what the table for your remote says, and each press counts once, also
  when you press fast. The log has a `remote_button` for each.
- Shifting and pausing work with another window in front of the browser.
- You can ride a whole short ride [without the mouse](#a-whole-ride-without-the-mouse).
- After closing BikeControl and opening it again, the connection comes back by itself.
- When the phone's screen turns off during a ride, the buttons still work. If not, keep it
  on.
- As a keyboard: every key in the table does its job after clicking into the 3D view, and
  after clicking a button on screen.

Does it work, or not, with something that hasn't been tried? Please
[tell us](https://github.com/capturetheventure/FreeWheel/issues/new/choose). How the gears
themselves should feel is in [the first ride](FIRST_RIDE.md#4-check-your-trainer-thoroughly).

BikeControl is a separate product with its own licence and terms. FreeWheel contains none of
its code: it speaks the open
[OpenBikeControl protocol](https://github.com/OpenBikeControl/openbikecontrol-protocol).
