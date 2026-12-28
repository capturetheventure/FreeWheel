"""Byte-level tests for the FTMS control point.

Layouts are from the Fitness Machine Service v1.0.1 spec, section 4.16, and
the GATT Specification Supplement. As in test_profiles.py: if one of these
breaks, fix the code, not the bytes.
"""

from __future__ import annotations

import pytest

from sensors.profiles import ftms_control as fc


class TestRequests:
    def test_requests_without_parameters(self):
        assert fc.request_control() == b"\x00"
        assert fc.reset() == b"\x01"
        assert fc.start_or_resume() == b"\x07"

    def test_stop_and_pause_share_an_op_code(self):
        assert fc.stop() == b"\x08\x01"
        assert fc.pause() == b"\x08\x02"

    def test_target_power(self):
        # 250 W = 0x00FA, little-endian sint16
        assert fc.set_target_power(250) == b"\x05\xfa\x00"

    def test_simulation_parameters(self):
        # wind 1.5 m/s = 1500 (0x05DC), grade 4.5 % = 450 (0x01C2),
        # Crr 0.004 = 40 (0x28), Cw 0.51 = 51 (0x33)
        raw = fc.set_simulation_parameters(grade_pct=4.5, wind_speed_mps=1.5, crr=0.004, cw=0.51)
        assert raw == bytes([0x11, 0xDC, 0x05, 0xC2, 0x01, 0x28, 0x33])

    def test_descent_and_tailwind_are_twos_complement(self):
        # wind -1 m/s = -1000 (0xFC18), grade -2.5 % = -250 (0xFF06)
        raw = fc.set_simulation_parameters(grade_pct=-2.5, wind_speed_mps=-1.0, crr=0, cw=0)
        assert raw == bytes([0x11, 0x18, 0xFC, 0x06, 0xFF, 0x00, 0x00])

    def test_grade_rounds_to_wire_resolution(self):
        # 1.15 * 100 is 114.99999999999999 in floating point; truncating gives 114
        raw = fc.set_simulation_parameters(grade_pct=1.15, wind_speed_mps=0, crr=0, cw=0)
        assert raw[3:5] == b"\x73\x00"

    def test_limits_of_the_wire_format_are_accepted(self):
        assert fc.set_target_power(32767) == b"\x05\xff\x7f"
        raw = fc.set_simulation_parameters(
            grade_pct=-327.68, wind_speed_mps=32.767, crr=0.0255, cw=2.55
        )
        assert raw == bytes([0x11, 0xFF, 0x7F, 0x00, 0x80, 0xFF, 0xFF])

    @pytest.mark.parametrize("watts", [32768, -32769])
    def test_power_that_would_wrap_is_refused(self, watts):
        with pytest.raises(ValueError, match="target power"):
            fc.set_target_power(watts)

    @pytest.mark.parametrize(
        "bad",
        [
            {"grade_pct": 327.68},
            {"grade_pct": float("nan")},
            {"grade_pct": float("inf")},
            {"wind_speed_mps": -32.769},
            {"crr": 0.0256},
            {"crr": -0.0001},
            {"cw": 2.56},
        ],
    )
    def test_simulation_value_that_would_wrap_is_refused(self, bad):
        params = {"grade_pct": 0.0, "wind_speed_mps": 0.0, "crr": 0.004, "cw": 0.51} | bad
        with pytest.raises(ValueError, match="does not fit"):
            fc.set_simulation_parameters(**params)


class TestResponse:
    def test_success(self):
        r = fc.parse_response(bytes([0x80, 0x11, 0x01]))
        assert r.request_op_code == fc.OpCode.SET_SIMULATION_PARAMETERS
        assert r.ok

    @pytest.mark.parametrize(
        ("code", "name"),
        [
            (0x02, "op code not supported"),
            (0x03, "invalid parameter"),
            (0x04, "operation failed"),
            (0x05, "control not permitted"),
        ],
    )
    def test_refusals(self, code, name):
        r = fc.parse_response(bytes([0x80, 0x05, code]))
        assert not r.ok
        assert r.result_name == name

    @pytest.mark.parametrize("code", [0x00, 0x06, 0xFF])
    def test_reserved_result_code_is_a_refusal_not_a_crash(self, code):
        r = fc.parse_response(bytes([0x80, 0x05, code]))
        assert not r.ok
        assert "unknown" in r.result_name

    def test_trailing_response_parameter_is_ignored(self):
        assert fc.parse_response(bytes([0x80, 0x13, 0x01, 0xAA, 0xBB])).ok

    def test_bare_result_code(self):
        assert fc.parse_response(b"\x02", pending=0x11) == fc.ControlResponse(0x11, 0x02)

    @pytest.mark.parametrize("raw", [b"", b"\x80", b"\x80\x05"])
    def test_truncated(self, raw):
        with pytest.raises(ValueError, match="truncated"):
            fc.parse_response(raw)

    def test_not_a_response(self):
        with pytest.raises(ValueError, match="expected 0x80"):
            fc.parse_response(bytes([0x05, 0xFA, 0x00]))


class TestStatus:
    def test_control_permission_lost(self):
        assert fc.parse_status(b"\xff") == fc.StatusMessage(fc.StatusCode.CONTROL_LOST)

    @pytest.mark.parametrize(
        ("raw", "code", "value"),
        [
            (b"\x01", 0x01, None),
            (b"\x02\x01", 0x02, None),
            (b"\x08\xdc\x00", 0x08, 220),
            (b"\x12\x00\x00\x0c\xfe\x28\x33", 0x12, -5.0),
            (b"\x12", 0x12, None),  # without what it should come with
        ],
    )
    def test_other_statuses(self, raw, code, value):
        assert fc.parse_status(raw) == fc.StatusMessage(code, value)

    def test_nothing_at_all(self):
        with pytest.raises(ValueError, match="truncated"):
            fc.parse_status(b"")


class TestFeatures:
    @pytest.mark.parametrize(
        ("target_settings", "power", "simulation"),
        [
            ([0x08, 0x20, 0x00, 0x00], True, True),  # bits 3 and 13
            ([0x08, 0x00, 0x00, 0x00], True, False),
            ([0x00, 0x20, 0x00, 0x00], False, True),
            ([0xF7, 0xDF, 0xFF, 0xFF], False, False),  # every bit but those two
        ],
    )
    def test_target_setting_bits(self, target_settings, power, simulation):
        # First four octets are Fitness Machine Features and must not leak in.
        f = fc.parse_features(bytes([0xFF] * 4 + target_settings))
        assert (f.power, f.simulation) == (power, simulation)

    def test_d500v2(self):
        # Read from a Van Rysel D500V2: resistance, power, simulation, spin down.
        f = fc.parse_features(bytes.fromhex("034000000ca00000"))
        assert (f.power, f.simulation) == (True, True)

    def test_resistance_bit(self):
        assert fc.parse_features(bytes(4) + b"\x04\0\0\0").resistance

    def test_a_bike_that_only_measures(self):
        assert fc.parse_features(bytes(8)) == fc.TargetSettingFeatures(False, False, False)

    def test_truncated(self):
        with pytest.raises(ValueError, match="truncated"):
            fc.parse_features(bytes(4))


class TestResistance:
    def test_range(self):
        r = fc.parse_resistance_range(bytes([10, 0, 0xF4, 0x01, 5, 0]))
        assert (r.minimum, r.maximum, r.increment) == (10, 500, 5)
        assert [r.at(share) for share in (-1, 0, 0.5, 0.511, 1, 2)] == [10, 10, 255, 260, 500, 500]

    def test_range_in_the_current_format(self):
        assert fc.parse_resistance_range(bytes([0, 32, 1])) == fc.ResistanceRange(0, 32, 1)

    @pytest.mark.parametrize("raw", [bytes(6), bytes(5)])
    def test_useless_range(self, raw):
        with pytest.raises(ValueError):
            fc.parse_resistance_range(raw)

    def test_both_formats(self):
        assert fc.set_target_resistance(125, two_bytes=True) == b"\x04\x7d\x00"
        assert fc.set_target_resistance(125, two_bytes=False) == b"\x04\x7d"
        with pytest.raises(ValueError, match="does not fit"):
            fc.set_target_resistance(300, two_bytes=False)


class TestPowerRange:
    def test_parse(self):
        # min 25 W, max 800 W (0x0320), increment 5 W
        r = fc.parse_power_range(bytes([0x19, 0x00, 0x20, 0x03, 0x05, 0x00]))
        assert (r.minimum_w, r.maximum_w, r.increment_w) == (25, 800, 5)

    def test_minimum_is_signed(self):
        assert fc.parse_power_range(b"\xf6\xff\x20\x03\x01\x00").minimum_w == -10

    def test_truncated(self):
        with pytest.raises(ValueError, match="truncated"):
            fc.parse_power_range(bytes(5))

    def test_all_zero_range_is_rejected(self):
        with pytest.raises(ValueError, match="empty"):
            fc.parse_power_range(bytes(6))

    @pytest.mark.parametrize(
        ("watts", "expected"),
        [(0, 25), (25, 25), (201, 200), (203, 205), (798, 795), (2000, 795)],
    )
    def test_clamp_lands_on_a_supported_step(self, watts, expected):
        # 797 W is not a whole number of 5 W steps above 25 W: 795 is the top.
        assert fc.PowerRange(25, 797, 5).clamp(watts) == expected

    def test_clamp_without_increment(self):
        assert fc.PowerRange(0, 800, 0).clamp(333) == 333
