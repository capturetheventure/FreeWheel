# Installing FreeWheel

There are four ways:

- [The Mac app](#the-mac-app): the easiest one on a Mac with Apple silicon. No terminal.
- [The Linux app](#the-linux-app): the easiest one on Linux. One file, no terminal.
- [From the repository](#from-the-repository): on every system. Everything runs on your
  computer.
- [From a link](#from-a-link): somebody hosts the page, and you only start a small program.

If you just want to see it, `uv run freewheel --simulate` (or `?mock=1` after the address
of a hosted page) needs no trainer.

## The Mac app

For Macs with Apple silicon (M1 or newer). You need nothing else but a browser: Safari will do.
On a Mac with an Intel processor, go [from the repository](#from-the-repository).

> **It is new.** It is made for macOS 11 and newer, but has only run on macOS 26, and there with
> a simulated trainer. FreeWheel itself has been ridden on a Mac, started from
> the repository. If the app doesn't work for you, please
> [say so](https://github.com/capturetheventure/FreeWheel/issues/new/choose).

### Get it and open it

1. **Download** the file that ends in `.dmg` from the
   [releases](https://github.com/capturetheventure/FreeWheel/releases), and open it.
2. **Drag FreeWheel into Applications**, and open it from there.
3. **Allow it, once.** macOS says that Apple could not check it for malicious software. Click
   **Done**, not *Move to Trash*. Then:
   - open **System Settings → Privacy & Security** and scroll down to **Security**;
   - click **Open Anyway** beside the line about FreeWheel. The button is there for about
     an hour after you tried to open it;
   - confirm with **Open Anyway**, and with your password or Touch ID.

   On macOS 14 and older there is a shorter way: right-click FreeWheel, then **Open**, and
   **Open** once more.
4. **Allow Bluetooth** when macOS asks for it: that is how FreeWheel reaches your trainer. It may
   also ask about devices on your **local network**. That is only for shifting with a
   [Zwift remote](BIKECONTROL.md); without one you can refuse it.

After a moment your browser shows the start screen. Go on with
[pairing your devices](FIRST_RIDE.md#2-pair-the-devices).

**Why the warning?** Apple checks apps only for developers with a paid account, and this free
project has none. macOS says the same about every such app, whatever is in it. So only open a
FreeWheel that you got from the page above. To compare it with the `.sha256` file beside it:
`shasum -a 256 -c FreeWheel-*.sha256` in the Terminal, in the folder with both. If you would
rather not open it this way, FreeWheel [from the repository](#from-the-repository) needs none
of this.

### Quit it

While FreeWheel runs, it is in the Dock and has a **small window**. Close that, press **Quit** in
it, or press `Cmd+Q`. During a ride it asks first whether to save the ride and quit, or to
keep riding. On the page, **Quit FreeWheel** at the top of the start screen does the same.
The trainer is set flat and let go of.

**Closing the tab doesn't quit it at once.** **Open** in the small window brings the page back,
and so does a click on FreeWheel in the Dock. When it was forgotten it quits by itself, just
[as on Linux](#quit-it-1). Logging out and shutting down save a ride too.

### Update and remove it

Quit it, and drag the new version into Applications in place of the old one. macOS takes each
version for a new app, so it asks you to allow it again, and probably about Bluetooth too.

To remove it, drag it to the Trash. These stay until you delete them:

| | |
| --- | --- |
| `~/FreeWheel` | Your rides, routes, workouts and riders |
| `~/Library/Application Support/freewheel` | Which devices you have chosen |
| `~/Library/Logs/FreeWheel` | The log |

They are the same places as those of a FreeWheel from the repository, so you can change from one
to the other. Only one of them can run at a time: if the other one runs already, the app
shows its page and ends.

### If it doesn't start, or finds nothing

| | |
| --- | --- |
| There is no **Open Anyway** | It is there only after you have tried to open FreeWheel, and for about an hour. On a Mac that a company or school manages, it may not be allowed at all |
| macOS says that FreeWheel is **damaged** | Something in it has changed, perhaps during the download. Delete it and download it again |
| It isn't allowed to use Bluetooth | *System Settings → Privacy & Security → Bluetooth*: turn FreeWheel on, then quit it and open it again |
| The remote isn't found | The same, under *Local Network* |
| It runs, but no browser opens | Open <http://127.0.0.1:8765/> yourself |
| *FreeWheel needs port 8765* | Another program uses it, perhaps a bridge in the Terminal that was started [for a link](#from-a-link). Close that, or restart the Mac |

For a report, attach the log: in the Finder, **Go → Go to Folder**, `~/Library/Logs/FreeWheel`.
It can contain the names of Bluetooth devices near you, the names of your routes and paths on
your computer, so read it first.

## The Linux app

One file with everything in it, for PCs with an Intel or AMD processor (x86-64). You need
nothing else but a browser, Firefox or Chrome for example, and Bluetooth.

> **It is young.** One person has ridden with FreeWheel on Linux: 35 km, on Ubuntu 26.04 and a
> computer with a Ryzen 5 5500U, in Firefox with WebGPU turned on. An old one with a
> Ryzen 2200 only drew the ride once WebGPU was turned on in the browser, and then very
> slowly: see [WebGPU on Linux](#webgpu-on-linux).
>
> Beyond that it is tested automatically on Ubuntu 22.04, 24.04 and 26.04, Debian 12 and
> Fedora 44, with a simulated trainer and a stand-in for Linux's Bluetooth, shutdown and
> logout. Only on Ubuntu 24.04 did the file open itself there as it does with a double click;
> the other systems were tried without FUSE (see the end of this section). If something
> doesn't work for you, please
> [say so](https://github.com/capturetheventure/FreeWheel/issues/new/choose).

### Get it and open it

1. **Download** the file that ends in `.AppImage` from the
   [releases](https://github.com/capturetheventure/FreeWheel/releases). Put it where you
   will find it again, for example in your home folder. It doesn't add itself to the
   applications menu.
2. **Allow it to run**, once. Linux doesn't run downloaded files without being told:
   - **GNOME** (Ubuntu, Fedora): right-click the file, **Properties**, and turn on
     **Executable as Program**. On Ubuntu 22.04 it is under **Permissions**: *Allow
     executing file as program*.
   - **KDE**: right-click the file, **Properties**, **Permissions**, and tick the box that
     makes it executable (*Allow executing file as program*).
3. **Open it** with a double click. After a moment your browser shows the start screen. Go on
   with [pairing your devices](FIRST_RIDE.md#2-pair-the-devices).

To see whether the download is complete, compare it with the `.sha256` file beside it:
`sha256sum -c FreeWheel-*.sha256`, in the folder with both.

### Quit it

While FreeWheel runs, a **small window** says so. Close it, or press **Quit** there, and
FreeWheel quits. During a ride it asks first whether to save the ride and quit, or to keep
riding. On the page, **Quit FreeWheel** at the top of the start screen does the same, and so
does **Save ride and quit FreeWheel** when you finish a ride. The trainer is set flat and let
go of.

**Closing the tab doesn't quit it at once**, so a ride goes on if that happens by accident.
**Open** in the small window brings the page back, and so does opening the file again. If
nobody does, FreeWheel quits by itself and lets go of the trainer:

- **without a ride**, two minutes after the page was closed or a button on a
  [remote](BIKECONTROL.md) was pressed last. The small window says so beforehand;
- **during a ride**, once nobody has pedalled or pressed a button for a quarter of an hour. The
  ride is saved. As long as you pedal, it goes on.

Logging out and shutting down end it properly too, and save a ride.

### Update and remove it

Quit it, download the new file and delete the old one. Allow the new one to run, as above.

To remove it, delete the file. These stay until you delete them:

| | |
| --- | --- |
| `~/FreeWheel` | Your rides, routes, workouts and riders |
| `~/.config/freewheel` | Which devices you have chosen |
| `~/.local/state/freewheel` | The log |

Folders whose names start with a dot are hidden; `Ctrl+H` shows them.

### If it doesn't start, or finds nothing

| | |
| --- | --- |
| Nothing happens, or a text editor or an archive program opens | It isn't allowed to run yet: step 2 above |
| Still nothing happens | The system may lack FUSE, with which the file opens itself. In a terminal, in the folder with the file: `./FreeWheel-0.1.2-x86_64.AppImage --appimage-extract-and-run`. If that works, installing the package `fuse3` makes the double click work |
| It runs, but no browser opens | Open <http://127.0.0.1:8765/> yourself |
| *FreeWheel could not start its 3D view* | The browser gives it neither WebGPU nor WebGL 2. Update the graphics driver or try another browser, then see [WebGPU on Linux](#webgpu-on-linux) |
| There is no small window | It needs GTK 3, which comes with nearly every desktop (package `libgtk-3-0` or `gtk3`). FreeWheel works without it: quit it on the page |
| *FreeWheel needs port 8765* | Another program uses it. Close that, or restart the computer |
| The page says something about Bluetooth | It says what to do, and notices by itself when it is done. FreeWheel needs BlueZ 5.55 or newer, which all the systems above have |

For a report, attach the log: `~/.local/state/freewheel/freewheel.log`. The page shows
where it is, under **Devices**. It can contain the names and addresses of Bluetooth devices
near you, the names of your routes and paths on your computer, so read it first.

### WebGPU on Linux

FreeWheel draws with **WebGPU** where the browser has it, and with the older **WebGL 2**
everywhere else. On Linux it is mostly WebGL 2, because most browsers there still keep WebGPU
turned off: at the end of 2026 Chrome has it on only with newer Intel graphics, and with NVIDIA
on Wayland, and Firefox only in its Nightly version. The automated tests of the Linux app draw
with WebGL 2. The 35 km above were ridden with WebGPU turned on in Firefox; whether that
computer needed it, we don't know.

**If the ride is drawn, leave it as it is.** Only if the 3D view doesn't start at all, and a
newer graphics driver and another browser don't help either, is WebGPU worth a try:

- **Firefox**: open `about:config` and set `dom.webgpu.enabled` to `true`.
- **Chrome, Chromium**: open `chrome://flags`, search for *WebGPU* and turn on *Unsafe WebGPU
  Support*. On Linux that alone is often not enough, with AMD graphics for example: the
  [list of what works where](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)
  has the options to start the browser with.

Then restart the browser. Browsers keep this off because it isn't finished there: it can be
slow, draw wrongly or crash, and it applies to **every website** you open, with less
protection than usual. Turn it off again if it doesn't help, or use a second browser just for
FreeWheel. Don't expect it to make an old graphics chip faster. For that, set **Graphics** to
**Low** in the settings (`V`).

To see which of the two is used, press `F12` and look in the console for
`[freewheel] rendering with`.

## From the repository

You need [uv](https://docs.astral.sh/uv/), [Node](https://nodejs.org) 22.12 or newer, and
git. uv fetches Python by itself.

```bash
git clone https://github.com/capturetheventure/FreeWheel.git
cd FreeWheel
npm --prefix web install
```

### Start it

```bash
uv run freewheel
```

It prints the address to open, <http://127.0.0.1:8765/>. The first start takes longer: it
fetches the Python packages and builds the page. `Ctrl+C` stops it and lets go of the
trainer.

Useful options (`uv run freewheel --help` has all of them):

| Option | |
| --- | --- |
| `--open` | Open the page in the browser |
| `--simulate` | A simulated rider instead of Bluetooth |
| `--no-route` | A free ride in which you set the gradient |
| `--route my-ride.gpx` | Start with this GPX file |
| `--rides-dir`, `--routes-dir`, `--workouts-dir`, `--profiles-file` | Other places than `~/FreeWheel` for your files |
| `--no-keep-awake` | Let the computer fall asleep during a ride |
| `-v` | Log every reading and every button |

During a ride FreeWheel keeps the computer and its screen awake. That has been tried on
macOS. The way for Windows is written but untried, and on Linux it goes through
`systemd-inhibit`, where the desktop may still turn off the screen.

On Linux, a FreeWheel that was started on a desktop ends when you log out of it, also from a
terminal or in tmux there. Started over SSH, it stays.

### Update it

```bash
git pull
npm --prefix web install
```

Your rides, routes, workouts and riders are in `~/FreeWheel`, outside the repository, and
stay as they are.

### What your system may ask

- **macOS** asks whether the terminal, or the FreeWheel app, may use **Bluetooth**: allow it. If you missed the
  question: *System Settings → Privacy & Security → Bluetooth*. It may also ask about
  devices in the **local network**, which is only for shifting with a
  [Zwift remote](BIKECONTROL.md).
- **Windows** may ask whether *Python* may use the **network**. That too is only for the
  remote.
- **Linux** needs BlueZ 5.55 or newer and a running `bluetoothd`.

## From a link

Somebody sent you a link to a FreeWheel page. The page in the browser draws the ride. A
small program on your computer, the **bridge**, talks to your trainer. Your rides stay on
your computer. (To host a page yourself, see
[web/README.md](../web/README.md#the-page-on-a-website).)

**You need**

- a Mac, or a PC with Windows 10 or newer, with Bluetooth, near the trainer;
- **Chrome, Edge or Firefox**. Safari can't do it, and neither can a phone or tablet;
- a smart trainer with Bluetooth (FTMS, which nearly all newer ones have). A heart
  rate strap is optional.

> This way hasn't been tried on Windows yet. If a step doesn't work, please
> [report it](https://github.com/capturetheventure/FreeWheel/issues/new/choose) with what
> the window says.

To look around without a trainer, add `?mock=1` to the link. That needs nothing
installed.

### 1. Install, once

The bridge is started by a free tool named [uv](https://docs.astral.sh/uv/). You
don't need Python or anything else.

**Mac:** open **Terminal** (press `Cmd+Space`, type *Terminal*, press Enter), paste this
and press Enter:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

**Windows:** open **PowerShell** (press the Windows key, type *PowerShell*, press Enter),
paste this and press Enter:

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

Then **close that window and open a new one**, or the next command isn't found.

### 2. Start the bridge, for each ride

Open the link you were sent. The page shows the command with the right address in it.
Copy it from there. It looks like this:

```
uvx --from https://github.com/capturetheventure/FreeWheel/archive/refs/heads/main.zip freewheel-bridge --allow-origin https://ADDRESS-OF-THE-PAGE
```

- The first time takes a minute, for the download. When the window shows
  `bridge_listening`, it runs. **Leave the window open** while you ride.
- Your system may ask [a question or two](#what-your-system-may-ask).
- The **browser** may ask whether the page may reach **apps or devices** on this computer:
  allow it. That is how the page reaches the bridge.

The page connects by itself and shows the start screen. Go on with
[the first ride](FIRST_RIDE.md#1-before-you-start).

To get a newer version later, put `--refresh` after `uvx`, once.

## If something doesn't work

| | |
| --- | --- |
| `uv` or `uvx` isn't found | Open a new window after installing it |
| *The web client isn't there yet* | The message says what is missing: Node, or `npm --prefix web install` |
| Building the page fails after an update | `npm --prefix web install`, then start again |
| `port 8765 is already in use` | A bridge is still running in another window. Stop that one with `Ctrl+C` |
| A hosted page keeps saying **Start the bridge** although it runs | Look into the bridge's window. If it says `origin_refused`, the address after `--allow-origin` isn't the one of the page: copy the command from the page again. If it says nothing, the browser is in the way: click the icon to the left of the address and allow the page to reach apps, devices or the local network |
| The picture stutters | Press `V` and set **Graphics** to **Low** |
| *The 3D view has stopped* | The browser's graphics gave up, and the page can't draw any more. **Try again** loads it anew. If it keeps happening, set **Graphics** to **Low** in the settings (`V`), update the graphics driver or try another browser |

Trouble with the trainer or the sensors: [the first ride](FIRST_RIDE.md#if-something-goes-wrong).
