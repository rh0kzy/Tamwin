# Best project to build — verdict after the 8-bot MAX re-study

> **Dated plan/decision document — for current state see the root README honest limits.**

9 December 2026. All 8 concerned bots re-ran on Muse Ember 1.1 Free (variant MAX)
with one shared 100-point rubric, scoring only the 8 subjects from Aymen's photo.
This file merges their reports; it is advice, not built software.

## Verdict

**Build #30 Military Logistics first — «Tamwin» (تموين). Build #31 Defense Sensors second, as Raqib (رقيب).**

Consensus across the 8 bots:

| # | Subject | Average /100 | Range | Bots naming it #1 |
|---|---|---:|---|---:|
| 30 | Military Logistics — Tamwin | **80.1** | 75–83 | **5** (Competitor Watch, Spec Writer, Reviewer, Career And Outreach, Marketer) |
| 31 | Defense Sensors — Raqib | **78.0** | 70–84 | 3 (Founder Bot, Cited Brief, Researcher) |
| 27 | Counter-Swarm Drone Defense | 63.2 | 54–72 | 0 |
| 26 | Government Fraud Investigation | 56.9 | 51–63 | 0 |
| 33 | Open-System Military Platforms | 56.0 | 48–66 | 0 |
| 29 | Defense Software | 54.8 | 50–60 | 0 |
| 28 | Low-Cost Defense Systems | 53.9 | 50–57 | 0 |
| 32 | Defense Manufacturing | 41.2 | 34–51 | 0 |

The gap is 2.1 points on average — real, but not a landslide. The deciding factor is not the average; it is what happens when Aymen's envelope tightens.

## Sensitivity — the envelope decides

| Constraint | Effect |
|---|---|
| $0 exactly | Cited Brief and Researcher flip Raqib → Tamwin. Founder Bot keeps Raqib by 80–79 ("inside noise"). The other five already had Tamwin first. |
| Only 3 weeks | All three Raqib-first bots flip to Tamwin. A credible sensor node + fusion + benchmarks cannot be validated in 3 weeks; Tamwin's trimmed v1 can. |
| $150–200 + full 6 weeks, Algeria-evidence weighted first | This is the only envelope where Raqib legitimately wins (its 3 bots' case). |

**Tamwin is the only pick that survives every envelope.** That robustness, plus Reviewer's PASS (Raqib got HOLD), is why it goes first.

## Decisive evidence from the re-study

### New or corrected facts

1. **Al-Emadi drone-audio dataset explicitly bans defence use** (verified in its LICENSE, Dec 2026 — Spec Writer). Raqib must exclude it entirely. Halmstad (Halmstadt repo) is CC0-1.0 and DUT Anti-UAV is Apache-2.0 in its repo LICENSE (trust the repo, not secondary "MIT" listings) — both verified Dec 9, 2026.
2. **VolAnti already shipped the solo acoustic node** (492★, ESP32-S3 + LoRa, detect-only, pushed 2026-11-30). Raqib's novelty narrows to multi-modal fusion + honest false-positive benchmarks + replay mode — not being first.
3. **Ultralytics YOLO is AGPL-3.0.** Choosing YOLOv8n for Raqib is a licence decision for the whole repo, not a detail. Decide deliberately or pick another detector.
4. **OSM Algeria is live-routable**: Algiers→Oran returned 414.8 km via OSRM on 2026-12-09 (Researcher, live test). Tamwin's planner claim is testable today, not theoretical.
5. **Tin Zaouatine (1 Apr 2025) was an armed military surveillance drone shot down by air defence** — confirmed by Reuters/AP. Reviewer and Marketer both flag: it proves airspace sensitivity, **not** a small-drone detection blind spot. The Bordj Badji Mokhtar seizure (Nov 2026) was a cache containing two FPV drones — presence in the region, not proof a cheap node would have detected them. Raqib's Algeria score (11–14/15 across bots) is softer than first-round scoring assumed.
6. **Tamwin's audit evidence is American, British, German and Australian — not Algerian.** No public ANP logistics audit or software documentation was found by any bot. The Arabic caption must frame it honestly: a documented failure pattern in other defence organisations, applied to Algerian offline/Arabic constraints — not a documented Algerian fact.
7. **"Tamwin in 3 weeks" was optimistic for all six MUSTs** (Spec Writer). Honest version: 3-week trimmed v1 (ledger + offline-first + Arabic/French + simple planner), 6 weeks for the full spec including QR vouchers and VRP.
8. **No OSS military-logistics project with real traction exists** (Competitor Watch + Researcher, GitHub checked Dec 9): Snipe-IT (15,346★, IT assets), Fleetbase (5,109★, delivery) and OpenBoxes (940★, healthcare) are all alive, all cloud-first, none Arabic-first/offline. The lane below the ERPs is verifiably empty.
9. **Drone flight authorization (Decree 21-285, filing ~40 days ahead) confirmed in substance**; exact article scope unverified (JORADP PDF failed to load). Rule stands either way: never fly a test drone for this project.

### Why the runner-up lost

Raqib (#31) wins demo impact (up to 15/15) and has the rarest recruiter signal (CV + acoustic ML + edge inference). It loses first place because its decisive claims — field false-positive rate, night/fog performance, Pi latency — cannot be proved from curated datasets in 6 weeks, its acoustic channel already has a solo predecessor, its dataset sits next to a defence-use ban on a popular alternative, and its YOLO choice drags AGPL into the repo. Reviewer's verdict: **HOLD until an honest benchmark/failure table exists.** Tamwin's decisive claims (sync convergence, ledger replay, planning time) are exhaustively testable on one laptop at $0 — Reviewer: **PASS**, conditional on publishing those benchmarks.

## Build order

### 1. Tamwin (#30) — first

- **Week 1 spike (pass/fail):** two browser profiles edit offline and sync byte-identical; OR-Tools routes Blida→Laghouat on an OSM extract in <60 s. If either fails, cut scope (single-device or matrix planner) — do not fake it.
- **3-week trimmed v1:** event-sourced ledger + offline PWA store + Arabic RTL/French + CSV import/export + simple road-aware planner.
- **6-week full v1:** add conflict cards, QR vouchers, full VRP, benchmark harness (1,000 seeded ops, zero lost events target; ledger replay vs ground truth; planning time vs spreadsheet, n=1 labelled honestly).
- Publish only with `docker compose up`, the benchmark numbers, and the Arabic caption trimmed to honest scope (no "Algerian army system" implication; pattern documented abroad, relevance inferred).

### 2. Raqib (#31) — second, replay-first

- Licence-clean datasets only: Halmstad CC0 + DUT Anti-UAV Apache-2.0. **Exclude the Al-Emadi set (defence ban).** DroneAudioSet is MIT but 42.6 GB and built for ego-noise, not ground listening — transfer unverified.
- Week-1 spike: YOLO baseline (or licence-chosen alternative) on held-out Halmstad — report recall and bird false-positives/min **before** writing node code. Kill/pivot if it cannot beat ~1 FP/min or audio adds nothing.
- Post only with the false-positive table on screen. No RF claims beyond "something nearby is transmitting."
- Never fly a test drone; never use the #27 "counter" name for a detector.

## The Arabic hooks (Marketer, MAX round)

- #30: برنامج لوجستيك يعمل بلا إنترنت على حاسوب عادي، بالعربية أولًا. هذا ما أبنيه 📦
- #31: كشف المسيّرات الصغيرة قرب المواقع الحساسة، بمستشعرات مفتوحة المصدر صُنعت في الجزائر 📡

## Explicitly unverified — do not quote as fact

- EPIC-EPMTIC / ANP in-house ICT build-out (press only, Decree 26-105 text unread).
- YAMNet latency on Pi 5; DroneAudioSet ground-audition transfer; DUT download reachability from Algeria.
- Pi/mic/camera prices and availability in Algeria.
- Exact scope of Decree 21-285's 40-day article; ARPCE/customs classification of specific SDR/RF hardware; Wassenaar/EAR status of passive detection ("not controlled" is an inference everywhere it appeared).
- Southern-Algeria OSM track quality; any ANP-specific logistics need (absence of public evidence, not proof of absence).
- Per-employer citizenship/clearance rules for defence-adjacent roles.
