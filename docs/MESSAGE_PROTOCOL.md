# FreeWheel WebSocket message protocol

**Transport:** WebSocket on `ws://127.0.0.1:8765` (default; configurable).
**Who may connect:** native clients (no `Origin` header) and browser pages
served from this machine (`http(s)://localhost`, `127.0.0.1`, `[::1]`, any
port). Any other page is refused with HTTP 403 during the handshake, unless
its origin was passed to the bridge with `--allow-origin`.
With `--host` set to anything but this computer's own address, every program on
that network may connect as well, and control the trainer and the ride: there is
no password. The bridge warns about it when it starts.
**Encoding:** UTF-8 JSON, one message per WebSocket frame.
**Direction labels:** `B→C` = backend (Python) to client (any frontend). `C→B` = client to backend.

## Envelope

Every message — regardless of direction — uses the same outer shape so dispatch
on either side is a single field lookup:

```jsonc
{
  "type": "telemetry.state",   // dotted topic, see "Message types" below
  "v": 1,                      // protocol version of THIS message type (integer)
  "ts": 1714982400000,         // monotonic millisecond timestamp at send time
  "data": { ... }              // type-specific payload
}
```

### Why this envelope?

- **`type` as a dotted topic** lets us version, filter, and route easily — and
  keeps Pydantic discriminated-union routing trivial (`Field(discriminator="type")`).
- **Per-message `v`** rather than a global protocol version. When `telemetry.state`
  evolves it bumps to `v: 2`, but `control.set_resistance` stays on `v: 1`. This
  avoids a flag day every time a single message changes shape.
- **`ts` is sender-side**, in milliseconds since an arbitrary monotonic epoch
  (process start). It is used for ordering and lag detection, not wall-clock
  display. Wall-clock fields, if needed, get their own ISO-8601 string.

### Versioning rules

- Adding an **optional** field is a non-breaking change → keep `v` the same.
- Renaming, removing, or changing the type of an existing field bumps `v`.
- **Clients** MUST ignore fields they don't know in `B→C` messages. That is
  what makes "add an optional field" non-breaking for them.
- **The backend** validates `C→B` messages strictly and answers with an
  `error` (see below) instead of guessing:
  - unknown `type` → code `unknown_type`, with `ref_type` set to that type;
  - unknown field, missing field, wrong type, a `v` the backend doesn't
    implement, or a `NaN` / `Infinity` number → code `validation`.

  Strictness is deliberate: a typo in a client surfaces immediately rather
  than being silently dropped. The cost is that a client must not send a
  field (even an optional one) to a backend older than the field.

### Names that are taken

Changes to this protocol are additive. Before the first release there were messages
called `strava.*`, and a ride in `rides.list` and `rides.updated` had a field `upload`.
Both are gone. Don't use these names for something else, since an older page or bridge
would misunderstand them.

### Error message

Either side may emit:

```jsonc
{
  "type": "error",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "code": "unknown_type",      // one of: unknown_type, validation, internal, not_ready
    "message": "human-readable",
    "ref_type": "control.foo"    // optional: the offending message type
  }
}
```

---

## Message types

### `telemetry.state` — B→C, 20 Hz

The hot path. Latest fused sensor + physics state. Sent at a fixed cadence
(20 Hz) regardless of whether individual sensors updated; the bridge holds the
most recent value for each field. Missing-but-expected sensors report `null`.

Clients that render faster than 20 Hz should interpolate between frames (or
advance position by `speed_mps` × frame time) rather than expect a frame per
display refresh — the sensors behind these numbers only update 1-4 times a
second.

```jsonc
{
  "type": "telemetry.state",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "power_w": 215.4,           // float, instantaneous power in watts
    "cadence_rpm": 88.0,        // float, pedal cadence in revolutions/min
    "speed_mps": 9.72,          // float, simulated speed in metres/second
    "hr_bpm": 142,              // int | null, heart rate in beats/min; null without a strap, or 10 s after its last reading
    "distance_m": 1284.55,      // float, simulated distance since `session.start`, measured horizontally (as on a map) like route distances
    "gradient_pct": 2.5,        // float, current course gradient as percent (e.g. 2.5 = 2.5 %)
    "route_position_m": 1284.55,  // float | null, rider's position along the route; null with no route
    "session_state": "riding",    // optional: "not_started", "riding" or "paused"; see "the life of a ride"
    "session_elapsed_s": 131.4,   // float | null, riding time without pauses; null when not started
    "auto_paused": false,         // optional: paused because the rider stopped pedalling; see `profiles.list`
    "ride_id": "2026-12-27_18-30-00_tuesday-z2",  // string | null, names the ride in progress; see `rides.*`
    "profile_id": "1f0c44ab",     // string | null, whose ride it is; see `profiles.*`
    "timestamp_ms": 1714982400000  // monotonic ms; mirrors envelope `ts` for convenience
  }
}
```

> The duplicated `timestamp_ms` inside `data` is deliberate: downstream consumers
> (e.g. a CSV recorder) often only deal with the payload and shouldn't have to
> reach back into the envelope.

`route_position_m` is what places the rider on the course from `route.loaded`.
It is derived from `distance_m`:

- A ride starts at the route's first point: `distance_m` 0 is position 0, and
  `session.start` puts the rider back there.
- On a loop it wraps: it stays in `[0, total_distance_m)` while `distance_m`
  keeps counting. When interpolating between frames, a jump back by about
  `total_distance_m` is a new lap, not a rider going backwards.
- On a route that isn't a loop the rider stops at the end: the position stays
  at `total_distance_m` and `gradient_pct` becomes `0`, while `distance_m`
  keeps counting if they pedal on.

With a route loaded, `gradient_pct` is the route's gradient at that position.
With none (free ride) it is the last value a client set with
`control.set_resistance`, `0` at first.

### `route.loaded` — B→C

The course: where the road goes and how high it is. Sent to each client right
after it connects, before its first `telemetry.state`, and to all of them when
another route is chosen (`routes.select`): replace the old one, the rider is now
at the start of this one. In a free ride it isn't sent. That a free ride was
chosen shows in `routes.list`, where `selected` becomes null.

```jsonc
{
  "type": "route.loaded",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "id": "harbour-loop",         // as in `routes.list`; tells routes apart
    "name": "Harbour Loop",       // for humans
    "total_distance_m": 120.0,    // equals the last point's distance_m
    "is_loop": true,
    "biome": "countryside",       // optional: what the land looks like, see below
    "points": [                   // distance_m strictly increasing from 0
      { "distance_m": 0.0, "x_m": 0.0, "y_m": 0.0, "elevation_m": 12.0 },
      { "distance_m": 30.0, "x_m": 30.0, "y_m": 0.0, "elevation_m": 12.0 },
      { "distance_m": 60.0, "x_m": 30.0, "y_m": 30.0, "elevation_m": 12.6 },
      { "distance_m": 90.0, "x_m": 0.0, "y_m": 30.0, "elevation_m": 12.6 },
      { "distance_m": 120.0, "x_m": 0.0, "y_m": 0.0, "elevation_m": 12.0 }
    ],
    "climbs": [                   // optional: those worth a name and a time, by start_m
      { "name": "The climb", "start_m": 30.0, "length_m": 30.0, "gain_m": 0.6 }
    ]
  }
}
```

- `x_m` is east and `y_m` is north of the route's first point, in metres.
  `elevation_m` is metres above sea level, so it does **not** start at 0.
- Distances are horizontal. Gradient is rise over horizontal run.
- On a loop the last point is the first one again, so a line through all points
  is already closed. Leave it out when building a closed spline, which would
  otherwise get the same point twice.
- Points are evenly spaced, today about 10 m apart (wider on routes over
  100 km). Use `distance_m` rather than relying on the number.
- `biome` is `"countryside"`, `"alpine"`, `"outback"` or `"coast"`. It is a wish for how to
  draw the land and changes nothing about the ride. Treat a missing, null or unknown one as
  `"countryside"`: more may follow. A GPX file can name one in its track,
  `<extensions><biome>alpine</biome></extensions>`. For one that doesn't, the
  route is alpine if it reaches 1500 m above sea level and its highest point is
  at least 400 m above its lowest, and countryside otherwise. The rider can choose
  another one, see `routes.set_biome`. If only that has changed since the last
  `route.loaded`, the road is the same and the rider stays where they are.
- `climbs` are at least 400 m long, gain 15 m and average 3 % (the one above only shows the
  form). On a loop a climb may cross the start line: then `start_m + length_m` is
  more than `total_distance_m`. An older backend doesn't send any.
- To place the rider, find the two points around `route_position_m` and
  interpolate between them.
- **Size:** about 75 bytes per point: 35 kB for 5 km, 300 kB for 40 km. The
  backend stays below 1 MiB for any length. Check that your WebSocket library
  accepts that: some stop at 64 KiB by default.

### `routes.*` — choosing a route

The backend has a set of standard routes and keeps the GPX files a rider adds.
One of them, or a free ride, is selected at any time, for all clients.

**The route only changes between rides.** During a ride, paused or not,
`routes.select` is refused with `not_ready`; so is removing the selected route.
When it changes:

- The rider is at the start of the new route, standing still: `distance_m`,
  `route_position_m` and `speed_mps` are 0.
- `gradient_pct` is that of the new road at once. The trainer gets it when a ride
  starts. A free ride begins at 0, whatever gradient a client sent earlier.
- Clients get `route.loaded` (not for a free ride), then `routes.list`, and only
  then telemetry from the new road.

The choice is remembered for the next start of the backend, unless it is started
with a route of its own (`--route`, `--no-route`). That one isn't remembered, but
what a client selects afterwards is.

### `routes.list` — B→C

Everything there is to choose from, and what is chosen. A complete snapshot. Sent
to each client right after it connects (after `route.loaded`; if the backend has
just started and is still reading files, a little later), to all of them when
something in it changes, and in answer to `routes.get_list`.

```jsonc
{
  "type": "routes.list",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "selected": "harbour-loop",       // string | null, null is a free ride
    "routes": [                       // in the order to show them
      {
        "id": "harbour-loop",         // opaque
        "name": "Harbour Loop",
        "description": "Twice over the bridge.",  // string | null
        "source": "standard",         // see below
        "total_distance_m": 120.0,    // of one lap, on a loop
        "is_loop": true,
        "biome": "countryside",       // as in `route.loaded`
        "chosen_biome": null,         // the rider's choice; null: automatic
        "climbing_m": 0.6,            // everything that goes up, per lap
        "steepest_pct": 2.0,          // steepest 100 m uphill, 0 if there is none
        "profile": [12.0, 12.0, 12.6, 12.6, 12.0]  // elevations in metres, evenly spaced from start to end
      },
      {
        "id": "own:sunday-1f0c44ab",
        "name": "Sunday",
        "description": null,
        "source": "own",
        "total_distance_m": 48210.5,
        "is_loop": false,
        "biome": "outback",
        "chosen_biome": "outback",
        "climbing_m": 512.3,
        "steepest_pct": 8.4,
        "profile": [310.0, 355.5, 420.1, 398.0, 344.2]
      }
    ]
  }
}
```

| `source`   | Meaning                                                             |
| ---------- | ------------------------------------------------------------------- |
| `standard` | Ships with FreeWheel                                                |
| `own`      | Added by the rider. The only ones that can be removed               |
| `given`    | Named when the backend was started (`--route`), on offer until it stops |

A free ride can always be chosen and isn't in `routes`. `profile` has 120 values
today, about 700 bytes; don't rely on the number. Files that can't be ridden are
left out.

### `routes.get_list` — C→B

Looks through the files again, for those that were added or removed by hand. The
answer is `routes.list`, to every client.

```jsonc
{
  "type": "routes.get_list",
  "v": 1,
  "ts": 1714982400000,
  "data": {}
}
```

### `routes.select` — C→B

Chooses what to ride next. The answer is `route.loaded` and `routes.list`, to
every client. Choosing what is already chosen moves nobody and only gets
`routes.list`.

```jsonc
{
  "type": "routes.select",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "route_id": "harbour-loop"   // or null for a free ride; not optional
  }
}
```

An `error` of code `not_ready` means that everything stayed as it was: a ride is
on, or the route isn't there any more. A `routes.list` follows, because the
one the client chose from may be out of date. The same goes for `routes.remove`.

### `routes.add` — C→B

Adds a GPX file to the rider's own routes. It isn't selected by that.

```jsonc
{
  "type": "routes.add",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "file_name": "sunday.gpx",         // what the rider calls it; only a hint
    "content": "PGdweD48L2dweD4=",     // base64 of the file, unchanged
    "biome": null                      // optional: as in `routes.set_biome`
  }
}
```

- **At most 10 MiB**, before base64. Check the size before sending: a message
  over 14 MiB ends the connection.
- The first track in the file is used, or its first route if there is no track.
  It has to be 100 m to 300 km long.
- An `error` of code `not_ready` says in `message`, for the rider, what is wrong
  with the file. `internal` means it couldn't be written.

### `routes.added` — B→C

The answer to `routes.add`, to the client that asked. `routes.list` has gone to
every client just before.

```jsonc
{
  "type": "routes.added",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "route_id": "own:sunday-1f0c44ab",
    "already_there": false   // the same file was added before; nothing changed
  }
}
```

### `routes.remove` — C→B

Deletes one of the rider's own routes, for good. If it was selected, the first
standard route is selected instead. Rides on it keep everything they have. The
answer is `routes.list`, to every client.

```jsonc
{
  "type": "routes.remove",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "route_id": "own:sunday-1f0c44ab"
  }
}
```

An `error` of code `not_ready` means that it isn't one of the rider's own, isn't
there any more, or is being ridden.

### `routes.set_biome` — C→B

Chooses what the land looks like along a route, any of them. The choice is kept
with the route by the backend, so it is the same for every client and after a
restart, except for a `given` route.

```jsonc
{
  "type": "routes.set_biome",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "route_id": "own:sunday-1f0c44ab",
    "biome": "outback"   // or null for automatic; not optional
  }
}
```

- **Automatic** is what the file names, or else a guess from the heights, see
  `route.loaded`. The guess is never `"outback"` or `"coast"`.
- The answer is `routes.list`, to every client. For the selected route
  `route.loaded` comes first, if its landscape has changed by this.
- During a ride, paused or not, it is refused with `not_ready` for the route
  being ridden. Others can be changed.

### `workouts.*` — choosing a workout

A workout is a plan of segments, each with a power to hold as a share of the
rider's FTP. The backend brings some, keeps the `.zwo` files a rider adds, and
takes the ride through the chosen one: it sets the trainer's target, second by
second, so a client only shows what is going on.

- **Between rides one can be chosen, for all clients, for the next ride.** It
  goes with any route and with a free ride. During a ride, paused or not,
  `workouts.select` is refused with `not_ready`. Nothing is chosen when the
  backend starts and after every ride.
- **It starts with the ride** and needs the rider's FTP, in `session.start`. Its
  clock is `session_elapsed_s`, so it stands still in a pause.
- **It ends** when its last segment is over, when the rider leaves it
  (`workouts.leave`), or with the ride. In the first two cases the ride goes on, in
  `sim`.
- **While a segment has a target**, `trainer.state` says `erg`, and
  `control.shift` makes the whole workout harder or easier instead of the one
  target: 2 % a step, from 50 to 150 %. In a free segment the trainer follows the
  road and `control.shift` changes gears.
- **During a workout `erg` is refused** (`control.set_resistance`, with
  `not_ready`); leave the workout first. `sim` is accepted and sets the gradient of a
  free ride, but the workout's target stays.
- **Without a trainer that obeys** the workout runs all the same, as something to
  follow by hand. If the trainer refuses a target, every client gets an `error` of
  code `not_ready` and `ref_type` `control.set_resistance`, once a ride, and the
  trainer follows the road until there is another target.

### `workouts.list` — B→C

Everything there is to choose from. Sent to each client right after it connects (if
the backend has just started and is still reading files, a little later), to all of
them when it changes, and in answer to `workouts.get_list`. What is chosen is in
`workout.state`.

```jsonc
{
  "type": "workouts.list",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "workouts": [                     // in the order to show them
      {
        "id": "short-and-sharp",      // opaque
        "name": "Short and Sharp",
        "description": "Quick bursts.",  // string | null
        "source": "standard",         // "standard" or "own"; only own ones can be removed
        "duration_s": 630,
        "segments": [
          {
            "kind": "ramp",           // see below
            "duration_s": 300,
            "start": 0.4,             // power at its beginning, 1 is FTP; null if free
            "end": 0.7,               // and at its end; the same as `start` if steady
            "cadence_rpm": 90,        // int | null, a suggestion
            "notes": [                // to show for a while from `at_s` into the segment
              { "at_s": 0, "text": "Easy to begin with." }
            ],
            "rep": null,
            "reps": null
          },
          {
            "kind": "steady",
            "duration_s": 30,
            "start": 1.2,
            "end": 1.2,
            "cadence_rpm": null,
            "notes": [],
            "rep": 1,                 // int | null, which of the repeated efforts it is
            "reps": 8                 // int | null, of how many
          },
          {
            "kind": "free",
            "duration_s": 300,
            "start": null,
            "end": null,
            "cadence_rpm": null,
            "notes": [],
            "rep": null,
            "reps": null
          }
        ]
      }
    ]
  }
}
```

| `kind`   | Meaning                                                                |
| -------- | ---------------------------------------------------------------------- |
| `steady` | One power                                                              |
| `ramp`   | From `start` to `end`, in steps of about 5 W, at least 5 s apart       |
| `free`   | The rider's own business: the trainer follows the road, with gears     |

Intervals are in there one by one, as steady segments. A workout has at most 500
segments and 12 hours. Files that can't be ridden are left out.

### `workouts.get_list` — C→B

Looks through the files again, for those that were added or removed by hand. The
answer is `workouts.list`, to every client.

```jsonc
{
  "type": "workouts.get_list",
  "v": 1,
  "ts": 1714982400000,
  "data": {}
}
```

### `workouts.select` — C→B

Chooses the workout for the next ride. The answer is `workout.state`, to every
client, unless it was chosen already.

```jsonc
{
  "type": "workouts.select",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "workout_id": "short-and-sharp"   // or null for none; not optional
  }
}
```

An `error` of code `not_ready` means that everything stayed as it was: a ride is
on, or the workout isn't there any more. A `workouts.list` follows, as for routes.

### `workouts.add` — C→B

Adds a `.zwo` file to the rider's own workouts. It isn't chosen by that.

```jsonc
{
  "type": "workouts.add",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "file_name": "tuesday.zwo",                 // what the rider calls it; only a hint
    "content": "PHdvcmtvdXRfZmlsZS8+"           // base64 of the file, unchanged
  }
}
```

- **At most 1 MiB**, before base64.
- It has to be for cycling and measured in time.
- An `error` of code `not_ready` says in `message`, for the rider, what is wrong
  with the file. `internal` means it couldn't be written.

### `workouts.added` — B→C

The answer to `workouts.add`, to the client that asked. `workouts.list` has gone to
every client just before.

```jsonc
{
  "type": "workouts.added",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "workout_id": "own:tuesday-1f0c44ab",
    "already_there": false   // the same file was added before; nothing changed
  }
}
```

### `workouts.remove` — C→B

Deletes one of the rider's own workouts, for good. If it was chosen, none is
afterwards. The answer is `workouts.list`, to every client.

```jsonc
{
  "type": "workouts.remove",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "workout_id": "own:tuesday-1f0c44ab"
  }
}
```

An `error` of code `not_ready` means that it isn't one of the rider's own, isn't
there any more, or is being ridden.

### `profiles.*` — who is riding

A profile is what the bridge keeps for one rider: their name and their settings.
The bridge doesn't know who is active; each client remembers that itself and says
it with `session.start`. The rides that follow carry the rider. `telemetry.state`
has the `profile_id` of whoever is riding.

A backend that has never sent a `profiles.list` doesn't know profiles, and a client
mustn't send it any `profiles.*` message or `profile_id`.

### `profiles.list` — B→C

All riders, in the order in which they were added. Sent on connect, and to every
client after every `profiles.*` command, also after one that was refused. It isn't
sent if the file of the riders can't be read.

```jsonc
{
  "type": "profiles.list",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "profiles": [
      {
        "id": "1f0c44ab",
        "name": "Anna",           // 1 to 40 characters, no two the same but for upper and lower case
        "rider_mass_kg": 61.5,    // 25 to 250
        "bike_mass_kg": 7.5,      // 3 to 40
        "ftp_w": 210,             // int, 50 to 600
        "height_cm": 168,         // int, 140 to 210, for the figure on the road
        "kit": "green",           // string | null, a name that only clients understand
        "auto_pause": true,       // pause when they stop pedalling
        "trainer_difficulty_pct": 100, // int, 0 to 100, how much of the hills they feel
        "ghost": "best"           // "off", "best" or a `ride_id` of ghosts.list
      }
    ]
  }
}
```

The last three are for the backend itself. It goes by those of whoever is riding, from
`session.start` on, and by a change to them at once. Without a `profile_id` it goes by
the values above.

- **Auto-pause** comes after about ten seconds with neither cadence nor power, and
  not in the first ten seconds after `session.start` or `session.resume`. A rider the
  road carries isn't stopped: on a descent of 1 % or more, just before one, or
  faster than 30 km/h, in `erg` too. Only in a workout's segments with a target that
  makes no difference. A trainer that says nothing at all doesn't pause the ride.
- **It is a pause like any other**, with `auto_paused` true in `telemetry.state`: the
  trainer is flat and a workout waits. Only this one ends by itself, after a second of
  pedalling. `session.resume` ends it at once, `session.pause` turns it into the
  rider's own, which stays.
- **The difficulty only changes what the trainer is told**, in `sim` on a course.
  `gradient_pct`, speed and recording don't know of it. A gradient that a client has
  set in a free ride, `erg` and a workout's targets aren't scaled.

- **The ghost** is the earlier ride that rides along, see `ghost.loaded`. A ride that is gone,
  or was ridden on another road, counts as `best`.

The list is empty until a client adds the first rider. It should do so with the
settings it already has.

### `profiles.get_list` — C→B

Asks for `profiles.list`.

```jsonc
{
  "type": "profiles.get_list",
  "v": 1,
  "ts": 1714982400000,
  "data": {}
}
```

### `profiles.add` — C→B

Adds a rider, at most 50. `data` is a profile without `id`. All but the `name` can be
left out; the bridge then assumes 75 kg, 8 kg, 200 W, 180 cm, no kit,
auto-pause and all of the hills. The client that
asked also gets a `profiles.added` after the list.

```jsonc
{
  "type": "profiles.add",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "name": "Anna",
    "rider_mass_kg": 61.5,
    "bike_mass_kg": 7.5,
    "ftp_w": 210,
    "height_cm": 168,
    "kit": "green"
  }
}
```

### `profiles.added` — B→C

```jsonc
{
  "type": "profiles.added",
  "v": 1,
  "ts": 1714982400000,
  "data": { "profile_id": "1f0c44ab" }
}
```

### `profiles.change` — C→B

Changes what it names and leaves the rest, so that two clients can change different
settings of a rider at once.

```jsonc
{
  "type": "profiles.change",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "profile_id": "1f0c44ab",
    "ftp_w": 220
  }
}
```

### `profiles.remove` — C→B

Deletes a rider's name and settings, for good. Their rides stay.

```jsonc
{
  "type": "profiles.remove",
  "v": 1,
  "ts": 1714982400000,
  "data": { "profile_id": "1f0c44ab" }
}
```

For all of these, an `error` of code `not_ready` means that the rider isn't there any
more, that the name is taken, that there are 50 already, or that it is the last rider
or the one riding, who can't be removed.

### `workout.state` — B→C

Where the workout is. Sent to each client right after it connects (after
`workouts.list`), and to all of them whenever something in it changes: once a
second while one is running, and at once after a skip or a shift. It always comes
before the `trainer.state` with the same target, so a client can tell a workout's
target from one the rider has set.

```jsonc
{
  "type": "workout.state",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "state": "running",               // see below
    "workout_id": "short-and-sharp",  // string | null, null only if the state is none
    "ftp_w": 230,                     // int | null, from session.start; null before
    "intensity_pct": 104,             // what every target is scaled by
    "segment": 1,                     // from 0. This and the rest are null unless running
    "target_w": 287,                  // int | null, null in a free segment
    "segment_left_s": 12,             // whole seconds, rounded up
    "workout_left_s": 312,
    "next_target_w": null             // int | null, what the next segment begins with;
                                      // null if that is a free one or there is none
  }
}
```

| `state`    | Meaning                                                       |
| ---------- | ------------------------------------------------------------- |
| `none`     | No workout                                                    |
| `chosen`   | Starts with the next ride                                     |
| `running`  | Also while the ride is paused                                 |
| `finished` | Ridden to its end, and the ride goes on                       |
| `left`     | Left before its end, and the ride goes on                     |

Targets are what the trainer is told, within its limits. A client that connects in
the middle of a workout has everything it needs in this and `workouts.list`.

### `efforts.state` — B→C

The climbs and laps of the ride: what is being timed, what has just ended and the times to
beat. An effort is one go at a climb or at a lap (at the whole route, if it isn't a loop),
from its first metre to its last. Sent to each client right after it connects (after
`workout.state`), and to all of them whenever something in it changes. In a free ride, and
without a ride, everything in it is empty.

```jsonc
{
  "type": "efforts.state",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "under_way": [                // in the order they began
      {
        "kind": "lap",            // "climb" | "lap"
        "climb": null,            // int | null: which of `climbs` in route.loaded, from 0
        "name": "Lap 2",
        "lap": 2,                 // from 1
        "started_at_s": 912.4,    // riding time: the time so far is
                                  // session_elapsed_s in telemetry.state, less this
        "behind_s": -4,           // int | null: seconds behind the best time, below 0 ahead
        "paused": false           // there was a pause in it
      },
      {
        "kind": "climb",
        "climb": 0,
        "name": "The climb",
        "lap": 2,
        "started_at_s": 1201.0,
        "behind_s": null,         // no best time yet, or only just begun
        "paused": true            // as a climb, it can't be a record any more
      }
    ],
    "finished": [                 // those that ended in the last 20 s of riding, oldest first
      {
        "kind": "climb",
        "name": "Climb 2",
        "lap": 1,
        "start_m": 3650.0,        // on the route
        "length_m": 820.0,
        "started_at_s": 700.2,
        "time_s": 205.31,
        "paused": false,
        "counts": true,           // false: a pause has cost it the chance of a record
        "best_s": 211.94,         // float | null: the time to beat back then
        "is_record": true         // faster than that, or the first that counts
      }
    ],
    "climb_bests_s": [null, 205.31],  // float | null for each of `climbs`
    "lap_best_s": 911.8           // float | null
  }
}
```

- The bests are those of the rider named in `session.start`, on the same road, this ride
  included. Without a `profile_id` there are times, but no bests and no records.
- **Pauses.** Times are riding time, so a pause, by hand or automatic, doesn't show in them.
  A climb with one in it is no record. A lap still counts if its stops add up to no more
  than a tenth of its time.
- Whoever is put into the middle of a climb or a lap, or jumps out of it, has no effort there.
- `behind_s` is worked out from the times along the way of the best effort. It changes at
  most by whole seconds and doesn't flicker between two of them.
- A simulated rider's rides never count among real ones. A backend that simulates goes by
  simulated rides alone, so all of this can be tried there.

### `records.list` — B→C

The best lap of every rider on every route on offer, or the best time from one end to the
other if it isn't a loop. Sent to each client right after it connects (after
`profiles.list`), and to all of them after a ride and when the routes change. It may come a
little later for the first client, if there are many rides to read.

```jsonc
{
  "type": "records.list",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "laps": [
      { "route_id": "harbour-loop", "profile_id": "1f0c44ab", "time_s": 911.8 }
    ]
  }
}
```

There is no store of records: they are looked up among the saved rides, so a ride that is
deleted takes its records along. Rides from before version 0.1.2 have none.

### `ghosts.list` — B→C

The earlier rides on the selected route that can ride along as a ghost: those of real riders,
or only those of simulated ones from a backend that simulates. Sent to each client after it
connects, and to all of them after a ride and when the routes change. It isn't sent in a free
ride. Reading many rides takes a moment, so it may come a little later than what caused it.

```jsonc
{
  "type": "ghosts.list",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "route_id": "harbour-loop",
    "rides": [                    // of each rider the best one, then the newest, 100 at most
      {
        "ride_id": "2026-12-27_18-30-00_anna",
        "profile_id": "1f0c44ab",
        "started_at": "2026-12-27T18:30:00+01:00",
        "duration_s": 1830.4,     // riding time
        "distance_m": 10240.5,
        "lap_s": 911.8,           // float | null: its first lap, or the whole route if that
                                  // isn't a loop; null if not finished, or if it doesn't count
        "best": true              // the one that "best" stands for
      }
    ]
  }
}
```

The best ride is the one with the fastest first lap. As long as there is none with a lap that
counts, it is the one that got furthest. Rides of less than 500 m without a lap aren't listed,
nor are those from before version 0.1.2: nothing says which road they were ridden on.

### `ghost.loaded` — B→C

The ghost of the ride in progress, second by second. Sent to all clients once, shortly after
`session.start`, and to each client that connects during the ride. Without a ghost it isn't
sent. Which ride it is depends on the `ghost` of the rider's profile; if that changes during
the ride, the message comes again, with `ghost` null if there is none any more.

```jsonc
{
  "type": "ghost.loaded",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "for_ride": "2026-12-29_19-02-11_anna", // the ride in progress
    "ghost": {                    // object | null
      "ride_id": "2026-12-27_18-30-00_anna",
      "started_at": "2026-12-27T18:30:00+01:00",
      // One value for each second of riding time, from 0 on. All three are equally long.
      "distance_m": [0.0, 1.12, 3.4],  // since the start of the ride; never falls
      "cadence_rpm": [0, 62, 71],
      "power_w": [0, 180, 204]
    }
  }
}
```

- **The client places it**, at `session_elapsed_s` of `telemetry.state`. That is riding time on
  both sides, so a pause then or now makes no difference, or rather stops both.
- **It belongs to `for_ride`.** While `ride_id` in `telemetry.state` is another one, or null,
  there is no ghost.
- `distance_m` counts on over the laps, like that of `telemetry.state`.
- It takes about 16 bytes for every second: 230 KB for a ride of four hours.

### `workouts.skip` — C→B

On to the next segment. Skipping the last one finishes the workout.

```jsonc
{
  "type": "workouts.skip",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "segment": 3   // the one to leave
  }
}
```

If that isn't the current segment any more, nothing happens, and it isn't an
`error`: two presses at once skip one segment, not two.

### `workouts.leave` — C→B

Ride on without the workout. It can't be taken up again in this ride. Without one
nothing happens.

```jsonc
{
  "type": "workouts.leave",
  "v": 1,
  "ts": 1714982400000,
  "data": {}
}
```

### `sensor.discovered` — B→C

Every device the backend knows about: the ones it keeps connected, and the ones
a scan has found. Sent to each client right after it connects (after
`route.loaded`, before its first `telemetry.state`), and again whenever
something in it changes, at most a few times a second. The list is a
**complete snapshot**, not a diff — easier to render, easier to debug.

```jsonc
{
  "type": "sensor.discovered",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "scanning": true,                 // a scan is running, see control.start_scan
    "remembered": true,               // choices are saved and survive a restart of the backend
    "devices": [
      {
        "id": "AA:BB:CC:DD:EE:FF",   // BLE MAC on Linux/Win; UUID on macOS
        "name": "Wahoo KICKR ABC1",
        "kind": "trainer",            // one of: trainer, power_meter, heart_rate, cadence, speed, unknown
        "rssi": -54,                  // int dBm, or null if unknown
        "connected": false,           // same as state == "connected"
        "services": ["ftms", "cycling_power", "cycling_speed_cadence"],  // human-readable BLE service tags
        "state": "available",         // see below
        "error": null,
        "roles": ["trainer", "power_meter", "cadence"],  // what it can be connected as
        "active_roles": [],           // what it is used as; empty for "available"
        "measures": [],               // since it connected: any of power, cadence, heart_rate
        "quiet": false,               // connected, but nothing has arrived for 10 s
        "note": null                  // string | null, worth knowing for the rider
      },
      {
        "id": "11:22:33:44:55:66",
        "name": "Polar H10 12345",
        "kind": "heart_rate",
        "rssi": -67,
        "connected": true,
        "services": ["heart_rate"],
        "state": "connected",
        "error": null,
        "roles": ["heart_rate"],
        "active_roles": ["heart_rate"]
      },
      {
        "id": "22:33:44:55:66:77",
        "name": "Cadence pod",
        "kind": "cadence",
        "rssi": null,
        "connected": false,
        "services": ["cycling_speed_cadence"],
        "state": "failed",
        "error": {
          "reason": "not_found",
          "message": "The device doesn't answer. Wake it up (pedal, or put the strap on) and bring it closer. Many devices connect to one app at a time, so close all others that use it, also on your phone."
        },
        "roles": ["cadence"],
        "active_roles": ["cadence"]
      }
    ]
  }
}
```

| `state`        | Meaning                                                             |
| -------------- | ------------------------------------------------------------------- |
| `available`    | Found by a scan, not in use                                         |
| `connecting`   | First attempt to connect; can take half a minute                    |
| `connected`    | Delivering data. `error` is set if it lacks one of its active roles |
| `reconnecting` | The connection was lost; the backend is getting it back             |
| `failed`       | The last attempt failed for the reason in `error`                   |

In every state but `available` the backend **keeps trying by itself**, at
growing intervals of up to 30 s. A client never has to retry, but it can send
`control.connect_device` again to retry at once.

`error.message` is for the rider. `error.reason` is for code, one of:
`bluetooth_off`, `bluetooth_denied` (no permission), `bluetooth_unavailable`,
`not_found`, `unsupported` (lacks what the role needs), `connection_failed`.
`error` can also be set while `reconnecting`.

During a scan, an unused device disappears from the list after 15 s of silence.
After the scan the list stays as it was, so devices can be picked in peace, but
an `available` device may no longer be there. `rssi` is the last value seen; it
isn't updated for connected devices, which stop advertising.

`services` and `roles` come from the advertisement at first, which can be
incomplete, and are corrected once the device has been connected.

`roles` is what a device offers, `measures` what has arrived: a trainer may offer no
cadence, and a power meter may bring one along. `measures`, `quiet` and `note` were
added later; a client that misses them assumes an empty list, false and null.

`remembered` is false when the backend runs on simulated devices or a fixed
devices file, or can't write its own file: choices then last until it stops.

### `trainer.state` — B→C

What the trainer is being told to do, so that a client can show it instead of
guessing from what it last asked for. Sent to each client right after it
connects (after `sensor.discovered`), and to all of them whenever something in
it changes, within 50 ms.

```jsonc
{
  "type": "trainer.state",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "controllable": true,        // a trainer is connected and obeys
    "mode": "erg",               // "sim" or "erg", see control.set_resistance
    "erg_watts": 900,            // int | null, the target asked for; null in sim
    "erg_applied_watts": 800,    // int | null, what the trainer was told after limiting it; null in sim
    "erg_min_watts": 0,          // int | null, the trainer's range; null if it doesn't say
    "erg_max_watts": 800,
    "gear": 12,                  // 1 (easiest) to gear_count
    "gear_count": 24,
    "gear_ratio": 2.4,           // chainring / sprocket
    "model": "D500V2",           // string | null, what the trainer says it is; null while not controllable
    "firmware": "1.06",          // string | null
    "control": "granted",        // none, asking, granted, blocked or unsupported
    "road": "gradient",          // gradient, level or none; null while not controllable
    "holds_power": true,         // bool | null, whether ERG is possible; null while not controllable
    "problem": null              // string | null, for the rider
  }
}
```

- **`mode` and `erg_watts` are what is in force.** After an `erg` request they
  change when the trainer has acknowledged it, which is the confirmation that
  `control.set_resistance` doesn't send. They stay if the trainer refuses, and
  the client that asked gets an `error`.
- `erg_applied_watts` differs from `erg_watts` when the target lies outside the
  trainer's range.
- **Trainers differ in what they can be told.** `control` is `unsupported` for one that
  only measures, and `blocked` for one that refuses, most likely because another app
  controls it; the backend keeps asking. `road` is how hills are felt: as a gradient,
  roughly as a resistance level, or not at all, and then gears change nothing either.
  `holds_power` false means that ERG is refused and that the rider holds the targets of a
  workout. Both can change when the trainer turns a request down. `problem` explains
  what is missing. A client that misses these four assumes that a controllable trainer
  can do everything.
- With `controllable` false, `mode`, target and gear are kept and take effect
  as soon as a trainer is there. An `erg` request is refused meanwhile.
- **Gears are virtual.** They change what the rider feels in `sim`, not the
  ride: speed still follows from power alone, and `gradient_pct` in
  `telemetry.state` is still the road's. In the middle gear, where every ride
  starts, the trainer simulates exactly the road's gradient. Without a ride the
  gear is always the middle one. In ERG the gear is
  kept but has no effect. It also changes without a `control.shift`: by the
  handlebar remote, or by the simulated rider, who shifts for themselves.

### `control.shift` — C→B

Harder or easier, by some steps. What a shift does depends on the mode, so that
a client can bind it to a pair of keys without knowing the mode:

- in `sim` it changes the virtual gear by `steps`;
- in `erg`, where the trainer holds the power whatever the gear, it moves the
  target by 5 W per step. That can fail like `control.set_resistance`, with an
  `error` of `ref_type` `control.shift`;
- while a workout has a target, it scales the whole workout by 2 % per step,
  see `workouts.*`. That shows in `workout.state`.

```jsonc
{
  "type": "control.shift",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "steps": 1   // -30 to 30; positive is a bigger gear, i.e. harder
  }
}
```

The answer is `trainer.state`. Shifting beyond the first or last gear, or
beyond the trainer's ERG range, stops there and isn't an error, and neither is
shifting without a ride, which does nothing: if nothing
changes, no message comes. Several shifts in quick succession add up; the
trainer gets the result, at most every 150 ms.

### `remote.state` — B→C

Whether the bridge is connected to a handlebar remote, through the
[BikeControl](BIKECONTROL.md) app. Sent to each client right after it connects
(after `trainer.state`), and to all of them when it changes.

```jsonc
{
  "type": "remote.state",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "state": "connected",    // "connected", "searching", or "off" (started without)
    "name": "BikeControl"    // string | null, what it calls itself; null unless connected
  }
}
```

### `remote.button` — B→C

A button was pressed on the remote that only means something on a screen. Each
press is one message. Only `steer_left` and `steer_right` also say when they are let go,
with `pressed: false`, even if the remote disappears meanwhile. A remote that can't be held
sends both at once.

```jsonc
{
  "type": "remote.button",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "button": "select",  // one of: up, down, left, right, select, back, menu, steer_left, steer_right
    "pressed": true      // false: let go. Left out by older bridges: true
  }
}
```

Buttons for shifting, pausing and changing the mode never come this way. The
bridge acts on them itself, once however many clients there are and even if the
rider's browser is in the background, and the result shows in `trainer.state`
and `telemetry.state`. If one fails, every client gets the `error`, with
`ref_type` `control.set_resistance`.

### `app.state` — B→C

Sent by a bridge that runs as an app, which has no terminal to say these things in.
Only windows of the page that the app itself serves get it: right after they connect
(after `remote.state`), and when it changes.

```jsonc
{
  "type": "app.state",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "version": "0.1.0",
    "log_file": "/home/ada/.local/state/freewheel/freewheel.log",  // string | null, for reports
    "problem": {                      // null: nothing known to be wrong
      "reason": "bluetooth_off",      // "bluetooth_off", "bluetooth_denied" or "bluetooth_unavailable"
      "message": "Bluetooth is turned off. Turn it on in the system settings."
    },
    "closing": false                  // true: the last message, the app is about to end
  }
}
```

`problem` is about this computer, not about one device. The bridge looks again every
few seconds while no ride is on. With `closing`, a ride that was on has been saved, and
its `session.summary` came before. It also comes without an `app.quit`: the app has a small
window of its own that can quit it, and it quits by itself when nobody is there any more.

### `app.quit` — C→B

Ends the app: a ride is saved, the trainer let go of. Accepted only from windows that
got `app.state`.

```jsonc
{
  "type": "app.quit",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "end_ride": false    // optional, false by default: whether to quit even if a ride is on
  }
}
```

Answered by an `app.state` with `closing`, after which the connection ends. Refused with
code `not_ready` if a ride is on and `end_ride` isn't true, so that a client can ask
first; if it comes from somewhere else; and if the bridge isn't an app.

### `control.start_scan` — C→B

Starts looking for devices, for `duration_s` seconds (more than 0, at most 120,
30 by default). Meant for a pairing screen: scanning costs radio time that
connected sensors need, so the backend only does it on request. If a scan is
already running, its remaining time is set to `duration_s`.

```jsonc
{
  "type": "control.start_scan",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "duration_s": 30   // optional
  }
}
```

There is one scan, shared by all clients. It ends when its time is up, when any
client sends `control.stop_scan`, or when the last client disconnects. Its state
is `scanning` in `sensor.discovered`. If it can't start, for example because
Bluetooth is off, the reply is an `error` of code `not_ready` with the reason.

### `control.stop_scan` — C→B

Ends the scan. Does nothing if there is none.

```jsonc
{
  "type": "control.stop_scan",
  "v": 1,
  "ts": 1714982400000,
  "data": {}
}
```

### `control.set_resistance` — C→B

Tells the trainer how to resist. Exactly one of `gradient_pct` or `erg_watts`
must be present (discriminated by `mode`).

`sim` means "resist like the road does". In a free ride the client is the one
who says how steep that is, with `gradient_pct`. **With a route loaded the road
decides**: the message is valid and still selects simulation mode, but its
`gradient_pct` is not used, because it would be overwritten by the course a
moment later. This is not an `error`; the gradient in force is always the one
in `telemetry.state`. A client that wants to control the gradient has to select
a free ride first (`routes.select`).

**The trainer only follows during a ride.** While `session_state` is
`not_started` it is flat, in `sim` and in the middle gear, whatever the road or a
client says. A gradient sent then still applies to `telemetry.state` and is felt
once a ride starts; `erg` is refused. While `paused` the trainer is flat as well,
but mode, target and gear are kept, can be changed, and are felt on
`session.resume`. `trainer.state` shows them throughout the pause.

**The last message wins.** Every ride starts in simulation mode. An `erg`
message makes the trainer hold that power until a newer `erg` message changes
it, a `sim` message ends it, or the ride ends; pausing and disconnecting don't
end it.
During ERG, `gradient_pct` in `telemetry.state` keeps following the course but
isn't felt. Going back to `sim` applies whatever the gradient is by then.

**A workout goes first.** While one is running, `erg` is refused with
`not_ready`, and `trainer.state` shows the workout's targets. See `workouts.*`.

**`erg` can fail.** The backend replies with an `error` of code `not_ready`
(`ref_type` `control.set_resistance`) if no ride is on, if no controllable
trainer is connected, or if the trainer refuses or doesn't answer within a few seconds; `message`
says which. The previous mode then stays in effect. A target sent during a pause
only reaches the trainer on resuming; if the trainer refuses it then, it goes back
to `sim`, which `trainer.state` shows. On success `trainer.state`
shows the new target; a request that a newer one replaced gets no reply. Watts
outside the range the trainer reports are limited to that range, which is not
an error but visible in `erg_applied_watts`.

**`sim` can't fail.** Without a trainer the gradient still applies to the
simulated ride. The trainer gets changes of 0.1 % or more, at most twice a
second, so a client may send gradients as often as it likes.

```jsonc
// Simulation mode — backend translates gradient to trainer resistance via FTMS
{
  "type": "control.set_resistance",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "mode": "sim",
    "gradient_pct": 4.5
  }
}
```

```jsonc
// ERG mode — trainer holds a target wattage regardless of cadence
{
  "type": "control.set_resistance",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "mode": "erg",
    "erg_watts": 220
  }
}
```

### `control.connect_device` — C→B

Asks the backend to (re)connect to a specific discovered device. The `id`
matches one previously seen in `sensor.discovered`.

```jsonc
{
  "type": "control.connect_device",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "id": "AA:BB:CC:DD:EE:FF",
    "role": "trainer"   // one of: trainer, power_meter, heart_rate, cadence, speed
  }
}
```

The backend responds by emitting an updated `sensor.discovered`, in which the
device goes through `connecting` to `connected` or `failed`. An `error` of code
`not_ready` means the request itself was turned down: the `id` is unknown, or
`role` is not among the device's `roles`. No device can be a `speed` sensor
today, because speed is simulated.

- **One device per role.** Connecting a device takes the role away from the
  device that had it, which is disconnected if that was its only one. This is
  also how trainers are swapped: exactly one is controlled, the one in role
  `trainer`.
- **Several roles per device** are fine: send one message per role. Adding one
  interrupts the device's data for a moment, because it reconnects.
- **The choice is kept**, see `remembered` in `sensor.discovered`. The backend
  reconnects the device by itself, also after a restart.
- For a role the device already has, this retries at once if it isn't
  connected.

### `control.disconnect_device` — C→B

Stops using a device, disconnects it and forgets it. With `role`, it only loses
that role and stays connected if it has others.

```jsonc
{
  "type": "control.disconnect_device",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "id": "AA:BB:CC:DD:EE:FF",
    "role": "trainer"   // optional; without it, all roles
  }
}
```

The device stays in `sensor.discovered` as `available` until a later scan
doesn't find it. Disconnecting a device that isn't in use does nothing; an
unknown `id` gets an `error` of code `not_ready`.

### `session.*` — the life of a ride

```
              session.start               session.pause
not_started ────────────────▶ riding ◀──────────────────▶ paused
     ▲                          │         session.resume     │
     └──────────────────────────┴────────────────────────────┘
          session.stop  (every client gets session.summary)
```

There is one ride, because there is one rider: all clients see and control the
same session, and commands apply in the order they arrive. The current state is
in every `telemetry.state` as `session_state`, so a client that connects late or
missed something is right again within 50 ms. Show that, not what your own
buttons last did.

| State         | The world                                         | Recording |
| ------------- | ------------------------------------------------- | --------- |
| `not_started` | Live: pedalling moves the rider. The trainer is flat, whatever the road | no |
| `riding`      | Live, from the start of the route                 | once a second |
| `paused`      | Frozen: `distance_m`, the route position and `session_elapsed_s` stand still and `speed_mps` is `0`. Power, cadence and heart rate stay live. The trainer is flat | no |

- **Asking for what is already so does nothing** and isn't an error: `pause`
  while paused, `resume` while riding. Two clients pressing "pause" at once
  agree with each other.
- **A command that doesn't fit the state is refused** with an `error` of code
  `not_ready` (`ref_type` names the command) and changes nothing: `pause`,
  `resume` or `stop` without a ride, which includes a second `stop`, and
  `start` during one, paused or not. `start` never replaces a ride, so nobody
  can lose one by accident; send `stop` first.
- **Commands get no reply on success.** The next `telemetry.state` shows the new
  state, and `stop` is followed by `session.summary`.
- **Disconnecting changes nothing.** The rider is still pedalling, so the ride
  and its recording go on, and any client can take over.
- Shutting the bridge down with Ctrl+C is a `stop` with `save: true`. If it
  crashes, it saves what was recorded when it next starts.

### `session.start` — C→B

Begin a new ride: back to the start of the route, `distance_m` and
`session_elapsed_s` from 0, in the middle gear, in simulation mode, and
recording. The trainer gets the road's gradient at once. The rider's speed
carries over.

If the ride can't be recorded (the folder isn't writable), the answer is an
`error` of code `internal` and the ride does **not** start.

```jsonc
{
  "type": "session.start",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "rider_mass_kg": 78.0,        // required for physics
    "bike_mass_kg": 8.5,
    "label": "Tuesday Z2",        // optional, free-form, used in the file name
    "ftp_w": 230,                 // optional, 30 to 1000, needed for a workout
    "profile_id": "1f0c44ab"      // optional, who is riding; see `profiles.*`
  }
}
```

If a workout is chosen, it starts with the ride, and `ftp_w` is what its targets
are shares of. Without `ftp_w` the answer is then an `error` of code `validation`,
and the ride doesn't start. A client that has never got a `workouts.list` talks to
a backend that doesn't know the field and mustn't send it.

`profile_id` says whose ride it is and with whose `auto_pause` and
`trainer_difficulty_pct`, no more: the masses and the FTP that count are the
ones in this message. The name of the file then has the rider's name before the label.
If there is no such rider, the answer is an `error` of code `validation`, and the ride
doesn't start.

### `session.pause` — C→B

Freeze the ride. The trainer goes flat, so that nobody has to hold a climb while
standing still. ERG mode, its target and the gear are kept for `session.resume`.

```jsonc
{
  "type": "session.pause",
  "v": 1,
  "ts": 1714982400000,
  "data": {}
}
```

### `session.resume` — C→B

Continue a paused ride where it was frozen: same position, same speed, and the
trainer back on the road's gradient or the ERG target.

This is its own message because the alternatives are traps. A second
`session.pause` as a toggle would let two clients that both want to pause
cancel each other out. `session.start` means "from zero" and requires the
masses; if it also meant "continue", a client that is wrong about the state
would get the opposite of what it asked for.

```jsonc
{
  "type": "session.resume",
  "v": 1,
  "ts": 1714982400000,
  "data": {}
}
```

### `session.stop` — C→B

End the ride, riding or paused, and save it. Everyone gets `session.summary`.
The trainer goes flat, ERG ends, and the gear is the middle one again.
The world is live again afterwards; `distance_m` counts on from where it was
until the next `session.start`.

```jsonc
{
  "type": "session.stop",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "save": true   // if false, the recording is discarded for good
  }
}
```

### `session.summary` — B→C

What came of a ride. Sent once, to every connected client, when it ends for
whatever reason, also when it is discarded.

```jsonc
{
  "type": "session.summary",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "label": "Tuesday Z2",        // string | null, from session.start
    "profile_id": "1f0c44ab",     // string | null, from session.start
    "rider_name": "Anna",         // string | null, what the rider was called then
    "duration_s": 3605.2,         // riding time, without pauses
    "distance_m": 31250.4,
    "avg_power_w": 204.7,         // over the riding time, coasting included
    "max_power_w": 612.0,
    "avg_hr_bpm": 142.3,          // float | null, null without a heart rate strap
    "avg_cadence_rpm": 87.1,      // float | null, while pedalling: coasting is left out
    "energy_kj": 738.0,           // mechanical work, not calories burned
    "elevation_gain_m": 310.5,    // float | null, null in a free ride
    "file_path": "/home/me/FreeWheel/rides/2026-12-27_18-30-00_tuesday-z2.fit",  // string | null, on the bridge's machine
    "save_error": null,           // string | null, why saving failed, for humans
    "ride_id": "2026-12-27_18-30-00_tuesday-z2",  // string | null, null unless the ride was saved
    "workout": {                  // object | null, null without one
      "name": "Short and Sharp",
      "ftp_w": 230,
      "intensity_pct": 104,       // at the end
      "completed": true,          // it got to its end, whatever was skipped on the way
      "skipped": 0,               // segments left before their end
      "held_pct": 91.5,           // float | null, share of the time on target; see below
      "parts": [                  // a segment each, those ridden for a second or more
        { "duration_s": 300.0, "target_w": 126.4, "power_w": 128.0 },  // averages
        { "duration_s": 30.0, "target_w": null, "power_w": 171.3 }     // a free one
      ],
      "suggested_ftp_w": null     // int | null, after a test; see below
    },
    "efforts": [                  // see efforts.state; empty in a free ride
      {
        "kind": "lap",
        "name": "Lap 1",
        "lap": 1,
        "start_m": 0.0,
        "length_m": 5210.0,
        "started_at_s": 0.0,
        "time_s": 911.8,
        "paused": true,
        "counts": true,           // a short stop doesn't cost a lap
        "best_s": null,
        "is_record": true
      }
    ]
  }
}
```

A target counts as held while the power, averaged over 5 seconds, is within 5 % or
10 W of it, whichever is more. The first 10 seconds of a segment aren't judged.

A test suggests an FTP after at least 5 minutes, unless parts of it were skipped.
The backend can't know why the rider stopped: the number is right if they couldn't
go on, and too low if they could have.

`file_path` is null when the ride was discarded or couldn't be saved; only in
the second case is there a `save_error`. The recording is then kept, and the
bridge tries again when it next starts.

It isn't repeated. A client that wasn't connected when the ride ended knows the
ride's `ride_id` from `telemetry.state` and finds its figures with
`rides.get_list`. If the ride isn't in that list, it was discarded or not saved.

### `rides.*` — saved rides, their files and pictures

A ride is named by its id, which is the name of its file without `.fit`. Ids
start with the date, so sorting them sorts the rides. Treat them as opaque
otherwise.

### `rides.get_list` — C→B

Asks for the newest saved rides. The answer, `rides.list`, goes to the client
that asked.

```jsonc
{
  "type": "rides.get_list",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "limit": 30,    // optional, 1 to 100, 30 by default
    "before": "2026-12-27_18-30-00_tuesday-z2",  // optional, only rides older than this one
    "profile_id": "1f0c44ab"  // optional, only the rides of this rider
  }
}
```

### `rides.list` — B→C

Newest first. Files in the rides folder that aren't rides are left out.

A ride from before there were profiles has no `profile_id`. It counts as a rider's if
its `label` is that rider's name, or one they had before, whatever the case.

```jsonc
{
  "type": "rides.list",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "rides": [
      {
        "id": "2026-12-27_18-30-00_tuesday-z2",
        "started_at": "2026-12-27T18:30:00+01:00",  // ISO 8601, in the bridge's time zone
        "label": "Tuesday Z2",       // string | null
        "profile_id": "1f0c44ab",    // string | null, may be of a rider who was removed
        "rider_name": "Anna",        // string | null, what the rider was called then
        "route_name": "Harbour Loop",  // string | null, null in a free ride and for older recordings
        "workout": null,             // object | null, as in session.summary
        "duration_s": 3605.2,        // this and the next seven as in session.summary, but
        "distance_m": 31250.4,       // rounded as the file has them (whole watts, for example)
        "avg_power_w": 205.0,
        "max_power_w": 612.0,
        "avg_hr_bpm": 142.0,         // float | null
        "avg_cadence_rpm": 87.0,     // float | null
        "energy_kj": 738.0,
        "elevation_gain_m": 311.0,   // float | null
        "file_path": "/home/me/FreeWheel/rides/2026-12-27_18-30-00_tuesday-z2.fit",
        "screenshots": [             // in the order they were taken
          {
            "moment": "start",
            "file_path": "/home/me/FreeWheel/rides/2026-12-27_18-30-00_tuesday-z2.start.jpg"
          }
        ],
        "efforts": []                // as in session.summary
      }
    ],
    "has_more": true,                // there are older ones: ask with `before`
    "before": null,                  // as in the request
    "profile_id": null               // as in the request
  }
}
```

### `rides.updated` — B→C

One ride, complete, in the same form as in `rides.list`. Sent to every client
after `session.summary` if the ride was saved, and whenever its
pictures change.

```jsonc
{
  "type": "rides.updated",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "id": "2026-12-27_18-30-00_tuesday-z2",
    "started_at": "2026-12-27T18:30:00+01:00",
    "label": "Tuesday Z2",
    "profile_id": "1f0c44ab",
    "rider_name": "Anna",
    "route_name": "Harbour Loop",
    "workout": {                     // of a ride that a crash cut short, only the name is right
      "name": "Easy Spin",
      "ftp_w": 230,
      "intensity_pct": 100,
      "completed": false,
      "skipped": 0,
      "held_pct": null,
      "parts": [],
      "suggested_ftp_w": null
    },
    "duration_s": 3605.2,
    "distance_m": 31250.4,
    "avg_power_w": 205.0,
    "max_power_w": 612.0,
    "avg_hr_bpm": 142.0,
    "avg_cadence_rpm": 87.0,
    "energy_kj": 738.0,
    "elevation_gain_m": 311.0,
    "file_path": "/home/me/FreeWheel/rides/2026-12-27_18-30-00_tuesday-z2.fit",
    "screenshots": [],
    "efforts": []
  }
}
```

### `rides.add_screenshot` — C→B

Keeps a picture with the ride in progress, next to its file. A client that
draws the ride takes them by itself. There is at most one per `moment`, and a
newer one replaces it, so several clients can do this at once. Discarding the
ride deletes them.

```jsonc
{
  "type": "rides.add_screenshot",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "ride_id": "2026-12-27_18-30-00_tuesday-z2",  // from telemetry.state
    "moment": "highest",       // one of: start, steepest, highest, top_speed, finish
    "image": "/9j/4AAQSkZJRgABAQ=="  // base64 of a JPEG (shortened here)
  }
}
```

- The JPEG may have at most 700 KiB and 4096 pixels per side. **A message over
  14 MiB ends the connection**, as for every message.
- The ride has to be the one in progress, or the last one, until a minute after
  it was saved: the finish is only known once the ride is over.
- No reply on success. Otherwise an `error` of code `not_ready` with the reason,
  or `internal` if the picture can't be written.

### `rides.set_label` — C→B

Gives a saved ride a name, or another one, or none with `null` or a blank text. Its id
and its files keep theirs. Every client gets `rides.updated`. A ride that is still on, or
isn't there, is refused with `not_ready`; name that one with `label` in `session.start`,
or later with this. A backend from before this message answers `unknown_type`.

```jsonc
{
  "type": "rides.set_label",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "ride_id": "2026-12-27_18-30-00_tuesday-z2",
    "label": "Tuesday Z2, with a headwind"  // string | null, at most 200 characters
  }
}
```

### `rides.get_screenshot` — C→B

Asks for one of the pictures listed in a ride's `screenshots`. For clients that
can't open `file_path`, because they run in a browser or on another machine.

```jsonc
{
  "type": "rides.get_screenshot",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "ride_id": "2026-12-27_18-30-00_tuesday-z2",
    "moment": "highest"
  }
}
```

### `rides.screenshot` — B→C

The answer to `rides.get_screenshot`, to the client that asked.

```jsonc
{
  "type": "rides.screenshot",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "ride_id": "2026-12-27_18-30-00_tuesday-z2",
    "moment": "highest",
    "image": "/9j/4AAQSkZJRgABAQ=="  // base64 of a JPEG (shortened here)
  }
}
```

### `rides.get_file` — C→B

Asks for the FIT file of a saved ride, any of them. For clients that can't open
`file_path`, because they run in a browser or on another machine.

```jsonc
{
  "type": "rides.get_file",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "ride_id": "2026-12-27_18-30-00_tuesday-z2"
  }
}
```

An `error` of code `not_ready` says why there is no file, in words for the
rider: it isn't in the rides folder (any more), can't be read, or is over
5 MiB. An older backend answers with `unknown_type`.

### `rides.file` — B→C

The answer to `rides.get_file`, to the client that asked: the file exactly as it
is on the disk.

```jsonc
{
  "type": "rides.file",
  "v": 1,
  "ts": 1714982400000,
  "data": {
    "ride_id": "2026-12-27_18-30-00_tuesday-z2",
    "file_name": "2026-12-27_18-30-00_tuesday-z2.fit",  // without a folder
    "content": "DhA0CAAAAAAuRklUAAA="  // base64 of a FIT file (shortened here)
  }
}
```

---

## Routing summary

| `type`                    | Direction | Cadence       | Notes                           | Implemented in the bridge today |
| ------------------------- | --------- | ------------- | ------------------------------- | ------------------------------- |
| `telemetry.state`         | B → C     | 20 Hz         | Hot path                        | Yes. `speed_mps` and `distance_m` are simulated by `physics/`; `route_position_m` and `gradient_pct` follow the route |
| `route.loaded`            | B → C     | on connect, on change | The course; not sent in a free ride | Yes                     |
| `routes.list`             | B → C     | on connect, event-driven | Snapshot, with the choice | Yes                          |
| `routes.added`            | B → C     | on request    | Only to the client that asked   | Yes                             |
| `workouts.list`           | B → C     | on connect, event-driven | Snapshot                 | Yes                             |
| `workouts.added`          | B → C     | on request    | Only to the client that asked   | Yes                             |
| `profiles.list`           | B → C     | on connect, event-driven | Snapshot                 | Yes                             |
| `profiles.added`          | B → C     | on request    | Only to the client that asked   | Yes                             |
| `workout.state`           | B → C     | on connect, event-driven | Once a second in a workout | Yes (not yet verified on hardware) |
| `efforts.state`           | B → C     | on connect, event-driven | Climbs and laps under way | Yes                          |
| `records.list`            | B → C     | on connect, event-driven | Best laps                | Yes                             |
| `ghosts.list`             | B → C     | on connect, event-driven | Rides that can be a ghost | Yes                          |
| `ghost.loaded`            | B → C     | once / ride, on connect | The ghost, second by second | Yes                         |
| `session.summary`         | B → C     | once / ride   | To every client                 | Yes                             |
| `sensor.discovered`       | B → C     | on connect, event-driven | Snapshot, not diff   | Yes (not yet verified on hardware) |
| `trainer.state`           | B → C     | on connect, event-driven | Mode, ERG target, gear | Yes (not yet verified on hardware) |
| `remote.state`            | B → C     | on connect, event-driven |                      | Yes (not yet verified with BikeControl) |
| `remote.button`           | B → C     | event-driven  | To every client                 | Yes (not yet verified with BikeControl) |
| `app.state`               | B → C     | on connect, event-driven | Only from an app, to its own page | Yes             |
| `rides.list`              | B → C     | on request    | To the client that asked        | Yes                             |
| `rides.updated`           | B → C     | event-driven  | One complete ride               | Yes                             |
| `rides.screenshot`        | B → C     | on request    | To the client that asked        | Yes                             |
| `rides.file`              | B → C     | on request    | To the client that asked, at most 5 MiB | Yes                     |
| `error`                   | both      | event-driven  | Reject / report                 | Yes                             |
| `control.set_resistance`  | C → B     | event-driven  | `sim` xor `erg`                 | Yes, for one FTMS trainer (not yet verified on hardware). `sim` sets `gradient_pct` only in a free ride |
| `control.shift`           | C → B     | event-driven  | Gear in `sim`, ±5 W in `erg`, ±2 % in a workout | Yes (not yet verified on hardware) |
| `control.start_scan`      | C → B     | event-driven  | Ends by itself                  | Yes (not yet verified on hardware) |
| `control.stop_scan`       | C → B     | event-driven  |                                 | Yes (not yet verified on hardware) |
| `control.connect_device`  | C → B     | event-driven  | Async ack via `sensor.discovered` | Yes (not yet verified on hardware) |
| `control.disconnect_device` | C → B   | event-driven  | Async ack via `sensor.discovered` | Yes (not yet verified on hardware) |
| `session.start`           | C → B     | once / ride   | Refused during a ride           | Yes. Rides are saved as FIT files |
| `session.pause`           | C → B     | event-driven  |                                 | Yes                             |
| `session.resume`          | C → B     | event-driven  |                                 | Yes                             |
| `session.stop`            | C → B     | once / ride   | Answered by `session.summary`   | Yes                             |
| `routes.get_list`         | C → B     | event-driven  | Answered by `routes.list`       | Yes                             |
| `routes.select`           | C → B     | event-driven  | Refused during a ride           | Yes                             |
| `routes.add`              | C → B     | event-driven  | A GPX file, at most 10 MiB      | Yes                             |
| `routes.remove`           | C → B     | event-driven  | Only the rider's own            | Yes                             |
| `routes.set_biome`        | C → B     | event-driven  | Landscape, kept with the route  | Yes                             |
| `workouts.get_list`       | C → B     | event-driven  | Answered by `workouts.list`     | Yes                             |
| `workouts.select`         | C → B     | event-driven  | Refused during a ride           | Yes                             |
| `workouts.add`            | C → B     | event-driven  | A `.zwo` file, at most 1 MiB    | Yes                             |
| `workouts.remove`         | C → B     | event-driven  | Only the rider's own            | Yes                             |
| `workouts.skip`           | C → B     | event-driven  | Names the segment to leave      | Yes                             |
| `workouts.leave`          | C → B     | event-driven  |                                 | Yes                             |
| `profiles.get_list`       | C → B     | event-driven  | Answered by `profiles.list`     | Yes                             |
| `profiles.add`            | C → B     | event-driven  | At most 50 riders               | Yes                             |
| `profiles.change`         | C → B     | event-driven  | Only what it names              | Yes                             |
| `profiles.remove`         | C → B     | event-driven  | Not the last, nor who is riding | Yes                             |
| `rides.get_list`          | C → B     | event-driven  | Answered by `rides.list`        | Yes                             |
| `rides.get_screenshot`    | C → B     | event-driven  | Answered by `rides.screenshot`  | Yes                             |
| `rides.get_file`          | C → B     | event-driven  | Answered by `rides.file`        | Yes                             |
| `rides.set_label`         | C → B     | event-driven  | Saved rides only                | Yes                             |
| `rides.add_screenshot`    | C → B     | a few / ride  | At most 5 per ride, 700 KiB each | Yes                            |
| `app.quit`                | C → B     | once          | Only from an app's own page     | Yes                             |

The last column describes the current implementation, not the contract —
update it as features land.

The Pydantic models in [`bridge/messages.py`](../bridge/messages.py) are the
authoritative parser. If this doc and the code disagree, **the code wins** —
please open a PR fixing this doc.
