"""Byte-level tests for each BLE profile parser.

The bytes in this file are hand-rolled from the Bluetooth GATT Specification
Supplement — they describe the EXACT wire format of each characteristic.
If a test in here breaks, either the spec changed (very unlikely) or a
parser regressed (very likely). Don't "fix" tests by editing the bytes.
"""

from __future__ import annotations

import pytest

from sensors.profiles import cadence, device_info, ftms, hr, power

# ===========================================================================
# Heart Rate Measurement (3.114)
# ===========================================================================


class TestHeartRate:
    def test_uint8_minimal(self):
        # flags=0x00 (uint8 HR, no contact info, no energy, no RR), HR=60
        r = hr.parse(bytes([0x00, 60]))
        assert r.bpm == 60
        assert r.sensor_contact is None
        assert r.energy_expended_kj is None
        assert r.rr_intervals_s == []

    def test_uint16_hr(self):
        # flags=0x01, HR=300 (out of uint8 range), little-endian → 0x2C, 0x01
        r = hr.parse(bytes([0x01, 0x2C, 0x01]))
        assert r.bpm == 300

    def test_contact_supported_and_detected(self):
        # flags=0b00000110: bit1 (detected) + bit2 (supported)
        r = hr.parse(bytes([0x06, 80]))
        assert r.sensor_contact is True

    def test_contact_supported_not_detected(self):
        # flags=0b00000100: bit2 only
        r = hr.parse(bytes([0x04, 80]))
        assert r.sensor_contact is False

    def test_contact_unsupported_means_none_not_false(self):
        # If a sensor doesn't support contact detection, we must NOT report
        # contact=False — that would be a lie. None is the only honest answer.
        r = hr.parse(bytes([0x00, 80]))
        assert r.sensor_contact is None

    def test_energy_expended(self):
        # flags=0x08, HR=80, energy=500 kJ (LE 0xF4, 0x01)
        r = hr.parse(bytes([0x08, 80, 0xF4, 0x01]))
        assert r.energy_expended_kj == 500

    def test_rr_intervals_multiple(self):
        # flags=0x10, HR=80, two RR values: 1024 (1.0 s) and 512 (0.5 s)
        r = hr.parse(bytes([0x10, 80, 0x00, 0x04, 0x00, 0x02]))
        assert r.rr_intervals_s == pytest.approx([1.0, 0.5])

    def test_combined_energy_and_rr(self):
        # flags=0x18 (energy + RR), HR=80, energy=100, one RR=2048 (2.0 s)
        r = hr.parse(bytes([0x18, 80, 0x64, 0x00, 0x00, 0x08]))
        assert r.bpm == 80
        assert r.energy_expended_kj == 100
        assert r.rr_intervals_s == pytest.approx([2.0])


# ===========================================================================
# Cycling Power Measurement (3.62)
# ===========================================================================


class TestCyclingPower:
    def test_just_power(self):
        # flags=0x0000, power=200 W (LE 0xC8, 0x00)
        r = power.parse(bytes([0x00, 0x00, 0xC8, 0x00]))
        assert r.instantaneous_power_w == 200
        assert r.cumulative_crank_revs is None

    def test_negative_power(self):
        # Coasting / regen edge case — sint16 -100 = 0xFF9C LE
        r = power.parse(bytes([0x00, 0x00, 0x9C, 0xFF]))
        assert r.instantaneous_power_w == -100

    def test_pedal_balance(self):
        # flags=0x0001, power=200, balance raw=128 → 64.0 % (0.5 % units)
        r = power.parse(bytes([0x01, 0x00, 0xC8, 0x00, 0x80]))
        assert r.pedal_power_balance_pct == pytest.approx(64.0)

    def test_crank_revolutions(self):
        # flags=0x0020, power=200, crank_revs=16, last_event=1024 → 1.0 s
        r = power.parse(bytes([0x20, 0x00, 0xC8, 0x00, 0x10, 0x00, 0x00, 0x04]))
        assert r.cumulative_crank_revs == 16
        assert r.last_crank_event_s == pytest.approx(1.0)

    def test_wheel_revolutions(self):
        # flags=0x0010, power=200, wheel_revs=1000, wheel_event=2048 → 1.0 s (1/2048 s units!)
        r = power.parse(bytes([0x10, 0x00, 0xC8, 0x00, 0xE8, 0x03, 0x00, 0x00, 0x00, 0x08]))
        assert r.cumulative_wheel_revs == 1000
        assert r.last_wheel_event_s == pytest.approx(1.0)

    def test_accumulated_energy_after_skipped_extreme_fields(self):
        # Tricky case: flags include an "extreme" field we skip AND energy after it.
        # If we don't advance offset past the skipped field, we'd read junk.
        # flags=0x0840 = bit 6 (extreme force, 4 bytes skipped) + bit 11 (energy)
        # Wait — bit 6 in CPM is "Extreme Force Magnitudes Present", correct.
        # power=200, then 4 bytes of extreme force we skip, then energy=1234 (LE 0xD2, 0x04)
        r = power.parse(
            bytes(
                [
                    0x40,
                    0x08,  # flags (bit 6 + bit 11)
                    0xC8,
                    0x00,  # power = 200
                    0x00,
                    0x00,
                    0x00,
                    0x00,  # 4 bytes extreme force, skipped
                    0xD2,
                    0x04,  # energy = 1234 kJ
                ]
            )
        )
        assert r.instantaneous_power_w == 200
        assert r.accumulated_energy_kj == 1234


# ===========================================================================
# CSC Measurement (3.65)
# ===========================================================================


class TestCsc:
    def test_wheel_only(self):
        # flags=0x01, wheel_revs=16, wheel_event=1024 → 1.0 s (1/1024 s units)
        r = cadence.parse(bytes([0x01, 0x10, 0x00, 0x00, 0x00, 0x00, 0x04]))
        assert r.cumulative_wheel_revs == 16
        assert r.last_wheel_event_s == pytest.approx(1.0)
        assert r.cumulative_crank_revs is None

    def test_crank_only(self):
        # flags=0x02, crank_revs=16, crank_event=1024 → 1.0 s
        r = cadence.parse(bytes([0x02, 0x10, 0x00, 0x00, 0x04]))
        assert r.cumulative_crank_revs == 16
        assert r.last_crank_event_s == pytest.approx(1.0)

    def test_both_present(self):
        # flags=0x03, wheel(revs=100, evt=1024), crank(revs=50, evt=2048→2.0 s)
        r = cadence.parse(
            bytes(
                [
                    0x03,
                    0x64,
                    0x00,
                    0x00,
                    0x00,  # wheel revs = 100
                    0x00,
                    0x04,  # wheel event = 1024 → 1.0 s
                    0x32,
                    0x00,  # crank revs = 50
                    0x00,
                    0x08,  # crank event = 2048 → 2.0 s
                ]
            )
        )
        assert r.cumulative_wheel_revs == 100
        assert r.last_wheel_event_s == pytest.approx(1.0)
        assert r.cumulative_crank_revs == 50
        assert r.last_crank_event_s == pytest.approx(2.0)


class TestCrankRpmTracker:
    def test_first_reading_returns_none(self):
        t = cadence.CrankRpmTracker()
        r = cadence.CscReading(cumulative_crank_revs=10, last_crank_event_s=1.0)
        assert t.update(r) is None

    def test_steady_60_rpm(self):
        # 60 RPM = 1 rev/sec
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=10, last_crank_event_s=1.0))
        rpm = t.update(cadence.CscReading(cumulative_crank_revs=11, last_crank_event_s=2.0))
        assert rpm == pytest.approx(60.0)

    def test_steady_90_rpm(self):
        # 90 RPM: 3 revs in 2 s → (3/2)*60
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=0, last_crank_event_s=0.0))
        rpm = t.update(cadence.CscReading(cumulative_crank_revs=3, last_crank_event_s=2.0))
        assert rpm == pytest.approx(90.0)

    def test_no_new_event_returns_none(self):
        # Same revs and same event time — sensor reported but nothing changed.
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=5, last_crank_event_s=1.5))
        rpm = t.update(cadence.CscReading(cumulative_crank_revs=5, last_crank_event_s=1.5))
        assert rpm is None

    def test_event_time_wraparound(self):
        # event_time is uint16 in 1/1024 s units → wraps at 64.0 s.
        # Previous: revs=65535, event=63.5 s
        # New:      revs=1,     event=0.5 s   (1 sec later, 1 rev → 60 RPM)
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=65535, last_crank_event_s=63.5))
        rpm = t.update(cadence.CscReading(cumulative_crank_revs=1, last_crank_event_s=0.5))
        # delta_revs = (1 - 65535) % 65536 = 2  (one rev to wrap to 0, another to 1)
        # delta_t    = (0.5 - 63.5) % 64.0 = 1.0
        # rpm        = (2 / 1.0) * 60 = 120
        assert rpm == pytest.approx(120.0)


# ===========================================================================
# FTMS Indoor Bike Data (3.185) — the trap zone
# ===========================================================================


class TestFtmsIndoorBike:
    def test_default_flags_is_just_speed(self):
        # flags=0x0000 → bit 0 == 0 → Instantaneous Speed IS present.
        # speed=1800 (raw, 0.01 km/h units) → 18.0 km/h. LE: 0x08, 0x07
        r = ftms.parse(bytes([0x00, 0x00, 0x08, 0x07]))
        assert r.instantaneous_speed_kmh == pytest.approx(18.0)
        assert r.instantaneous_cadence_rpm is None
        assert r.instantaneous_power_w is None

    def test_more_data_bit_suppresses_speed(self):
        # flags=0x0201: bit 0 (more data → NO speed) + bit 9 (HR present)
        # If we got the bit-0 inversion wrong, this test catches it: we'd
        # otherwise try to read speed bytes and steal them from the HR field.
        r = ftms.parse(bytes([0x01, 0x02, 140]))
        assert r.instantaneous_speed_kmh is None
        assert r.heart_rate_bpm == 140

    def test_speed_plus_cadence(self):
        # flags=0x0004 (cadence present, speed default-present)
        # speed=1800 → 18.0 km/h, cadence_raw=180 → 90.0 RPM
        r = ftms.parse(bytes([0x04, 0x00, 0x08, 0x07, 0xB4, 0x00]))
        assert r.instantaneous_speed_kmh == pytest.approx(18.0)
        assert r.instantaneous_cadence_rpm == pytest.approx(90.0)

    def test_speed_plus_power(self):
        # flags=0x0040, speed=1800, power=200
        r = ftms.parse(bytes([0x40, 0x00, 0x08, 0x07, 0xC8, 0x00]))
        assert r.instantaneous_speed_kmh == pytest.approx(18.0)
        assert r.instantaneous_power_w == 200

    def test_negative_resistance(self):
        # resistance is sint16. flags=0x0021: bit 0=1 (no speed) + bit 5 (resistance)
        # resistance = -5
        r = ftms.parse(bytes([0x21, 0x00, 0xFB, 0xFF]))
        assert r.instantaneous_speed_kmh is None
        assert r.resistance_level == -5

    def test_distance_uint24(self):
        # flags=0x0011: bit 0=1 (no speed) + bit 4 (distance). Distance=1000 m.
        # uint24 LE 1000 = 0xE8, 0x03, 0x00
        r = ftms.parse(bytes([0x11, 0x00, 0xE8, 0x03, 0x00]))
        assert r.total_distance_m == 1000

    def test_full_typical_payload(self):
        # The realistic case: speed + cadence + power + heart rate.
        # flags = bit 2 | bit 6 | bit 9 = 0x0244
        # Order in payload: speed (2), cadence (2), power (2), HR (1)
        # Values: speed=1800 (18 km/h), cadence=180 (90 RPM), power=215, HR=142
        r = ftms.parse(
            bytes(
                [
                    0x44,
                    0x02,  # flags
                    0x08,
                    0x07,  # speed = 1800 → 18.0 km/h
                    0xB4,
                    0x00,  # cadence = 180 → 90.0 RPM
                    0xD7,
                    0x00,  # power = 215 W
                    142,  # HR = 142 bpm
                ]
            )
        )
        assert r.instantaneous_speed_kmh == pytest.approx(18.0)
        assert r.instantaneous_cadence_rpm == pytest.approx(90.0)
        assert r.instantaneous_power_w == 215
        assert r.heart_rate_bpm == 142

    def test_energy_block_three_subfields(self):
        # flags = bit 0=1 (no speed) + bit 8 (energy) = 0x0101
        # energy block: total=500 (LE 0xF4 0x01), per_hour=300 (LE 0x2C 0x01), per_min=5
        r = ftms.parse(bytes([0x01, 0x01, 0xF4, 0x01, 0x2C, 0x01, 5]))
        assert r.total_energy_kcal == 500
        assert r.energy_per_hour_kcal == 300
        assert r.energy_per_minute_kcal == 5

    def test_metabolic_equivalent_resolution(self):
        # bit 0=1 (no speed) + bit 10 (MET) = 0x0401. MET raw=85 → 8.5
        r = ftms.parse(bytes([0x01, 0x04, 85]))
        assert r.metabolic_equivalent == pytest.approx(8.5)

    def test_too_short_raises(self):
        with pytest.raises(ValueError):
            ftms.parse(bytes([0x00]))


# ===========================================================================
# Truncated payloads — every parser must refuse, never guess
# ===========================================================================


class TestTruncatedPayloads:
    """A notification shorter than its own flags promise must raise.

    Slicing past the end of `bytes` returns a short (or empty) slice that
    `int.from_bytes` turns into a plausible number, so without bounds checks a
    cut-off packet shows up as e.g. "0 W" instead of an error.
    """

    def test_hr_uint16_flag_with_one_value_byte(self):
        # flags=0x01 promises a uint16 heart rate; only one byte follows.
        with pytest.raises(ValueError, match="truncated"):
            hr.parse(bytes([0x01, 0x48]))

    def test_hr_energy_flag_without_energy_bytes(self):
        with pytest.raises(ValueError, match="truncated"):
            hr.parse(bytes([0x08, 0x48]))

    def test_power_crank_flag_with_partial_crank_data(self):
        # flags=0x0020 promises 4 bytes of crank data; one byte follows.
        with pytest.raises(ValueError, match="truncated"):
            power.parse(bytes([0x20, 0x00, 0x64, 0x00, 0x01]))

    def test_csc_crank_flag_without_crank_data(self):
        with pytest.raises(ValueError, match="truncated"):
            cadence.parse(bytes([0x02, 0x32, 0x00]))

    def test_ftms_power_flag_without_power_bytes(self):
        # flags=0x0044: speed + cadence + power promised; only 1 byte follows.
        with pytest.raises(ValueError, match="truncated"):
            ftms.parse(bytes([0x44, 0x00, 0x10]))

    def test_ftms_single_byte_field_missing(self):
        # More Data set (no speed), heart rate promised (bit 9), nothing follows.
        with pytest.raises(ValueError, match="truncated"):
            ftms.parse(bytes([0x01, 0x02]))


class TestCrankRpmTrackerRobustness:
    def test_implausible_rpm_is_dropped(self):
        # Rider stopped for just over one event-time wrap (64 s), then turned
        # the crank once: delta_t collapses to 0.1 s → "600 RPM".
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=10, last_crank_event_s=1.0))
        rpm = t.update(cadence.CscReading(cumulative_crank_revs=11, last_crank_event_s=1.1))
        assert rpm is None

    def test_rev_counter_restart_is_dropped(self):
        # Sensor power-cycled: revs go 500 → 2, which mod 65536 is ~65k revs.
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=500, last_crank_event_s=10.0))
        rpm = t.update(cadence.CscReading(cumulative_crank_revs=2, last_crank_event_s=11.0))
        assert rpm is None

    def test_recovers_after_dropped_reading(self):
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=500, last_crank_event_s=10.0))
        t.update(cadence.CscReading(cumulative_crank_revs=2, last_crank_event_s=11.0))
        rpm = t.update(cadence.CscReading(cumulative_crank_revs=3, last_crank_event_s=12.0))
        assert rpm == pytest.approx(60.0)

    def test_reset_makes_next_reading_a_baseline(self):
        t = cadence.CrankRpmTracker()
        t.update(cadence.CscReading(cumulative_crank_revs=10, last_crank_event_s=1.0))
        t.reset()
        # Would be 60 RPM against the pre-reset reading; after reset it's just
        # the first sample of a new connection.
        assert (
            t.update(cadence.CscReading(cumulative_crank_revs=11, last_crank_event_s=2.0)) is None
        )


class TestDeviceInformation:
    @pytest.mark.parametrize(
        ("raw", "text"),
        [(b"1.06", "1.06"), (b"D500V2\0\0", "D500V2"), (b" \x01 ", None), (b"", None)],
    )
    def test_parse(self, raw, text):
        assert device_info.parse(raw) == text

    def test_garbage_is_not_an_error(self):
        assert device_info.parse(b"\xff1.0") == "\ufffd1.0"
