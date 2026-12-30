# `web/`: FreeWheel's 3D client

A browser client built with three.js and TypeScript. It draws the ride; the
Python backend decides it. Position, speed and route come from the bridge as
described in [`docs/MESSAGE_PROTOCOL.md`](../docs/MESSAGE_PROTOCOL.md).

Needs Node 22.12 or newer.

```bash
cd web
npm install
npm run dev        # http://localhost:5173
```

| Command             | What it does                          |
| ------------------- | ------------------------------------- |
| `npm run dev`       | Dev server on port 5173, never another |
| `npm run build`     | Type check, then bundle into `dist/`  |
| `npm run typecheck` | TypeScript only                       |
| `npm test`          | Unit tests (Vitest)                   |
| `npm run pictures`  | The routes' pictures anew, see [below](#pictures-of-the-routes) |

## Run it

**Without a backend:** open <http://localhost:5173/?mock=1>. A simulated rider
in the browser sends the same messages the bridge would: devices to find and
connect (one fails the first time), routes to choose, add and remove, rides to
start, pause and save, gears, ERG, workouts (*Quick Tour* takes three minutes). Added routes and
workouts are gone after a reload. Add
`&fail=bluetooth`, `&fail=connection` (gone for 12 s after 20 s),
`&fail=saving` or `&fail=download` (the ride's file is gone) to see what the
screens do then. **Download FIT** gives a small file with the ride's figures.

**With the bridge:** start it from the repository root, then open
<http://localhost:5173/>.

```bash
uv run freewheel-bridge --simulate   # or without --simulate, for real sensors
```

To ride and not to develop, `uv run freewheel` in the repository root is enough: it
builds this client and serves it on the bridge's port, with a mark in the page that
makes it connect there (`src/net/whichBridge.ts`). The riders are
the bridge's and the same there. What the browser itself remembers (who is riding here,
the look, the sound, the ERG target) it keeps for each address apart.

The page reconnects by itself, so the order doesn't matter. In a free ride there
is no course, so the client rides a bundled loop as scenery. The gradient is then the rider's to set and won't match that road.

URL parameters:

| Parameter               | Effect                                               |
| ----------------------- | ---------------------------------------------------- |
| `mock=1`                | Mock rider instead of the bridge                     |
| `fail=…`                | What goes wrong in the mock, see above               |
| `devices=many`          | The mock as on a first start: nothing chosen, and trainers of all kinds to find: one that only holds a power, one with levels, one that only measures, one that another app controls |
| `bridge=ws://host:port` | Another bridge than the one that served the page, or `ws://127.0.0.1:8765`. It must allow this page's origin (`--allow-origin`) unless the page is on localhost. One that is not on this computer or in the home network gets the rider's name, weight, height, FTP, rides and pictures only after a yes (`src/net/bridgeConsent.ts`); a page from the internet asks about the home network too. A yes is remembered per address and taken back under *Settings, riding* |
| `webgl=1`               | Skip WebGPU, to test the WebGL 2 fallback            |
| `look=golden`           | Time of day and grading: `day`, `golden`, `morning`, or `neutral` (ungraded, clear air). Left out: what was chosen in the settings, or else the light that suits the route (`route/light.ts`) |
| `sun=elevation,bearing` | Another sun for the look, in degrees                 |
| `quality=high`          | Fixed `high`, `medium` or `low`. Without it, quality starts high and follows how smoothly frames come, down and up again |
| `test=1`                | Opens straight into the [route test](#route-test), unless a ride is on |
| `kit=green`             | What the rider wears and rides: `blue` (default), `yellow`, `green` or `white` |

`look` and `quality` can also be chosen in the app, under *Settings* (`V`), before and
during a ride, and `kit` before one, under the rider (`U`). The browser remembers the
first two, and the kit belongs to the rider. While the address names
one, that comes first on every load; choosing another in the app holds until
the page is loaded again.

The console says which backend is in use. In dev builds, `window.freewheel`
holds the renderer, scene, camera, ride state, source and the UI's model.

## The page on a website

`npm run build` makes a `dist/` that works from any address and any folder of it, as all
paths in it are relative. Put its content on any web server that has https; nothing runs
there. The page connects to a bridge on the **visitor's own** computer, which has to be
started with `--allow-origin` and the page's address. While none answers, the page says
what to install and run. The steps for a visitor are in
[`docs/INSTALL.md`](../docs/INSTALL.md#from-a-link).

For GitHub Pages there is a workflow, *Publish the page*, which only runs when somebody
starts it by hand. It needs *Settings → Pages → Source: GitHub Actions* once.
The address is then `https://<account>.github.io/<repository>/`, and
`--allow-origin https://<account>.github.io` lets in all pages of that account.

The command that the page shows fetches the bridge from this repository. In a fork, change
`SOURCE` in [`Connection.tsx`](src/ui/screens/Connection.tsx). What the page has to carry
along for the licences of its parts is in `public/THIRD_PARTY_NOTICES.txt`, and ends up in
`dist/` by itself; a new package in `dependencies` has to be added there.

An https page that opens `ws://127.0.0.1` depends on the browser. As of December
2026, from the browsers' own documentation and bug trackers, **not tried here**:

| Browser | |
| --- | --- |
| Chrome, and Edge and others built on it | Works. Since version 147 the browser first asks whether the page may reach apps on this device, once per site. After a no: the icon to the left of the address, *Site settings* ([Chrome](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)) |
| Firefox | Should work. From version 151 on a similar question is being introduced step by step ([Mozilla](https://support.mozilla.org/en-US/kb/control-personal-device-local-network-permissions-firefox)) |
| Safari, and every browser on iPhone and iPad | Doesn't: it blocks this as insecure content ([171934](https://bugs.webkit.org/show_bug.cgi?id=171934)). The page says so |

None of this concerns `uv run freewheel` or the dev server, whose pages come from
the same computer.

## Keys

| Key | What it does |
| --- | --- |
| `K` or `+` | Shift up; in ERG, 5 W more; in a workout, all of it 2 % harder |
| `I` or `-` | Shift down; in ERG, 5 W less; in a workout, all of it 2 % easier |
| `Space` | Pause, resume |
| `S` | Finish: save, discard or keep riding |
| `E` | ERG on, off |
| `D` | Devices |
| `R` | Before a ride: choose the route |
| `P` | Before a ride: choose a workout |
| `G` | Before a ride: choose the ghost, if there is an earlier ride on the route |
| `U` | Before a ride: choose who is riding |
| `N` | In a workout: on to the next part |
| `X` | In a workout: leave it and ride on |
| `T` | Before a ride: look around the route without riding; again: back to the start screen |
| `V` | Settings: time of day, graphics, sound; during a ride what is changed most |
| `C` | Camera back behind the rider |
| `O` | Settings: auto-pause, trainer difficulty |
| `M` | Sound off, on |
| `↑` | Riding: harder, or in a free ride steeper. Otherwise: to the button above |
| `↓` | Riding: easier, or in a free ride flatter. Otherwise: to the button below |
| `←` | Hold: turn the camera to the left. In a panel, or once a button is marked: to the button on the left |
| `→` | Hold: turn the camera to the right. In a panel, or once a button is marked: to the button on the right |
| `Enter` | Press the marked button, or the main one if none is marked. Riding: show the buttons and mark Pause |
| `Esc` | Close a panel; paused: resume; after a ride: set up the next; leave the route test; otherwise: unmark the button |
| `?` | Show the keys that work on this screen |

They work wherever the page was last clicked, except in a text field. `K`, `I`
and the arrows also work while a panel is open. On a button that is marked,
`Space` and `Enter` press that button. When paused, *Resume* is marked.

The one list of keys is [`ui/keymap.ts`](src/ui/keymap.ts), and a test compares
this table with it. A handlebar remote uses the same actions, see
[`docs/BIKECONTROL.md`](../docs/BIKECONTROL.md).

### Camera

Drag the 3D view with the mouse, a pen or a finger to turn the camera round the rider and to
raise or lower it; scroll or pinch to go closer or further away. It stays there until a double
click, a double tap, `C` or *Behind the rider* in the settings brings it back. The browser
remembers height and distance, but not the direction: every visit begins with the road ahead.
Left alone, the camera drifts a few degrees to and fro, very slowly. The settings turn that
off; it is off to begin with where the system asks for reduced motion.

`←` and `→` turn the camera while riding, and also in front of the start, pause and summary
screens. Once `↑` or `↓` has moved the mark there, all four arrows move between the buttons,
until a click or `Esc`. A remote that comes through the bridge always moves the mark.

### Route test

*Look around* under a route (`T` for the chosen one) goes along it without a ride, at up to
80 km/h, to see the road and the scenery. Phones and tablets have buttons to hold for it.
The panel says where you are and how the frames come. A free ride has no route to test.

| Key | What it does |
| --- | --- |
| `↑` | Hold: forward, up to 80 km/h |
| `↓` | Hold: backward |
| `Shift` | Hold as well: slowly, 15 km/h |
| `←` | Hold: turn the camera to the left |
| `→` | Hold: turn the camera to the right |
| `Space` | Look ahead again |
| `Page Up` | A kilometre on |
| `Page Down` | A kilometre back |
| `Home` | To the start |
| `End` | To the end; on a loop, 100 m before the lap is full |

`V` works as usual, `Esc` or `T` leaves. A loop goes on into the next lap, in both
directions. On a Mac without these keys, `Page Up` is `Fn` `↑`, `Home` is `Fn` `←`, and so on.

It is all in this window. As long as it lasts, the model sends nothing to the bridge, so
no ride is started or recorded and a trainer keeps the target it has. A ride that another
window starts ends it. The movement is [`ride/routeTest.ts`](src/ride/routeTest.ts), which
stands in for `RideState` in the frame loop; the keys are in [`ui/testKeys.ts`](src/ui/testKeys.ts).

## Layout

```
src/
  main.ts      wires everything together; the frame loop
  net/         protocol types and parsing, bridge and mock sources
  route/       route geometry: position, heading, gradient at a distance
  ride/        20 Hz telemetry -> smooth motion at display rate; the ghost's way; the route test
  world/       road, land, plants, wildlife, roadside, sky, light, shadows, grading, air, particles
  rider/       rider and bike
  camera/      chase camera, and how the rider moves it
  audio/       wind, tyres, chain, freehub, birds and signals, made by the browser
  photos/      pictures of the ride: when, with what caption, and developing them
  ui/          every screen over the scene (Preact)
  render/      renderer setup: WebGPU or WebGL 2, tone mapping, resolution;
               changing worlds, and the still picture in front of that
```

Data flows one way:

```
TelemetrySource -> RideState -> Route.sample -> Rider, Ghost, ChaseCamera, World
       |-> AppModel -> screens
       \-> Photographer -> pictures, back to the bridge
```

## Where to plug in

**Scene coordinates:** 1 unit is 1 metre, `x` is east, `y` is elevation above
sea level, `z` is south (north is `-z`). Headings are radians clockwise from
north.

**The ghost.** The bridge sends an earlier ride once, second by second. `ride/ghostTrack.ts`
says where it was at any riding time, `ride/ghostRide.ts` puts it on the road, a metre from the
rider's line towards the middle, and `rider/ghost.ts` is the figure: the rider's own body and
bike, drawn see-through. Things to know when changing it:

- It is drawn twice, first only its depth and then its colour, or the frame would show through
  the legs. It shines by itself, scaled by `World.exposure()`, so that it looks the same at
  noon and in the evening, and it neither casts nor catches a shadow.
- It fades close to the rider and to the camera, far away and at the end of its ride. `shade`
  comes before every picture, as the ride's photographs are taken from elsewhere.
- `rehearse()` lets its shaders be made with those of a new world or light. Without that, the
  first ghost would stop the picture for a moment.
- The seconds between the two are worked out in `ui/ghost.ts` from the telemetry, not from the
  figures on the road.

**World** ([`world/types.ts`](src/world/types.ts)):
`createWorld({ renderer, scene, camera, supplies, route, at, look?, sun? }, pause)`
resolves to a world that isn't in the scene yet. `enter()` puts it there and compiles its
shaders, `leave()` takes it out. Then `update(frame)`, `render(camera)`,
`groundHeight(x, z)`, `roadHeight(distance, across)`, `setLook(look)`,
`setTier(tier)` and `dispose()`. `render` draws the whole scene, so don't call
`renderer.render` for it. A new route needs a new world, so `dispose` must
remove and free everything. The same route always gives the same world. Inside:

- `supplies.ts` has what doesn't depend on the route: textures. Made once, shared
  by all worlds.
- `plants/stock.ts` grows the species that a landscape names in `flora.species`,
  and no others, and draws their portraits. They are released with the world. A new
  species goes at the end of the lists in `plants/species.ts` and
  `plants/treeModels.ts`; up to ten in one landscape get portraits in full detail.
- Long work on the way to a world awaits `pause()` every few milliseconds, or is a
  generator that yields (`slices.ts`), so the page stays responsive.
- `biomes/` has the kinds of landscape, and the route names one (see below).
- `ground.ts` is the shape of the land as a plain function: what the biome says
  the land is like, around the route's own heights, cut and filled along the road.
- `terrain.ts` and `terrainTiles.ts` mesh it, 2 m cells along the road and
  coarser further away. Detail depends on distance to the *road*, so nothing
  pops. Finished tiles are joined into 512 m squares: draw calls cost more here
  than triangles. Things standing on the land take their height from `terrain.surface`,
  which is the drawn triangle rather than the function behind it.
- Terrain can't cover the road as long as `CORRIDOR` in `dimensions.ts` is
  wider than the verge plus one fine cell's diagonal. `ground.test.ts` checks
  this, including on switchbacks. Where two roads cross at different heights, the
  lower one shapes the land, and the upper one gets a bridge.
- A track that somebody recorded isn't yet a road. `asOneRoad` in `route/retrace.ts`
  makes it one before anything is built: `corners.ts` rounds right angles, a way back
  along the way there becomes the same road, and `crossings.ts` brings a road that
  crosses itself to one height and makes a flat junction there, unless it passes 4.5 m
  or more above, which is a bridge (`roadside/decks.ts`). Only the scenery changes:
  gradient and position stay those that the backend sends.
- `road/` is the road itself. `shape.ts` has its crown, settled spots and ragged
  edges, `plan.ts` decides where it was relaid, patched, dug up and given
  covers, `textures.ts` makes stones and cracks, and `material.ts` puts them
  together. Because the surface isn't flat, things standing on it ask
  `roadHeight`. Everything thin or deep is filtered in the shader, so that it
  fades with distance instead of flickering.
- `setLook` keeps the land and makes only sky, light, shadows, lens and particles
  again, compiling shaders in the background. `render/crossfade.ts` keeps the last
  frame on screen meanwhile.
- `landcover.ts` says where woods and fields are. `plants/placement.ts` plants
  by it, `roadside/plan.ts` sets posts, rails, signs, walls and buildings by the
  shape of the road. Both are plain functions with tests. How far things keep
  from the road is in `dimensions.ts` (`CLEAR`).
- `roadside/` also has what is built. `walls.ts` has what buildings are put together from,
  `church.ts` and `barn.ts` the two with the most to see, and `yard.ts` what stands about
  on a farm. `farmyard.ts` decides where: a track from the road, for which the ground is dug
  away or filled up (`Ground.grade`), a yard at its end, a garden and firewood by the house.
  Each world has a landmark (`landmarks.ts`), on long routes one in each part (`stages.ts`):
  a village round a church (`biomes/countryside/village.ts`), a refuge near the highest point,
  for which the slope is levelled, a roadhouse, and a lighthouse where the sea is on most sides
  (`biomes/coast/headlands.ts`). Where a route has no room for one, it has none.
  All of a stretch of 400 m becomes one mesh, so detail costs triangles but no draw calls;
  `farmyard.test.ts` holds each kind to a limit.
- Trees are full models up to 30 m from the camera, simpler ones to 82 m, and
  pictures of themselves beyond, taken for each world (`plants/portraits.ts`). Pictures
  can't shade themselves, so their material paints it: dark away from the sun and
  towards the foot, more so in dense crowns, with a tone of their own for each tree
  and each part of a wood. Mountains and clouds shade each as a whole.
- Grass (`plants/grass.ts`) is planted in 16 m cells, a part of one per frame.
- `sky.ts` draws sky and clouds once into a texture, for the sun position in
  `sun`. Ambient light and haze come from the same texture, so they match.
- `shadows.ts` has three shadow maps around the rider, and one for hills when the
  sun is low or the biome has cliffs. List casters by a map's `footprint`, not by distance from the
  rider: a tree far outside a map can throw its shadow into it. An object needs
  `castShadow` to show in the finest one; one that should still cast a shadow
  from further away also needs the `SHADOW_LAYERS` it belongs to.
- `look/` is the camera. `looks.ts` holds the named looks, `grade.ts` turns one
  into a lookup table, `picture.ts` draws the scene as linear light, adds the
  lit air and develops the result. `volumetrics.ts` is that air: sun shafts and
  mist, with the shadow maps deciding where the sun gets through. `clouds.ts` has
  the clouds that lie between mountains, for looks that have a `bank` of them. It
  is a small pass after the scene; in the haze of every material it cost 5 ms.
- `particles/` has pollen, leaves, gnats and butterflies. They are functions of
  time and place, and stay clear of the line from the camera to the rider.
- `wildlife/` has the kangaroos. `mobs.ts` decides once per route where they stand, two
  to six together every kilometre or two, and a way out for each of them. Every metre
  of it is checked against roads, water, rock, slopes and buildings, and no bush or
  tree is planted on it or in the view from the road (`Obstacles.onPad`), so nothing has
  to look where it hops. `roo.ts` is what one of them does: it feeds, looks up, flees,
  and comes back once nobody is near. `pose.ts` holds it: a stance or a moment of a hop
  becomes 16 bones that all turn in one plane. `body.ts` makes the body as one skin with
  the means of the rider's (`rider/figure/solid.ts`), and `coatMaterial.ts` moves it in the
  vertex shader, so that all of them take three draw calls. Their shadow is the body
  pressed flat onto the ground: out there the maps are too coarse or too rarely redrawn.
  `freewheel.scene.getObjectByName('kangaroos').userData.mobs` lists them in the console.
  Cows, sheep and emus stay where they are, so they need less: `herds.ts` finds them a pasture
  that can be seen from the road, behind its fence where there is one, `beasts.ts` has their
  bodies and stances with 11 bones each, and `grazers.ts` lets them feed, look up and swish
  their tails. Skin, coat and shadow are the kangaroos' (`skin.ts`, `coatMaterial.ts`).
  `getObjectByName('livestock').userData.herds` lists them.
- All textures are generated. `assets.ts` has slots for real photographs (sky,
  surfaces, leaves): put a file into `public/world/`, name it there, done.

**Landscapes.** A `Biome` ([`world/biomes/biome.ts`](src/world/biomes/biome.ts)) is
data and a few functions: the shape of the land and what covers it (`land`), which
plants grow where (`flora`), the road's width, wear and lines (`road`), barriers,
walls, signs and buildings (`roadside`), the air (`atmosphere`), the material of the
ground, its version of each look, and optionally `landmarks`, meshes of its own, a `sea`,
`wildlife`: which kangaroos live there, how far from the road, and on what ground, and
`livestock`: the same for animals that stay where they are.
The rest of the world asks the biome and never which one it is.

- `countryside` has hills, fields and mixed woods. Where a route climbs, its roads run
  along gentle slopes; on a plain they stay level.
- `alpine` has limestone massifs. `massifs.ts` decides where they stand: ahead of
  the road at its bends, never closer than 430 m, with sky between them. `carve.ts`
  has their shape: a solid, asked at every point of a grid whether it is rock. Joints
  cut it into masses, pillars and ribs, level beds step it back, gullies run down it,
  and one closed surface is drawn around the result. That takes seconds, so
  `quarry.ts` has it done in workers while the rest of the world is built. `crags.ts`
  puts the meshes up, `rock.ts` has their material, and `land.ts` the slopes and the
  cones of scree under the gullies. The bands of rock in the slopes are carved too. Heights count from
  `treeline`: spruce forest, larches, dwarf pine and pasture, then turf and stones.

- `outback` is a red plain with domes of sandstone. `formations.ts` decides where they
  stand: a great one inside a road that goes round, single ones and clusters elsewhere,
  low ranges on the horizon. A dome is smooth, so it isn't carved: `domes.ts` pushes a
  skin of rings in along its furrows, which takes a few milliseconds and no worker.
  `land.ts` has the plain, its dry creeks and where grass grows; `cover` calls the bare
  earth between it scree. `flora.ts` plants by area, so that there is always ground
  between the trees.
- `coast` has white beaches in turquoise bays between headlands of granite. `shore.ts`
  fits the sea to any route: its level is 3.4 m below the lowest point of the road, so
  no road is ever under water, and the shore runs along the road, closer where that is
  low and further off where it is high. Beaches lie at low places, rock at high ones. A
  route that goes round has land inside it; one that doesn't is part of a coast without
  end, with the land on the side that rises. `land.ts` has the beach, dunes and sea floor,
  `rocks.ts` and `boulders.ts` the granite. The heath is closed from above
  as well: the ground between the bushes wears low growth of its own (`canopy.ts`), and
  the pictures of distant bushes lie back for whoever looks down (`Flora.carpet`).

  The sea (`sea.ts`) is drawn on the land's own triangles: the terrain draws each tile that
  reaches below the water once more, flattened to its level. So the depth is known
  everywhere without copying the picture. What is under water gets its colour in its own
  material (`throughWater` in `water.ts`), the surface adds reflections and foam, and hides
  the bottom where it is deep or far away. From 3.8 km on it fades into one colour for each
  direction (`beyond`), which a ring round the camera carries on to a hard horizon.

To add another: a name in `BiomeName` (`net/protocol.ts`) and in `Biome`
(`routes/gpx.py`), a folder beside the others, and a line in `biomes/index.ts`.
The rider can choose the landscape of any route under **More** in the gallery, and the bridge
keeps that choice. Otherwise a GPX file chooses with `<extensions><biome>`; without it,
routes that climb at least 400 m to a top above 1500 m are alpine. Nothing is guessed
to be outback or coast.

**A change of route** builds the new world next to the old one, in slices, and
swaps them only when it is complete ([`render/stage.ts`](src/render/stage.ts)). If it
can't be built, the old one stays and the route can be asked for again. The last
frame stays on screen meanwhile and fades into the new world
([`render/crossfade.ts`](src/render/crossfade.ts)). `route.loaded` for the road that is
already there does nothing. With WebGL 2, compiling shaders still holds up the
page for up to half a second.

**Automatic quality** (`QualityGovernor` in `world/look/quality.ts`) steps down after three
seconds of slow frames, and tries a better tier after a minute of good ones. Every
try that fails makes the next wait four times longer. How often the display shows a
frame at all is learned while nothing is drawn, so 30 Hz isn't mistaken for slowness.

**Rider** ([`rider/types.ts`](src/rider/types.ts)): `createRider({ scene })`
returns `ready`, `update(frame)`, `setKit(kit)`, `setBody(size)` and `dispose()`. The
rider is built in slices and appears when `ready` resolves; another size is built the
same way while the old one rides on. The frame has the point on the road
between the wheels, the distance rolled since the last frame, heading, gradient,
curvature, speed, cadence and power.
Options set the kit, body size (the bike is fitted to it) and a rigged glTF
body ([`rider/gltf/README.md`](src/rider/gltf/README.md)). Inside:

- `rig/` turns telemetry into motion, and motion into a pose with feet on the
  pedals and hands on the hoods. It draws nothing. The wheels turn by the distance
  rolled, never by the speed, so they can't slip. `drivetrain.ts` finds the gear in
  which cadence and speed belong together; chain, sprockets and derailleur follow it.
- `figure/` and `bike/` are the built-in meshes, made in code when first used.
- `kit.ts` has the kits to choose from (`KITS`): colours, and one of four designs for
  the jersey. All of that are uniforms, so `setKit` takes effect with the next frame
  and makes no shader or mesh anew. A new kit is one more entry there.
- `/rider-studio.html` on the dev server shows riders without a ride.
  `?riders=4` shows several.

**Screens** ([`ui/`](src/ui/)): `mountUi(parent, source)` puts them over the
page. Inside:

- `model.ts` is all state and every action, without DOM, and has the tests that
  matter. What the ride is doing always comes from the bridge's
  `session_state`, never from which button was pressed, so several windows
  agree. It passes numbers on five times a second, the figures once a second and power
  and cadence as an average of three (`calm.ts`). Only the screens see those.
- `screens/` render parts of that state (`useModel`). `app.tsx` picks the screen
  and handles the keys. The 3D frame loop knows nothing of it.
- `devices.ts`, `profile.ts`, `ahead.ts` and `format.ts` turn protocol data into
  words, shapes and figures. Plain functions with tests. `ahead.ts` finds the next
  climb or descent and draws the two kilometres in front of the rider.
  Where the bridge has named a climb it announces that one, so that it says the same as the
  time beside it. `efforts.ts` says what there is to tell about climbs and laps, on the way
  and in the summary; the bridge does the timing.
- `screens/Dashboard.tsx` has the figures of the ride, in two plates: the rider in
  the lower left corner, the road in the lower right. Only they stay during a ride: `rest.ts` decides when the
  buttons fade and what brings them back. Keep the middle free down to
  the edge of the window, that is where the wheels are. Boxes for changing numbers
  have a fixed width in `ch`, so nothing moves when a digit is added.
- `riders.ts` knows the riders the bridge keeps and which of them this browser is for.
  It makes the first one of what the browser remembered from before, shows a change at
  once and sends it when no other has followed for a moment. With a bridge that has no riders it is
  the one in `settings.ts`. A new setting per rider goes into `Rider`, `LIMITS` and
  `DEFAULTS` there, `riderOf` and `settingsOf` here, `RiderSettings` with its two
  functions in `net/protocol.ts`, the form in `screens/RidersPanel.tsx`, and the bridge
  (see its README).
- `routes.ts` has what the gallery of routes needs: filters, the time a route takes
  (`ride/pace.ts`, with the ride's own physics) and its picture.
- A screen that covers the lower part of the window tells `camera/outlook.ts` how much, and the
  camera moves the picture up, so that the rider is never behind the buttons.
- `view.ts` remembers time of day, graphics, sound and the camera's height and distance. Nothing the bridge needs to know,
  so it is apart from `model.ts`; `main.ts` passes it on to the world.
- `ui.css` has the rules of the look at the top: solid plates (a little see-through
  over the world), one yellow, no blur, sizes in rem because the root size follows the window.
- Mode, ERG target and gear come from the bridge's `trainer.state`. The model
  shows a new target at once and goes back if the trainer refuses it. It puts
  every ride on the course at its start and end.
- `keymap.ts` says which key is which action, `perform.ts` what an action does on
  the current screen, for keys and for the remote's buttons alike. `focus.ts`
  moves between buttons in four directions, since a remote has no Tab.

Preact, because snapshots replace whole lists several times a second while
someone is tabbing through them: keyed updates keep focus, scroll position and
half-typed text, which hand-written DOM code would have to do itself. Preact
is 6 kB of the 17 kB gzipped that all screens together add to a bundle of
311 kB, which is mostly three.js.

<a id="pictures-of-the-routes"></a>
**Pictures of the routes** (`ui/pictures/`) are the app's own views of its worlds, one for each
route that comes with FreeWheel and one for each landscape, which is for all others. They
are the only pictures in the repository that the page shows. `npm run pictures` makes them
again with an installed Chrome, in two to three minutes; `npm run pictures -- larch-pass alpine`
makes only those. Do that when a landscape has changed a lot, or for a new route, whose view is
chosen in [`scripts/route-pictures.mjs`](scripts/route-pictures.mjs). A test checks that none
is missing and that they stay under 600 kB together.

**Pictures of a ride** ([`photos/`](src/photos/)): `Photographer` takes up to five per
ride (start, steepest stretch, highest point, top speed, finish) and sends them to
the bridge as `rides.add_screenshot`. Inside:

- `moments.ts` picks the moments from telemetry and the course. Plain functions
  and a small class, with tests.
- `afterFrame()` has to run right after `renderer.render`, in the same animation
  frame: once the browser has shown the frame, the canvas is empty. It only
  copies the canvas (`createImageBitmap`). `develop.worker.ts` scales to at most
  1920 pixels wide, draws the caption and encodes the JPEG, off the main thread.
- The first picture can stall the GPU for a second, so one is made and thrown away
  while the page loads.
- The screens over the scene are DOM, so they aren't in the picture.
- A hidden tab draws no frames, so it takes no pictures.

**Camera** ([`camera/`](src/camera/)): `Orbit` is where the rider wants the camera: angle,
height, distance, the way back and the drift. `gestures.ts` turns pointers and the wheel into
that, the keys come from `ui/app.tsx`. `ChaseCamera` follows the rider with it, keeps them at
the same place in the picture and stays above the ground, also between rider and camera. Where a
tree would stand in between (`World.freeSight`), it comes closer. The
route test has an `Orbit` of its own, without drift or memory. Pictures of the ride are drawn
from behind the rider (`pose`), in the same frame before the one that is seen.

**Sound** ([`audio/`](src/audio/)): `new Sound(view)` is silent until the first key
or click, as browsers demand, then follows `update(moment)` from the frame loop and
`follow(state)` from the model. `cue(name)` plays a short signal: `ride-started`,
`ride-paused`, `ride-finished`, `segment-coming` or `segment-changed`. `events.ts` plays them as
the ride and its workout go on, the last two at the count-in and at the change. All of it is
computed; there are no recordings. Inside:

- `mapping.ts` turns speed, cadence and power into levels and pitches. The tyres are rougher
  where the world says that the road `isChipped`. `calls.ts` says who lives in which landscape at
  which time of day, how the air moves there, and plans each call. Plain functions with tests.
- Another landscape needs an entry in `LANDSCAPES` in `calls.ts`: its air (any number of layers,
  steady or in gusts), its callers, and how the land answers them. A caller of its own is one
  more function in `CALLS`.
- `waves.ts` plans the surf wave by wave, and says how much of it is heard from the road;
  `surf.ts` plays it. How far off the water is, how high the road and on which side comes from
  the world's `shoreline(distance)`, which any landscape has whose `Land` has a `shore`.
- `voices.ts` (the bike and the wind), `ambience.ts` and `cues.ts` are the audio nodes. How
  loud each sound is stands at the top of them: `LOUDNESS`, `AMBIENCE_LOUDNESS`,
  `SURF_LOUDNESS`, `CUE_LOUDNESS`.
- Every value goes through a `Dial`, which glides. Setting one directly clicks.
- No `AudioWorklet`: it needs HTTPS or localhost, and a tablet that opens the page over the
  network has neither.
- `render.test.ts` has Chrome render the scenes in `scenes.ts` without a window and measures
  level, spectrum and clicks. It is skipped where there is no Chrome (`CHROME_PATH` names
  another). `SOUND_DIR=folder npx vitest run src/audio/render` also writes them as WAV files.

**The bridge** is reached through `TelemetrySource`
([`net/source.ts`](src/net/source.ts)): `onMessage`, `onStatus` and
`send(command)`. `send` returns `false` when not connected.

**Protocol changes** go in `net/protocol.ts`, the only file that knows the wire
format. The backend rejects unknown fields, so `encodeCommand` copies fields
one by one: a new field has to be added there too.

## Rules worth knowing

- Import from `three/webgpu` and `three/tsl`, never plain `three`: mixing them
  loads two copies. `ShaderMaterial` and `onBeforeCompile` don't work with this
  renderer; write materials as TSL nodes.
- In TSL, `smoothstep(high, low, x)` is undefined on some GPUs. Use
  `smoothstep(low, high, x).oneMinus()`.
- Shaders compile when something is first drawn, which can take a third of a
  second. Draw everything once at the start, if only at size 0.
- With WebGL 2, mipmaps of a multisampled render target are made before the
  target is resolved (three.js 0.188). Don't combine the two.
- Colours in code are sRGB, lighting is linear, and grading with the ACES film
  curve happens once at output, in `world/look/picture.ts`. The renderer's own
  tone mapping is off for that step.
- Resolution is capped at about 2560×1440 pixels, whatever the display's
  density (`render/renderer.ts`).
