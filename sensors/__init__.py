"""Sensor adapters — BLE today, ANT+ later.

Adapters are deliberately thin: each one converts raw protocol payloads
(FTMS, Cycling Power, Heart Rate, etc.) into plain Python dataclasses or dicts
that the bridge layer can serialize. No physics, no networking — just I/O.
"""
