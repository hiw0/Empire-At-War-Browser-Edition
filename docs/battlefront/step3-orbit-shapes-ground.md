# Step 3: the space battle result shapes the Battlefront ground battle (judged design)

**Status (2026-12, after the upstream merge).** M1-M4 are built. M5-M7 are open. The visible sky is now upstream's: our
`skyfleet.js` hulls and shuttle descent are retired, and the orbit record drives upstream's `SkyWar` (`skywar.js`, the
sky's own capital ships, dogfighters and strafing runs) and `SkyBattle` (`skybattle.js`, a real space World fought
over the map in lockstep). See "The sky: hooks into SkyWar and SkyBattle" below; the sections after it are the
original design, kept for its reasoning. Where they name `SkyFleet`, read SkyWar/SkyBattle.

## The sky: hooks into SkyWar and SkyBattle

Everything sky-side asks `orbitSkyPlan(sh, side)` (orbitfront.js, also `OrbitFront.skyPlan`). It returns undefined
without a record (plain skirmish, "Orbit rules" off, or a client before the host's record), so upstream's own choice
stands. With one it gives the side's real hulls (one name per hull, best first, less those already lost), how many to
show (`ORBIT[role].sky`), the capital ship for SkyWar (its station if it has no warship), and the `air` share and
`runs` flag added to each role in `ORBIT`.

| Where | Hook | Effect |
|---|---|---|
| skywar.js `noSkyShipsInConquest` | `&& !game.shooter?.orbit?.skyOn?.()` | A galactic battle gets a sky when someone holds warships in orbit; upstream keeps conquest skies empty because they "are to come from the space battle over the planet", which is what the record is |
| skywar.js `skySetting` (split out of `skyShipsPerType`) | shooter.js sends `skySetting` in the multiplayer setup | The host fills `setup.skyShips` before the record exists, so a galactic host would otherwise send 0 |
| SkyWar sides (`S.orbit = sh.orbit?.skyPlan?.(side)`) | `S.capital` from the plan | A side with no hull in orbit has no capital ship overhead |
| SkyWar `fightersPerSide` | `n * S.orbit.air` | hold/contest 1, open/home 0.5, lost 0.34 of the dogfighters |
| SkyWar strafing runs | skip `S.orbit?.runs === false` | Sides under an enemy orbit (lost, home) fly no strafing runs |
| SkyBattle `start` (host or alone) | `sky.sh.orbit?.fillSky?.(info, perType)` | Each side flies its real hulls, up to the smallest of its role's count, the "Sky ships per type" setting and the free duel edges; the rest wait in `plan[].reserve`. `info.orbit` tells every screen, so lockstep clients and late joiners replay the same fleets. A one-sided orbit is allowed (start fails only when no side has a ship) |
| SkyBattle `died` | reserve instead of refill; `sh.orbit?.skyLost?.(…)` | A lost warship is replaced by the next real hull still in orbit, then by nothing. When a side loses its last hull able to bombard, its orbital bombardment ends (host only, once). Squadrons still relaunch as upstream's |
| shuttle.js `launchFrom(side)` (`stepLaunch`, `faceFor`) | `sky.space.launchPoint(side)`, else the sky's capital | Dropships launch from under a side's warship in the space battle after `SkyWar.handOver`; this also fixes an upstream bug where launches stopped once `caps` was emptied. No ship: they come in from the haze as upstream's |
| OrbitFront `saved`/`restored` | the land save | A loaded battle's sky leaves out the hulls already lost and keeps a lost bombardment off |

Our orbit rules otherwise stay where they were: wave pace and on-foot reinforcements in `shuttle.js` (`waveEvery`,
`waveFirst`, `drops`, `walkIn`), strikes in `orbitstrike.js`, the Combined battle in `combined.js`, the deploy line
and chip in `orbitfront.js`. `OrbitFront.ships`, `skyCount` and `few` were SkyFleet's and are now only used by tests.

## Summary (what the player gets)

**Galactic conquest, Battlefront on**
- **Invading a planet after winning orbit.**
  - Your surviving warships, of the types that actually survived, fight in the space battle overhead (up to 3 at once along the open edges; the rest jump in from hyperspace to replace losses). The enemy has no hull overhead.
  - Your dropships come faster (12 s instead of 15 s).
  - If a `Bombardment_Required_Orbital_Ships` ship survived, you can call orbital bombardment. If bombers survived, you can call bombing runs. Both use the original data intervals, and you call them yourself with a key.
  - If the space battle was fought just before, the first bombardment is ready early (an "opening barrage").
- **Defending a planet whose orbit was lost.**
  - The enemy fleet looms over the far edge and its strikes land on your positions, with a warning first.
  - You get no air drops. Reinforcements march in on foot from your base or posts, at today's 15 s pace (home turf).
- **Raid.** This is the only galactic case of landing under an enemy-held orbit. The defender holds orbit, overhead ships and strikes. The raiders' first wave drops "under fire": some bot dropships are shot down. After that the raiders reinforce on foot, slowly.

**Skirmish "Combined battle"**
- Instant Battle gets a "Then fight for the surface" option.
- A short space battle plays first. Its Continue button then loads a Battlefront ground battle on the paired land map, carrying over who holds orbit.
- If the invader lost in space, it still lands, under fire.

Throughout, the HUD explains the situation: an orbit line on the deploy panel ("ORBIT HELD: Star Destroyer, 2x Victory overhead · drops every 12 s · bombardment 0:45") and a strike-charge chip next to the tickets.

Normal land and space battles, land RTS lockstep and the galactic simulation do not change for milestones M1-M5. No galactic file is edited before M6.

## Verified code facts (anchors)

**How galactic conquest sequences an invasion**
- **Space and land are separate events.**
  - Fleets meet at a planet. `GalacticBattles.update` (galacticbattles.js:315-366) pairs them through `defenderOf` (14-24), which skips hidden fleets.
  - With a human involved, `engage` (262-268) leads to `PendingBattle.begin` (galacticpending.js:103) and then `fight` → `startBattle` (galacticpending.js:268-269, galactic.js:2954).
  - AI against AI is autoresolved by `space()` (galacticbattles.js:141-181), which retreats the loser at :177.
- **The invasion is a later order.** The player uses `Galactic.land` (galactic.js:3383-3428), which calls `engage(...,'land')` at :3417. The AI uses `invade()` (galacticbattles.js:182).
- **Landing needs orbit.** `canLand` (invasion.js:100-114) refuses while a hostile fleet with units, or a hostile station, is in orbit, unless the landing is a raid. So in a normal invasion the attacker always holds orbit and the defender has nothing there.
- **The space result is thin.** `battleResult` (campaignbattle.js:609-673) returns `alive` gids, `station`/`stationLevel` and `winner`. `sides` and `victoryType` are added at spacecampaign.js:245-248. No hull health is carried.
- **Applying the space result.**
  - `applyResult` space branch: galactic.js:3238-3290.
  - It filters out the dead at :3250, where gids are `fi:ui` positions.
  - It retreats the loser on victory types 11 and 12 at :3254-3255.
  - The page goes back to the galaxy through `returnToGalaxy` (main.js:1695-1712) and `stageStart` (transit.js:89).
- **Freshness is already recorded.** `planet.lastSpaceConflict` is set for played battles (galactic.js:2961) and for autoresolved ones (galacticbattles.js:107). It is saved in the snapshot together with `time` (galaxy.js:362, 464). **So "was the space battle just fought" can be read from the land setup with no new galactic field.**
- **What the land setup already carries.** `landBattleSetup` (galactic.js:3431-3500) provides:
  - `campaign.galaxy` = `snapshotGalaxy`. Fleet unit tuples are `[type, carries, marker, {...}]` (galaxy.js:505-521).
  - `orbitOwners` (:3458): every owner with any fleet, transports included.
  - `bombingRun: orbitBombingRun(g, p, attacker)` (:3459, galacticautoresolve.js:176-205). This is for the attacker only.
  - `sides` (:3460) and `attacker.raid` (:3470).
  - `teamFactions: [attacker, defender]` (:3447). The world side, however, is `myTeam`-dependent (`attacker.side`, :3470; `battlePlayers` :3086-3101).
- **Planet `extra` is restored generically** (galaxy.js:467-477 written, 612-615 read back).
- **Galactic multiplayer.**
  - Every peer builds the same `landBattleSetup` (galacticmpbattle.js:154).
  - When Battlefront is on, it sets `shooter` (:155) and `shooterNet` roles, with peer 0 as host (:172-179).
  - Results pass a whitelist, `checkedResult` (:12-105).

**Land side**
- The `Shooter` is constructed at landgame.js:766 (`world.shooter`), **before** `setupBombard(world, setup.campaign || null)` (:1004) and `setupBombingRuns` (:1008).
- `setupBombard` (landbase.js:970-992):
  - In skirmish, every playable faction gets bombardment.
  - In a campaign, a side gets it only with a listed ship in orbit.
  - The data lists are: Empire `Star_Destroyer`, `Acclamator`, `Victory`, `Executor`, `Accuser`, `Admonitor`; Rebel `Calamari_Cruiser`, `Nebulon_B`, `Alliance_Assault_Frigate`, `Home_One`. I checked this against the game data.
- Strike functions in landbase.js: `enableBombard` :937, `canBombard` :951 (checks `sidePlayers[side].bombardmentOff`), `bombardTargetWhy` :1010, `orbitalBombard` :1016-1083 (resets `readyAt` to 260 s at :1080, `di` from `simRandom`).
- `setupBombingRuns` (landbase.js:719) maps a faction to its side with `findIndex`, so a mirror match picks the first side. `canBomb` (:759) checks `bombingRunOff`; `bombingRun` (:765) does not.
- Command path: `executeLand` cases `'bomb'` and `'orbital'` (landcommands.js:166-173).
- **The player's own side spends the strikes today.**
  - The land AI also runs the human's side under Battlefront (landgame.js:3222).
  - landai.js:92-108 fires bombing runs, gated by `IsBombingRunAvailable` (landbrain.js:829-830, which checks `bombingRunOff`).
  - Plan scripts fire both (aiplans.js:2103-2116 → landscripts.js:291-296).
- **Clients never see strikes.** Bombard shells go into `world.shots` (landbase.js:~1148) and bombers into `world.units` (:~861). `hookHost` only replicates `spawn` and `onShot` (shooternet.js:102-140).
- Clients do run `w.update`, with `hurt` as a no-op (shooternet.js:~397). Refusals come back as `sh-why` (shooter.js:6011, shooternet.js:428).
- `reinforcementHold` returns 0 in a campaign. `Skirmish_Automatic` modifiers, such as the comm arrays, are skipped in a campaign (land.js:2540-2572).

**Battlefront**
- `shooterWanted` (shooter.js:386-393) excludes `setup.net`, `campaign.linked` and `restore`.
- Constructor order: shooter.js:598 (`waves`), :599 (`sky`), :600 (`sky.prepare()`). Host `tick` steps `sky.plan`/`settle` and `waves.step` at :4198-4200. `clientTick` is at :4245-4249.
- Other locations in shooter.js:
  - `points` :4774; `respawnOne` :4806, where bots never pass `e.point`; `hq` :4867; `home` :4877, falling back to the conquest anchor
  - `refreshDeploy` :8331, with the "Boarding - shuttle launches" text at :8437
  - `drawTickets` :1314; `announce` :5556; `artyTarget` :6941; `dispose` :9107
  - conquest pools from `cb.attacker/defender.units` :1056-1083
- **shuttle.js**
  - `WAVE = {every:15, first:3, ...}` :8; `clock` :33-40; `add` :54-65, where a human goes straight to `board()`; `step` :126-134, the only use of `WAVE.every`.
  - `zones()` :227 returns `sh.points()` when that list is non-empty. `launch` :260 calls `direct()` only when there is no zone, and `direct()` (:349) spawns on foot at `e.point || home || hq`.
  - In `fly` :403-476, the descent is added to the hold and the `shut` event goes out. `onLost` → `lose` → `boardFailed()` shows "Could not deploy". "Shot down" only appears from the ride room (shuttle.js:660).
- **skyfleet.js** (retired in the upstream merge; kept here as the design's starting point)
  - `shipChoices` :50-79 falls back to the station's ships and then to any ship of the faction. test-shooter-skyfleet.mjs:75-79 asserts that an orbit holding only a frigate shows Calamari_Cruiser.
  - `prepare` :221-229 picks one type per side; `plan` :233-285 places one record per side and skips an empty list at :257. The name slot is `''` at :274.
  - `netFleet` accepts records of length 6 or more (:301), so extra fields are backward compatible. `load` hides `DAMAGE` meshes (:324). `shipOf` :348 falls back to an ally's ship. `descentFor` returns 0 with no ship (:384-388).
- **Key conflict.** `KeyB` is already `DIRECT_VIEW` (keybinds.js:51), and Battlefront uses it for the view toggle (shooter.js:7393). `KeyZ` is bound only to page-0 `SUPER_WEAPON`, which is handled in the space hud.js:1094 and ui.js:636.

**Skirmish path**
- Instant Battle builds `{mode:'space', type:'instant', instant:{armies}}` (instantmenu.js:947-965). `openInstantBattle` receives space `maps` only (instantmenu.js:58, called from main.js:3186).
- Both summary Continue paths end in `toggleMenu` unless there is a `campaignOutcome` (summary.js:108-109, 163-164).
- SP instant battles also run in the worker (main.js:2026). The page mirror carries `type`, `player.team`, `health` and `dead` (spacemirror.js:431-456, 600); dead entries are pruned at :756.
- `w.winner` is a team object (instantrules.js:44).
- **Map pairing.** 20 of the 24 `_MP_SPACE_X.TED` maps have an `_MP_LAND_X.TED`; Coruscant, Kashyyyk, Kuat and TheMaw do not (data probe). Planet types point at `_Space_Planet_*`/`_Land_Planet_*` campaign maps instead (data probe: Abregado_Rae → `_Space_Planet_AbregadoRae_01.ted` / `_Land_Planet_AbregadoRae_02.ted`).

## Architecture

Design 3 is the base: a pure record derived on the land side from `setup`, keyed by team. I grafted in:
- from design 1: map name pairing, the mirror-match fix for bombing runs, data-driven strike presence, and an on/off setting;
- from design 2: an incoming-strike warning visible to both sides, the client replaying strikes through the real functions, the sky record growing compatibly, and later the "scars" and wreck.

### Data flow
```
GALACTIC: space battle → applyResult (survivors only) … player/AI lands → landBattleSetup (campaign.galaxy, orbitOwners,
          bombingRun, attacker.raid; planet.lastSpaceConflict + galaxy.time already in the snapshot)
          → LandGame → new Shooter → OrbitFront(orbitOf(setup)) ─┬ SkyWar/SkyBattle via orbitSkyPlan (real survivors, per role)
                                                                  ├ ShuttleWaves clock/step/add/launch (pace, drops or on foot)
                                                                  ├ strikes: gate, opening barrage, reserve window, player call, net
                                                                  └ HUD: deploy line, ticket chip, announcements
COMBINED: instant space → gameOver: orbitFromSpace(page mirror) → summary Continue → stageStart(land setup + setup.orbit)
          → same OrbitFront
```

### New `public/js/game/orbitstate.js` (pure; imports only `db`; node-testable, ~180 lines)
```js
// indexed by land TEAM (teamFactions order), so mirror matches work
{ v:1, src:'galactic'|'combined', raid:false, fresh:true,
  teams:[ { faction:'EMPIRE', ships:['Star_Destroyer','Victory_Destroyer'], bombard:'Star_Destroyer'|null, bombers:{type,count}|null, station:null },
          { faction:'REBEL',  ships:[], bombard:null, bombers:null, station:'...'|null } ] }
```
- `orbitOf(setup)` returns `setup.orbit`, otherwise `orbitFromCampaign(setup.campaign)` when there is a campaign and it is not `linked`, otherwise `null`.
  - `null` means plain skirmish, and every hook falls back to today's behaviour with `??`.
- `orbitFromCampaign(cb)`:
  - Reads fleets at `cb.planet` that are not on a leg (accessor `Array.isArray(u) ? u[0] : u.type`, as at skyfleet.js:91).
  - Classifies warships with `bigShip`/`tierOf`, moved or copied from skyfleet.js:37-43.
  - Takes the bombard ship from the faction list, as at landbase.js:964-968.
  - Takes the station from `planets[p].station`/`stationOwner`, and `fresh = galaxy.time - planets[p].lastSpaceConflict < ORBIT.freshWindow`.
  - Uses `cb.bombingRun` for the attacker only, as the original does.
  - **Holding orbit is based on warships, not on `orbitOwners`.** `orbitOwners` counts transports, so a raider would wrongly "hold" orbit.
- `orbitFromSpace(units, squads, factions)` is the Combined source: live non-squadron big ships per `player.team`, plus bomber squadrons through `Ship_Class` BOMBER → `Land_Bomber_Type`.
- `roleOf(rec, team, isDefender)` returns one of:
  - `hold`: we have warships or a station, and no hostile team has any;
  - `contest`: both sides have them;
  - `lost`: we have none and the enemy has some; a defender gets `home` instead;
  - `open`: nobody has any.
- `ORBIT` holds the tuning, all of it **ours**:
  ```js
  hold:{every:12,first:3,drops:true,sky:3}, contest:{every:15,first:3,drops:true,sky:1},
  lost:{every:22,first:3,drops:false,firstDrop:true,aa:0.25,sky:0}, home:{every:15,first:3,drops:false,sky:0},
  open:{every:15,first:3,drops:true,sky:1}, barrage:45, freshWindow:<tuned>, reserve:30
  ```
  `open` and `contest` reproduce today's `WAVE` exactly.

### New `public/js/game/orbitfront.js` (`class OrbitFront(sh)`, ~250 lines)

| method | used by | returns |
|---|---|---|
| `skyPlan(s)` / `fillSky(info, n)` / `skyLost(…)` / `skyOn()` | SkyWar sides, SkyBattle `start`/`died`, `noSkyShipsInConquest` | see "The sky: hooks into SkyWar and SkyBattle" (replaced SkyFleet's `ships`/`skyCount`) |
| `waveEvery(s)` / `waveFirst(s)` | shuttle `step` / `clock` | seconds |
| `drops(s)` | shuttle `add` / `launch` | `false` = on foot through `direct()` |
| `doomed(F)` | shuttle `fly` (M5) | host only; never for a load holding `who !== 'bot'` |
| `tick()` | host `tick` | one-time strike gating, reserve window |
| `call()` / `remoteCall(peer, m)` / `netStrike(ev)` | key, `sh-orb`, `orb` | `why` string or null |
| `line(s)` / `chip()` | `refreshDeploy` / `drawTickets` | HUD text |

How the side maps to its team and allies:
- Side to team is `game.teams[s]`, which matches the team index of `teamFactions`.
- A side with no ships uses its ally's role for the sky, as `shipOf` already does.

**Strike gating** runs once, on the first host tick after `w.time >= 0.5`, the same trick as skyfleet.js:240.
- For each side not in `hold`/`contest`: `enableBombard(w, s, false)`. This is needed for Combined, where the skirmish rule arms everyone.
- Combined holder:
  - call `enableBombard(w, s, true, db.type(rec.bombard))`;
  - call `setupBombingRuns(w, {bombingRun})`;
  - then, if `findIndex` picked the wrong side in a mirror match, move `w.bombRuns[wrong]` to `w.bombRuns[right]` (from design 1).
- When fresh: `bombardOf(w, s).readyAt = w.time + ORBIT.barrage`.
- Galactic bombardment presence and bombing runs are otherwise already correct.

**Reserve window** (from design 3, with no upstream file edits):
- While a strike is ready and a human of that side is alive, set `sidePlayers[s].bombardmentOff` and `bombingRunOff` for `ORBIT.reserve` seconds, then clear them so the side's AI uses the strike.
- Save and restore a value a script already set (scripts.js:605).
- The player's own bombard call clears the flag around the call.

**Player call**
- The host calls `executeLand(game, side, {c:'orbital'|'bomb', x, y})` at the `artyTarget` spot and flashes any `why`.
- A client sends `{k:'sh-orb', kind, x, y}`. The host checks the peer's side through `sh.remotes`, clamps the coordinates, and answers `sh-why` on refusal.

**Network events**
- After a strike the host pushes `['orb', kind, side, x, y, di]`.
- Clients replay a bombardment for real on their own world: force `bombardOf` ready, call `orbitalBombard`, then set `run.di = di`. Client `hurt` is a no-op, so the replay is visual only.
- Both sides get a red ring and "Strike inbound!" through `announce`. The ring idea is from design 2.

### Hooks (each 1-5 lines; nothing reformatted)

| file:line (function) | change |
|---|---|
| shooter.js (constructor) | `this.orbit = new OrbitFront(this);` (SkyWar is made later, in `frame`, once `t > 1`) |
| shooter.js:4198 (`tick`), 4246 (`clientTick`) | `this.orbit.tick()` / `this.orbit.clientTick()` |
| shooter.js:7399 (`input`) | `if (pressed(e, 'SHOOTER_STRIKE')) this.orbit.call();` |
| shooter.js:8437 (`refreshDeploy`), 1314 (`drawTickets`) | orbit line, on-foot text ("Reinforcements arrive in N s"), chip |
| shooter.js:185 `CFG_DEFAULT`, settings | `orbit: true` ("Orbit rules" on/off, read on the host, like `shuttle`/`sky`) |
| shooter.js:9107 (`dispose`), 3211-3218 (controls help) | `this.orbit?.dispose()`, one help row |
| keybinds.js:69 | `{ id:'SHOOTER_STRIKE', page:5, ..., label:'Battlefront: Orbital strike', keys:['KeyZ'] }` (not B: B is `DIRECT_VIEW`) |
| skywar.js, skybattle.js (upstream) | the guarded one-liners listed in "The sky: hooks into SkyWar and SkyBattle" (these replaced the skyfleet.js `prepare`/`plan` hooks) |
| shuttle.js:38 (`clock`), 132-133 (`step`) | `this.sh.orbit?.waveFirst(s) ?? WAVE.first`, `this.sh.orbit?.waveEvery(s) ?? WAVE.every` |
| shuttle.js:54 (`add`), 260 (`launch`) | no drops: queue the entry so `waiting()`/`launchIn` keep counting down; `launch` calls `direct()` for each entry (first wave excepted for `lost`) |
| shooternet.js:156 (host), 596 (client `event`) | `sh-orb` → `remoteCall`; `orb` → `netStrike` |

Notes on these hooks:
- shuttle.js, skywar.js and skybattle.js are upstream files now, so every hook there is a single guarded line (`?.`) that is a no-op without a record; each upstream merge must check they survived (`tools/test-shooter-orbit.mjs`, `test-shooter-orbit-sky.mjs`, `test-sky-ships.mjs`).
- shooter.js gets about 8 single lines.
- The orbit-only logic lives in orbitfront.

## Milestones (each playable on its own)

**M1: The sky shows who holds orbit (galactic)**
- Scope: orbitstate.js (`orbitOf`, `orbitFromCampaign`, `roleOf`); orbitfront.js (`ships`, `skyCount`, `line`); the sky hooks (now SkyWar/SkyBattle); the constructor and deploy-line hooks.
- Play it: invade after winning orbit and see your real survivors (up to 3) over your edge. The defender's sky is empty. An orbit with only frigates shows a frigate. A raid shows the defender's ships or station.
- Acceptance checks: with no record, the sky is as today; a plain Battlefront skirmish is unchanged.
- Tests (new `tools/test-shooter-orbit.mjs`, harness from test-shooter-skyfleet.mjs:1-30):
  - fixtures: leg and other-planet fleets are excluded;
  - a fleet of transports only gives role `open`;
  - a raid under a station gives attacker `lost` and defender `hold`;
  - `fresh` from `lastSpaceConflict`;
  - `orbitOf({mode:'land'})` is null;
  - the record survives a JSON round trip;
  - the sky plan gives the denied side no hulls and the holder its real ones (now `test-shooter-orbit-sky.mjs` against SkyWar/SkyBattle).

**M2: Air superiority**
- Scope: the shuttle hooks and the on-foot deploy text.
- Play it: the attacker drops every 12 s. The defender marches in from the base or posts every 15 s. Raiders reinforce on foot every 22 s.
- Tests:
  - `ShuttleWaves` with a stub `sh` plus `orbit`: the holder launches at 3, 15, 27…;
  - a no-drop side makes no `w.reinforce` calls and its entries reach `direct()`;
  - `waiting(side, 'me')` stays true while queued;
  - with `sh.orbit` undefined, the timings are exactly 15 s (test-shooter-shuttle.mjs also guards this).

**M3: Orbital strikes for the player**
- Scope: gating, opening barrage, reserve window, `SHOOTER_STRIKE`, `sh-orb`/`orb`, the client replay, the ring and announcement, the HUD chip (`bombardCharge`, `bombRunCharge`).
- Play it, in galactic SP and MP and in plain Battlefront skirmish (where the skirmish rule becomes usable): call bombardment on a held post, or watch a ring and dive for cover.
- Tests (LandWorld prototype fake from test-land-bombard.mjs:22-43):
  - after gating, the holder's bombardment is present and the loser's is not, even in a skirmish-like world;
  - fresh gives `readyAt == 45`;
  - the reserve window sets and clears the flags and restores a script value;
  - a call before ready returns a `why`;
  - `remoteCall` from the wrong side is refused;
  - the host queues `['orb', …, di]`, and a client-world replay keeps every unit's health unchanged and uses the same `di`;
  - the mirror-match bombing run lands on the right side.

**M4: Combined battle (skirmish, single player)**
- Scope:
  - combined.js: `pairedLand(spaceMap)` pairs by name (`_MP_SPACE_X` → `_MP_LAND_X`, 20/24); for campaign maps it falls back to the planet type (`Space_Tactical_Map` → `Land_Tactical_Map`); otherwise the player picks.
  - `landSetupFrom`: `{mode:'land', mapFile, preBuilt, teamFactions, players, shooter:true, orbit}`, with no `instant`, `type` or `net`.
  - `toGround` → `stageStart`.
- Hooks:
  - main.js:3186 passes the land maps;
  - instantmenu.js:947-965 adds an option row shown when Battlefront is on, there are 2 teams and no net, and puts `combined:{land}` into the setup;
  - main.js `gameOver` (:1727) captures `orbitFromSpace(...)`;
  - summary.js:109 and :164 gain `else if (game.setup?.combined) toGround(game);`.
- Play it from the main menu.
- Tests:
  - `orbitFromSpace` on fake mirror entities (Star_Destroyer plus TIE_Bomber_Squadron gives bombard plus `TIE_Bomber_Bombing_Run`);
  - Tatooine pairs and Coruscant gives null;
  - `shooterWanted(landSetupFrom(...))` is true;
  - wiping out team 0 makes the invader `lost`.

**M5: Landing under fire**
- Scope:
  - The first wave of a `lost` side still drops.
  - The host rolls `aa` per bot-only flight. A doomed craft is killed during upstream's `stepLaunch` flight down (our skyfleet descent and its `F.guard` are gone, so check what upstream's launch leaves targetable). It goes through the existing transport death → `onLost` → `lose` → `done(null)`, which releases conquest `pending`.
  - Flak puffs on clients come from a `['flak', key]` event.
  - Humans are never doomed; their ride only shakes.
- Play it: a Rebel raid under an Imperial station, or a lost Combined space phase.
- Tests:
  - `doomed()` is 0 with a human aboard;
  - a stubbed roll dooms a bot flight;
  - `pending` is released;
  - the host queues `flak`.

**M6 (stretch): The space battle is remembered**
- Scope:
  - From design 3: `noteSpaceBattle` (`kept` fractions) at galacticbattles.js:176 and galactic.js:3250, plus the `extra` line at galaxy.js:476. A narrow win gives no barrage and 1 hull.
  - Optionally, from design 2: hull `hulls` in `battleResult` (campaignbattle.js:664) and `checkedResult`, damage proxies and `DAMAGE` meshes on the sky hulls, and a wreck sinking on the horizon. The `sky` record grows to 8 fields, which old peers ignore.
  - These are the first galactic (lockstep) edits: deterministic, rounded, not in `galaxyHash`.
- Tests: an autoresolve run gives `orbitBattle` (test-galactic-autoresolve.mjs harness); save round trip; `checkedResult` sanitises `hulls`.

**M7 (stretch): Combined battle in multiplayer**
- Peer 0 broadcasts the land setup on the session. Each peer then calls `relaunch({...landSetup, shooterNet:{role, session, me, name}})`, the shape at multiplayer.js:1922.
- Until M7 the option is hidden in multiplayer.

**Run at every milestone:**
```
node tools/test-shooter-{reload,shuttle,melee,combat,crews,bots,feel}.mjs && node tools/test-shooter-orbit.mjs && node tools/test-shooter-orbit-sky.mjs && node tools/test-sky-ships.mjs && node tools/test-module-graph.mjs && node tools/test-land-bombard.mjs
```
Add `node tools/test-galactic-autoresolve.mjs` from M6. Update progression.md with original-versus-ours notes:
- **Original rules:** orbit required to invade; bombardment needs a listed ship; bombing runs need bombers.
- **Ours:** tempo by role, landing on foot, barrage, reserve window, AA, Combined.

**Multiplayer and performance**
- **Multiplayer.**
  - `orbitOf(setup)` is pure. In galactic MP every peer builds the same setup (galacticmpbattle.js:154), and link clients get the host's copy (shooternet.js:85-88).
  - Waves, AA and strikes run on the host only. Clients use the record for the HUD and replay `orb`/`flak`.
  - Lockstep is untouched for M1-M5, because no galaxy state changes and `shooterWanted` excludes `setup.net`.
- **Performance.**
  - The record is built once and costs O(fleet units).
  - The sky battle shows at most 3 warships a side at once (the duel edges and "Sky ships per type" cap it further); upstream's own sky shows 1 capital ship and 3 frigates a side. The frame cost of SkyBattle with a large real fleet in reserve is unmeasured: reserve hulls are only preloaded, not simulated.
  - Strikes run at the data intervals. Network traffic is about one event per strike.

## Risks and open questions
1. **Every galactic Battlefront defense changes**: the defender gets no hull and walks in. This follows from the original orbit rule. It is guarded by the "Orbit rules" setting (default on) and keeps today's 15 s pace.
2. **The reserve window can leak.** aiplans `Bombing_Run` → landscripts.js:291 → `bombingRun`, which does not check `bombingRunOff`. If a test or playtest shows plan scripts firing during the window, add one guarded line in landscripts.js (`if (this.w.shooter?.orbit?.held(p.id)) return 'Held'`), as design 1 proposed.
3. **Client replay of bombing runs.** `bombingRun` pushes local bomber units into the client's `world.units`. M3 must check that snapshot reconciliation leaves them alone. If it does not, the client replays only bomb blasts as a cosmetic.
4. **`KeyZ`** must be confirmed unused by any land or Battlefront handler. It is the RTS super-weapon key, so it is a natural fit.
5. **AA kills after `F.guard` is restored**: the timing must not strand riders. Bots spawn in `cargo` on landing, so a craft killed before cargo spawns nobody. Test this.
6. **`ORBIT.freshWindow`** must be tuned against galactic time. **3+ factions in orbit**: role is per team and allies share.
7. **Planet shield** (`bombardTargetWhy`) and the planetary Ion Cannon or Hypervelocity Gun as ground objectives (from design 2): a good follow-up once M3 is in.

## Scores of the input designs (1-5)

| Design | Feasibility | Fun | Risk (5 = low) | Merge-friendly | Testability | Notes |
|---|---|---|---|---|---|---|
| 1 (orbithold, strikes first) | 4 | 3.5 | 3.5 | 4 | 4 | Best data grounding and map pairing; its Strict mode and raid logic are broken (see below) |
| 2 (tiers, scars, flak) | 3 | 5 | 2 | 2.5 | 4 | Most vivid; needs edits in campaignbattle.js and galacticmpbattle.js for M2; flak fights the descent invulnerability |
| 3 (pure orbit state) | 4.5 | 4 | 4 | 4.5 | 4.5 | Chosen as base: no galactic edits for M1-M3, no AI file edits, keyed by team |

## Claims found wrong in the inputs
- **All three designs:** the default strike key `B` is already `DIRECT_VIEW` (keybinds.js:51), which Battlefront uses for the view toggle (shooter.js:7393).
- **Design 1:**
  - **Fleet tuple.** Design 1 gives fleet units as `[typeName, owner, markerId, {...}]` (galaxy.js:342-358). That range is the garrison/structure list. Fleet units are `[type, carries, marker, {...}]` (galaxy.js:505-521).
  - **Strict mode via `points()`.** "Strict through the `points()` hook" does not stop air drops: `zones()` returns `points()` when it is non-empty (shuttle.js:227), so a flight still flies to `home`. `direct()` only runs when there is no zone (shuttle.js:260-277). Its own test ("no `w.reinforce` calls") would fail.
  - **Raids.** `holds()` from `orbitOwners` treats a raider as holding orbit: `orbitOwners` includes any fleet with units, transports too (galactic.js:3458). The raid would not play as described.
  - **The 2x multiplier.** The "cut-off multiplier from the data" comes from `Skirmish_Automatic` comm-array modifiers. These are skipped in campaign battles (land.js:2548), and `reinforcementHold` is 0 in a campaign (land.js:2568). Using them in galactic battles is our own rule, not the original's.
- **Design 2:**
  - It says the SP tooltip is at main.js:3062; it is at :3063 (minor).
  - The "straight landing with no ship" is in `descentFor` returning 0 (skyfleet.js:384-388), not at 568-582.
  - Its flak doom needs the craft to be killable during descent, but `F.guard` keeps it untargetable until `land()` (skyfleet.js:589-596).
- **Design 3:**
  - **Map pairing.** Pairing through planet types fails for Instant Battle maps: planet types reference `_Space_Planet_*`/`_Land_Planet_*` campaign maps (data probe), not `_MP_SPACE_*`.
  - **Shot-down message.** "`onLost` ends in 'Your shuttle was shot down' (shooter.js:5719)" is wrong. `onLost` → `lose` → `boardFailed()` with no flag shows "Could not deploy". "Shot down" comes only from the ride room (shuttle.js:660).
  - **Line numbers.** `orbitShips` is at skyfleet.js:83-93, not 85-95 (minor).
- **Designs 1 and 2:** neither noticed that freshness is already available from `planet.lastSpaceConflict` plus `galaxy.time` in the snapshot (galactic.js:2961, galacticbattles.js:107, galaxy.js:362/464). Design 2 adds a new saved field partly for that; design 3 also misses it.