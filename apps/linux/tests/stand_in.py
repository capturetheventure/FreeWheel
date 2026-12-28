"""Stands in for BlueZ, with a trainer in range, and for systemd-logind, on a D-Bus of
its own. Nothing here knows FreeWheel; it answers what bleak and logind's users ask.

    python stand_in.py ADDRESS LOG [--adapter on|off|none]

Every line of LOG is one event: what was written to the trainer, and when the
shutdown lock was given back. SIGUSR1: the computer shuts down. SIGUSR2: the user logs
out.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import signal
import time

from dbus_fast import Message, MessageType, Variant
from dbus_fast.aio import MessageBus

TRAINER = "AA:BB:CC:DD:EE:01"
NAME = "Stand-in trainer"

ADAPTER_PATH = "/org/bluez/hci0"
DEVICE_PATH = f"{ADAPTER_PATH}/dev_{TRAINER.replace(':', '_')}"
SERVICE_PATH = f"{DEVICE_PATH}/service0010"
SESSION_PATH = "/org/freedesktop/login1/session/_31"

ADAPTER, DEVICE = "org.bluez.Adapter1", "org.bluez.Device1"
SERVICE, CHARACTERISTIC = "org.bluez.GattService1", "org.bluez.GattCharacteristic1"
PROPERTIES = "org.freedesktop.DBus.Properties"
OBJECTS = "org.freedesktop.DBus.ObjectManager"


def uuid(short: int) -> str:
    return f"0000{short:04x}-0000-1000-8000-00805f9b34fb"


# What the Fitness Machine Service has: flags, and what a read gives.
CHARACTERISTICS = {
    0x2AD2: (["notify"], b""),
    0x2AD9: (["write", "indicate"], b""),
    0x2ADA: (["notify"], b""),
    0x2ACC: (["read"], bytes([0, 0, 0, 0, 0x08, 0x20, 0, 0])),
    0x2AD8: (["read"], bytes([0, 0, 0x20, 0x03, 1, 0])),
}
DATA, CONTROL = 0x2AD2, 0x2AD9
# 25 km/h, 85 rpm, 180 W
BIKE_DATA = bytes.fromhex("4400") + b"".join(n.to_bytes(2, "little") for n in (2500, 170, 180))


def path_of(short: int) -> str:
    return f"{SERVICE_PATH}/char{short:04x}"


class StandIn:
    def __init__(self, bus: MessageBus, log: str, adapter: str) -> None:
        self.bus = bus
        self.log = open(log, "a", buffering=1)
        self.objects: dict[str, dict[str, dict[str, Variant]]] = {}
        self.notifying: set[int] = set()
        self.session_state = "active"
        if adapter != "none":
            self.objects[ADAPTER_PATH] = {
                ADAPTER: {
                    "Address": Variant("s", "00:11:22:33:44:55"),
                    "Name": Variant("s", "stand-in"),
                    "Powered": Variant("b", adapter == "on"),
                    "Discovering": Variant("b", False),
                    "UUIDs": Variant("as", []),
                    "Roles": Variant("as", ["central", "peripheral"]),
                }
            }

    def note(self, event: str, **more: object) -> None:
        self.log.write(json.dumps({"event": event, "at": time.time(), **more}) + "\n")

    # ---- signals

    def emit(self, path: str, interface: str, member: str, signature: str, body: list) -> None:
        self.bus.send(Message.new_signal(path, interface, member, signature, body))

    def add(self, path: str, interface: str, props: dict[str, Variant]) -> None:
        self.objects[path] = {interface: props}
        self.emit("/", OBJECTS, "InterfacesAdded", "oa{sa{sv}}", [path, {interface: props}])

    def change(self, path: str, interface: str, **props: Variant) -> None:
        self.objects[path][interface].update(props)
        self.emit(path, PROPERTIES, "PropertiesChanged", "sa{sv}as", [interface, props, []])

    # ---- the trainer

    def appear(self) -> None:
        props = {
            "Address": Variant("s", TRAINER),
            "AddressType": Variant("s", "public"),
            "Name": Variant("s", NAME),
            "Alias": Variant("s", NAME),
            "Adapter": Variant("o", ADAPTER_PATH),
            "RSSI": Variant("n", -55),
            "UUIDs": Variant("as", [uuid(0x1826)]),
            "Paired": Variant("b", False),
            "Bonded": Variant("b", False),
            "Trusted": Variant("b", False),
            "Blocked": Variant("b", False),
            "LegacyPairing": Variant("b", False),
            "Connected": Variant("b", False),
            "ServicesResolved": Variant("b", False),
        }
        if DEVICE_PATH in self.objects:
            self.change(DEVICE_PATH, DEVICE, RSSI=Variant("n", -54))
        else:
            self.add(DEVICE_PATH, DEVICE, props)

    def connect(self) -> None:
        self.note("connected")
        self.change(DEVICE_PATH, DEVICE, Connected=Variant("b", True))
        service = {
            "UUID": Variant("s", uuid(0x1826)),
            "Device": Variant("o", DEVICE_PATH),
            "Primary": Variant("b", True),
            "Includes": Variant("ao", []),
        }
        self.add(SERVICE_PATH, SERVICE, service)
        for short, (flags, _) in CHARACTERISTICS.items():
            props = {
                "UUID": Variant("s", uuid(short)),
                "Service": Variant("o", SERVICE_PATH),
                "Value": Variant("ay", b""),
                "Notifying": Variant("b", False),
                "Flags": Variant("as", flags),
                "MTU": Variant("q", 185),
            }
            self.add(path_of(short), CHARACTERISTIC, props)
        self.change(DEVICE_PATH, DEVICE, ServicesResolved=Variant("b", True))

    def disconnect(self) -> None:
        self.notifying.clear()
        if self.objects.get(DEVICE_PATH, {}).get(DEVICE, {}).get("Connected") == Variant("b", True):
            self.note("disconnected")
            off = Variant("b", False)
            self.change(DEVICE_PATH, DEVICE, Connected=off, ServicesResolved=off)

    def say(self, short: int, value: bytes) -> None:
        if short in self.notifying:
            self.change(path_of(short), CHARACTERISTIC, Value=Variant("ay", value))

    async def pedal(self) -> None:
        while True:
            self.say(DATA, BIKE_DATA)
            await asyncio.sleep(0.25)

    # ---- answers

    def on_message(self, message: Message) -> Message | None:
        if message.message_type is not MessageType.METHOD_CALL:
            return None
        answer = self.answer(message)
        if answer is None:
            return None
        signature, body, *fds = answer
        if signature == "error":
            return Message.new_error(message, body, body)
        return Message.new_method_return(message, signature, body, *fds)

    def answer(self, m: Message):
        if m.interface == OBJECTS and m.member == "GetManagedObjects":
            return "a{oa{sa{sv}}}", [self.objects]
        if m.destination == "org.freedesktop.login1" or (m.path or "").startswith(
            "/org/freedesktop/login1"
        ):
            return self.logind(m)
        if m.interface == ADAPTER:
            if m.member == "StartDiscovery":
                self.note("scanning")
                self.change(ADAPTER_PATH, ADAPTER, Discovering=Variant("b", True))
                asyncio.get_running_loop().call_later(0.2, self.appear)
            elif m.member == "StopDiscovery":
                self.change(ADAPTER_PATH, ADAPTER, Discovering=Variant("b", False))
            return "", []
        if m.interface == DEVICE and m.member in ("Connect", "Disconnect"):
            (self.connect if m.member == "Connect" else self.disconnect)()
            return "", []
        if m.interface == CHARACTERISTIC:
            return self.characteristic(m, int(m.path[-4:], 16))
        return None

    def characteristic(self, m: Message, short: int):
        if m.member == "ReadValue":
            return "ay", [CHARACTERISTICS[short][1]]
        if m.member == "StartNotify":
            self.notifying.add(short)
            self.change(m.path, CHARACTERISTIC, Notifying=Variant("b", True))
        elif m.member == "StopNotify":
            self.notifying.discard(short)
        elif m.member == "WriteValue":
            value = bytes(m.body[0])
            self.note("written", raw=value.hex())
            answer = bytes([0x80, value[0], 0x01])
            asyncio.get_running_loop().call_later(0.02, self.say, CONTROL, answer)
        return "", []

    def logind(self, m: Message):
        if m.member == "Inhibit":
            what = m.body[0]
            self.note("inhibit", what=what)
            ours, theirs = os.pipe()
            os.set_blocking(ours, False)
            asyncio.get_running_loop().add_reader(ours, self.lock_released, ours, what)
            asyncio.get_running_loop().call_later(0.5, os.close, theirs)  # sent by then
            return "h", [0], [theirs]
        if m.member == "GetSession":
            return "o", [SESSION_PATH]
        if m.interface == PROPERTIES and m.member == "Get":
            value = {"Type": "wayland", "State": self.session_state}[m.body[1]]
            return "v", [Variant("s", value)]
        return "error", "org.freedesktop.DBus.Error.UnknownMethod"

    def lock_released(self, fd: int, what: str) -> None:
        self.note("lock released", what=what)
        asyncio.get_running_loop().remove_reader(fd)
        os.close(fd)

    def shut_down(self) -> None:
        self.note("shutting down")
        manager = "org.freedesktop.login1.Manager"
        self.emit("/org/freedesktop/login1", manager, "PrepareForShutdown", "b", [True])

    def log_out(self) -> None:
        self.note("logging out")
        self.session_state = "closing"


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("address")
    parser.add_argument("log")
    parser.add_argument("--adapter", choices=("on", "off", "none"), default="on")
    args = parser.parse_args()
    bus = await MessageBus(args.address, negotiate_unix_fd=True).connect()
    stand_in = StandIn(bus, args.log, args.adapter)
    bus.add_message_handler(stand_in.on_message)
    for name in ("org.bluez", "org.freedesktop.login1"):
        await bus.request_name(name)
    loop = asyncio.get_running_loop()
    loop.add_signal_handler(signal.SIGUSR1, stand_in.shut_down)
    loop.add_signal_handler(signal.SIGUSR2, stand_in.log_out)
    pedalling = asyncio.create_task(stand_in.pedal())
    stand_in.note("ready")
    await bus.wait_for_disconnect()
    pedalling.cancel()


if __name__ == "__main__":
    asyncio.run(main())
