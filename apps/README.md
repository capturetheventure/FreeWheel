# FreeWheel as an app

For people who want to ride, not to install things: one file that is opened. So far for
Linux.

What the app does differently from `uv run freewheel` is in `bridge/`, the same for every
system: [app.py](../bridge/app.py) (start, second start, problems without a page),
[app_desk.py](../bridge/app_desk.py) (quitting, also when nobody is there),
[app_window.py](../bridge/app_window.py) (the small window), [app_log.py](../bridge/app_log.py)
and [desktop.py](../bridge/desktop.py). This folder only packs it.

| | |
| --- | --- |
| [linux/build.sh](linux/build.sh) | Builds the file |
| [linux/tools.txt](linux/tools.txt) | What it downloads for that, with checksums |
| [linux/tests/](linux/tests) | Tries the file out |
| [notices.py](notices.py) | Collects the licences of all that is inside, and stops at an unknown one |
| [python_licences.py](python_licences.py) | Collects the notices in Python's own source, HACL* and many more; run it when Python changes |
| [crate_licences.py](crate_licences.py) | The same for the Rust parts of pydantic; run it when pydantic changes |
| [icon.py](icon.py) | Draws the icon |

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
[linux-app.yml](../.github/workflows/linux-app.yml), by hand or for a version tag. The file
is then under *Artifacts* of that run.

The tests start the file in empty containers and let a simulated rider ride. A stand-in for
BlueZ and logind ([stand_in.py](linux/tests/stand_in.py)) shows that the app finds a trainer,
rides it, and leaves it flat whatever ends it. They can't show what a real trainer, a
real Bluetooth adapter or a file manager does.

## A release

1. Set the version in `pyproject.toml`, run `uv lock`, and update the changelog.
2. Push the tag `v` and the version. The workflow refuses a tag that doesn't match.
3. Download the artifact `FreeWheel-linux`, unpack it, and attach **all three files** to the
   release. The archive with the runtime's source has to be there: libfuse, a part of the
   runtime, is under the LGPL, which asks for that.

## Licences

`THIRD_PARTY_NOTICES.txt` is made at every build from what is really inside. The app shows it
at `/THIRD_PARTY_NOTICES.txt`. Everything but libfuse is under licences that only ask for
their text to go along, or, for the kangaroo on the road signs, for its author, its source and
what was changed to be named. That includes the work of others inside Python's source: the notices
are taken from the very archive that the bundled Python was built from, and the build
stops if they don't match it. Python's `_dbm` is taken out, because Berkeley DB in it asks for more
and nothing uses it.
