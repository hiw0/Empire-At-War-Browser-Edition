# Step 2: Space Battlefront, final design (judged)

All paths are under `/home/jiji/Empire-At-War-Browser-Edition/public/js/` unless they start with `tools/` or the repo root. I opened each anchor below in the current `battlefront` checkout. Nothing was edited.

## Summary (what the player gets)

**Turning it on.** You tick "Battlefront mode (space)" or a lobby toggle. It works in a space skirmish, an Instant Battle, a galactic conquest space battle that is not a linked mission, and later in multiplayer.

**Flying.**
- You choose a craft from a deploy screen that lists what your side has: fighter or bomber squadrons, corvettes, frigates and heroes. In skirmish you can also launch new craft from a working hangar.
- You fly it from a chase camera, with a cockpit view as an option.
- The scheme is mouse-aim (War Thunder style): the camera follows the mouse and the craft steers toward it at its own game-data turn rate.
- You fire the craft's real weapons and hardpoints at whatever is under the reticle. Abilities are on Q/F/G, and target lock is on T.
- Your wingmen hold formation on you and fire at your target. When your lead fighter dies you take over the next one.

**The AI.** The commander AI runs your side's economy and every other ship. The craft you fly is hidden from it.

**When you are shot down.** A kill cam shows the killer, a respawn timer runs, then the deploy screen opens again.

**Rules and HUD.**
- The HUD has tickets, score, a kill feed, hit markers, a scoreboard and a radar.
- In skirmish, a side at 0 tickets loses.
- In galactic conquest, tickets only show fleet strength. The normal victory rules stand, and battle results stay exact.

**Approach.** The space sim stays the authority for movement and damage. The page only sends intent, so lockstep multiplayer, replays, desync hashes and galactic results keep working. The base is design 1, which builds on the direct control the game already has. It takes design 3's single command path, damage wrapper and hangar spawns, and design 2's weapon grouping and feel ideas. Design 2's page-authoritative pose becomes a fallback we decide on later.

## Verified code facts (anchors)

### Direct control already exists end to end

**Sim side.**
- `directState()` is at `game/sim.js:220-232`.
- Ships: `updateShip` hands off to `steerShip` when `u.direct` is set (`game/sim.js:4803`).
  - `steerShip` turns by `clamp(-D.turn)*turnRate*dt`, sets throttle as a continuous fraction, and clamps to the map bounds (`game/sim.js:5032-5054`).
- Squads: a squad with `s.direct` is forced to `mode='idle'`, has its target cleared, and skips its AI (`game/sim.js:6969-6975`).
- Fighters, in the direct branch of `updateFighter` (`game/sim.js:7565-7585`):
  - the goal is 400 units ahead at `lead.heading - turn*1.2`;
  - throttle has 3 levels: low, mid and top;
  - wingmen fly their slots;
  - `fireAt = D.target`.
- Hardpoints on a directed ship fire only at `D.target`, and only while firing (`game/sim.js:5536-5539`).
- `directArcs` and `directBears` exist for the HUD (`game/sim.js:5056-5100`).

**Worker and page path.**
- `SpaceMirror.steer` posts `{k:'direct'}` (`game/spacemirror.js:207-221`). The worker sends it through `stepInput`, so it is recorded (`game/spacebattleworker.js:615`, `643`), and then into `applyDirect` (`game/spacebattlehooks.js:143-176`).
- `applyDirect` refuses any player other than `w.viewer` (`:159`). That makes it unsafe for lockstep, where `w.viewer` differs on each peer.

**UI and camera.**
- `ui.toggleDirect` is refused in multiplayer (`game/ui.js:806-810`). It sets `following` (`:822`).
- `steerDirect` picks the screen-centre target or uses `ChaseView.aimPoint` as a free spot (`game/ui.js:856-900`).
- `ChaseView` has `enter`, `setPivot`, `look`, `wheel`, `frame`, `aimPoint` and `aim` (`game/chaseview.js:47-136`). Its pitch is limited to −0.6…1.2 (`:6-7`).
- The renderer drives it as `renderer.chase` unless `cameraOverride` is set (`game/render.js:1918-1921`).
- The camera's near plane is 20 (`game/render.js:689`).

### Fighter flight and fire

- Fighters can loop only when `loopAllowed` is true. `updateFighter` passes `!(mode === 'idle' && !tgt)` (`game/sim.js:7600`), and a directed squad is always idle (`:6970`). **So directed fighters never loop today.**
- `gzDefault` is `Layer_Z_Adjust + 35 + slot` (`game/sim.js:7593`).
- The flight kernel `flyRow` (`game/fighterflight.js:298-360`) is pure: rate-limited turns, roll before turn, a pitch limited by `lift`, and loop flips.
- `moveFighters`, in order (`game/sim.js:7605-7616`):
  1. decides;
  2. shifts the position history;
  3. moves (on job threads when there are any);
  4. fires through `fireFighterWeapons`.
- `fireFighterWeapons` fires at `fireAt`, or at a free spot with no range gate (`near.free`). The cooldown uses `simRandom` (`game/sim.js:7618-7653`).
- `launch()` leads its target itself and applies scatter (`game/sim.js:5634-5670`).
- Shots call `damage(hit, …, {attacker: p.owner, from: p.from, proj})` (`game/sim.js:6296-6308`).
- Ships aim hardpoints at `u.targetHp` when it belongs to the target (`game/sim.js:5324-5327`).

### Damage, kills and victory

- `damage()` calls `onUnitHit(target, from, loss)` only when a hook and `from` are both present (`game/sim.js:2977-2984`).
- AIPlans **overwrites** `w.onUnitHit` (`game/aiplans.js:247-248`). Plans are created inside `ScriptHost` (`game/scripts.js:129`) during `minds()`.
- Nothing reassigns `applyDamage` on the instance; a grep found no such assignment.
- The `killed` event carries `{unit, killer}` (`game/sim.js:3409`).
- `checkVictory(team)` emits `gameover` or `teamDefeated` (`game/sim.js:3441-3447`).
- `InstantRules` is the existing rules-object pattern (`game/instantrules.js:23-55`), stepped at `game/spacebattleworker.js:540`.

### The battle worker

- The worker steps at TICK 1/30 and keeps `AHEAD=15` steps buffered (`game/spacebattleworker.js:31-35`).
- The AIs are built only for non-human players (`:345-347`).
- Takeover brains are preloaded **only when `m.net`** is set (`:354-360`).
- `takeOver` flips `p.human=false` and pushes a new `SkirmishAI`, with no guard against doing it twice (`:405-413`). It is called on `left` (`:512`).
- The worker sets `w.onEvent` to the record forwarder, restoring it after `hookBattle` (`:441-446`).
- Commands, in single player and in lockstep:
  - In single player, commands come from `'cmd'` and are tagged with the viewer's player id (`:624`).
  - In lockstep, commands come from `'lockstep'` messages (`:635`).
  - Every step records them (`:497-499`) and runs `execute(w, player, cmd)` (`:521`).
- The setup reaches the worker as `m.setup` (`game/spaceprobe.js:33-63`, and `:100` for `ai`).

### Commands and lockstep

- `Game.command` sends to `lock.command`, then to `mirror.command`, then to the page `execute` (`main.js:1860-1878`).
- `mirror.ours` maps the `u`, `t`, `b` and `p` ids from page ids to worker ids. Both `mirror.command` and the lockstep `game.execute` call it (`game/spacemirror.js:120-123`, `209-211`, `231-249`).
- `execute` builds `find`, `own` and the bounds clamps, then switches on `cmd.c` (`game/commands.js:29-35`).
  - `'ability'` is at `:93-109`. It needs the unit to be owned (`own()`) and to have an `abilityState`.
  - `'reinforce'` is at `:160-166`.
  - `'left'` is at `:181`.
- Lockstep constants: `TURN=3`, `DELAY=2`, `MAX_TURN_CMDS=64` and `MAX_CMD_CHARS=32768` (`game/netgame.js:6`, `14`, `18-19`).
- `stateHash` mixes x, y, heading, health and shield per unit. **z is not in it** (`game/netgame.js:35-60`).
- The host caps each peer's commands per turn (`game/netgame.js:255-258`).

### Ownership, AI and the human flag

- A completed build for a **human** player goes into `p.reinforcements` and is never fielded automatically (`game/sim.js:2680-2686`).
- `SkirmishAI.mine()` skips `noAI` units (`game/ai.js:128-133`). Plans skip them too (`game/aiplans.js:428`, `497`, `1366`).
- Hardpoint opportunity fire reads `u.player.human` (`game/sim.js:5553-5556`).
- The players record does not carry `human` (`game/spacerecord.js:324-338`). The page mirrors a takeover by setting `game.takeOver`, which sets `p.human=false` (`game/spacemirror.js:127-130`).

### Page hooks

- `world.onEvent` goes to `Game.onEvent` (`main.js:489`, `1389`).
- Worker events targeted at `'game'` are dispatched to methods on `Game` (`game/spacemirror.js:541-565`). InstantRules already uses this for `['game','message']` (`game/spacebattleworker.js:451`).
- The mirror is created at `main.js:696-699`, and lockstep is prepared after it (`:702`).
- `frame` → `ui.update(real)` is at `:2327`, the audio listener follows the rig at `:2333-2345`, and `renderer.render` is at `:2359`.
- The Battlefront options are at `main.js:3054-3093`, including `optShooterTickets` at `:3090`.
- `main.js:756` disposes `this.front`, which **is** set: `game.front = new FrontEnd` (`main.js:3397`).
- `wantsWorker` and `conquestOnBattleThread` mean galactic battles use the worker by default (`main.js:2024-2041`).

### Land Battlefront pieces to reuse

- `shooterWanted` (`game/shooter.js:386-393`).
- `PALETTES` (`:173`), `CFG_KEY`/`loadCfg` (`:184-192`), `PAD` (`:203`) and `SHOOTER_CSS` (`:210`).
- One long `const` chain starting at `:34` holds `RESPAWN` (`:39`), `DEATH_CAM` (`:40`), `FEEL_SFX` (`:81`), `RAPID` (`:105`), `SCORE` (`:109`), `BOOST` (`:124`), `LOCK` (`:137`), `HERO` (`:140`) and `TICKETS` (`:147`).
- `airStep` (`:2867-2952`) moves the unit on the page against terrain. It reads `u.squad.direct` for fire.
- `owns()` (`:7314`), the capture-phase listeners (`:7322-7330`) and `gamepad` (`:3074`).
- The `.shooter-on` class hides the RTS HUD and the overlay (`style.css:1713-1720`). `pointertrap.js:97` already respects it.
- `shooterNoSave` (`game/savegame.js:23`).
- The land lobby toggle (`game/lobby.js:476-484`).
- Galactic multiplayer sets `shooter`/`shooterNet` only for land; space uses `b.setup.net` lockstep (`game/galacticmpbattle.js:155`, `172-180`). The same land-only split is in `multiplayer.js:1920-1923`.

### Tests

- `tools/test-space-direct.mjs` already builds the worker and page harness.
- `tools/test-shooter-skyfleet.mjs:5-20` finds the game folder from a worktree. **test-space-direct cannot:** it uses a fixed `../../Star Wars Empire at War` path.
- `tools/test-module-graph.mjs` flags imports a worker cannot resolve (`:104-111`, `159-163`).

## Architecture

### Decisions

1. **The sim owns motion and damage. The page owns input, camera and HUD.** The craft is steered by *intent* fields on `directState`, which the existing sim branches already obey. Nothing in the sim reads the page clock or the camera. This keeps it deterministic, so lockstep, the hash, replays and spectators work unchanged.
2. **One transport from day one: a `{c:'pilot'}` command** (design 3's idea, using design 1's name).
   - In single player it travels `game.command` → `mirror.command` → the worker's `'cmd'` message, which is recorded.
   - In lockstep it travels `lock.command` → a turn → `game.execute` → `mirror.ours` → `'lockstep'`.
   - Both end in `execute`.
   - We do **not** extend `applyDirect` or the `'direct'` message. That check is tied to the viewer (`spacebattlehooks.js:159`), and using it would mean two transports.
3. **The rules live where the sim lives.** A new worker-safe module holds possession, tickets, credit and victory, as `w.pilots`. commands.js reaches it with one `case`, and needs no import.
4. **The human's side gets the existing takeover AI**, which sets `p.human=false`.
   - It must flip `human`. Otherwise the AI's builds pile up in `reinforcements` (`sim.js:2680-2686`). This is design 3's flaw.
   - The craft being flown is hidden from the AI with `noAI`.
5. **Kill credit is a wrapper on the `w.applyDamage` instance** (design 3), not a chain on `onUnitHit`. AIPlans overwrites `onUnitHit`, and the wrapper also sees area damage that comes without `from`.
6. **No shared-core refactor of shooter.js.** Space gets its own new modules. From shooter.js it only imports constants, after adding the word `export` to `PAD`, `SHOOTER_CSS`, `PALETTES`, `CFG_KEY`/`loadCfg` and the `const REACH` chain at `:34`.

### Data flow

```
PAGE (main thread)                                        BATTLE WORKER (spacebattleworker.js)
main.js frame -> pilot.frame(real) [before ui.update 2327]
  SpacePilot: input (capture listeners, pad) -> intent
  quantize + dedupe -> game.command({c:'pilot',op:'fly',u:[id],t,m})
     SP: mirror.command -> 'cmd' (624) ------------------> step(): record (497) -> execute (521)
     MP: lock.command -> turn -> game.execute -> 'lockstep' -> commands.js case 'pilot' -> w.pilots.command(player,cmd,find)
  abilities: game.command({c:'ability',u:[squadId],kind,on,t})      -> sets e.direct = directState()+pilot fields, e.noAI
                                                            sim step: steerShip / updateFighter direct branch / hardpointTarget
                                                            w.pilots.step(TICK)  [beside rules.step, 540]
  game.pilotEvent(...)  <-- ['game','pilotEvent',[flat]] <-- events[] (kills, hits, down, tickets every 0.2 s)
renderer.render -> renderer.chase (PilotCam extends ChaseView) follows the craft's drawn pose
HUD: own canvas + DOM using SHOOTER_CSS classes, body.shooter-on
```

### New modules

| File | Runs on | Contents |
|---|---|---|
| `game/spacepilotrules.js` | Worker-safe: relative imports only, no bare `three`, no DOM, no `Math.random`/`performance.now` | `PILOT` constants; `craftKind(type)`, `ticketCost(type)`, `gunsOf(unit)` (primary and secondary weapon groups, from design 2); `class Pilots` with `command(player, cmd, find)` (ops `take`, `fly`, `leave`, `spawn`, `wing`), `step(dt)`, `install()` (the `applyDamage` wrapper) and `release(player)`. Exports `craftChoices(world, player, campaign)` for the page, so the deploy screen and the rules agree on what can be flown |
| `game/spacepilot.js` | Page, loaded by dynamic `import()` | `pilotWanted(setup)` and `class SpacePilot`: states `deploy`/`flying`/`down`/`commander`; input (capture-phase listeners, as `shooter.js:7322-7330`); pointer lock; gamepad using `PAD`; the mouse-aim-to-intent mapping; `PilotCam extends ChaseView` with a cockpit mode; target pick with hysteresis and a pad cone; the deploy screen; `headless()` for tests |
| `game/spacepilothud.js` | Page | Reticle in/out (`world.directBears`); target box with the subsystem; own hull, shield, throttle and boost; ability row; tickets; feed; hit markers; points; scoreboard; kill cam; radar (10 Hz, cloaked enemies skipped, avoiding land bugs 32/34); out-of-bounds warning |

### Hooks in existing files

Each hook is guarded by `setup.pilot`, `world.pilots`, `u.direct.*` or `game.pilot`.

| File:anchor | Change | Milestone |
|---|---|---|
| `main.js` before `new SpaceMirror` (`:696`) | `if (pilotWanted(this.setup)) { this.setup.pilot = {tickets}; this.setup.fog = false; }`. Must run before the world fog is set (`:488`), so in practice it goes early in `start()` | M1 |
| `main.js` after `:702` | `if (this.setup.pilot && this.mirror && !this.observer) this.pilot = new (await import('./game/spacepilot.js')).SpacePilot(this);` | M1 |
| `main.js:2327` | `this.pilot?.frame(real);` | M1 |
| `main.js` `dispose` (`:756`) | `this.pilot?.dispose();` (the name `pilot`, not `front`) | M1 |
| `main.js:3054-3070` and play.html | Checkbox `optShooterSpace` (`swr-shooter-space`, `globalThis.shooterSpace`) | M1 |
| `spacebattleworker.js:355` | `if (m.net \|\| m.setup?.pilot)` preloads the takeover brains | M1 |
| `spacebattleworker.js:405` `takeOver` | `if (ais.some(a => a.player === p)) return;` guards against a second AI on `left` | M1 |
| `spacebattleworker.js` after `:446` | `const pilots = m.setup?.pilot ? new Pilots(w, m.setup.pilot, say) : null; if (pilots) { w.pilots = pilots; for (const p of w.players.filter(p => p.human)) takeOver(p); }` | M1 |
| `spacebattleworker.js:540` | `if (pilots) guard(said, 'battlefront', () => pilots.step(TICK));`, timed as rules | M1 |
| `commands.js` before `:181` | `case 'pilot': return world.pilots ? world.pilots.command(player, cmd, find) \|\| {} : {};` | M1 |
| `savegame.js:23` | `\|\| g.pilot` | M1 |
| `shooter.js:34`, `173`, `184-186`, `203`, `210` | The word `export` only | M1 |
| `sim.js:5038-5040` `steerShip` | `D.face` (heading goal) and `D.boost`, both flag-guarded | M2 |
| `sim.js:5536-5539` `hardpointTarget` | `D.auto`: fall through to opportunity fire when there is no bearing on `D.target` | M2 |
| `sim.js:7565-7585`, `7600` | `D.goal` (aim point including z, inside a band), continuous throttle when `D.pace` is set, and loops allowed when `D.loops` is set | M2 |
| `keybinds.js:69` | `SHOOTER_TARGET` (page 5, col 0, row 16) | M2 |
| `lobby.js:476-484`, `multiplayer.js` setup carry, `galacticmpbattle.js:155` | Space toggle sets `setup.pilot`. It stays on the lockstep `net` path and never reuses `setup.shooter` | M5 |

There are no edits to ui.js, render.js, spacemirror.js or spacebattlehooks.js. The pilot sets `game.ui.following = craft` so the RTS rig, shadows and audio listener follow the craft (`main.js:2333-2345`). It also calls `PilotCam.look` and `wheel` itself, because its capture listeners stop the events before ui.js sees them (`ui.js:273`, `417`).

### The `pilot` command

- **`take {u:[id]}`.**
  - Checks: the unit is the player's own, alive, not in hyperspace and not docked; it is mobile or a squad with fighters; it is not piloted by anyone else.
  - **A fighter id resolves to its squad**, because the fighter branch reads `s.direct`, not `u.direct` (`sim.js:7565`).
  - Effect: `e.setOrder({kind:'idle'})`, `e.direct = directState()` plus `D.pilot = player.id`, then `e.bfNoAI = e.noAI; e.noAI = true`.
- **`fly {u, t, m}`.** `m = [turn, throttle, fire, boost, face, gx, gy, gz, flags, hp]`.
  - Every value is checked with `Number.isFinite`, clamped to `world.min`/`world.max` and to the z band, and quantized on the page: angles to 1e-3, positions to 1 unit, throttle to 1/16.
  - `t` must be a live enemy that the player's team can see.
  - `hp` sets `targetHp` (`sim.js:5327`).
  - Boost energy is enforced here.
- **`leave`.** Restores `noAI` and clears `direct`. The AI then picks the unit up again.
- **`spawn {type, b}`** (skirmish only, M3).
  - It first takes a live squad from that hangar's `g.live` (`sim.js:4011-4016`).
  - Otherwise it spends tickets and calls `w.spawn` at the bay's flyout spot.
- **Abilities** use the existing `'ability'` command on the squad or ship id.

The page sends a `fly` only when the quantized values change:
- single player: at most once per sim step;
- multiplayer: at most once per lockstep turn (10 Hz), far under the limit of 64 per turn.

### Control mapping

**Milestone 1, with no sim edit.**
- Fighters: `turn = clamp(wrap(lead.heading − camYaw)/1.2, −1, 1)`. This lands exactly on the ±1.2 rad goal at `sim.js:7567`. Throttle uses the 3 existing levels.
- Ships: a P-controller on `turnRate`.
- Fire: as `ui.steerDirect`. Use the centre target, or else the `aimPoint` free spot.

**Milestone 2 intents.** `D.face` for ships, and `D.goal` with a z band for fighters. These remove the oscillation a P-controller has under input delay. Fighters also get real altitude, and loops with `D.loops`.

**Aim assist.** Snap to the nearest visible enemy in a 0.04 rad cone (0.06 in multiplayer and on pad), with 0.3 s of hysteresis. `launch` already leads shots at entity targets.

### Rules (`Pilots`)

**Tickets.**
- Each team starts from `setup.pilot.tickets`, which defaults to `shooterTickets` (`main.js:3090`).
- A death costs `ticketCost` = population value. A fighter costs its squad's value divided by the number of members.
- A destroyed capital hardpoint costs 1, in M3.
- Skirmish only, and not Instant Battle or campaigns: at 0 tickets, call `w.checkVictory(team)`.
- In galactic battles the bar is display-only fleet strength.

**Credit.**
- The wrapper reads `before = health + shield`, calls the original `applyDamage`, then computes the real loss.
- On a hardpoint-driven ship (`hpDriven`) a shot routed to a destroyable subsystem takes only that subsystem's health (the hull follows later, in `pullPools`), so the wrapper measures the routed part instead of the hull there, and the hull at the subsystems' scale otherwise.
- Fast path: if `from?.bfPid === undefined`, do nothing more.
- It tags the target with damage per pilot, for assists.
- On a change from alive to dead it emits `kill` with points from `SCORE`.
- When a pilot's craft is the one hit, it emits `hurt` with the attacker's position and the real fraction of hp lost. This fixes the class of land bugs 10 and 11.

**Down.** On the `died` event, or when a squad empties, emit `down` with the killer from `hurtBy` (for the kill cam), then release the craft.

**Delivery.** Events are flat arrays plus `{$u}` references, because `plain` stops at depth 3. They go out as `['game','pilotEvent', …]`, and `SpacePilot` defines `game.pilotEvent`. Every peer gets every event and keeps only those with its own `pid`.

## Milestones (each playable on its own)

### M1: "Fly any ship" (single-player skirmish and Instant Battle, worker mode, no sim.js edits)

**Scope.**
- The option, `pilotWanted`, and the hooks marked M1.
- `Pilots`: `take`, `fly` and `leave`.
- Takeover of the human's side.
- A deploy screen listing live craft by class (fighter, bomber, corvette, frigate, capital, hero), each with hull and shield and a mini map.
- PilotCam chase camera and mouse-aim mapping, aim-assisted fire, abilities, and wingman hand-off (`fighters[0]` moves on by itself).
- On death: kill cam for `DEATH_CAM`, 5 s respawn, then the deploy screen. Speed is reset to 1×. Saving is disabled.
- Basic HUD: reticle in/out, own bars, target box, abilities, hints.

**Acceptance.**
- In a Kuat skirmish you fly an X-wing squadron, shoot down TIEs, die, and redeploy into a corvette.
- The AI keeps building and fighting with your other ships.
- The normal space skirmish behaves byte for byte the same with the option off.

**Tests: new `tools/test-shooter-space.mjs`.** It uses the game-folder search from `test-shooter-skyfleet.mjs:5-20` plus the World/SpaceRecorder/hookBattle/SpaceMirror harness from `test-space-direct.mjs`. Cases:
1. The `pilotWanted` matrix: skirmish, instant and galactic yes; land, linked missions, restores, benchmark and spectators no; with `setup.net`, only when `setup.pilot` is set.
2. `craftChoices` leaves out stations, units in hyperspace, units without weapons, and craft already piloted.
3. `take`:
   - sets `direct`, `noAI` and `D.pilot`;
   - a fighter id resolves to its squad;
   - `ai.mine()` leaves the craft out;
   - `leave` restores a `noAI` that a script had set.
4. A `fly` from another player, a malformed one (NaN, out of bounds), or one aimed at another player's craft is ignored.
5. A ship and a fighter squad both reach a heading 90° away within 0.1 rad in under 5 s, and throttle moves them forward.
6. Holding fire hurts the target; not holding fire does not.
7. When the lead dies, the squad keeps `direct` and the next fighter leads.
8. After 30 s with takeover on, the player's other ships have AI orders and the piloted one does not.
9. With the mode off, `stateHash` after 600 steps equals the baseline.

### M2: "Feels like a starfighter"

**Scope.**
- The flag-guarded sim intents: `D.face`, `D.goal` with a z band, `D.pace` (continuous throttle), `D.boost`, `D.loops` and `D.auto` turrets.
- Cockpit view: eye at the nose, `camera.near` lowered to about 2 only while in cockpit, the own model hidden.
- Gamepad, using `PAD` and the dead-zone curve.
- Shared settings (`CFG_KEY`) plus `spaceAim: mouse | classic`. Classic is today's W/S/A/D direct control.
- `SHOOTER_TARGET` lock and cycle. Subsystem targeting through `hp` → `targetHp`.
- Boost through SPRINT, or an energy meter where a craft has none.
- Barrel roll as a camera roll plus a sideways goal offset.
- Radar.

**Acceptance.**
- You can climb onto a Star Destroyer's shield generator and bomb it with Y-wings.
- A corvette's turrets defend it on their own while you fly.

**Tests.**
- An 8-field (classic) `m` gives the same hash as M1.
- `D.goal` moves fighter z within the band.
- `D.face` converges with a 6-tick input delay and overshoots by no more than 0.15 rad.
- `D.auto` makes a frigate fire with no trigger held.
- `D.loops` lets a fighter reverse within its loop time.
- Picking a subsystem hits that hardpoint.

### M3: "Battlefront rules"

**Scope.**
- Tickets, the skirmish ticket victory, and credit through the `applyDamage` wrapper.
- Kill feed, hit markers, points, scoreboard, low-ticket banner and pain arcs.
- Skirmish spawn from a hangar (station or carrier bays). Destroying an enemy hangar removes that spawn point.
- Hero unlock by `HERO.points`.

**Acceptance.** A skirmish ends when a side's tickets run out, and the scoreboard matches the kills.

**Tests.**
- Tickets drop by `ticketCost`.
- At 0 tickets, `gameover` fires in skirmish but not in Instant Battle or when `w.campaign` is set.
- Kill, assist and hit events reach the right pid, and AIPlans' `onUnitHit` still fires.
- `spawn` prefers a hangar's `g.live` squad.
- A second `spawn` in the same step is refused (the land bug 4 lesson).

### M4: Galactic conquest

**Scope.**
- Worker-mode campaign space battles that are not linked missions.
- Possession only: no free spawns, so `battleResult` (`campaignbattle.js:609`) stays exact.
- "Call in" reserves through `'reinforce'`.
- The tickets bar shows fleet strength.
- A warning that a hero can be lost.
- The deploy screen waits for intros and cinematics, and the pilot releases its craft during `lockControls` (`main.js:1612`).
- Retreat through `game.retreatClicked()` (`main.js:1458`).

**Acceptance.** You fight a Kuat galactic battle as a pilot, and the result applies like a normal battle.

**Tests.** In a world flagged as a campaign battle:
- `spawn` is refused;
- a piloted unit that dies is missing from the alive gids, exactly like an AI loss;
- the human's reserves are still deployable.

### M5: Multiplayer (lockstep)

**Scope.**
- Lobby toggle and the `setup.pilot` carry. The galactic multiplayer space branch stays on `net`.
- Each player pilots their own craft. A leaver's craft is released. Spectators get no pilot.
- The `fly` rate is ≤10 Hz.

**Acceptance.** Two browsers fly in one battle with no desync report.

**Tests.** Two worker worlds are fed the same interleaved `pilot` and `ability` commands from two players, and their `stateHash` values are equal every turn for 900 steps. A cross-player `take` is refused.

### M6: Prediction and polish (optional, each part independent)

- Own-craft prediction for multiplayer (design 3): re-fly the craft from the last confirmed step with `flyRow` (`fighterflight.js:298`) and the commands not yet applied, then ease the error away.
- Cosmetic own-bolt prediction (design 2), only if needed.
- Commander view (L) with "select and fly".
- AI awareness of aces.
- Tune the per-shot player damage scale, never with unit-wide mods (land bug 7).

### Required runs at every milestone

- `node tools/test-shooter-{reload,shuttle,melee,combat,crews,bots,feel,skyfleet}.mjs`
- `node tools/test-shooter-space.mjs`
- `node tools/test-module-graph.mjs`, which proves `spacepilotrules.js` resolves in the worker.
- Also, because sim.js, commands.js and the worker are touched: `test-space-direct`, `test-space-mirror`, `test-space-fighters`, `test-space-hooks`, `test-lockstep` and `test-net-commands`.
- If `node_modules` is missing, symlink it from the main checkout and never commit it.

## Risks and open questions

1. **Flight is 2.5D.** Directed fighters cannot loop (`sim.js:7600`, `6970`), pitch is limited by `lift`, and ChaseView's pitch is limited to −0.6…1.2. M2's `D.goal` and `D.loops` help.
   - If it still feels flat, design 2's page-authoritative pose is the fallback. It means real 6-DOF flight but trusted client poses, overrides in present/settle, and bolt reconciliation. Decide after M2 playtests.
2. **Multiplayer input lag** of about 200 ms plus RTT (`TURN`×`DELAY`). The camera and reticle respond locally, and the sim leads shots at locked targets. M6 prediction handles the rest. Measure in a two-tab test before M5 ships.
3. **Side effects of `p.human=false`**:
   - unit-lost and base-attack voices go quiet (`sim.js:3050`, `3399`);
   - opportunity fire follows the AI rule;
   - **open question:** do galactic reserves and retreat bookkeeping, or story scripts, read `p.human`? Check before M4.
4. **Obstacle avoidance overrides the stick** (`fighterflight.js` probe/`moveFighter`). Keep it to prevent collisions, and show a HUD cue when it is steering.
5. **EaW fire cadence and scatter may feel random.** Decide on a per-shot scale through `launch` opts after M1 playtests.
6. **Rendering at close range.** Near plane 20, big hulls and particles. Measure with `tools/bench-space.mjs`; `following` keeps shadows and LOD centred on the craft.
7. **Upstream churn** in main.js, sim.js, the worker and commands.js. Hooks are one-liners at spots found by function name; M1 touches no sim.js; the M2 edits are flag-guarded.
8. **Fog.** It is off in single player, as on land (`landgame.js:752`). In multiplayer it must come from the shared setup.
9. **Not supported in M1-M4:** the page-world fallback (`?nospaceworker`, `?nocampaignworker`) and linked or story missions (`switchSides` at `spacebattleworker.js:414`).

## Scores of the input designs (1-5, higher is better)

| Design | Feasibility | Fun | Risk (5 = low) | Merge-friendly | Testable | Verdict |
|---|---|---|---|---|---|---|
| 1. Minimal, extends direct control | 5 | 3.5 | 4.5 | 4 | 5 | **Base.** Most accurate anchors. Two transports (SP `'direct'`, MP `'pilot'`) are needless; `onUnitHit` chaining is fragile |
| 2. Page-authoritative pose, feel-first | 3 | 5 | 2 | 3 | 4 | Best feel, but pose authority, present/settle overrides, predicted bolts and hot-loop sim hooks make it big and risky. Kept as the fallback if 2.5D feels flat. Ideas grafted: `gunsOf`, assist cone, out-of-bounds warning, death cam |
| 3. Shared Battlefront core | 3.5 | 4 | 3 | 2 | 4 | Good unified `{c:…}` command, `applyDamage` wrapper, hangar spawns, subsystem targeting, prediction milestone. The M0/M5 refactor of land shooter.js conflicts with upstream; the commander AI without flipping `human` cannot field its builds |

## Claims found wrong in the inputs

**Design 1**
- "Loops then come for free when you look behind (fighterflight.js:317-320)." Wrong. Directed squads are always `mode='idle'` (`sim.js:6970`), so `loopAllowed = !(mode==='idle' && !tgt)` is false (`sim.js:7600`), and the direct goal is capped at ±1.2 rad. Loops need an explicit flag.
- "module-graph rule at test-module-graph.mjs:51." `:51` is `exportsOf`. The worker-resolvability check is at `:104-111` and `:159-163`.
- Delivering credit by chaining `w.onUnitHit` works only if it is wrapped after AIPlans installs its own (`aiplans.js:248`). It also misses damage without `from`, because `damage()` calls the hook only when `from` is set (`sim.js:2980`). Wrapping the `applyDamage` instance is safer.

**Design 2**
- "`commands.js:35` execute." `execute` starts at `:29`; `:35` is the `switch`. Minor.
- "`FEEL_SFX`, … gain an `export` keyword, a one-word diff each." `FEEL_SFX`, `BOOST`, `TICKETS` and `RAPID` are all in one `const` chain starting at `shooter.js:34`. One `export` there exports the whole chain, not each constant.
- It calls the replay log size "about 4 KB/s" at 30 Hz poses. That is not verified, and 10-field poses at 30 Hz are larger than that estimate.
- The state-hash claims are correct (x/y/heading/health/shield), but **z is not hashed** (`netgame.js:55`), so a z desync from poses would go unnoticed.

**Design 3**
- "Do not reuse the name `front`: :756 already disposes a `this.front` that nothing sets." Wrong. `game.front = new FrontEnd(…)` at `main.js:3397`.
- "`p.human` is not flipped … SkirmishAI ignores the human flag (only spacegoals.js:53 reads it)." Misleading. A human player's completed builds go to `reinforcements` and are never fielded (`sim.js:2680-2686`), so a commander AI on a still-human player cannot spend its own builds. Hardpoint opportunity fire also reads `human` (`sim.js:5553`).
- Constant anchors are off:
  - `SCORE` is at `shooter.js:109`, not `105` (`105` is `RAPID`);
  - `HERO` is at `:140`, not `134`;
  - `RESPAWN`/`DEATH_CAM` are at `:39-40`, not `41-42`;
  - `TICKETS` is at `:147`, not `144`;
  - `BOOST` is at `:124`, not `126`.

**All three designs** assume the existing test harness runs from any checkout. `tools/test-space-direct.mjs` uses a fixed game path and will not find the game data from a worktree. The new test must use the search loop from `test-shooter-skyfleet.mjs:5-7`.