"""The app's small window on Linux; what it says and does is up to `bridge.app_window`.

With GTK 3, which every desktop with Firefox or Chrome has, as both are made with it. So
nothing comes along in the package, and the window looks like the others there, on X11 and
Wayland, sharp at any scale, and with the names that screen readers need. It is
called directly, because the packages that Python programs use for this may be missing.

A program of its own: `python -m bridge.window_gtk [ICON]`. A mistake here, where there are
only bare pointers, ends this and nothing else.
"""

from __future__ import annotations

import ctypes
import json
import os
import queue
import sys
import threading
from ctypes import CFUNCTYPE, c_char_p, c_float, c_int, c_uint, c_ulong, c_void_p

_ON_CLICK = CFUNCTYPE(None, c_void_p, c_void_p)
_ON_EVENT = CFUNCTYPE(c_int, c_void_p, c_void_p, c_void_p)
_ON_IDLE = CFUNCTYPE(c_int, c_void_p)

_VERTICAL = 1
_ALIGN_END = 2
_SPACE = 12

# What each function takes, and gives back.
_GTK = {
    "gtk_init_check": ([c_void_p, c_void_p], c_int),
    "gtk_main": ([], None),
    "gtk_window_new": ([c_int], c_void_p),
    "gtk_window_set_title": ([c_void_p, c_char_p], None),
    "gtk_window_set_resizable": ([c_void_p, c_int], None),
    "gtk_window_set_focus_on_map": ([c_void_p, c_int], None),
    "gtk_window_set_icon_from_file": ([c_void_p, c_char_p, c_void_p], c_int),
    "gtk_container_set_border_width": ([c_void_p, c_uint], None),
    "gtk_container_add": ([c_void_p, c_void_p], None),
    "gtk_box_new": ([c_int, c_int], c_void_p),
    "gtk_label_new": ([c_char_p], c_void_p),
    "gtk_label_set_text": ([c_void_p, c_char_p], None),
    "gtk_label_set_line_wrap": ([c_void_p, c_int], None),
    "gtk_label_set_width_chars": ([c_void_p, c_int], None),
    "gtk_label_set_max_width_chars": ([c_void_p, c_int], None),
    "gtk_label_set_xalign": ([c_void_p, c_float], None),
    "gtk_button_new_with_label": ([c_char_p], c_void_p),
    "gtk_widget_set_halign": ([c_void_p, c_int], None),
    "gtk_widget_show_all": ([c_void_p], None),
    "gtk_widget_destroy": ([c_void_p], None),
    "gtk_widget_grab_focus": ([c_void_p], None),
    "gtk_widget_get_accessible": ([c_void_p], c_void_p),
}
_GDK = {"gdk_set_program_class": ([c_char_p], None)}
_ATK = {"atk_object_set_description": ([c_void_p, c_char_p], None)}
_GLIB = {
    "g_set_prgname": ([c_char_p], None),
    "g_idle_add": ([_ON_IDLE, c_void_p], c_uint),
}
_GOBJECT = {
    "g_signal_connect_data": (
        [c_void_p, c_char_p, c_void_p, c_void_p, c_void_p, c_int],
        c_ulong,
    )
}


class _Library:
    def __init__(self, *parts: tuple[str, dict]) -> None:
        """Raises OSError or AttributeError if there is no such library here."""
        for file, functions in parts:
            library = ctypes.CDLL(file)
            for name, (takes, gives) in functions.items():
                function = getattr(library, name)
                function.argtypes, function.restype = takes, gives
                setattr(self, name, function)


def _say(word: str) -> None:
    try:
        print(word, flush=True)
    except OSError:  # nobody listens any more
        os._exit(0)


class Window:
    def __init__(self, lib: _Library, icon: str | None) -> None:
        self._lib = lib
        self._views: queue.SimpleQueue[dict] = queue.SimpleQueue()
        self._names: list[str] = []
        self._buttons: list[int] = []
        # GTK keeps only their addresses.
        self._click = _ON_CLICK(self._clicked)
        self._close = _ON_EVENT(self._closed)
        self._map = _ON_EVENT(self._shown)
        self._idle = _ON_IDLE(self._update)

        self._window = lib.gtk_window_new(0)
        lib.gtk_window_set_title(self._window, b"FreeWheel")
        lib.gtk_window_set_resizable(self._window, 0)
        # The browser comes up at the same time, and that is where the rider goes on.
        lib.gtk_window_set_focus_on_map(self._window, 0)
        if icon:
            lib.gtk_window_set_icon_from_file(self._window, os.fsencode(icon), None)
        lib.gtk_container_set_border_width(self._window, 2 * _SPACE)
        rows = lib.gtk_box_new(_VERTICAL, 2 * _SPACE)
        lib.gtk_container_add(self._window, rows)
        self._label = lib.gtk_label_new(b"")
        lib.gtk_label_set_line_wrap(self._label, 1)
        # Always as wide, whatever it says.
        lib.gtk_label_set_width_chars(self._label, 44)
        lib.gtk_label_set_max_width_chars(self._label, 44)
        lib.gtk_label_set_xalign(self._label, 0.0)
        lib.gtk_container_add(rows, self._label)
        self._row = lib.gtk_box_new(0, _SPACE)
        lib.gtk_widget_set_halign(self._row, _ALIGN_END)
        lib.gtk_container_add(rows, self._row)
        self._connect(self._window, b"delete-event", self._close)
        self._connect(self._window, b"map-event", self._map)

    def show(self, view: dict) -> None:
        """From any thread."""
        self._views.put(view)
        self._lib.g_idle_add(self._idle, None)

    def _connect(self, widget: int, signal: bytes, function, data: int | None = None) -> None:
        address = ctypes.cast(function, c_void_p)
        self._lib.g_signal_connect_data(widget, signal, address, data, None, 0)

    def _update(self, _data) -> int:
        lib, view = self._lib, self._views.get()
        text = view["text"].encode()
        lib.gtk_label_set_text(self._label, text)
        names = [name for name, _ in view["buttons"]]
        if names != self._names:
            for button in self._buttons:
                lib.gtk_widget_destroy(button)
            self._names = names
            self._buttons = [
                lib.gtk_button_new_with_label(label.encode()) for _, label in view["buttons"]
            ]
            for n, button in enumerate(self._buttons, 1):  # 0 would arrive as None
                lib.gtk_container_add(self._row, button)
                self._connect(button, b"clicked", self._click, n)
            if self._buttons:
                lib.gtk_widget_grab_focus(self._buttons[0])
        if self._buttons:
            # Read out with the button that has the focus.
            accessible = lib.gtk_widget_get_accessible(self._buttons[0])
            lib.atk_object_set_description(accessible, text)
        # Never `present`: it would come to the front.
        lib.gtk_widget_show_all(self._window)
        return 0

    def _clicked(self, _button, n: int) -> None:
        _say(self._names[n - 1])

    def _closed(self, *_) -> int:
        _say("close")
        return 1  # it stays until the app takes it away

    def _shown(self, *_) -> int:
        _say("shown")
        return 0


def _listen(window: Window) -> None:
    for line in sys.stdin.buffer:
        window.show(json.loads(line))
    os._exit(0)  # the app has gone


def main() -> None:
    try:
        lib = _Library(
            ("libgtk-3.so.0", _GTK),
            ("libgdk-3.so.0", _GDK),
            ("libatk-1.0.so.0", _ATK),
            ("libgobject-2.0.so.0", _GOBJECT),
            ("libglib-2.0.so.0", _GLIB),
        )
    except (OSError, AttributeError) as e:
        _say(f"failed: {e}")
        sys.exit(1)
    # Which program this window is of, for the desktop: not "python".
    lib.g_set_prgname(b"freewheel")
    if not lib.gtk_init_check(None, None):
        _say("failed: no display")
        sys.exit(1)
    lib.gdk_set_program_class(b"FreeWheel")
    window = Window(lib, sys.argv[1] if len(sys.argv) > 1 else None)
    threading.Thread(target=_listen, args=(window,), daemon=True).start()
    lib.gtk_main()


if __name__ == "__main__":
    main()
