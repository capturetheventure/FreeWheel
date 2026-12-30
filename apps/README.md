# FreeWheel as an app

For people who want to ride, not to install things: one file that is opened. For Linux, and for
Macs with Apple silicon. Windows is still missing.

What the app does differently from `uv run freewheel` is in `bridge/`, the same for every
system: [app.py](../bridge/app.py) (start, second start, problems without a page),
[app_desk.py](../bridge/app_desk.py) (quitting, also when nobody is there),
[app_window.py](../bridge/app_window.py) (the small window), [app_log.py](../bridge/app_log.py)
and [desktop.py](../bridge/desktop.py). This folder only packs it.

| | |
| --- | --- |
| [linux/build.sh](linux/build.sh), [macos/build.sh](macos/build.sh) | Builds the file |
| [linux/tools.txt](linux/tools.txt), [macos/tools.txt](macos/tools.txt) | What it downloads for that, with checksums |
| [linux/tests/](linux/tests), [macos/tests/](macos/tests) | Tries the file out |
| [macos/App.swift](macos/App.swift) | The Mac app itself: icon in the Dock, small window, and it starts the bridge |
| [notices.py](notices.py) | Collects the licences of all that is inside, and stops at an unknown one |
| [python_licences.py](python_licences.py) | Collects the notices in Python's own source, HACL* and many more; run it when Python changes |
| [crate_licences.py](crate_licences.py) | The same for the Rust parts of pydantic; run it when pydantic changes |
| [icon.py](icon.py) | Draws the icon |
| [release_text.py](release_text.py) | Takes a version's part out of the changelog, for its release |

## Linux

**What is in it.** A complete Python that runs from any folder
([python-build-standalone](https://github.com/astral-sh/python-build-standalone)), the
packages of `uv.lock`, FreeWheel and the built page. Nothing is frozen into one program, so
there are no missed modules, and no `LD_LIBRARY_PATH`, which would reach the browser and
break it.

**Why an AppImage.**

| | For | Against |
| --- | --- | --- |
| **AppImage** | One file, opened with a double click, on nearly every distribution | Has to be allowed to run first. No updates, no menu entry |
| Plain archive | Needs nothing at all | Has to be unpacked, and the right file found in it |
| Flatpak | A software centre, updates, menu entry | Needs Flathub, or a terminal. The sandbox needs holes for Bluetooth, sleep and shutdown |

The runtime at the start of the file is the static one. It needs no `libfuse2`, which newer
distributions lack, only `fusermount` or `fusermount3`, which desktops have. Without them
`--appimage-extract-and-run` helps.

**The small window** ([window_gtk.py](../bridge/window_gtk.py)) is a program of its own that
the app starts, so that nothing in it can hold up a ride. It uses the system's GTK 3 through
Python's `ctypes`:

| | For | Against |
| --- | --- | --- |
| **GTK 3 of the system** | Adds nothing to the file. Firefox and Chrome need it, so it is there. Speaks Wayland, scales, and has names for screen readers | Missing on a rare system. Then there is no window, and the app works without |
| Tk, from the bundled Python | The same everywhere | 4 MB more and a dozen licences. X11 only, so on Wayland through a layer that can blur it. Says nothing to screen readers |
| `zenity`, `kdialog` | Nothing to write | Can't change what they say, or stay open. Not everywhere |

**Build it** on Linux:

```bash
npm --prefix web ci && npm --prefix web run build
apps/linux/build.sh
```

**Try it out** with `uv run pytest apps/linux/tests`. That needs Docker, two browsers, what the
workflow installs for it (Xvfb, Openbox, Weston and more), and the port 8765: not on the
computer you ride with. GitHub does both in
[linux-app.yml](../.github/workflows/linux-app.yml), by hand or for a release. The file
is then under *Artifacts* of that run.

The tests start the file in empty containers and let a simulated rider ride. A stand-in for
BlueZ and logind ([stand_in.py](linux/tests/stand_in.py)) shows that the app finds a trainer,
rides it, and leaves it flat whatever ends it. They can't show what a real trainer, a
real Bluetooth adapter or a file manager does.

## macOS

**What is in it.** The same as on Linux: a complete Python, the packages, FreeWheel and the page,
in `FreeWheel.app/Contents/Resources`. Around it is a small program in Swift
([App.swift](macos/App.swift)), which is what macOS starts.

**Why a program of its own around it.** On Linux the bridge starts the small window. Here the app
holds the window and starts the bridge ([window_mac.py](../bridge/window_mac.py)), because macOS
speaks only to an app of its own kind:

- it asks for Bluetooth and the local network in that app's name and with its reasons
  (`Info.plist`). Of a Python alone it would say *python3.14*;
- it tells that app when somebody opens it again, clicks it in the Dock or logs out, and waits
  until the ride is saved.

The bridge remains a process of its own, so a window that hangs or crashes ends no ride.

**Signature.** Only *ad hoc*, without a name. A real one, with which macOS wouldn't warn, needs a
paid account at Apple. What a stranger has to click is in
[INSTALL.md](../docs/INSTALL.md#the-mac-app) and in the disk image. It follows from it that:

- macOS takes every version for another app and asks for its permissions again;
- nothing in the app may change after it was signed, or macOS calls it *damaged*. Hence Python
  runs with `-B`, and the tests check the signature after a ride.

**The oldest macOS** is 11, the first for Apple silicon. The build stops if a part of it was made
for a newer one. That says that it should start there, not that anybody has tried:
[INSTALL.md](../docs/INSTALL.md#the-mac-app) says where it has run.

**Build it** on a Mac with Apple silicon and Xcode or its command line tools:

```bash
npm --prefix web ci && npm --prefix web run build
apps/macos/build.sh
```

**Try it out** with these three, one after the other or at the same time. Each takes about half a
minute:

```bash
uv run pytest apps/macos/tests/test_package.py
uv run pytest apps/macos/tests/test_app.py
uv run pytest apps/macos/tests/test_window.py
```

They only use the simulated rider, and folders and ports of their own, so they can run on the
Mac you ride with. Windows come up and go while they run. For the buttons they start a copy of the
app with a [driver](macos/tests/driver/main.swift) in it, because pressing them from outside
would need permission to control the Mac. They can't show a real trainer, the questions macOS
asks, or its warning after a download. GitHub does all of it in
[macos-app.yml](../.github/workflows/macos-app.yml), by hand or for a release.

## A release

1. Set the version in `pyproject.toml`, run `uv lock`, and give the changelog a part
   `## VERSION - DATE`. It becomes the text of the release.
2. Push the tag `v` and the version. [release.yml](../.github/workflows/release.yml) refuses
   a tag that doesn't match, runs all tests, builds the apps, and puts everything into a **draft**.
3. If a part of it failed, or GitHub had no Mac to spare (*not acquired by Runner*), open the run
   and choose **Re-run failed jobs**. Only that part is done again; the files of the others stay.
4. Look at the draft among the releases, try its files, and press **Publish release**. Nothing
   does that by itself.

A draft holds five files: the AppImage and the disk image, a checksum for each, and the archive
with the source of the AppImage's runtime. That one has to be there: libfuse, a part of the
runtime, is under the LGPL, which asks for that.

To build for one system only, start its workflow by hand: *Actions → Mac app* or *Linux app →
Run workflow*. That makes no release.

## Licences

`THIRD_PARTY_NOTICES.txt` is made at every build from what is really inside. The app shows it
at `/THIRD_PARTY_NOTICES.txt`. Everything but libfuse, which only the Linux app has, is under licences that only ask for
their text to go along, or, for the kangaroo on the road signs, for its author, its source and
what was changed to be named. That includes the work of others inside Python's source: the notices
are taken from the very archive that the bundled Python was built from, and the build
stops if they don't match it. Python's `_dbm` is taken out, because Berkeley DB in it asks for more
and nothing uses it.
