# Step 4 final design: space and ground battles at the same time (plan only)

## Summary (what the player gets)

A real space battle runs in its own worker while you play Battlefront on the ground. Everything is behind `cfg.orbit` / `?orbit`, and normal land and space battles are untouched.

**On the ground (M1–M4)**
- The orbit battle is visible overhead: capital ship silhouettes, turbolaser streams, fighter glints and death flashes.
- Your side's dropship carrier is still the low ship that `SkyFleet` already draws, but it is now a real unit of the orbit fleet.

**The orbit outcome changes the ground live**
- **Carrier lost:** a new carrier takes over. With no carrier at all, your waves stop landing at drop zones and fall back to ground spawns at your home or HQ (the existing `direct()` path).
- **Bombardment:** a side can call it in only while its bombardment ship is alive in orbit.
- **Bombing runs:** these follow the bombers left alive in orbit.
- **Wrecks:** a capital ship that dies over the map falls burning along a warned path and hits the ground.
- **Orbit HUD:** a strip shows superiority, carrier state and "Fleet lost".

**Ground affects orbit**
- Killing the planet's ion cannon or shield generator on the ground removes it from the orbit battle.
- Holding a comms or command post lets you give the fleet one order at a time.

**Ride up and back (M5)**
- Board a dropship going home, ride up in the troop bay and launch from the carrier hangar in a fighter, flown with step 2's pilot controls.
- To come back, dock and ride down with the next wave.
- The ground battle keeps running the whole time.

**Galactic conquest "Contested landings" (M6):** an invasion under a contested orbit becomes one combined battle, and both results go back to the galaxy.

## Verified code facts (anchors)

| Fact | Anchor | Consequence |
|---|---|---|
| The space battle worker cannot start without a page `Game`. `SpaceMirror` builds its start message from `battleSnapshot(game)`, which calls `snapshot(game)` from savegame. The worker restores entities from `m.save`. | spacemirror.js:42-45; spaceprobe.js:6-11; spacebattleworker.js:138, 226 | The worker cannot be reused as is from the land page. We need our own worker entry, or a full page space World. |
| `SpaceMirror` reads `nojobs`/`pageroutes` from `location.search` and builds the start message itself. The script switches also come from the URL. | spacemirror.js:109-116; spaceprobe.js:103 | Per-battle "no scripts / no jobs" cannot be set through `SpaceMirror` without upstream edits. |
| `SpaceMirror.apply` spawns a full page `Unit` for every worker spawn and runs fx/audio/game events against page objects. | spacemirror.js:519-538, 540-570 | A page-side orbit World costs model builds and main-thread apply time. |
| `setUp` builds the world headless; `minds` makes a `SkirmishAI` only for non-human, non-map-side players. | spacebattleworker.js:160-167, 345-347 | The same recipe works in a new worker. |
| Worker-safe building blocks already load in workers:<br>- `placeCampaignBattle(w, map, teams, cb, random)`<br>- `battleResult`<br>- `arrange`<br>- `placeInstantBattle` (instantbattle.js imports only gamedata, sim, campaignbattle and instantrules)<br>- `SpaceRecorder`, `hookBattle`, `applyDirect` | campaignbattle.js:214, 464, 609; spacecampaignworker.js:17; instantbattle.js:1-4, 349; spacebattleworker.js:17-18 | A new orbit worker can place forces with no page code. |
| Stepping loop with backpressure (`AHEAD` = 15, `seen`), `pace`, and `direct` inputs. Without `m.net` it runs on a timer. | spacebattleworker.js:33, 616-622, 643, 669-671, 693-741 | We copy this pattern in about 60 lines. |
| A unit row is 16 floats: id, flags, x, y, z, heading, roll, pitch, hp, shield, speed, …, `target` at index 14. | spacerecord.js:1, 197-235 | We reuse the recorder's rows instead of inventing a format. |
| `applyDirect` accepts only `e.player === w.viewer`. A possessed squad drops its AI mode. | spacebattlehooks.js:143, 159; sim.js:6969-6974 | In our own worker, the pilot player is the viewer. No upstream edit is needed. |
| `skyfleet.js` and `land.js` import bare `'three'`. Workers have no import map, and the module-graph test fails on this. | skyfleet.js:1; land.js:1; tools/test-module-graph.mjs:110, 131-163 | The orbit worker must never import skyfleet, land or shuttle. Rosters are built on the page. |
| `SkyFleet` code we build on:<br>- `plan` places one ship per side at home + `SKY.out`, `SKY.alt` above the highest ground<br>- the `'sky'` net event<br>- `pose`<br>- `shipOf` (ranks ready ships)<br>- `goHome`/`homeStep` (an empty craft climbing back after TAKEOFF)<br>- `nearer`/`about` (drawing about the eye)<br>- the 300-system fx cap in `engines` | skyfleet.js:233-286, 283, 366, 348, 605-671, 673-728, 744 | This is the low-carrier layer. Riding up is new behaviour, because `goHome` carries no rider. |
| The land draw is sky dome, then clearDepth, then scene, inside a `draw(eye)` closure that water reflections reuse. The WebGPU copy is at 4002-4006. | landgame.js:3577-3582, 4002-4006 | The sky layer hooks inside the closure, as its own scene. |
| The sky atlas renders `this.sky` only about 5 times, 1 s apart. | landgame.js:1922-1934 | Orbit impostors must not be children of `this.sky`, or reflections freeze them. |
| Land renderer can be `WebGLRenderer`, `MirrorRenderer` (`?worker`, GL in a render worker) or WebGPU. | landgame.js:718-727, 3958 | A second space `Renderer` on "the same context" is not generally possible. |
| `Renderer`'s constructor resets the global `lighting` fog and appends its canvas and overlay to the container. | render.js:668-685 | Building a space `Renderer` on the land page leaks state and moves DOM. |
| Hooks into `Shooter`:<br>- `sky.plan`/`settle` on host and client<br>- `frame` calls `sky.drive`<br>- `state === 'command'` is a bodyless player state driven by `ov.frame`<br>- `spend`, `bleed`, `home`<br>- `AIR.ceil` = 380 | shooter.js:4198-4199, 4246-4247, 7510-7519, 7514, 970, 1290, 4877, 57 | `state 'orbit'` copies the `'command'` precedent. |
| `shooterWanted` excludes `setup.net` and linked battles. | shooter.js:386-393 | Lockstep is never involved. |
| `ShuttleWaves`:<br>- `WAVE.every` = 15; the `step` wave clock<br>- `launch` falls back to `direct()` (spawn at home or HQ) when there is no zone<br>- `board(e)` makes its own flight, outside the wave clock | shuttle.js:8, 126-133, 260-281, 349-357, 81-103 | Drop gating needs `step` and `board` both. |
| `enableBombard` sets `present` and **resets the 260 s countdown**. `bombardEnabled` is overridden by `p.bombardmentRemoved`. Bombing runs are at 715-765. | landbase.js:937-944, 945-950, 715-765 | Call it only on a change; a regained bombard ship restarts its charge. |
| `w.orbitals` appears in `landSnapshot` (the save), **not** in `ShooterNet`. | landgame.js:1347, 1407 | Clients do not get bombardment state today; the orbit events must carry it. |
| `ShooterNet` hook points:<br>- `sh-all` roster with `sky`<br>- `hostStep` and `sendFast`<br>- the client `w.hurt` no-op<br>- the `clientMessage` and `event` switches | shooternet.js:172, 309-364, 398, 402-428, 590-596 | Precedent for `sh-o` and `orb` events. |
| Galactic conquest:<br>- `battleSetup` has story side effects (`startTactical`, `tacticalMapLoad`, `takeStoryMap`) and diverts to `landBattleSetup` when `b.mode === 'land'`<br>- `landBattleSetup` carries `orbitOwners` and `bombingRun`<br>- `applyResult` (space branch) compacts `g.fleets` | galactic.js:3108, 3133-3135, 3431-3459, 3249-3253 | A combined setup must not call both setups naively. The gids must be remapped. |
| Galactic conquest Battlefront multiplayer goes through `setup.shooterNet`. | galacticmpbattle.js:155, 172-178, 256 | Combined battles ride on it. |
| `canLand` refuses a contested orbit unless `raid`. | invasion.js:100-112 | Combined mode is a new exception, like raid. |
| The pending dialog is the mod's two-button `scriptUI` shell. | galacticpending.js:290-296 | There is no slot for a third "combined" button. Use a campaign option instead. |
| Linked missions run a whole tactical game in an iframe (`play.html?linked-tactical`). | linkedmission.js:6-43, 85-110 | This is a fallback for an isolated orbit view in M5 (separate globals). |
| Battlefront saves are blocked on this branch. `bf/save` is not merged. | savegame.js:23; commit 5bb54ce; `git merge-base` | Orbit battles inherit "cannot save". |
| Thread counts: job threads = min(8, cores − 3); route threads = 2-4. | scanjobs.js:227; pathfind.js:41 | Orbit worker defaults to `SWR_NOJOBS`. |
| Open backlog bugs 21, 22 and 27 (rider/orphan family). | BATTLEFRONT-BACKLOG.md:92-98 | Carrier death with riders aboard needs explicit tests. |

## Architecture

**Base:** design 1's lean runtime: our own headless orbit worker, compact frames and no page space World. The orbit runs in our own modules and needs no changes to `spacebattleworker.js`, `spacemirror.js`, `sim.js` or `main.js`.

**Grafted from design 2:**
- measure first (M0 plus the `?orbitbench` overlay plus `tools/bench-orbit.mjs`);
- drawing in the sky pass;
- eye-relative angular mapping;
- the `OrbitState` contract with a `live` flag;
- pilot-as-viewer;
- `placeInstantBattle` rosters;
- falling back to `direct()` spawns;
- wreck rate limits and warnings;
- the campaign option for combined battles;
- ticket hits for capital losses.

### Threads and data flow

```
land page (main thread)                                   orbit worker (new orbitworker.js -> orbitsim.js)
LandGame.frame -> w.update 30 Hz (landgame.js:3354)       World (sim.js) headless, SkirmishAI x sides, SpaceGoals
  Shooter.tick -> sky.plan/settle -> orbit.tick (host)    own 30 Hz loop, AHEAD/seen backpressure, pace
  Shooter.frame -> sky.drive                              SWR_NOJOBS default, route thread via spawnRoute
  Orbit (page, owned by SkyFleet as sky.orbit)            every 3rd step: SpaceRecorder unit rows (16 floats)
    <- 10 Hz 'of' frames (transferred) + spawns/deaths       + spawn list {wid,type,side} + death/carrier events
    -> 'pace' / 'seen' / 'cmd' / 'direct' / 'link'         focus mode (M5): shots within R of the pilot
    interpolates ~200 ms behind -> SkyList
    2 Hz OrbitState -> orbiteffects (host only)
  draw(eye) closure: drawSky -> OrbitSky.draw -> clearDepth -> scene  (landgame.js:3579 / 4005)
  sky.after -> SkyFleet.view (bound carriers, low)          ShooterNet host -> clients: 'sh-o' 5 Hz digest,
                                                            'orb' events in sh-e (clients run no orbit sim)
```

### New modules (all ours, loaded with a dynamic `import()` only when `cfg.orbit` is on)

| Module | Thread | Contents |
|---|---|---|
| `orbitsim.js` | worker-safe (relative three import only) | `class OrbitSim`, also used directly by node tests.<br>- **`setup({mapFile, teams, rosters or cb, preset, seed})`:** `loadGameData`, `loadMap`, `preloadModels` (roster types only, via `modelsForType`), `World` with headless models, teams and players. It places forces with `placeCampaignBattle(w, map, teams, cb, rng)` in galactic conquest, or with `placeInstantBattle` / `arrange` from page-built rosters in skirmish. It adds one human-flagged *pilot player* per side, set as `w.viewer` while someone flies. It then creates the AIs as in `minds`, with no Lua scripts and no story.<br>- **`step()`:** mirrors spacebattleworker.js:528-536.<br>- **`frame()`:** `SpaceRecorder.write` unit rows plus spawn and death lists (a `hookBattle`-style spawn wrap).<br>- **`summary()`:** returns `OrbitState`.<br>- **`steer(id, m)`:** `applyDirect`.<br>- **`link(op)`:** launch/dock the pilot craft at a carrier's hangar bone, set a planet weapon on or off, remove transports.<br>- **`command(side, cmd)`:** `execute` from commands.js.<br>- **`result(cb)`:** wraps `battleResult`. |
| `orbitworker.js` | worker | About 60 lines: `onmessage`, the paced loop (copied `AHEAD`/`seen`/`pace`), `spawnRoute` forwarding, `SWR_NOJOBS`. It must stay reachable as a module worker (test-module-graph). |
| `orbit.js` | page | `class Orbit` (`sky.orbit`).<br>- Starts and stops the worker on the host; takes `sh-o` digests on a client.<br>- Interpolates and keeps the `SkyList`.<br>- Binds a carrier per side, chooses rosters (it can import `shipChoices`/`orbitShips`), and runs the coupling (`orbiteffects`) and the wreck sequencer.<br>- Owns the per-frame budget counters for `?orbitbench`. |
| `orbitsky.js` | page | The sky layer, with LOD tiers (below). From M5 it also has the bubble view. |
| `orbiteffects.js` | page, pure | `OrbitState` to ground effects. This is the shared contract with step 3. |
| `orbitnet.js` | page, pure | Digest quantise and encode/decode, type table, `orb` event handlers, client feed. |
| `galacticcombined.js` | page | M6: combined setup and the two-part result apply. |

### `OrbitState` contract (shared with step 3, from design 2)

```
{ t, live, won: side|-1,
  sides: [{ carrier: {type, wid}|null, capital, frigate, fighters, bombers, transports,
            bombardShip: typeName|null, superiority: 0..1 }],
  events: [['carrierLost',side,wid], ['wreck',id,type,dir,impact{x,y},t0,dur], ['capitalLost',side,type], ['won',side]] }
```

Step 3 fills it once with `live: false`, from a finished galactic conquest space result. Step 4 fills it at 2 Hz. `orbiteffects` treats both alike.

### Hooks in existing files (all guarded; about 12 lines in total)

**skyfleet.js** (ours)
- `plan`: start `Orbit` once the homes are known.
- `pose`: if `S.orbit`, take the pose from the orbit.
- `shipOf`: skip a lost carrier.
- `settle`: `this.orbit?.tick()`.
- `view`: `this.orbit?.view(cam)` for the bound carriers.
- `dispose`: terminate the worker.

**shuttle.js:131** (upstream)
- In the wave clock: `WAVE.every * (this.sh.sky.orbit?.wavePace(s) ?? 1)`.
- At the top of `launch` and `board`: `if (this.sh.sky.orbit?.canDrop(side) === false)` send every entry through `direct()`. That path already exists, so no troops are held or lost.

**landgame.js**
- Inside `draw` at 3579-3580 and `drawG` at 4005: `this.shooter?.sky?.orbit?.drawSky(R, eye)`. One line each.
- M5 adds one guarded line in front of `B.collect` (3602): skip the land draw while aloft, if the M5 measurement asks for it.

**shooternet.js** (about four lines)
- `sh-all` gets `orbit: …rec()`.
- `clientMessage` gets an `sh-o` branch.
- `event` gets an `orb` branch.
- `hostStep` calls `orbit?.netSend(this)`.
- M7 adds `hostMessage` `sh-op`.

**shooter.js** (M5 only)
- At the top of `frame`: `if (this.state === 'orbit') return this.sky.orbit.frame(real, cam)` (the `'command'` precedent at 7514).
- A death in orbit goes through `spend`.

**galactic.js** (M6): two guarded lines, at the `stageStart` and `applyResult` call sites.

### Coordinates and scale

- **Sky view.** The space plane sits at a virtual height H = 60000 above the land map centre C, with the space map centre O over C. It is rotated by θ so the attacker's space anchor (`book.anchors`, campaignbattle.js:484-488, or the instant-battle start side) lies toward the attacker's land home. That way each fleet hangs over its own side, which is design 1's idea.
- The true sky point is P = C + S·R_θ(p − O) at height H. Each frame, the direction d = normalize(P − eye) is used (design 2), which gives a little real parallax.
- S is chosen so the space play area fills about 55° from the zenith.
- Impostors are drawn at eye + d·R_draw in the sky pass, with no depth test against land and outside the fog.
- Apparent size is the true angle times a class exaggeration (capital 1.0, frigate 1.4, corvette 1.8). Fighters are glints.
- **Carrier binding.** The carrier is each side's live unit with a hangar (the `hangarOf` test, skyfleet.js:97), preferring the one nearest the inverse-mapped SkyFleet spot. The bound carrier is hidden from the impostor layer and drawn low by SkyFleet.
- When a new carrier is bound, it flies in along `flightPath` (skyfleet.js:116) for about 15-20 s. Waves wait for it (`canDrop` stays false), so the switch is never an instant pop.
- **Footprint.** The orbit area "over the map" is the inverse map of the play area times about 3. It decides wreck eligibility.
- **Bubble (M5).** True 1:1 scale at ORBIT_Z = 60000 in the land scene, beyond the 40000 far plane (landgame.js:728) from the land. The cut between the two mappings happens under a 0.6 s fade.
- **Time.** Both sims run at a 1/30 s tick and are coupled only by `pace` and backpressure. Effects are stamped with land time when they arrive.

### Sky LOD tiers (design 2's tiers, drawn in the sky pass)

| Tier | When | How | Draw calls |
|---|---|---|---|
| T0 glint | fighters | One instanced point-sprite batch, ≤ 600 | 1 |
| T1 impostor | other capitals, frigates and corvettes | `InstancedMesh` quads. M1 uses a tinted silhouette per type. From M4, optionally an atlas (8 yaws × 3 pitches), baked offscreen over several frames like `refreshSkyAtlas`. | 1 |
| T2 model | bound carriers (SkyFleet), plus up to 2 more large ships | Real model about the eye (`nearer`/`about`), sharing the engine-fx cap | 2-4 |
| Fire | rows with `target` ≥ 0 | `LineSegments` streams, pulsed | 1 |
| Flash | big deaths | additive sprites | 1 |

All materials must be ones the land WebGPU path can draw. Otherwise the layer is WebGL-only in M1, and WebGPU keeps only the SkyFleet carriers.

### Coupling rules (host decides; clients only see the results)

- **Wave pace:** `wavePace(s)` = 1/(0.75 + 0.5·superiority), clamped to 0.8-1.6.
- **Drops:** no carrier means `canDrop` is false and every entry spawns through `direct()`. A HUD line says why.
- **Bombardment:** `enableBombard(world, s, has, ship)` is called only when presence changes.
- **Bombing run:** charged while bombers are alive in orbit (landbase.js:715-765).
- **Tickets:** a lost capital ship costs its side −5 through `spend`. Winning the orbit adds a bleed bonus through `bleed`. Both are tunable.
- **Wrecks:**
  - Eligible: a CAPITAL or FRIGATE death inside the footprint, at most 1 per 45 s.
  - The impact point is the projected death point, clamped into the play area and moved at least 400 from HQs and capture-point centres.
  - About 5 s of warning: a marker ring, a shadow, a whistle and a radar mark. The fall itself is a 10-15 s `flightPath` arc with smoke.
  - On impact, the host pushes a `world.shots` blast with a neutral `from` and no kill credit, the same way `bombardShot` does (landbase.js:1124-1184, through `shotBlast` and `hurt`, land.js:6490, 5727).
- **Carrier death with crafts aboard:** crafts still in the hangar die through the existing "lost up there" branch (skyfleet.js:444-449). Riders must go through `riderOut`/`lose` (bug 21 family), never an orphan body.
- **Ground to orbit (M4):**
  - A watched list of the land structures named by `planetWeapons` (galactic.js:3164-3166) plus shield generators. When one dies, the worker gets `link {op: 'weapon', on: false}`.
  - Comms-post or Overlord seat orders become `command(side, {c: 'attack', …})`, using commands.js:63 and the precedent at overlord.js:222.
- **End of battle:** the land battle decides the match. An orbit that ends first freezes, and its winner holds orbit. A land battle that ends first freezes the orbit: survivors stay alive and no winner is forced.

### Multiplayer

**Who runs what**
- Only the Battlefront host runs the worker, unseeded. Lockstep is never involved (shooter.js:388).

**Messages to clients**
- `sh-o` digest at 5 Hz on `sendFast`: about 120 rows `[id, typeIx, side, qx, qy, hd8, hp%, flags+targetIx]`, with fighters aggregated per squadron. About 3-6 KB/s.
- Reliable `orb` events in `sh-e`: `types`, `carrier`, `wreck(t0, dur, from, to)`, `state` (including bombard presence, which ShooterNet does not carry today), `won`.
- Late join gets everything through the `sh-all` roster.

**Clients**
- They interpolate 300 ms behind and fill the same `SkyList`, so host and client skies agree.
- Wreck damage stays host-only (the client `hurt` is a no-op).
- Waves keep using the existing `shut`/`seat`/`sky` events.

**Pilots in multiplayer (M7)**
- The client sends `sh-op` steer tuples at 20 Hz. The host checks that the peer owns the craft and calls `steer`.
- The orbit worker keeps a per-pilot player for each peer, so `applyDirect`'s viewer check is met by setting `w.viewer` per input. Alternatively, a whitelist in our own worker; no upstream change either way.
- Each peer that is aloft gets a 15 Hz focus stream of entities and shots within 6 km.
- `release(peer)` must also kill the peer's craft (the lesson of bugs 1 and 27).

### Saves, mods, story

- **Saves.** Battles with an orbit cannot be saved (`shooterNoSave`, savegame.js:23). The galactic conquest pre-launch autosave is the recovery point, and `GalacticBattles.snapshot`/`restore` must keep `mode: 'combined'` (galacticbattles.js:32-62). Orbit saves come only after `bf/save` merges (M7+), through `savegame.snapshot` in our worker.
- **Mods.** Everything comes from the mod's data: ships (`shipChoices`), hangars, `Bombardment_Required_Orbital_Ships` and projectiles, and the planet's `Space_Tactical_Map` in galactic conquest. In skirmish, a `_MP_SPACE` map matched by planet name, else the first one. A type with no usable model falls back to an impostor sprite. Presets:
  - Low: 6 ships + 4 squadrons per side.
  - Normal: 12 + 8.
  - Epic: 24 + 16; only with ≥ 8 cores and after the M0 numbers.
- **Story.** The orbit runs no Lua and no tactical superweapons. Combined mode is offered only when `storyPlots` is empty and the battle is not linked. Galaxy-level story still fires through `applyResult`.

## Milestones (each playable on its own, behind `cfg.orbit` until its gate passes)

**M0: Two-sim runtime, invisible**
- Build: `orbitsim`, `orbitworker`, `Orbit` (frames only); the `?orbitbench` overlay with worker step ms, page decode ms, entity count and land frame p50/p99; the orbit toggles on and off every 20 s for an in-session A/B. Also `tools/bench-orbit.mjs` for headless step cost per preset.
- Playable: normal Battlefront; the orbit result is printed when it ends.
- Gates:
  - main-thread Δp50 ≤ 1.5 ms, Δp99 ≤ 3 ms;
  - orbit step p99 ≤ 12 ms on Normal;
  - no new long tasks (> 50 ms);
  - heap ≤ +150 MB;
  - jobs on/off A/B run, and the lower land p99 wins.
- No-go fallback: the Low preset only. If it still fails, stop at step 3 (a static `OrbitState`).
- Tests: `OrbitSim` in node (placement per side, 900 steps, damage happens, frame rows consistent, `summary` gives a carrier per side).

**M1: Sky war (look only, single player)**
- Build: `orbitsky` T0/T1-silhouette/fire/flash, the `draw`-closure hooks, carrier binding visuals in SkyFleet, distant booms.
- Gates: GPU ≤ 1 ms at 1080p; impostors never draw over terrain or show in a frozen water reflection; works with `?worker` and WebGPU, or degrades cleanly.
- Tests: mapping math (O maps to the zenith; the attacker anchor maps to the attacker-home side; parallax < 3°; inverse corridor maps back to the SkyFleet spot).

**M2: Orbit matters (single player)**
- Build: `orbiteffects` (pace, drops through `direct()`, bombard, bombing run, tickets), the wreck sequencer, the HUD strip.
- Gates: `test-shooter-orbit` green; a wreck impact has no hitch over 50 ms. In 5 playtests, at least 1 orbit outcome changes the ground before the match ends, and the median orbit length is 50-150% of the median match.
- Tests:
  - on a headless `LandWorld` (the skyfleet test harness): killing the carrier makes `canDrop` false, and `launch`/`board` go through `direct()`;
  - `enableBombard` follows the ship and is called only on change;
  - a wreck hurts inside R, does nothing outside it, credits no kill, and respects its cooldown;
  - a carrier dying with a rider in the bay leaves no `noAI` orphan (bug 21);
  - an orbit `won` never ends the land game.

**M3: Multiplayer sky**
- Build: `orbitnet` digest and events, client feed, late join, host leaves.
- Gates: ≤ 6 KB/s extra per client; host and client sky directions agree within 1° after interpolation; bombard state matches on clients.
- Tests: encode/decode round trip within quantisation; events dispatched through `ShooterNet.event` with a fake session.

**M4: Ground matters**
- Build: the planet weapon and shield link; comms-post and Overlord-seat fleet orders; optional atlas impostors if the M1 look review asks for them.
- Gates: frame budget still met; orders used in at least half of playtest matches.
- Tests: a structure death sends `link`, and the worker's special weapon goes off; an order reaches `execute`.

**M5: Ride up and back (single player; needs step 2's renderer-free pilot module)**
- Build: an "E: ride up" prompt on a landed friendly dropship; a rider room on the `goHome` climb, which is a new rider path; then a fade and `link launch` (pilot player as viewer). `state 'orbit'` hosts step 2's pilot controller, with the bubble at ORBIT_Z: full models within 4 km and shots from the focus rows. Lighting, fog and audio mode are snapshotted and restored. Coming down: dock, or "Surface" after death, then `board({who: 'me'})` and the bay view.
- Gates:
  - swap ≤ 100 ms once prewarmed;
  - bubble p95 ≤ 16.7 ms while the land keeps stepping;
  - no lighting or fog leaks after 10 round trips (screenshot diff);
  - no orphan bodies.
- Fallback for a no-go: the isolated iframe space view (the linkedmission.js precedent), fed by the same worker.
- Tests: `link` launch and dock; steer accepted for the pilot and refused for others; the ticket cost of a death in orbit.

**M6: Galactic conquest contested landings (needs step 3)**
- Build: a campaign option rather than a pending-dialog button; `canLand` relaxed for that option only.
- `combinedSetup` builds the land setup once, then a space sub-setup with the story calls skipped (no second `startTactical`/`takeStoryMap`).
- The orbit roster leaves out the companies that land.
- The result is `{...landInvasionResult, orbit: battleResult}`. `applyCombined` resolves every gid to its record first, applies the space removals, then the land result, then compacts once.
- Gates: a headless galaxy fixture where combined equals sequential with the same casualties; a 3-planet round trip with correct fleets, garrisons and owner.

**M7: Multiplayer pilots and saves**
- `sh-op` relay, focus streams, `release` cleanup.
- Orbit saves after `bf/save`.
- Airspeeder ascent past `AIR.ceil`; wreck props as cover.

**Every milestone runs:**
- `node tools/test-shooter-{reload,shuttle,melee,combat,crews,bots,feel,skyfleet}.mjs`
- `node tools/test-shooter-orbit.mjs`
- `node tools/test-module-graph.mjs`
- `node tools/test-space-direct.mjs` and `node tools/test-space-mirror.mjs`, since we reuse `applyDirect`/`SpaceRecorder`.

## Risks and open questions

1. **Main-thread budget.** Land sim, Shooter, decode and sky all share one thread. Mitigations: the M0 gate, 10 Hz frames, presets, and land bots at half rate while aloft.
2. **Thread oversubscription.** Job and route threads compete with the land page (scanjobs.js:227). Mitigation: `NOJOBS` by default, with the M0 A/B deciding.
3. **Placement drift from `Game.placeMap` (main.js:1069).** Galactic conquest uses the shared `placeCampaignBattle`. Skirmish uses only `placeInstantBattle`/`arrange`, with no map objects or fields.
4. **Space AI stalling with no human.** Mitigation: a commit timer that sends attack-moves after 90 s with no engagement.
5. **Pacing mismatch.** Mitigations: presets, worker `pace`, and the superiority-scaled wave pace before any hard block.
6. **WebGPU and `?worker` renderers.** The sky layer's materials must work on all three paths.
7. **Rider and orphan bugs 21, 22, 27.** A carrier death must route riders through `riderOut`.
8. **Upstream churn.** Hooks are about 12 lines across shuttle, shooternet, landgame and galactic. We depend on `SpaceRecorder`, `applyDirect`, `placeCampaignBattle` and `placeInstantBattle` keeping their signatures, which the tests catch.
9. **Unfair wrecks.** Mitigations: the warning, keeping impacts off capture points, no kill credit, and a cooldown.
10. **Open questions:**
    - Will step 2 ship the pilot controller and HUD as a renderer-free module that takes a host adapter?
    - Does `loadMap` in a worker accept Dynamic Map names, or is the skirmish orbit map limited to `_MP_SPACE` maps?
    - Can the bubble avoid a landgame draw-skip hook?
    - Should the Epic preset exist before M0 numbers on the user's hardware?

## Scores of the input designs (1-5, higher is better)

| | Feasibility | Fun | Risk (5 = low) | Merge-friendly | Testability |
|---|---|---|---|---|---|
| Design 1 (grow from SkyFleet, own worker) | 4 | 4 | 3.5 | 5 | 4.5 |
| Design 2 (perf-first, `SpaceMirror` + page World) | 2.5 | 4 | 2.5 | 3 | 4 |

- Design 1 is the base: no page World, no adapter over `SpaceMirror` internals, no upstream worker edits, and `OrbitSim` is node-testable.
- Design 2 contributed the measurement discipline, the sky-pass rendering, `OrbitState`, the `direct()` fallback, the pilot-as-viewer idea and the campaign option.

## Claims found wrong in the inputs

**Design 1**
- The `g.fleets` compaction in `applyResult` is at galactic.js:3253 and the retreat at 3254-3255, not 3279-3283. The argument about index shifts still holds.
- "combinedSetup = `landBattleSetup()` + `battleSetup().campaign`" is unsafe as written:
  - `battleSetup` runs story side effects (`startTactical`, `tacticalMapLoad`, `takeStoryMap`, galactic.js:3133-3135);
  - it diverts to `landBattleSetup` when `b.mode === 'land'` (galactic.js:3108).
- "A third choice button next to Begin and Resolve": the pending dialog is the mod's two-button `scriptUI` shell (galacticpending.js:290-296).
- "Bombardment `present` is already sent to clients … landgame.js:1407": that line is in `landSnapshot` (the save, landgame.js:1347). `ShooterNet` does not sync `w.orbitals`.
- "`state='orbit'` matches how `'dead'` is handled": `'command'` (shooter.js:7514) is the bodyless-camera precedent; `'dead'` respawns.
- "The `goHome` path is already there" for riding up: `goHome` climbs an empty craft that is already out of the battle (skyfleet.js:605). Carrying a rider is new.
- "Hold the queue (`unshift`) while grounded" would strand players. `launch` already has a `direct()` fallback (shuttle.js:277), and `board` bypasses the wave clock (shuttle.js:81-103).
- Minor stale anchors: `shipChoices` is at skyfleet.js:52 (not 55), `orbitShips` at 83 (not 87), and the module-graph worker rule at test-module-graph.mjs:110, 131-163 (not 45-51).
- Not verified: the map-size table and the "+150 MB" memory figure (a scratch run that is not reproducible here).

**Design 2**
- "Space `Renderer` lazily created on the land page's own WebGL renderer (`Renderer.create(container, spare)`)":
  - the land renderer can be a `MirrorRenderer` with GL in a worker (`?worker`, landgame.js:718-719), or WebGPU;
  - the constructor appends the canvas and an overlay to the container and resets the global fog (render.js:674-685).
- "The orbit runs with `switches: ['noscripts']`": the switches are read from the page URL inside `battleSnapshot` (spaceprobe.js:103), and `SpaceMirror` builds the start message itself (spacemirror.js:45, 109-116). This cannot be set per battle without an upstream edit.
- "`orbitsetup` ~250 lines, built the same way main.js does": this needs a large part of `Game.start` (main.js:420-560), `placeMap` (main.js:1069), a savegame-capable `game` for `snapshot` (spaceprobe.js:9), and full page models for every orbit unit through `SpaceMirror.apply` spawns (spacemirror.js:527-538). This is far larger than estimated.
- "Records are transferred, not cloned": only the typed arrays are (spacebattlehooks.js:142-144). `spawns`, `events`, `props` and `players` are structured-cloned on every step.
- Stale anchors:
  - `climbPath` is at skyfleet.js:166 (not 186);
  - `nearer` is at 673 (not 678);
  - the fleet compaction is at galactic.js:3249-3253 (not 3236-3239);
  - the worker switches are read at spacebattleworker.js:307 (`has`) from `m.switches`, not set at 337-342.
- `S.lost` is presented as existing behaviour that "stops new flights". No such flag exists in skyfleet.js; it would be new code.