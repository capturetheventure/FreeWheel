"""Asks a browser about a page through its debugging port: what it draws, how often, and
what it complains about. The page itself isn't changed."""

from __future__ import annotations

import base64
import http.client
import json
import time
from pathlib import Path
from typing import Any

from websockets.sync.client import connect

# Runs before the page's own scripts. Notes what WebGL and WebGPU are asked for and what
# they refuse, and when frames begin.
LISTEN_IN = """() => {
  const seen = (window.seen = { contexts: [], frames: [], problems: [], draws: 0 });
  const tick = (now) => { seen.frames.push(Math.round(now)); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const problem = (text) => { if (seen.problems.length < 40) seen.problems.push(String(text).slice(0, 600)); };
  addEventListener('error', (e) => problem('error: ' + (e.message || e.target?.src || e.type)), true);
  addEventListener('unhandledrejection', (e) => problem('rejected: ' + e.reason));
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...more) {
    const context = getContext.call(this, kind, ...more);
    if (kind !== '2d') seen.contexts.push(this.id + ' ' + kind + (context ? '' : ': refused'));
    this.addEventListener('webglcontextlost', () => problem('context lost'));
    return context;
  };
  const gl = WebGL2RenderingContext.prototype;
  for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
    const draw = gl[name];
    gl[name] = function (...all) { seen.draws++; return draw.apply(this, all); };
  }
  const link = gl.getProgramParameter;
  gl.getProgramParameter = function (program, what) {
    const answer = link.call(this, program, what);
    if (what === this.LINK_STATUS && !answer) problem('link: ' + this.getProgramInfoLog(program));
    return answer;
  };
  const make = window.GPUAdapter?.prototype.requestDevice;
  if (make) GPUAdapter.prototype.requestDevice = async function (...all) {
    const device = await make.apply(this, all);
    device.addEventListener('uncapturederror', (e) => problem('WebGPU: ' + e.error.message));
    device.lost.then((e) => problem('WebGPU lost: ' + e.message));
    return device;
  };
}"""

STATE = """
(() => {
  const curtain = document.querySelector('#curtain'), still = document.querySelector('.still');
  const { frames, ...seen } = window.seen ?? { frames: [] };
  const last = frames.slice(-6);
  return { curtain: curtain && { open: 'open' in curtain.dataset,
                                 text: curtain.querySelector('.curtain-text').textContent,
                                 bar: curtain.querySelector('.bar i').style.transform },
           still: still && getComputedStyle(still).opacity,
           fatal: document.querySelector('.fatal')?.textContent ?? null,
           failed: document.querySelector('.loading-failed p')?.textContent ?? null,
           frames: frames.length, lately: last.slice(1).map((t, i) => t - last[i]),
           now: Math.round(performance.now()), ...seen };
})()
"""


class Page:
    """What Chrome and Firefox have in common here."""

    def __init__(self, address: str) -> None:
        # Both refuse an Origin that they don't know. Nobody answers pings between two calls.
        self._connection = connect(address, max_size=None, origin=None, ping_interval=None)
        self._ws = self._connection.__enter__()
        self._id = 0
        self.console: list[str] = []

    def close(self) -> None:
        self._connection.__exit__(None, None, None)

    def call(self, method: str, timeout_s: float = 240, **params: Any) -> dict:
        """The page may be busy for a long time with one frame."""
        self._id += 1
        self._ws.send(json.dumps({"id": self._id, "method": method, "params": params}))
        until = time.monotonic() + timeout_s
        while True:
            message = json.loads(self._ws.recv(timeout=max(until - time.monotonic(), 0.01)))
            self._note(message)
            if message.get("id") == self._id:
                assert "error" not in message, message
                return message["result"]

    def listen_in(self) -> None:
        """On a page that is open already. What happened before is only in the console."""
        self.ask(f"({LISTEN_IN})()")

    def state(self) -> dict:
        return json.loads(self.ask(f"JSON.stringify({STATE})"))


class ChromePage(Page):
    def __init__(self, port: int, timeout_s: float = 30) -> None:
        until = time.monotonic() + timeout_s
        while True:
            try:
                pages = [p for p in self._pages(port) if p["type"] == "page"]
                if pages:
                    break
            except OSError:
                pass
            if time.monotonic() > until:
                raise AssertionError("no page to look into")
            time.sleep(0.2)
        super().__init__(pages[0]["webSocketDebuggerUrl"])
        for domain in ("Page", "Runtime", "Log"):
            self.call(f"{domain}.enable")

    @staticmethod
    def _pages(port: int) -> list[dict]:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            connection.request("GET", "/json/list")
            return json.loads(connection.getresponse().read())
        finally:
            connection.close()

    def _note(self, message: dict) -> None:
        said = message.get("params", {})
        match message.get("method"):
            case "Runtime.consoleAPICalled":
                words = " ".join(str(a.get("value", a.get("description"))) for a in said["args"])
                self.console.append(f"{said['type']}: {words[:1500]}")
            case "Runtime.exceptionThrown":
                about = said["exceptionDetails"]
                text = about.get("exception", {}).get("description") or about["text"]
                self.console.append(f"exception: {text[:1500]}")
            case "Log.entryAdded":
                entry = said["entry"]
                self.console.append(
                    f"{entry['level']}: {entry['text'][:600]} {entry.get('url', '')}"
                )

    def open(self, address: str) -> None:
        """Opens it anew, listened in on from the start."""
        self.call("Page.addScriptToEvaluateOnNewDocument", source=f"({LISTEN_IN})()")
        self.call("Page.navigate", url=address)

    def ask(self, code: str) -> Any:
        answer = self.call("Runtime.evaluate", expression=code, returnByValue=True)
        assert "exceptionDetails" not in answer, answer["exceptionDetails"]
        return answer["result"].get("value")

    def picture(self, file: Path) -> None:
        file.write_bytes(base64.b64decode(self.call("Page.captureScreenshot")["data"]))


class FirefoxPage(Page):
    """Speaks WebDriver BiDi, which Firefox has instead."""

    def __init__(self, port: int, timeout_s: float = 60) -> None:
        until = time.monotonic() + timeout_s
        while True:
            try:
                super().__init__(f"ws://127.0.0.1:{port}/session")
                break
            except OSError:
                assert time.monotonic() < until, "no Firefox to look into"
                time.sleep(0.2)
        self.about = self.call("session.new", capabilities={})["capabilities"]
        self.call("session.subscribe", events=["log.entryAdded"])
        self._context = self.call("browsingContext.getTree")["contexts"][0]["context"]

    def _note(self, message: dict) -> None:
        if message.get("method") == "log.entryAdded":
            entry = message["params"]
            self.console.append(f"{entry['level']}: {str(entry['text'])[:1500]}")

    def open(self, address: str) -> None:
        self.call("script.addPreloadScript", functionDeclaration=LISTEN_IN)
        self.call("browsingContext.navigate", context=self._context, url=address, wait="none")

    def ask(self, code: str) -> Any:
        target = {"context": self._context}
        answer = self.call("script.evaluate", expression=code, target=target, awaitPromise=False)
        assert answer["type"] == "success", answer
        return answer["result"].get("value")

    def picture(self, file: Path) -> None:
        answer = self.call("browsingContext.captureScreenshot", context=self._context)
        file.write_bytes(base64.b64decode(answer["data"]))
