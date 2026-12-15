# Step 2: Space Battlefront (retired; upstream's mode plus our ports)

Our own space Battlefront (`spacepilot.js`, `spacepilothud.js`, `spacepilotrules.js`, the `{c:'pilot'}` command and the
`D.*` sim intents) is gone. Upstream built a larger one of its own, and two space modes behind the same "Battlefront
mode (space battles)" label would have fought each other in `main.js`, `menus.js`, `sim.js` and `shooter.js` on every
merge. The old code and its design are kept in git: tag `bf-step2-archive` (this file's old text is there too).

## What the player gets now: upstream's space Battlefront

Turned on by Settings > Tweaks "Battlefront mode (space battles)" (`optSpaceShooter`, `?spaceshooter`). Its files are
upstream's: `spaceshooter.js` (the flown craft: 6-DOF flight, capital-ship captain mode, HUD), `spacefleet.js`
(`SpaceDirector`: fleets, waves, tickets), `hangar.js` (the walkable hangar), `spacegunner.js`, `spacenet.js`
(host-authoritative multiplayer), `spaceoverlord.js`, `spacemenus.js` (deploy screen, settings, end screen),
`battlefrontresolve.js` (Auto Resolve) and `hotjoin.js`. It runs on the page world, not the battle thread
(`main.js`: `workerMode = wantsWorker() && !spaceShooter`).

It already covers what our milestones M1-M5 planned (fly any ship, starfighter controls, Battlefront rules, galactic
conquest, multiplayer), and more: a lead pip and sticky aim, power routing, drift, fleet orders, gunner seats, an
intro flyby. Its keys are its own and hard-coded (see its in-game help card); our controls page 5 has no space rows.

## Our ports onto it (`public/js/game/spaceports.js`)

The logic lives in our own module, which imports nothing from the game; upstream files only got single guarded lines.
Tested by `tools/test-shooter-spaceports.mjs`.

| Port | What it does | Hook in upstream's code |
|---|---|---|
| **Hardpoint hit credit** (`routedPart`, `partLoss`) | A shot the sim routes to a destroyable hardpoint hurts only the part, so upstream saw no hull or shield loss and gave no credit. Now the part's lost health counts: hit marker, hit tone, assist window, `stats.dealt`/`hits`. A part's last shot counts only the health it had left; a dead part credits nothing. The multiplayer host credits a remote pilot's part hits the same way. | `SpaceShooter.hook`'s `w.damage` wrapper; `spacenet.js` |
| **Wingman hand-off** (`handOff`) | When your lead fighter dies and the squadron still has a live craft, you take the next one: throttle, power split, wing mode, fire at will, focus, target and camera distance are kept, the camera swings over, "Your wingman takes the lead" shows and the feed names who shot your lead. No death is counted. Not in multiplayer (`s.net`), not after leaving the battle area, not for the squadron's last craft. | first line of `SpaceShooter.died()` |
| **Kill cam** (`killCam`) | 0.6 s on your own wreck (upstream's orbit), then the camera circles the craft that shot you down, 6x its size away (40-900), until the deploy screen. Not after a collision or leaving the battle area; eases back to the wreck if the killer dies. | first line of `deadCamera()` |
| **Fixed fleets in Instant and Combined battles** (`fixedFleets`) | Upstream's `SpaceDirector` treated only galactic conquest as fixed (`setup.campaign`). Instant and Combined battles now get no hyperspace refills, hangar waves, warships from nothing or ticket victory; the score bar counts craft left. A Combined battle's orbit record therefore holds only ships that really survived. Auto Resolve still works there: `resolveSkirmish` refuses only for `setup.campaign`, and adds no ticket reserves for fixed fleets. | `SpaceDirector` constructor (`conquest`), `resolveSkirmish` |

## What did not come over

- **Cockpit view, mouse-aim (War Thunder style) and the classic W/S/A/D scheme.** Upstream's virtual-stick 6-DOF model
  is a different design; a cockpit view would be worth offering upstream.
- **Rebindable space keys.** Upstream's keys are hard-coded; better sent upstream than patched here.
- **Hero unlock by points and a live scoreboard** (plan item 8.5). Not small: upstream's heroes are open from the
  start, so gating them changes upstream's mode, and a scoreboard needs a new panel and a key.
- **Battle-thread authority.** Ours ran on the worker and recorded every pilot input as a command (replays, desync
  hashes, lockstep). Upstream runs on the page and syncs host to clients. Nothing to port: upstream's multiplayer does
  not need it.
- **Save block.** Upstream allows a save in space Battlefront; it reloads as a plain RTS battle
  (`spaceShooterWanted` excludes `setup.restore`).

## If more is ported later

Keep to the same pattern: a function in `spaceports.js`, one guarded line in upstream's file, a case in
`test-shooter-spaceports.mjs`. `spaceShooter` code changes often upstream, so find hooks by name.
