# Step 4: space and ground battles at the same time (plan only, rebased on upstream's SkyBattle)

The first version of this plan (a headless orbit worker of our own, sky impostors drawn in the land sky pass, and an
`sh-o` digest streamed to clients) is dropped. Upstream built most of what it was for in `skybattle.js`. The old text
is in git (tag `battlefront-pre-upstream`, this file).

## What upstream's SkyBattle already gives us

`SkyBattle` (skybattle.js, started by `SkyWar` in skywar.js once the land battle is a second or so old) is a real space
`World` (the space game's sim, models, hardpoints and fighters) fought over the Battlefront map and drawn as a group
lifted `SPACE.height` over the ground:
- **Old M1, the visible orbit battle:** capital ship and frigate duels along the map's open edges, fighter squadrons
  dogfighting over the middle, turbolasers, death flashes. Real models, not impostors.
- **The wreck half of old M2:** a dead hull falls, breaks up, crushes ground units where it lands (`crush`, host only)
  and lies there as solid wreckage.
- **Old M3, multiplayer:** every screen steps the same World tick for tick from the host's `info` (seed, map, fleets,
  start tick, sent as the `'sky'` event; late joiners catch up `SPACE.catchUp` ticks a frame), the host checks
  `'skyh'` hashes, and settled wreck poses go to late joiners.
- Its random numbers are kept apart from the ground battle's, and its losses are refilled by hyperspace jumps.

Step 3 (see step3-orbit-shapes-ground.md) already hooks into it: the orbit record chooses each side's real hulls
(`fillSky`), only real reserves replace losses, losing the last bombard ship ends bombardment (`skyLost`), and
dropships launch from under a side's live warship (`shuttle.js launchFrom` → `SkyBattle.launchPoint`).

## Rules for everything below

- **Lockstep.** The sky battle is deterministic on every screen. Anything decided at start goes into `info` (as
  `info.orbit` does). Anything decided mid-battle by the host goes out as a tick-stamped event, for example
  `['skyi', tick, op]`, applied by every screen at that SkyBattle tick (clients are behind the host, so they hold it
  until their World reaches the tick; a late joiner gets the list with `info`). Never let one screen change the World
  on its own.
- **Reading the sky.** Ground effects read an `OrbitState` built from `sh.sky.space` (its `plan[].live`,
  `plan[].reserve`, `lost`), not from the World's internals. Host decides ground effects; clients only see results.
- **Our code in our modules** (`orbitfront.js`, `orbitstrike.js`, a new `orbitlive.js`), one guarded line per hook
  in `skybattle.js`/`skywar.js`/`shuttle.js`/`shooter.js`. Without a record or with "Orbit rules" off, upstream's sky
  plays as upstream's.

### `OrbitState` (page, pure, ~40 lines)

```
{ live: true, t,                     // SkyBattle tick
  sides: [{ warships: [{type, kind: 'capital'|'frigate'}], reserve: n, squadrons: n, bombers: n,
            carrier: bool,           // a live warship to launch dropships from (launchPoint !== null)
            bombard: bool,           // a live or reserve hull from Bombardment_Required_Orbital_Ships
            superiority: 0..1 }]     // its share of the warship hit points overhead
}
```
Step 3's static record is the `live: false` case; `orbitfront` methods read either.

## What remains to build

**M1: Orbit matters live (single player first, then the same events in multiplayer)**
- No carrier, no drops: when a side has no live warship in the sky battle, `launchFrom` gives null and its shuttles
  now just play their landing clip. Make `ShuttleWaves.drops(side)` also ask `OrbitState.carrier`, so that side walks
  in through the existing on-foot path (`direct()`/`walkIn`), with the deploy line saying why.
- Wave pace from superiority: `waveEvery` scaled by 1/(0.75 + 0.5 · superiority), clamped 0.8-1.6, on top of the role.
- Bombing runs follow the bombers alive in the sky battle (landbase.js `setupBombingRuns`/`bombRuns`), as bombardment
  already follows its ship.
- Tickets: a lost capital ship costs its side 5 tickets through `spend`; tunable.
- Wrecks: a warning before impact (ring, shadow, whistle, radar mark; upstream's fall is already a few seconds long),
  impacts kept off capture-point centres and HQs, and a decision on kill credit (upstream's `crush` credits the
  wreck's side through `airHurt`).
- Fighters: in galactic and Combined battles the sky battle's squadrons still relaunch as upstream's; limit them to
  the record's bombers and fighters (the record has to start counting them, orbitstate.js `orbitFromCampaign`).
- An orbit HUD strip: superiority, carrier, "Fleet lost".
- Tests: OrbitState from a stub `space` object; a side losing its last warship stops dropping; pace follows
  superiority; a capital loss costs tickets once on the host; nothing changes without a record.

**M2: Ground affects orbit**
- Killing the planet's ion cannon or shield generator on the ground removes it from the sky battle: a `['skyi', tick,
  {op: 'weapon', on: false}]` event.
- Holding a comms or command post lets the side give its sky fleet one order at a time (focus a hull, pull back):
  `['skyi', tick, {op: 'order', side, …}]`, applied through the World's own `orderMove`/attack orders.
- Tests: the event is applied at the same tick on a host and a stub client World, and the `'skyh'` hashes agree.

**M3: Ride up and back (single player)**
- Board a dropship going back up, ride in the troop bay, launch from a warship's hangar in the sky battle and fly a
  fighter there; dock or die and ride down with the next wave. The ground battle keeps running.
- Open question first: upstream's `SpaceShooter` (step 2, now upstream's) flies a craft in a full-screen space
  battle on the page World. Can it drive a craft inside the SkyBattle World, drawn over the land map, with its HUD and
  camera? If not, a small pilot controller for SkyBattle of our own, using upstream's `u.pilot` hooks in sim.js. Its
  inputs must be tick-stamped events too, or the flown craft breaks lockstep.
- Gates: no lighting, fog or audio leaks after 10 round trips; no orphan bodies (backlog bugs 21, 22, 27).

**M4: Galactic conquest contested landings (needs step 3)**
- A campaign option (the pending dialog has no slot for a third button); `canLand` relaxed for it only.
- The land setup is built once; the sky battle's fleets come from both sides' ships in orbit (`fillSky` with both
  sides holding hulls), and the companies that land are left out of it.
- The sky battle's survivors go back to the galaxy with the land result: a new, lockstep-safe galactic edit (resolve
  every gid to its record first, apply the space removals, then the land result, then compact once).
- Gate: a headless galaxy fixture where combined equals sequential with the same casualties.

**M5: Multiplayer pilots and saves**
- Pilots' inputs as tick-stamped events from clients through the host.
- Saves: today a load rebuilds the sky battle from the record, less the hulls already lost (OrbitFront
  `saved`/`restored`). A full sky battle save would need SkyBattle's World state in the land save.

## Risks and open questions

1. **Frame cost.** The land sim, the Shooter and the sky battle's World share the main thread. A galactic record can
   hold many hulls; only `show` fly at once and reserves are only preloaded, but measure before raising the caps.
2. **Upstream churn.** skybattle.js and skywar.js are young and change often; every merge must re-check the hooks
   (test-shooter-orbit, test-shooter-orbit-sky, test-sky-ships, test-shooter-shuttle).
3. **Determinism.** Any ground effect that feeds back into the sky battle must be an event at a tick, never a direct
   change on one screen; the `'skyh'` warning in the console ("this screen ran a different space battle") is the
   check.
4. **Pacing.** A sky battle may end long before the ground battle (no reserves left). Decide whether the survivor then
   simply holds orbit (pace and drops follow) or the sky goes quiet.
