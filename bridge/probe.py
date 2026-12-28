"""Tiny WebSocket client for poking the bridge without a browser.

Run while the bridge is up:

    uv run python -m bridge.probe                    # listen, pretty-print
    uv run python -m bridge.probe --gradient 4.5     # also send a control message
    uv run python -m bridge.probe --erg 150          # hold 150 W (ERG mode)
    uv run python -m bridge.probe --start            # send session.start first
    uv run python -m bridge.probe --pause            # or --resume, --stop, --discard
    uv run python -m bridge.probe --scan 20 --quiet  # look for devices for 20 s
    uv run python -m bridge.probe --connect <id> trainer --quiet
    uv run python -m bridge.probe --disconnect <id> --quiet

`--quiet` leaves out telemetry, which would bury everything else.

The browser console works too, but only from a page served on localhost —
the bridge refuses other origins. This utility is the guaranteed-to-work
option.
"""

from __future__ import annotations

import asyncio
import json

import click
import websockets

SESSION_COMMANDS = {
    "start": ("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}),
    "pause": ("session.pause", {}),
    "resume": ("session.resume", {}),
    "stop": ("session.stop", {"save": True}),
    "discard": ("session.stop", {"save": False}),
}


async def _run(
    url: str,
    gradient: float | None,
    erg: int | None,
    session: str | None,
    device_messages: list[tuple[str, dict]],
    quiet: bool,
) -> None:
    async with websockets.connect(url) as ws:
        click.echo(f"connected to {url}", err=True)

        if session is not None:
            type_, data = SESSION_COMMANDS[session]
            await ws.send(json.dumps({"type": type_, "v": 1, "ts": 0, "data": data}))
            click.echo(f"sent {type_} {data}", err=True)

        if gradient is not None:
            await ws.send(
                json.dumps(
                    {
                        "type": "control.set_resistance",
                        "v": 1,
                        "ts": 0,
                        "data": {"mode": "sim", "gradient_pct": gradient},
                    }
                )
            )
            click.echo(f"sent set_resistance gradient_pct={gradient}", err=True)

        if erg is not None:
            await ws.send(
                json.dumps(
                    {
                        "type": "control.set_resistance",
                        "v": 1,
                        "ts": 0,
                        "data": {"mode": "erg", "erg_watts": erg},
                    }
                )
            )
            click.echo(f"sent set_resistance erg_watts={erg}", err=True)

        for type_, data in device_messages:
            await ws.send(json.dumps({"type": type_, "v": 1, "ts": 0, "data": data}))
            click.echo(f"sent {type_} {data}", err=True)

        async for raw in ws:
            if not quiet or json.loads(raw)["type"] != "telemetry.state":
                click.echo(raw)


@click.command()
@click.option("--url", default="ws://127.0.0.1:8765", show_default=True)
@click.option("--gradient", type=float, default=None, help="Send a sim-gradient set_resistance.")
@click.option("--erg", type=int, default=None, help="Send an ERG-mode set_resistance, in watts.")
@click.option("--start", "session", flag_value="start", help="Send a session.start first.")
@click.option("--pause", "session", flag_value="pause", help="Pause the ride.")
@click.option("--resume", "session", flag_value="resume", help="Resume a paused ride.")
@click.option("--stop", "session", flag_value="stop", help="End the ride and save it.")
@click.option("--discard", "session", flag_value="discard", help="End the ride without saving.")
@click.option("--scan", type=float, metavar="SECONDS", help="Scan for devices.")
@click.option("--connect", nargs=2, metavar="ID ROLE", help="Use a device in a role.")
@click.option("--disconnect", metavar="ID", help="Disconnect and forget a device.")
@click.option("--quiet", is_flag=True, help="Don't print telemetry.state.")
def main(
    url: str,
    gradient: float | None,
    erg: int | None,
    session: str | None,
    scan: float | None,
    connect: tuple[str, str] | None,
    disconnect: str | None,
    quiet: bool,
) -> None:
    device_messages: list[tuple[str, dict]] = []
    if disconnect:
        device_messages.append(("control.disconnect_device", {"id": disconnect}))
    if connect:
        device_messages.append(("control.connect_device", {"id": connect[0], "role": connect[1]}))
    if scan is not None:
        device_messages.append(("control.start_scan", {"duration_s": scan}))
    try:
        asyncio.run(_run(url, gradient, erg, session, device_messages, quiet))
    except KeyboardInterrupt:
        click.echo("interrupted", err=True)


if __name__ == "__main__":
    main()
