"""WebSocket bridge: fans out sensor telemetry to clients and receives control commands.

The bridge is the only network surface of the backend. `sensors` and `physics`
never touch sockets directly — they hand data to the bridge, which serializes
it according to `bridge.messages` and broadcasts it to all connected clients.
"""
