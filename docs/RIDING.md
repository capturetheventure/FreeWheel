# Riding

What there is to choose and set. All keys are in [web/README.md](../web/README.md#keys); on
any screen, `?` shows those that work there. Once you have pressed a key, a button also shows
its own when the mouse is on it.

The start screen shows the road you are about to ride. Along its lower edge are the route, the
workout and the devices, and **Start ride**. Press one of them to change it.

## Routes

Press the route on the start screen, or its **Change** (`R`). Every route has a picture of its land, with its
profile in front, and the time it takes at an easy pace, reckoned from your weight and FTP.
The buttons at the top leave only flat or hilly ones, short or long ones, one landscape, or your
own. Ten routes come with FreeWheel, all made up and all loops:

| Route | Distance | Climbing | Steepest | |
| --- | --- | --- | --- | --- |
| FreeWheel Demo Loop | 5.1 km | 108 m | 9 % | a bit of everything |
| Polder Ring | 10.0 km | 22 m | 1 % | flat and fast |
| Heather Hills | 14.5 km | 250 m | 7 % | one hill after another |
| Three Walls | 4.1 km | 142 m | 16 % | short, with steep ramps |
| Larch Pass | 18.8 km | 584 m | 9 % | a mountain with hairpins |
| Ember Dome | 14.4 km | 141 m | 6 % | outback, around a great red rock |
| Saltbush Straight | 35.2 km | 149 m | 3 % | outback, and hardly a bend |
| Lantern Head | 5.9 km | 94 m | 7 % | coast, over a headland and down to a beach |
| Cuttlebone Coast | 17.7 km | 235 m | 6 % | coast, past one bay after another |
| The Long Way Round | 50.3 km | 685 m | 7 % | half a day out |

**Add a GPX file**, at the top, adds your own, from a route planner or a recorded
ride. FreeWheel copies it to `~/FreeWheel/routes` and remembers which route you chose. In a
**free ride** there is no course, and you set the gradient.

**More** under a route has a few words about it, its [landscape](#landscapes) and **Look around**,
which goes along it without riding. `T` does the same on the start screen.

### Your own GPX files

Recorders and route planners make mistakes, and FreeWheel takes out those it recognises:

- **Jumps** in the position, **stops** where the recorder went on, heights that got **lost**
  for a while, and **noise** in the heights. With a noisy recording, short ramps come out
  gentler than they are.
- **Roads that cross** get a junction, or a bridge if one passes 4.5 m or more above the
  other.
- **There are no tunnels.** Where a file leads over the hill above a tunnel, the hill is cut
  away and the road goes through in the open.

Two known limits:

- A dead end drawn with a single point at its far end, whose way back joins the road a metre
  or two beside where it left, looks like a jump and is left out. With a point every 20 m
  or so along it, it stays.
- On slopes of 10 % and more, a short low wall may stand at a sharp corner where a lap
  closes. It only looks odd and doesn't change the ride.

This has been tested with tracks made in code, each with the troubles of a kind of real
one, but not with real recordings yet. If yours comes out wrong, please
[tell us](https://github.com/capturetheventure/FreeWheel/issues/new/choose). A GPX file shows
where you rode, and often where you live, so describe the place rather than attach the file.

### Landscapes

The land follows the route: countryside, or high mountains of pale rock for Larch Pass and
for your own routes that reach 1500 m with at least 400 m between their lowest and
highest point. Saltbush Straight and Ember Dome lead through the Australian outback,
Cuttlebone Coast and Lantern Head along a shore of white beaches and granite.

Cows and sheep graze in the countryside, cows with bells in the mountains. Kangaroos live in the
outback and on the coast, and emus in the outback.

Each landscape has a landmark, on long routes more than one: a village that the road runs through,
a refuge near the top of the pass, a roadhouse in the outback, a lighthouse on the coast. A route
with no level ground beside the road may go without.

You can choose the landscape of any route yourself, with **More** under the route; **Automatic** goes back to the above. A GPX file can also choose with
`<extensions><biome>alpine</biome></extensions>` (or `countryside`, `outback`,
`coast`) in its `<trk>`.

## Settings

Everything that can be set is in one place, **Settings** (`V` or `O`): how riding feels, the time
of day, graphics and sound, and the camera. During a ride it opens with what is changed most then.

Each route starts in the light of its picture: Ember Dome at sunset, Cuttlebone Coast on a clear
afternoon. Routes you add yourself start in the afternoon. Choose a time of day in the settings
and it holds for all routes, until you go back to **By route**.

## Riders

Everybody who rides here has a name, weight, bike weight, FTP, height and kit of their own,
under the name at the top of the start screen (`U`). Each ride belongs to whoever was
riding, and **Past rides** shows them by rider.

## During a ride

After a few seconds only the figures stay. The buttons come back when you move the mouse, touch
the screen or press `Enter`, `←` or `→` on a remote, and whenever something needs you: a pause, or a
device that is gone. If you would rather always see them, set **Buttons while riding** to **Stay**
in the settings. Shifting never needs them.

The ride pauses by itself when you stop pedalling, and goes on when you start again. If the hills
are too much for your legs or your trainer, turn down the **trainer difficulty**: you feel
less of them and still ride them in full. Both are in the settings, and every rider has their
own.

There are 24 virtual gears (`K` and `I`). To shift from the handlebar, see
[BIKECONTROL.md](BIKECONTROL.md). **ERG** (`E`) holds a power whatever the road does.

## Workouts

Choose one with **Workout** (`P`) on the start screen, and enter your FTP there: the
power you could hold for about an hour. The trainer then holds each target for you, on any
route. Six come with FreeWheel:

| Workout | Length | |
| --- | --- | --- |
| Easy Spin | 30 min | for a rest day |
| Endurance Hour | 60 min | steady, with a little variety |
| Sweet Spot Threes | 58 min | long efforts just below FTP |
| Threshold Blocks | 54 min | at FTP |
| Short and Sharp | 38 min | half a minute hard, half a minute easy |
| FTP Ramp Test | up to 30 min | until you can't go on; suggests a new FTP |

**Add a .zwo file** adds your own. Shifting makes the whole workout harder or easier, in
steps of 2 %. You can skip a part, or leave the workout and ride on.

## Climbs and laps

The climbs of a route have names and times, and so has every lap (or the whole route, if it
isn't a loop). At the foot of a climb you see how long it is and your best time, on the way how
far ahead or behind you are, and at the top how it went. The list of
routes shows your best lap of each.

- **Your best times are your own.** Every rider has theirs.
- **A pause on a climb** costs it the chance of a record, also an automatic one. You still see
  the time. On a lap short stops are fine, up to a tenth of its time.
- **Workouts count too**, as the speed comes from your power all the same.
- **Records belong to the rides that set them.** If you delete a ride's files from `rides/`, its
  records are gone as well. Rides from before version 0.1.2 have none.

## Your ghost

Once you have ridden a route, your best ride on it rides along the next time: pale, see-through
and a metre beside you. It is the ride with the fastest first lap (or the fastest time, if the
route isn't a loop). As long as you haven't finished one, it is the ride that got furthest.

- **How far apart you are** stands above the road's figures in seconds, and where the ghost is
  shows as a pale mark in the picture of the road ahead.
- **A pause stops both of you.** Pauses in the earlier ride don't show either.
- **It ends where the earlier ride ended**, and fades away there.
- **Another ghost, or none:** **Ghost** (`G`) on the start screen has your earlier rides on this
  route. It is only there once there is one. FreeWheel remembers the choice for each rider.
- Rides from before version 0.1.2 can't be ghosts, and neither can those of other riders.

## After a ride

You see yourself at the finish, with the ride's main figures. Below are your times on climbs and laps, the workout with how well
you held its targets, all other figures, the pictures, and the file. **Give it a name** if you
want to find it again under **Past rides**.

## Your files

Everything is in the folder `FreeWheel` in your home folder:

| | |
| --- | --- |
| `rides/` | Each ride as a FIT file, with up to five pictures of it |
| `routes/` | Your GPX files |
| `workouts/` | Your `.zwo` files |
| `profiles.json` | The riders |

The summary after a ride and the list of **Past rides** have a **Download FIT** button, for
uploading a ride somewhere yourself. FreeWheel sends nothing anywhere.
