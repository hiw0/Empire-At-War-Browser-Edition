# Battlefront mode: survey and improvement backlog

**Status after merging upstream main (2026-12).** This survey was written against the code of 2026-11-29; line
numbers below are from then. Since then:
- **Bug 17 (hero duplicates) is fixed upstream too, the same way** (`!c.hero` in the respawn card filter); the merge kept one copy.
- **The netguard move check is replaced.** Upstream's `Shooter.remoteState` checks a client's moves against
  `REMOTE_MOVE` for its clock-based playback, so our `moveAllowed` is gone. netguard.js keeps only the fire check
  (`fireAllowed`, one token per gun, bug 26) and `guardClock`.
- Bug 2 (stalled crew claims): upstream added its own `crewStalled`/`CREW_STALL`; the merge kept our claim lifecycle
  (`claim`/`release`/`claimStep`) instead.
- Bug 6 (saves): our Battlefront saves (`shootersave.js`) stay; upstream has none.

I re-read the code behind the doubtful claims and they hold. These are confirmed:
- **Rapid fire:** `rapid()` adds a unit-wide DAMAGE mod (shooter.js:6127).
- **Client heroes:** `remoteDeploy` skips `rapid()` for heroes and leaves an empty `if (!hero) {}` (5539-5542).
- **Radar throttle:** `radarAt = now` never throttles anything (8141).
- **Exit and AI control:** `eject()` resets `noAI` for anyone but `this.body` (4142), and the `remoteExit` ride branch does not set it back (5638).
- **Hero respawn:** hero cards have no `foot` field, so they land in `cars` (4510, 4382).
- **Bots on the move:** `ready()` and `footGun()` refuse to fire when `u.v > 2` (1887, 1870).
- **Squad spawn:** shuttle `board()` snaps to `near(zones, e.point)` (shuttle.js:83).
- **Head hits:** `stats.heads++` counts every head hit (2670).
- **Radar loop:** it has no `cloaked` check (8591).
- **Cover:** the target-side skip in `rockCut` is at 5094.

## 1. How Battlefront works

- **Entry.** `shooterWanted(setup)` (shooter.js:361-368) turns the mode on from the URL, window globals or setup. It excludes net, linked and restored battles. landgame.js:765 builds the `Shooter`, and landgame calls into it at about 39 points. land.js has about 25 more `if (this.shooter)` branches (land.js:2581-2624, 5371, 5724, 5918, 6340-6513, 9402).
- **State.** All tuning constants sit in one block (shooter.js:32-147). The constructor (371-589) sets about 200 fields, including tickets (`TICKETS.start` 150) and the conquest record.
- **World hooks.** On the first host `tick()`, the mode monkey-patches the world (3818-3881): `w.hurt` (credit, assists, tickets, wrecks, hit FX), `onShot`, `onImpact`, `onCapture`, `onScriptSpawn`, and `order`/`advance` through `hook()` (1250-1294).
- **Host tick** (3817-4011):
  - crew claims every 1 s (`claimCrews` 4058) and the crewed per-frame loop (3896-3946);
  - tickets and `bleed()` (1201), plus `lastStand()` (1174) and then `beat()`;
  - bot AI: `organize`/`directSide` every 2 s, `think` every 0.25 s, `spreadOut` every tick;
  - respawns.
- **Input.** `input()` (6942) handles keyboard and mouse, with mouse look only under pointer lock (7022-7029). `gamepad()` (2881) uses a 1.6-power dead-zone curve and an `assistTarget()` slowdown (2964). Keybinds come from keybinds.js:152-169.
- **Frame.** `frameCore` (7132-7359) merges the input sources (7174-7216). It runs the camera's five modes, with collision against terrain only (7311-7312). It also handles FOV and sprint/zoom/scope (7321-7326), recoil payback through `kickDebt` (7225-7232), `aimRay` (7078) and the HUD.
- **Movement.**
  - On foot, `pilotStep` (791-910) gives instant velocity, a 1.7x sprint, 0.65x when aiming and 0.45x when crouched. It also runs the dodge, a vertical-only jump, and spread/bloom (877-889). The body is snapped to the terrain every frame (870).
  - In the air, `airStep` (2674-2737) chases mouse yaw, with BOOST and a barrel roll.
  - Pose and first-person arm/gun alignment are in `pose()` (7361-7484).
- **Weapons.**
  - `setupGun` (6094) and `rapid()` (6119) give heat guns 3.5x fire rate and 1/3 damage.
  - `recoil()` (6070) is fed by landgame.js:1086-1091. Heat and magazine handling is in `coolGun` (6150) and `reload` (6135).
  - Grenades: `nadeWeapon`, `lobPlan` and `throwNade` (6440-6712). `lobPlan` is a copy of land.js `lob()` (411).
  - Artillery: `artyControl`/`artyTarget` (6511-6556). Melee: 1334-1440. Rocket lock: `lockOn` (6720).
- **Hit detection.** Shots stop at rocks through `rockCut` (5080), called from land.js:6381. Bot sight uses `lineClear`/`solidAt` (2599-2648). Head hits are scaled in `hitScale` (2658).
- **Bots.**
  - `isBot` (1465) counts any lone AI soldier.
  - `organize` (1974) forms fireteams of 4. `directSide` (2020-2118) assigns capture-point roles: attack, defend, or hunt.
  - Movement: `march` (2211) in 260-unit bounds along `alongRoute`/`boundTo` (2134-2180), and `overwatch` (2292).
  - Each bot's `think()` (1511-1623) chains retreat, cover (2532), `combat()` (2384) and `reposition()` (1702).
  - Shot gating comes from land.js through `ready()` (1883), `footGun()` (1868) and `aimError()` (1900), with suppression in 1936-1958.
  - `drivers()` (2339) controls how bot-crewed vehicles fight.
- **Vehicles.**
  - `made()` (604) adds `q.crew` and puts the squad in `this.crewed`. Empty vehicles idle through `parked()` (776).
  - The player's Enter runs `enter()` (4155): a free vehicle (`drive()`, 4190), then a gun seat (`takeGun()`, 4228), then a garrison (landbase.js:1245/1430).
  - Exits: `leave()` (4246-4313), `eject()` (4129), `stepOut()` (4335). The vehicle HUD is `seatView`/`drawVehicleHud` (3323-3417).
- **Rules.**
  - `spend()` (912) costs 1 ticket per soldier and 2 per vehicle. Team tickets are in 937-962.
  - Conquest: `conquestSetup`/`Tally`/`Holds`/`Outcome` (998-1172), which hook into landgame.js:3274 and 4566.
  - Classes: `classes()` (4365-4444) has three fallback layers.
  - Respawns: `respawnBots`/`respawnOne` (4477-4560), with the field cap of 50 and `trim()` (668).
  - Heroes: unlocks at 5832-5841 and galactic hero landing at 6270-6338.
- **Deploy.** `openDeploy`/`refreshDeploy` (7942-8076) and `mapClick` (7781) pick the class and spawn point. `deploy()` (5317) then runs, then `possess()`. Shuttle waves (shuttle.js) hold the rider in `u.inside` until `riderOut`, `out()` and then `boarded()` (5380).
- **HUD and audio.**
  - The DOM is built in 7584-7738 and styled by `SHOOTER_CSS` (186-328).
  - `drawHud` (8083-8168) covers hit markers, reticle and hurt arcs. Other drawing: `drawTags` (8170), radar (8544), compass (8393), kill feed (8442) and scoreboard (8642).
  - Damage taken goes through `hurtSeen` (3801) and `hurtMe` (6909).
  - Audio: `soundSetup`/`route`/`hearing`/`whizzes` (3496-3725). Visual grading: `grade` (3091).
- **Net** (host-authoritative). shooternet.js:
  - `hookHost` (102-140) queues reliable events. `hostStep` (308-364) sends 15 Hz delta snapshots on the unreliable channel, with a keyframe every second. `roster()` (430-468) handles initial sync.
  - On the client, `puppet()` (690-760) interpolates 150 ms behind, and `w.hurt` is a no-op (397).
  - On the host, the shooter.js side is `remoteState`/`remoteStep` (5764/5776), `remoteFire` (5729, a 40 ms gate) and `remoteDeploy` (5483), plus `remoteSeat`/`remoteEnter`/`remoteExit` (5564-5660).
- **Tests.** Only `tools/test-shooter-{reload,shuttle,melee}.mjs` exist. With `npm ci` run and the game folder linked next to the repo (~/Star Wars Empire at War), all three pass (checked 2026-11-29). progression.md has no Battlefront section.

## 2. Verified bugs

Severity: **H** breaks play or the match, **M** a clear wrong result in normal play, **L** cosmetic or narrow.

| # | Bug | Where | Scenario | Fix sketch | Sev |
|---|---|---|---|---|---|
| 1 | A remote peer who leaves a vehicle goes back to AI control, then gets reclaimed and boarded as bot crew, which freezes the peer | shooter.js:4142, 5638; claimCrews 4075 | MP host. A peer exits a driven vehicle, or it dies. `eject` sets `noAI=false`. The peer becomes `isBot` (organize, unstick teleports), `claimCrews` reboards them, and from then on `remoteUnit` returns null, so all `sh-me`/`sh-f` are dropped | Set `u.squad.noAI=true` after eject in the ride branch. Make `eject` skip remote bodies. Add `m.remote` to the claimCrews filter and to `isBot` | H |
| 2 | Crew claims never expire: a soldier claimed for an unreachable vehicle idles for the whole match | 4058-4093, 3937-3946 | Vehicle across water or a cliff. The soldier walks to his zone edge, never reaches board range, and keeps `noAI` forever. The vehicle is never crewed either | Filter by `w.reaches`. Give claims a deadline or no-progress timeout, then `release()` | H |
| 3 | `crewVehicles` boards a spawned crewman over an existing claim, leaving the claimed soldier frozen with `noAI` | 1128, board 4106 | Conquest start. The spawned crewman finishes before the claimed soldier arrives. `board` nulls the claim without restoring the soldier's `noAI` | In `board()`, restore `noAI` for a different holder of the claim | M |
| 4 | Second deploy during a spawner await leaves a ghost body that follows the player's input | 5320, 5407 | Spawner class or heroSpawn with shuttles off. Enter auto-repeat or a second click passes the guard while `spawning` is false. Both resolve and both call `possess()`. The first body keeps `pilot=this.P` | Use a separate `deploying` token. After each await, re-check `state === 'alive'`. `possess()` releases the previous body | H |
| 5 | One shared `spawning` flag across unrelated async spawns, cleared by whichever finishes first | 1120, 5320/5343/5370 | Conquest. A crew spawn overlaps the player's deploy. The flag clears early, `trim()` discards the crewman, and that vehicle is never auto-crewed again. The player's Deploy is also silently ignored while a crew spawn is in flight | Use a counter or separate flags, with try/finally around each await | M |
| 6 | Saving or resuming a Battlefront battle silently loads as an RTS battle | 365; menus.js:192; resume.js `saveable()` | Save during Battlefront, then load: `restore` makes `shooterWanted` false, so there are no tickets and no possessed soldier | Short term: disable Save and autosave when `g.shooter` or `g.shooterNet` is set. Long term: save the shooter state | H |
| 7 | The rapid-fire 1/3 damage mod is on the unit, so it also cuts grenades and abilities and stacks additively with auras | 6127 | A trooper's grenade does about 1.33x instead of 4x. Boba's flame does 1/3. A -0.34 debuff clamps to 0 damage on everything | Drop the combat mod. Scale per shot in `hitScale` for `s.w === u.weapon` | H |
| 8 | A ranged hero played by an MP client does about 3x the host's DPS | 5539-5542 | A client picks Han. The client fires at 3.5x, but the host copy has no `rapid`, so every shot does full damage | Call `this.rapid(u)` unconditionally and delete the empty block. Also remove the `shooter-rapid` mods when the player releases a hero | H |
| 9 | Cover asymmetry: hugging a thin rock does not protect the player, but it protects bots | `rockCut` 5094, `lineClear` 2629 | Barricade under about 10 units deep. Samples within the target radius are skipped for bot to player, while player spot shots have `t=null` | Skip only samples at or beyond the target's projection along the shot, or when the target is inside that cell | H |
| 10 | MP clients get no damage feedback: no vignette, no hit arcs, no killer on death | 3840; shooternet.js:397, 696-740 | A client in fire only sees the health bar drop. The death banner reads "You were killed" | Host sends `['hu', victim, attacker, amt]`, or diff hp in `puppet()`, then call `hurtSeen`/`hurtMe` | M |
| 11 | The pain flash maxes out on any vehicle hit, fires on rejected hits and ignores `FOOT_TAKEN` | 3848, `hurtMe` 6909 | In a tank, a 100-damage hit (2% of the tank) gives a full red screen | Measure the real hp+shield loss after `hurt.call`, divided by the hit unit's `maxHealth` | M |
| 12 | Kills, assists and hit markers are lost when the player dies before their grenade or rocket lands | `mine()` 3470, 3852-3873 | Throw a detonator and die. The blast kill credits a ledger row named after the corpse | Tag the owner at `onShot`, or keep a WeakSet of past bodies and vehicles | M |
| 13 | Headshot stat counts head hits, not kills. The HEADSHOT label comes from a 400 ms window. Client headshots are never counted | 2670, 3789, `peerCredit` 5702 | 10 head hits on a hero, no kill: "10 headshots". A body-shot kill within 400 ms of a head hit pops HEADSHOT. `peerCredit` reads `.head` off the projectile type | Flag the bolt, then count and label only from the killing shot | L |
| 14 | Bots retarget and chase aircraft they cannot shoot, and ignore Targeting_Priority | `combat()` 2392, 2438-2449 | A speeder strafes and becomes `st.attacker`. The rifle bot ignores infantry 30 units away | Skip `e.flies && !aa`, retreating units, and `priorityFor < 0` | M |
| 15 | The hunt team re-hunts the same unreachable prey forever and drops objectives | 2044-2066, `giveUp` 2244/2253 | Prey over water. `giveUp` records nothing for hunts, so the same team and prey are reselected within 2 s | Add the prey to `T.avoid` in `giveUp`. Filter prey with `canGo` and `w.reaches` | M |
| 16 | An attack team can settle outside the capture radius and never capture | march 2238 | The spot rolled 45 from the centre and the lead drifted 55 beyond it during a fight. `hold=60` counts that as arrived | For attack and defend roles, count as arrived only within `p.radius*0.8` | M |
| 17 | (Fixed here and upstream.) Conquest bot respawns spawn duplicate, free copies of heroes | 4510 (hero cards lack `foot`) | There is a 12% vehicle roll and the hero card is in `cars`, so a second Vader spawns, costs no lives, and can repeat | `cars = opts.filter(c => !c.foot && !c.hero)` | H |
| 18 | A player shuttle deploy from a conquest pool does not reserve a life, so two soldiers can field on one life | 5354-5362, `remoteDeploy` 5520 | Pool spare 1. The player queues the deploy, then a bot takes the same life before the wave | `pending++` at queue time, released on spawn or failure. Reject when spare is 0 or less | M |
| 19 | The conquest low-reinforcement warning compares every side with the largest side's start | `warnLow` 964, 1022 | The attacker's 30 is at or below 20% of the defender's 160, so a false warning fires at once and latches | Use a per-team start, and send it to clients | L |
| 20 | "Spawn with squad N" lands you at the nearest post when shuttles are on (the default) | shuttle.js:83 | Pick an S1 spot far from posts: you arrive at a post | Bypass the shuttle with `direct()` next to the leader, or hide squad spots while waves are on | M |
| 21 | A shuttle destroyed during unload refunds the deploy, then later forces the player into the orphan soldier | shuttle.js:139, 650 | Craft killed while the player is in the bay. At `forceAt`, `out()` calls `endRoom()` on the new ride and then `possess()`. If the player has already respawned, the orphan soldier stays at the wreck with `noAI` and holds a slot | Handle `F.inside` when the craft dies (kill or discard the riders). Make the force-out skip dead crafts | M |
| 22 | Player and bot crews can enter a reinforcement vehicle still inside its shuttle | `enter` 4164, claim loop, 5605 | The vehicle is hidden in the craft for about 4-5 s while the HUD offers "E: get in" | Skip vehicles whose lead has `v.inside` set, in enter, the hint, claimCrews and remoteEnter | M |
| 23 | MP clients never see enter prompts, and the host hint can name a different vehicle than Enter picks | hint 8149, `enter` 4162-4171; `made()` 592 | Client: `this.crewed` is empty. Host: the hint follows Set order while `enter()` checks driver seats first | Use one `pickSeat()` for both. Replicate crew state to clients | M |
| 24 | Kills by a remote gunner are credited to the driver, or to nobody | 3853, `peerCredit` 5698 | Client A on the guns: from = vehicle, so credit goes to the host, peer B, or no one if a bot drives | Tag `remoteFire` shots with the peer and resolve credit from that tag | M |
| 25 | A client gunner sees and hears every own shot twice, and may echo-fire | shooternet.js:634 | The host's `sh` event is not filtered against `gunQ` | Add `u.squad === sh.gunQ` to the guard, and flag replayed shots | M |
| 26 | The per-peer 40 ms fire gate drops shots from multi-gun vehicles and from jitter bunches | 5739-5742 | Twin hardpoints fire in the same frame, so the second `sh-f` is dropped and the host deals half damage | Gate per weapon with a token bucket based on the weapon's own rate | M |
| 27 | A peer who leaves mid-deploy leaves a frozen ghost soldier. A 5 s timeout leaves an orphan body that blocks redeploy | 5523-5543, shooternet.js:190 | Waves queue the peer, the peer leaves, and the soldier lands bound to nobody. On the slow-spawn path, `remotes[P]` blocks redeploy until that body dies | After each await, check `peers.has(peer)`. Have `release()` purge the wave entries. Return `had` instead of null | M |
| 28 | Gamepad: settings cannot be closed, the stick freezes (the soldier keeps walking), and A deploys behind the overlay | 2905-2926, 2958 | Open settings while holding forward. On the deploy screen, A runs `deploy()` under the overlay | When `setEl` is visible: zero `padMove`, close on Menu or B, and return | M |
| 29 | Escape (and O once a control has focus) does not close settings; Escape opens the game menu instead | 6947-6950, 2877 | `owns()` rejects Escape before the settings check runs | Check settings first, and call `stopImmediatePropagation` | M |
| 30 | Holding sprint without actually sprinting still applies sprint spread, FOV, bob and un-crouch | 878, 7212, 7234 | Backpedal or strafe with sprint held | Compute a single `P.sprinting` flag in `pilotStep` and use it everywhere | L |
| 31 | Lightsaber guard (right mouse) cuts look sensitivity to 0.45x and applies the ADS blur. Pad scoping is about 2.8x twitchier than mouse | 7027, 2932, 3102 | Melee hero blocking | Use an `ads` flag that excludes melee, and match `SCOPE.sens` on pad | L |
| 32 | Radar and the deploy map show cloaked enemies | 8591, 7820 | A STEALTH or FORCE_CLOAK unit cloaks but still shows as a red dot | Skip `u.cloaked && !ally`, as landhud.js:810 does | M |
| 33 | Flash tips draw under the capture panel | 7677, `drawCapture` | Standing on a post while a note is shown | Stack the tip below the panel | L |
| 34 | The radar throttle is a no-op, so the radar and the open scoreboard (which calls `JSON.stringify`) rebuild every frame | 8141 | Always | `radarAt = now + 100` | L |

## 3. Top improvements

### Quick wins (small effort, high payoff)

1. **Bots fire on the move with an accuracy penalty.** The `u.v > 2` checks make every fight stop-and-go and make a moving player immune to fire. Where: `ready()` 1887, `footGun()` 1870. Scale the penalty through `aimError` `ACC.own` and give each SKILL tier its own move-fire factor. Effort: S.
2. **Hit, kill and headshot sounds, with hit markers for every damage source.** Markers come only from bolt `impact()` and make no sound, so melee, splash and abilities give no feedback. Trigger them from the hurt wrapper's `mineHit` (3852-3855) through `sfx` (6843), with the marker drawn at 8099. Effort: S.
3. **Recoil recovery that respects the player's own compensation, plus per-weapon patterns.** Pulling down against recoil currently overshoots, because `kickDebt` is always paid back in full. Where: 7225-7232, `recoil` 6070-6092. Effort: S.
4. **Ticket HUD with per-side bars, a draining indicator during bleed, and a last-stand banner.** The match flow is invisible today, and the main.js:3084 tooltip says "out of tickets loses", which `lastStand()` contradicts. Where: `drawTickets` 1225, `bleed` 1201, `lastStand` 1174. Effort: S.
5. **The radar shows only spotted or recently firing enemies.** This brings back flanking and stealth, and also fixes bug 32. Where: `drawRadar` 8590-8605. Effort: S.
6. **Hysteresis and a 0.3 s occlusion grace for rocket lock, and grenade throws that never fail "out of reach".** Lock-on flickers between targets and wasted grenade releases are frustrating. Where: `lockOn` 6720-6755, `nadeTarget` 6681 (reuse the `artyTarget` binary search). Effort: S.

### Medium

7. **Third-person camera collision and a shoulder swap.** This fixes the most common "can't see anything" moment: the camera is clamped against terrain only, so it clips into rocks and buildings. Where: 7296-7312, using the `solidAt`/rock data. Effort: M.
8. **`aimRay` that stops at rocks and structures, with a "blocked" reticle.** Players lose shots to cover they cannot see, and aim assist and abilities lock on through rocks. Where: `aimRay` 7078, `assistTarget` 2964, `meshStrike`. Effort: M.
9. **Quick squad orders: follow me, hold, attack or defend a point.** This is the most expected missing feature. The command reuses `march()`, with a player-pinned task that `directSide` leaves alone. Where: 2020-2120, keybinds.js, `squadBadge`. Effort: M.
10. **Smarter objective allocation.** Teams currently walk one by one into strongpoints, and defend asks flip on and off as foes cross the 350-unit line. Score attacks by threat compared with team strength, gather before an assault, and keep the defend flag on for a while once raised. Where: `directSide` 2029-2108, `march` 2233-2257. Effort: M.
11. **Front-aware spawn choice, contested posts on the deploy map, and 2-3 s of spawn protection.** This fixes the mode's biggest frustration: random posts give either a trickle far from the fight or spawn-kills. Where: `respawnOne` 4501-4560, `spawnSpots` 6408, `refreshDeploy`, `possess`. Effort: M.
12. **One crew-claim lifecycle with `claim()`/`release()` helpers, a timeout, and a skip for fighting soldiers and remote bodies.** This fixes a whole class of frozen soldiers (bugs 1-3, 22) and makes bot-crewed armour reliable. Where: 1111, 3896-3946, 4058-4148, 5603-5660. Effort: M.
13. **Edge-pinned objective markers with distance and an "under attack" state.** These show where the fight is without opening the map. Where: `drawTags` 8189-8225. Effort: M.
14. **Movement feel: acceleration ramps, real ledge falls, coyote time and a jump buffer, and a dodge cooldown pip.** Velocity snaps instantly and the body is glued to the terrain (819-820, 870). Effort: M.

### Big projects

15. **A headless test harness, then split the Shooter into modules.**
    - First make the existing tests run: map `three` to public/vendor and take the game path from an env var.
    - Add rules, crew, bot and two-world net tests.
    - Then extract BotDirector (1443-2650), Tickets/Conquest (912-1250), Crew (3261-3485, 4058-4360), NetRemote (5478-5832) and HUD (7583-8722), and replace the monkey-patching with explicit hooks.

    Every high-severity bug above is a state-machine slip that a test would catch. Effort: L.

    Also noted but ranked lower: AI sides earning heroes in skirmish, seat switching and passenger seats, MP input validation, unreliable `sh-me` with jitter buffering, and loss-robust delta snapshots.

## 4. Suggested first milestone: "Fair, readable firefights"

1. **Fix the combat-integrity bugs (7, 8, 9, 17).** These are the unit-wide rapid-fire damage mod, the client hero DPS, the cover asymmetry and the free hero duplicates. Each is a few lines, and together they correct what damage you deal and take.
2. **Stop soldiers getting lost or frozen (1, 2, 4, 6).** Add the claim timeout and release, keep `noAI` for remote bodies, add a deploy token with a post-await state check, and disable saving in Battlefront mode for now.
3. **Make bots worth fighting.** Let them fire on the move with an accuracy penalty, filter air and priority targets in `combat()` (bug 14), and fix hunt re-targeting and the capture-radius arrival check (bugs 15, 16).
4. **Make shooting feel responsive.** Add hit, kill and headshot sounds with markers from the hurt wrapper. Scale the pain flash by real damage (bug 11). Fix recoil compensation.
5. **Add a safety net.** Make the three existing tests runnable without the npm install or the game data, and add `tools/test-shooter-rules.mjs` for rapid fire, `respawnOne` card filtering, the deploy token and claim release. That locks in items 1-3.