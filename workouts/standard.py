"""The workouts FreeWheel comes with. Made up for it, from what is common
knowledge about training."""

from __future__ import annotations

from workouts.model import FtpTest, Workout, free, intervals, ramp, steady

_MIN = 60

STANDARD_WORKOUTS: tuple[Workout, ...] = (
    Workout(
        id="easy-spin",
        name="Easy Spin",
        description="For the day after. If it feels too easy, it is right.",
        segments=(
            ramp(5 * _MIN, 0.40, 0.55, "Loosen up"),
            steady(8 * _MIN, 0.55, "Light on the pedals", 90),
            steady(1 * _MIN, 0.50, "Turn the legs a little faster", 100),
            steady(8 * _MIN, 0.55, "Back to your own rhythm", 90),
            steady(1 * _MIN, 0.50, "Once more, faster legs", 100),
            steady(3 * _MIN, 0.55),
            ramp(4 * _MIN, 0.50, 0.35, "Let it roll out"),
        ),
    ),
    Workout(
        id="endurance-hour",
        name="Endurance Hour",
        description="Steady work at a pace you could talk at, with a stretch of open road "
        "in the middle.",
        segments=(
            ramp(8 * _MIN, 0.45, 0.65, "Warm up"),
            steady(15 * _MIN, 0.68, "Settle in", 88),
            steady(7 * _MIN, 0.73, "A touch more", 85),
            free(5 * _MIN, "Ride the road as it comes"),
            steady(12 * _MIN, 0.70, "Back to work", 88),
            steady(7 * _MIN, 0.75, "The last effort", 85),
            ramp(6 * _MIN, 0.60, 0.40, "Cool down"),
        ),
    ),
    Workout(
        id="sweet-spot",
        name="Sweet Spot Threes",
        description="Three long blocks just below threshold. A lot of training for how "
        "tired it makes you.",
        segments=(
            ramp(8 * _MIN, 0.45, 0.75, "Warm up"),
            steady(2 * _MIN, 0.55, "Easy before the first block"),
            *intervals(
                3,
                (10 * _MIN, 0.90),
                (4 * _MIN, 0.55),
                on_text="Firm, but under control",
                off_text="Easy",
                cadence=88,
            ),
            ramp(6 * _MIN, 0.55, 0.40, "Cool down"),
        ),
    ),
    Workout(
        id="threshold-blocks",
        name="Threshold Blocks",
        description="Four blocks right at your FTP. They get hard in the second half, as "
        "they should.",
        segments=(
            ramp(8 * _MIN, 0.45, 0.80, "Warm up"),
            *intervals(2, (30, 1.05), (45, 0.55), on_text="Wake the legs up"),
            steady(2 * _MIN, 0.50, "Easy before the first block"),
            *intervals(
                4,
                (6 * _MIN, 1.00),
                (3 * _MIN, 0.50),
                on_text="Find a breath you can keep",
                off_text="Easy",
                cadence=90,
            ),
            ramp(5 * _MIN, 0.55, 0.40, "Cool down"),
        ),
    ),
    Workout(
        id="short-and-sharp",
        name="Short and Sharp",
        description="Two sets of hard half minutes with as long to recover.",
        segments=(
            ramp(8 * _MIN, 0.45, 0.80, "Warm up"),
            steady(2 * _MIN, 0.55, "Easy before the first set"),
            *intervals(8, (30, 1.25), (30, 0.50), on_text="Hard", off_text="Easy", cadence=95),
            steady(5 * _MIN, 0.55, "Halfway. Breathe"),
            *intervals(8, (30, 1.25), (30, 0.50), on_text="Hard", off_text="Easy", cadence=95),
            ramp(7 * _MIN, 0.55, 0.40, "Cool down"),
        ),
    ),
    Workout(
        id="ftp-ramp-test",
        name="FTP Ramp Test",
        description="Finds your FTP. A step harder every minute until you can't hold it: "
        "then leave the workout, spin easily and finish the ride. The summary has your "
        "result.",
        segments=(
            steady(5 * _MIN, 0.45, "Warm up. Stay seated and relaxed"),
            *(
                steady(
                    1 * _MIN,
                    round(0.52 + 0.06 * step, 2),
                    "The ramp begins" if step == 0 else "",
                )
                for step in range(25)
            ),
        ),
        # Nobody holds the last minute of a ramp for an hour: about three
        # quarters of it is what riders usually can.
        test=FtpTest(first=1, share=0.75),
    ),
)
