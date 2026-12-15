# Battlefront roadmap (personal build)

Status after merging upstream main (2026-12): upstream built its own space Battlefront and a sky war over land
Battlefront battles. We use theirs and keep our own rules on top.

1. **A solid ground Battlefront** - done; bug fixes and improvements from [../../BATTLEFRONT-BACKLOG.md](../../BATTLEFRONT-BACKLOG.md), merged with upstream's own ground work.
2. **Space Battlefront** - our mode is retired in favour of upstream's; four of our extras are ported onto it (hardpoint hit credit, wingman hand-off, kill cam, fixed fleets in Instant and Combined battles): [step2-space-battlefront.md](step2-space-battlefront.md).
3. **The space battle result shapes the ground battle** - M1-M4 done (orbit sky, air superiority, orbital strikes, Combined battle); the sky is now upstream's SkyWar/SkyBattle driven by our orbit record; M5-M7 open: [step3-orbit-shapes-ground.md](step3-orbit-shapes-ground.md).
4. **Space and ground at the same time** - plan only, now built on upstream's SkyBattle: [step4-concurrent-battles.md](step4-concurrent-battles.md).

Each design was judged from competing drafts and checked against the code at the time of writing. Line numbers drift, so find code by function name.

Key bindings taken on the Battlefront controls page (page 5): squad orders Z/X/Y/N (col 1 row 18 to col 0 row 20; Y because upstream's Battlefront reads H, hide the HUD, first), orbital strike U (col 1, row 20), shoulder swap J (col 0, row 21; upstream's fast scroll has col 0, row 18). The space target lock K went with our space mode.

Settings that matter for steps 2-4: Tweaks "Battlefront mode (space battles)" is upstream's space mode; in the land Battlefront settings (O), upstream's "Air battle overhead" turns the sky war on or off and our "Orbit rules" turns the orbit record off (the sky is then upstream's own, and a galactic battle's sky is empty again); Tweaks "Sky ships per type" (upstream) also caps how many real hulls fly at once.
