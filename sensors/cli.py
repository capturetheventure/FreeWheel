"""Command-line interface for the sensor reader.

Four subcommands:

    sensors scan
    sensors connect <address> --service hr|power|cadence|trainer
    sensors monitor <config.toml>
    sensors simulate

`scan` writes a human-readable summary to stdout. `connect`, `monitor` and
`simulate` write JSON-lines to stdout (one parsed reading per line) so output can be
piped to `jq`, `tee`, or a CSV recorder. Logs go to stderr via structlog so
they never contaminate the JSON-lines stream.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
from pathlib import Path
from typing import Any

import click
import structlog

from sensors.ble import SERVICE_KEYS, ServiceKey
from sensors.ble import scan as ble_scan
from sensors.ble import stream as ble_stream
from sensors.config import DeviceConfigError, load_devices
from sensors.sim import SimulatedRider
from sensors.sim import stream as sim_stream

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------


def _configure_logging(verbose: bool) -> None:
    # Logs to stderr so stdout stays a clean JSON-lines stream.
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(stream=sys.stderr, level=level, format="%(message)s")
    # bleak's CoreBluetooth backend emits a torrent of DEBUG lines
    # (peripheral_didDiscoverServices_ etc.). Pin third-party libraries to
    # WARNING so `-v` shows OUR debug output (parsed readings) without the
    # firehose. Bump these to DEBUG explicitly if you're chasing a bleak bug.
    for noisy in ("bleak", "bleak.backends", "asyncio"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=False),
            structlog.dev.ConsoleRenderer(),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(level),
        logger_factory=structlog.PrintLoggerFactory(file=sys.stderr),
        cache_logger_on_first_use=True,
    )


# ---------------------------------------------------------------------------
# CLI definition
# ---------------------------------------------------------------------------


@click.group()
@click.option("-v", "--verbose", is_flag=True, help="DEBUG-level logs (every parsed reading).")
@click.pass_context
def cli(ctx: click.Context, verbose: bool) -> None:
    """FreeWheel sensor reader.

    Reads cycling-related Bluetooth Low Energy devices and streams their data
    as JSON-lines to stdout. No GUI, no WebSocket — that's the bridge's job.
    """
    ctx.ensure_object(dict)
    ctx.obj["verbose"] = verbose
    _configure_logging(verbose)


@cli.command()
@click.option("--seconds", default=10.0, show_default=True, help="Scan duration.")
def scan(seconds: float) -> None:
    """Scan for cycling-relevant BLE devices."""
    devices = asyncio.run(ble_scan(seconds))
    if not devices:
        click.echo("No cycling-relevant devices found.", err=True)
        click.echo("Hint: HR straps often only advertise when in pairing mode.", err=True)
        return

    # Compact human-readable table. Column widths are computed from the data
    # because address format differs by platform: 17 chars on Linux/Windows
    # (MAC like AA:BB:CC:DD:EE:FF), 36 chars on macOS (CoreBluetooth UUID).
    rows = [
        (
            d.address,
            str(d.rssi) if d.rssi is not None else "n/a",
            ",".join(d.services),
            d.name or "<unknown>",
        )
        for d in devices
    ]
    headers = ("ADDRESS", "RSSI", "SERVICES", "NAME")
    addr_w = max(len(headers[0]), *(len(r[0]) for r in rows))
    rssi_w = max(len(headers[1]), *(len(r[1]) for r in rows))
    svc_w = max(len(headers[2]), *(len(r[2]) for r in rows))

    click.echo(f"\nFound {len(devices)} device(s):\n")
    click.echo(
        f"  {headers[0]:<{addr_w}}  {headers[1]:>{rssi_w}}  {headers[2]:<{svc_w}}  {headers[3]}"
    )
    click.echo(f"  {'-' * addr_w}  {'-' * rssi_w}  {'-' * svc_w}  {'-' * 20}")
    for addr, rssi, svc, name in rows:
        click.echo(f"  {addr:<{addr_w}}  {rssi:>{rssi_w}}  {svc:<{svc_w}}  {name}")
    click.echo()


def _print_jsonl(payload: dict[str, Any]) -> None:
    # flush so the line lands immediately in `tee` / `jq` pipelines.
    sys.stdout.write(json.dumps(payload, default=str) + "\n")
    sys.stdout.flush()


@cli.command()
@click.argument("address")
@click.option(
    "--service",
    type=click.Choice(SERVICE_KEYS),
    required=True,
    help="Which characteristic to subscribe to.",
)
def connect(address: str, service: str) -> None:
    """Connect to one device and stream its readings as JSON-lines."""
    try:
        asyncio.run(_run_connect(address, service))  # type: ignore[arg-type]
    except KeyboardInterrupt:
        # Graceful Ctrl+C — asyncio.run cancels the task; we just want a
        # clean exit code rather than a stack trace.
        click.echo("interrupted", err=True)


async def _run_connect(address: str, service: ServiceKey) -> None:
    stop = asyncio.Event()
    await ble_stream(address, service, _print_jsonl, stop_event=stop)


@cli.command()
@click.argument("config_path", type=click.Path(exists=True, dir_okay=False, path_type=Path))
def monitor(config_path: Path) -> None:
    """Monitor several devices concurrently from a TOML config file.

    Example config:

    \b
        [[device]]
        address = "AA:BB:CC:DD:EE:FF"
        service = "trainer"
        name    = "My trainer"

        [[device]]
        address = "11:22:33:44:55:66"
        service = "hr"
        name    = "My strap"
    """
    try:
        devices = load_devices(config_path)
    except DeviceConfigError as e:
        raise click.ClickException(str(e)) from e

    try:
        asyncio.run(_run_monitor(devices))
    except KeyboardInterrupt:
        click.echo("interrupted", err=True)


async def _run_monitor(devices: list[dict[str, Any]]) -> None:
    stop = asyncio.Event()
    tasks = [
        asyncio.create_task(
            ble_stream(d["address"], d["service"], _print_jsonl, stop_event=stop),
            name=f"{d['service']}@{d['address']}",
        )
        for d in devices
    ]
    try:
        await asyncio.gather(*tasks)
    except asyncio.CancelledError:
        stop.set()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise


@cli.command()
@click.option("--seed", type=int, help="Replay the same ride every time. [default: random]")
def simulate(seed: int | None) -> None:
    """Stream a simulated trainer and HR strap. Needs no Bluetooth."""
    try:
        asyncio.run(sim_stream(SimulatedRider(seed), _print_jsonl))
    except KeyboardInterrupt:
        click.echo("interrupted", err=True)


if __name__ == "__main__":
    cli()
