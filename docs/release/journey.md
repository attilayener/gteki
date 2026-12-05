# Release journey: first open → the Oedo platform

The acceptance table for the first production release (v1.0) of the Shinjuku slice, and the working method that goes with it. Owner goal (2026-11-12): a person who opens GTEki should feel they are in the station straight away.

This table is what "done" is measured against until v1.0. [acceptance.md](../acceptance.md) (G0–G4) stays the station contract and still applies; its rows are too coarse for a single PR to move, so day-to-day work is steered by the rows below. The look is decided in [direction.md](../visual/direction.md) and judged against [the hero targets](../visual/targets).

## Why this table exists

Baseline play of production (`gteki.pages.dev`, main 8b111c1f, 2026-11-12 08:27–08:37 JST, desktop 1476×996 and phone 390×844, real GPU):

- Opening the site lands on Ikebukuro: a search form over a small model on a grey field, 24 MB and about 11 s to settle. Reaching the slice takes four actions (station, from, to, start). ![first open](evidence/2026-11-12/ikebukuro-desktop-first-open-10s.jpg)
- The guided walk exit 1 → platform lasts about 160 s. About 35 s of it reads as a station (B1 concourse, gate, B3). At 6 s the camera sits inside a slab, at 14 s black stair wedges hide the cat, and both escalator rides (about 75 s together) show splayed, torn ceilings from a camera that fights the shaft. The arrival is covered by a paragraph of data notes. ![0–24 s](evidence/2026-11-12/shinjuku-walk-001-024s.jpg) ![36–84 s](evidence/2026-11-12/shinjuku-walk-036-084s.jpg) ![88–119 s](evidence/2026-11-12/shinjuku-walk-088-119s.jpg) ![128–158 s](evidence/2026-11-12/shinjuku-walk-128-158s.jpg)
- Phone: the same form on opening; in the guided walk the overlay covers 35% of the view and NPC legs hide the cat. ![phone, first open](evidence/2026-11-12/ikebukuro-phone-first-open.jpg) ![phone, walk](evidence/2026-11-12/shinjuku-phone-walk.jpg)

None of this was a failing check. The golden cameras look from fixed nodes with the UI hidden, the walk scan measures floor hits only, and no row covered what a visitor sees first. The checks sampled something other than what the player sees.

## The table

Rows are in playhead order: the time a first-time visitor reaches them. "Script" rows are judged by the journey spec in CI (job `journey (shinjuku)`, since #1196; a row the reel does not measure yet is judged by hand from a play of production like the baseline above, and stays FAIL or "not judged" unless that play shows it passing); "person" rows by the art director on the journey reel, and finally by the Owner on the walk video. Times are for the guided walk at its default pace.

| # | When | What the player gets | Judged by | Status | 2026-11-14, reel at 15ef23e8 (desktop / phone) |
|---|---|---|---|---|---|
| J1 | 0–2 s | A designed first frame (title and progress), never a bare form on black | script: screenshot at 1 s | PASS | PASS (default since #1363, reel at e88ef45): designed boot card at 1 s, poster 103 / 71 ms; art acceptance PR #1363 comment 6908862317 |
| J2 | ≤ 5 s desktop, ≤ 8 s phone | Without any input: in the station as the cat, at the exit 1 mouth, stairs ahead (hero H1). Download to that frame ≤ 6 MB | script: mode, pose, time, bytes | PASS | PASS (live, after #1371): pose, mode and bytes pass (Shinjuku walk mode at the exit 1 mouth, H1 pose accepted by the art director; 5.57 / 5.56 MB). Live cold loads at / after #1371 (origin/main build served, cache disabled, this Mac's GPU, job j2-live-cap1, 2026-11-17 05:0x JST): desktop ready 3.77 / 3.22 / 3.37 s (median 3.37 s, poster lift median 4.72 s, 5.56 MB to ready) vs the 2026-11-16 15:48 JST baseline 5.1 / 5.4 / 6.9 s; phone project 4.2 / 4.5 s. The warm GPU reel (4249fd8d) read 3914 ms desktop; CI software render does not count |
| J3 | first frame | The world owns the frame: overlay ≤ 20% desktop, ≤ 30% phone, one primary action | script: DOM overlay grid | PASS | PASS (default since #1363): overlay 10.7% / 13.3%, one primary action ("Walk to the platform") |
| J4 | first tap | One tap starts the walk and the sound | script: one click → guide mode, audio running | PASS | PASS by script (2026-11-16 18:1x JST): the reel takes the first tap on the cold open's primary action; `j4` = 1 action, guide mode, audio running, on desktop and phone, in E2E smoke runs 43828853051 (f160f0b5, #1371 on main, deferred audio) and 43832908173 (33a42625, #1374 on main). The "4 actions" reading predates the cold open default (#1363) |
| J5 | whole walk | No void, no black holes, the camera never inside geometry | script: guide camera samples ≤ 2.5 m apart along the path, with count and max gap in journey.json | PASS | PASS (re-scored 2026-11-28 12:50 JST, three main runs 46086152142 (498e3f0d), 46090968291 (82b58f7c), 46100381344 (fde93d17)): desktop-chromium and phone-chromium all pass; maxClip 0, maxVoid 0 on every run. Previously intermittent phone near clip tracked in #1653. |
| J6 | whole walk | The cat is always in view | script: avatar visible in ≥ 95% of samples | PASS | PASS (re-scored 2026-11-28 12:50 JST, three main runs 46086152142 (498e3f0d), 46090968291 (82b58f7c), 46100381344 (fde93d17)): desktop-chromium and phone-chromium pass; worst phone sample is 7 m @ 0.56. Phone regression #1652 is fixed. |
| J7 | escalators | The ride reads as a ride: camera on the escalator axis (D2), ceiling intact | person on the reel; script: axis angle | PASS | PASS (AD person verdict 2026-12-04 05:34 JST on the main journey reel at efc0d1c8d, E2E smoke run 47178415081, desktop + phone): B1→B4 balustrade glass is a smooth pane (dither fixed by #1834, pinned by #1847); both rides on-axis with the cat centred, treads visible, cat aboard in every ride frame, ceiling intact. SwiftShader low tier, default mode only; the script part is tracked in #1888. |
| J8 | whole walk | Guidance stays quiet (D1): overlay ≤ 20% / 30%, no debug text, small markers | script: overlay and visible strings | PASS | PASS since #1269 (the quiet walk HUD is the default; accepted by the art director on 2026-11-14): overlay median 7.3% (max 15.6%) / 3.9% (max 10.7%), under the limit in every sample, and the string check passes. One repair is open: on phone the open arrival menu squeezes the instruction card (#1294, PR #1296) |
| J9 | arrival | Arrival is a moment: platform and name sign in view, data notes one tap away | AD person on main journey reel; script: overlay at arrival | PASS | PASS (AD person verdict 2026-12-03 05:10 JST on the main journey reel at d96f19dbe, desktop + phone): platform, 新宿/Shinjuku name sign, departure board, train doors, commuters and the cat in the arrival frame on both; Arrived pill + … chip one tap away, menu opens cleanly. Script part passes since #1269. |
| J10 | whole walk | It looks like a Tokyo subway: hero frames H1–H4 accepted against the targets | art director, then Owner | FAIL | FAIL (AD verdicts 2026-12-04 08:52 and 09:02 JST on main 1fae0658d): default hero capture was 24/24 frames; S1 m1 vs H1 passes, but H2 m3 has a beige ceiling, flat floor and no wall dado, H3 m5 has flat cream walls, beige troffers and no riders, H4 m6 lacks the dim-shaft/bright-landing contrast, and S3 m7 lacks the dark lower wall, sheen, grey ceiling and train; the shared default defect is even underground lighting without gradients, pools, contact shadow or sheen (#1827/#1841 look flip). On `?next=1`, reviewed 24/24 frames, the grey ceiling and light are closer, but m2 is filled by the translucent cat (#1915, cat at the walk start), m3 has flat pale floor, out-of-frame overhead Ōedo sign and a commuter on the tactile strip (#1907), m5 has treads filling the lower half, one-value walls, no riders and a small grey cat (#1911), m6 is filled by black newel casings (#1904), and m7 has blotchy white floor patches, a flat pink pillar and no waiting people (#1905, #1913); low-camera hero targets: S1=m1 vs H1, S2=m5 vs H3 with treads ≤ lower third, S3=m7 with waiting people, H2=m3 with Ōedo sign and nobody on strip within 3 m, H4≈3 m before m6 (d≈198 m), and m2 is a breakage check. An earlier lazy-chunk capture had only 12/24 next frames because `exit1_preview` failed. |
| J11 | whole walk | It sounds like one: ambience that changes with depth, escalator, distant train | script: audio state; person | FAIL | FAIL by script on default (PR #1523, CI journey run 45021058123): desktop and phone depth pass, escalator FAIL, train pass. All three parts pass in `?next=1` on desktop and phone. The script part passes in next; default fails only on the escalator layer, which remains behind `?next=1` pending art director acceptance of #1500. Person judgement is still outstanding. |
| J12 | whole walk | It holds frame rate: ≥ 50 fps desktop (M2), ≥ 30 fps on a mid-range phone | GPU measurement | PASS | PASS by phone emulation (2026-11-21 09:39–09:42 JST, `pnpm measure:gpu-fps`, main `6ec258d1` after #1480, M2 Pro via ANGLE Metal): desktop median 119.05 / p5 59.52 fps; phone profile (mobile geometry, unchanged 4× CPU throttle) median 119.05 / p5 58.14 fps. No quality cuts. [Measurements and frames](../qa/phone-fps-1473.md) (#1473). |
| J13 | always | Truth kept: "approximate, not surveyed" visible, data scope one tap away, nothing invented (D3) | person: truth review | PASS | PASS: the "Approximate, not surveyed" badge is on screen in 39 of 39 samples on desktop and on phone. The exception of the last reading (desktop at 152 s, the arrival data note pushed the badge off screen) is closed by the quiet arrival HUD (#1269) |
| J14 | always | Release hygiene: no console errors, a message when WebGL is unavailable, credits, ja and en | script | PASS | PASS by script (2026-11-17 04:3x JST, #1381): console 0 errors, 0 page errors, 0 failed requests on desktop and phone (E2E smoke runs 43828853051 and 43832908173); credits 110 visible links on desktop and on phone; the primary action reads "Walk to the platform" (en) and "ホームまで歩く" (ja) after the language switch; without WebGL the page shows "GTEki failed to start: Error: THREE.WebGLRenderer: Error creating WebGL context." (the generic startup message counts, decision on #1380; a localized wording is a later flagged change). Records: spec 31 `j14` in E2E smoke run 43837590010 (commit 6026a706), quoted in PR #1381 |
| J15 | phone, close to the cat | On phone, camera ~0.3–0.6 m, cat ≥ 1/5 frame height, overhead structure in the top third (AD #1). | art director | PASS | AD ACCEPT on PR #1754 at 3c7eb5b (2026-12-01 13:25 JST, board hero-shots-1128): "J15 = PASS"; camera at cat scale from #1727, escalator-end ease from #1754. |
| J16 | phone interaction | ≥ 3 thumb verbs on phone (meow, sit/groom, rub/sniff) + an unprompted idle after 5 s; each answered visibly and audibly (AD #4, research #4/#8/#11). | art director | PASS | AD ACCEPT on PR #1742 at fc47415 (2026-12-01 10:16 JST): "J16 = PASS" (meow, sit/groom, rub with commuter replies; verbs in guide mode restored by #1752). |
| J17 | along the default walk | Along the default walk, something a cat would stop for at least every ~15 s, with ≥ 1 optional detour and 1 comic chain (swat → reaction) (AD #2, research #5/#6). | art director | FAIL | Not built yet; plan in [episode Shinjuku](../design/episode-shinjuku.md). |
| J18 | journey purpose and arrival | A new player can say why they are going down; the platform resolves it (research #1). | art director | FAIL | Not built yet; plan in [episode Shinjuku](../design/episode-shinjuku.md). |

Pass count 2026-12-01 11:33 JST: **10 / 14** default (J1–J6, J8, J12–J14); Stray rows in `?next=1`: J16 PASS, J15/J17/J18 not judged.

Pass count 2026-11-27 22:3x JST: **8 / 14** (default: J1, J2, J3, J4, J8, J12, J13 and J14). J6 lost on phone (#1652); J5 still FAIL, now only on intermittent phone near clip (#1653). Other rows not re-scored today.

Pass count 2026-11-22 23:40 JST: **9 / 14** (default: J1, J2, J3, J4, J6, J8, J12, J13 and J14). J12 passes since #1506; J11 re-scored NOT JUDGED → FAIL by script (#1523, default escalator layer only).

Pass count 2026-11-17 07:37 JST: **8 / 14** (default: J1, J2, J3, J4, J6, J8, J13 and J14). J2 passes since #1371: live desktop cold-load ready median 3.37 s (≤ 5 s), phone 4.2 / 4.5 s (≤ 8 s); raw results /Volumes/KIOXIA/scratch/diag-1370/live-after-1371/.

Pass count 2026-11-17 04:3x JST: **7 / 14** (default: J1, J3, J4, J6, J8, J13 and J14). J14 passes since #1381 recorded credits, ja / en and the message without WebGL.

Pass count 2026-11-16 18:1x JST: **6 / 14** (default: J1, J3, J4, J6, J8 and J13). J4 was already met by the cold open default; the reel's `j4` record had not been read into the table.

Pass count 2026-11-16: **5 / 14** (default: J1, J3, J6, J8 and J13). J1 and J3 flipped with #1363 (cold open as the default, merged 2026-11-16 15:36 JST); J2 passes everything but the desktop cold-load time (5.1–6.9 s live vs ≤ 5 s).

Pass count 2026-11-15: **3 / 14** (default: J6, J8 and J13). J6 passes since #1332.

Pass count 2026-11-14: **2 / 14** (default: J8 and J13); `?next=1` passes 6 rows by script (J6 re-read at main 4724fc44, E2E smoke run 43603271231, after #1310). J8 flipped with #1269 (the quiet walk HUD); the pitched shaft ceilings (#1263) are part of J7, which has not flipped.

Read on 2026-11-14 12:57 JST from the reel of main 15ef23e8 (E2E smoke run 43551377106, dispatched on main: 39 samples over a 154 s, 204 m walk on each project). It is the default experience; what sits behind `?next=1` is read separately below. CI renders in software at the low tier, so its load and frame times say nothing about a real GPU (the time in J2, J12). J13 is read from the reel's badge check (the badge element is shown and inside the viewport in each sample) and from the frames.

## `?next=1` reading

Same run, the reel's `next` mode (44 samples, desktop / phone). It shows what the flip PRs would deliver. A row changes in the table above only in its flip PR, with the art director's acceptance (token-rules 26 c).

| # | `?next=1`, 2026-11-14, reel at 15ef23e8 | Open before the flip |
|---|---|---|
| J1 | not read (the reel captures the ready frame, not 1 s) | cold open: one more round (D11 1) |
| J2 | Shinjuku, walk mode, 5.9 / 5.9 MB to ready. On this Mac's GPU (main 8d1807e0, 2026-11-14 20:10 JST): ready 7659 ms desktop, over 5 s; phone project 6438 ms (a Mac GPU, not a phone) | authored H1 pose (D11 1); ready time ≤ 5 s on a GPU |
| J3 | script passes: overlay 12.0% / 15.4%, one primary action ("Walk to the platform") | cold open round (D11 1) |
| J5 | script passes: no near clip, void ≤ 0.4% | none |
| J6 | passes at main 4724fc44 (run 43603271231): 44 / 44 samples on desktop and on phone, lowest 0.55, since #1310 (#1285, the escalator foot) | the flip PR (#1268, stair camera; art acceptance) |
| J7 | axis lock median 1, below 0.99 only entering the two rides (40 s, 96 s), axis max 12° | reframe to H3 (D11 4, PR #1293); person on the reel |
| J8 | flipped: the default since #1269. Overlay median 7.3% (max 15.6%) / 3.9% (max 13.0%) | none |
| J9 | script passes: overlay 6.0% / 1.0%, cat in view | own platform arrival shot (#1253, phone pose chosen 2026-11-14); person. The badge fix merged (#1277) |
| J13 | passes: the badge is on screen in 44 of 44 samples on both | none by script; the badge and "Coverage" overlap at arrival was addressed in #1277 and has not been re-judged live |

By script `?next=1` passes J3, J5, J8, J9 (script part) and J13. Before #1236 part of the default J5/J6 "known" failures was the route ribbon, and the default mode's near-clip numbers on the escalators vary from run to run, so compare modes per row, not by counts.

## Release

- Main deploys to production on every merge, so a change that alters what a first-time visitor sees ships behind a URL flag until its row is accepted, then becomes the default in the PR that flips the row.
- Release candidate: J1–J14 PASS at one SHA on desktop and phone. Evidence: the CI journey reel for the script rows, a GPU reel for J7, J10 and J12.
- v1.0: the Owner watches the candidate's walk on a phone and approves (acceptance.md G4). Tag `v1.0.0`. Breadth (other routes, Ikebukuro) resumes after that, each new route with its own copy of this table.

## Method

1. **Playhead first.** Work the earliest failing row. A defect at second 3 outranks one at second 70: every visitor sees second 3. Breakage (token-rules 24) keeps its priority and is ordered the same way.
2. **The reel is the evidence.** The journey spec (`tests/e2e/specs/30-journey.spec.ts`, CI job `journey (shinjuku)`) plays the real guided walk with the real follow camera and the real UI, on desktop and phone, and writes frames, contact sheets and per-sample numbers. The reel runs with `?qaTimeBand=morning` (the fullest crowd band), so readings do not depend on the time of day. Still cameras stay as the technical gate; they are not evidence that the walk is good. Evidence images go in `docs/release/evidence/<date>/`, one station per file, named `ikebukuro-*` or `shinjuku-*` (the prefix selects the rights annotation in `REUSE.toml`).
3. **Every PR names its row** (`Row: J5`), or says none. A PR that changes what the player sees carries the reel sheets for its row, before and after.
4. **Verify in CI.** e2e and visual specs run in GitHub Actions (7–9 min) on the draft PR. The Mac's GPU lock is for the art director's renders. Local runs are for unit specs.
5. **Lead decides, Codex builds.** The project lead reads the reel, decides the change and writes the brief; Codex implements; the art director owns the look and accepts visual PRs on the reel. A hard problem goes diagnose (read-only) → decide → implement.
6. **Re-score daily.** The table's last column is rewritten from the newest reel on main. The lead's handoff starts with the pass count.
