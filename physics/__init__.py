"""Cycling physics simulation.

Inputs: instantaneous power (W), rider+bike mass (kg), gradient (%), and the
prior speed. Output: new speed (m/s) and distance increment (m).

Kept dependency-free on purpose — pure functions are easy to test, and the
bridge layer doesn't need to know how speed is computed.
"""

from physics.simulation import RideParams, Step, advance

__all__ = ["RideParams", "Step", "advance"]
