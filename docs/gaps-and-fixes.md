# Military logistics software — what breaks, and what to add

> **Dated plan/decision document — for current state see the root README honest limits.**

Merged from Cited Brief (sourced failures), Competitor Watch (9-system teardown), Spec Writer (v1 spec).
8 December 2026. Every failure figure below comes from an audit or the vendor's own documentation.

---

## 1. The diagnosis in one paragraph

The money in this category goes to headquarters ERP. The failure is one layer below it: the depot clerk,
the convoy planner, the maintenance NCO, the unit with no link for days. Every large system assumes a
server, a VPN and a trained user; the field has none of the three, so it falls back to spreadsheets — and
the audit findings are the invoice for that.

## 2. What the auditors actually found

| System | Documented failure | Source |
|---|---|---|
| GCSS-Army (US) | Fielded without Treasury/DoD-compliant financials; posting-logic errors produced **$703.7M abnormal balances**, 23.5% of a $3.0B trial balance, after $725.7M spent | DoD IG, 3 Sep 2014 |
| GCSS-Army (US) | Full deployment slipped 2 years; **2,314 of 160,800 users** live at 7 of 379 locations when the decision was taken | GAO-13-311, May 2013 |
| UK MoD inventory | £40.3B across 710M items, data "incomplete and inaccurate"; **£4.2B unmoved for 2+ years**; 38% more consumables bought than used (£1.5B) | NAO HC 190, 2012 |
| Bundeswehr SASPF | Legacy-data transfer delayed spare-part reorders; land-systems readiness 64%, Tornado 30–40%, missing spares a main cause | Bundesrechnungshof, 2018 |
| Australia | 70M+ general stores, $2.6B, 547 locations; Defence "cannot demonstrate efficiency and economy" | ANAO, Nov 2022 |
| DLA bulk fuel (US) | $10.3B FY2022: **material weakness** — no documentation for fuel in pipelines or in transit; tracing a transaction took services 3+ months | GAO-23-105531, May 2023 |
| US depots | Storage staff "rely on a manual process prone to human error, such as data calls and **tracking records in spreadsheets**" | DoD IG, DODIG-2020-114 |
| US Army | Could not confirm soldiers were taking the training needed for proficiency on its own system | GAO-21-313, 2021 |

Algeria: no public audit, procurement notice or documentation of ANP logistics software was found. That
absence is a fact, not a gap to be filled with guesses.

## 3. Five root causes

1. **Dirty legacy data** migrated into a new ERP — the audit fails on garbage-in.
2. **Systems assume connectivity and trained users**; the field supplies neither.
3. **No traceability** from a stock figure back to a source document.
4. **Split incentives** — over-ordering costs no single team, so nobody stops it.
5. **Monolithic scope** forces the old system to run in parallel and the schedule to slip.

## 4. What to add — the fixes, mapped to the causes

| Cause | What to add | Why it beats what exists |
|---|---|---|
| 2 — no connectivity | **Offline-first by default**: local store, every action works offline, sync on reconnect | Maximo, LOGFAS, Odoo and OpenBoxes all assume a server; the US Army built DISCOPS years later as an add-on, which is the proof the gap outlived fielding |
| 3 — no traceability | **Append-only ledger**: stock is computed by replaying events, never edited | Any auditor replays the ledger to the exact figure; no vendor assurance in the loop |
| 1 — dirty data | **Validated entry, dedupe, one-click CSV import/export** | Aimed at the spreadsheet shadow system directly, not at replacing it by decree |
| 2 — trained users | **Arabic RTL and French as first languages**, one-tap toggle, printable vouchers | Incumbents ship English first and bolt translation on; a clerk who reads Arabic works in Arabic |
| 4 — split incentives | **ABC analysis and Croston reorder points** on the real ledger | Honest demand signals from sparse data; no ML claims |
| 5 — monolith | **One depot, one laptop, `docker compose up`** | Proves the model without an integrator or a procurement |

Two differentiators that no incumbent has: **conflict cards** (a same-field conflict between two devices
is shown bilingually, side by side, and the human's decision is logged) and **road-aware planning** on
OpenStreetMap + OR-Tools, so any region with OSM coverage plans correctly with zero GIS procurement.

## 5. The empty row

No open-source military logistics project with real traction exists. GitHub holds student-grade
"military-asset-management" clones; the nearest live projects are Snipe-IT (asset tracking) and Fleetbase
(delivery logistics), both cloud-first and neither Arabic-first. OpenBoxes proves OSS supply chains work
in austere places, but it is healthcare-first and server-first. Odoo and ERPNext are web-first and charge
per seat.

The gap nobody owns: **the offline execution layer at unit level**, with clean exports upward into
whatever ERP the headquarters already bought.

## 6. Traps — these will sink the repo

- **Blockchain ledger.** Consensus needs connectivity, which breaks in the exact scenario being sold.
- **Digital twin / 3D depot.** Months of 3D for zero effect on counting pallets.
- **AI logistics copilot.** Cannot run air-gapped; one hallucinated stock count ends trust.

## 7. Verdict

This changed my ranking. My earlier objection — "the open-source lane is crowded" — was true of generic
inventory and false of the execution layer: that lane is empty, and the failure it addresses is
documented by four national audit offices. **Tamwin (#30) is now the stronger first project**: three
weeks, zero cost, no datasets, no legal exposure, and a gap a reviewer can verify in the auditors' own PDFs.

Raqib (#31) stays the better video and the better second repo. It needs hardware, licensed datasets and
six weeks, and its credibility rests on benchmarks it does not yet have.

## 8. The build (v1, 3 weeks)

- **Week 1** — event-sourced ledger, offline PWA store, Arabic/French shell, CSV import/export.
- **Week 2** — barcode/QR vouchers, sync with conflict cards, the audit replay view.
- **Week 3** — OR-Tools VRP on an OSM extract of the N1 corridor, printable manifests, benchmarks, README, demo video.

Benchmarks to publish, honestly labelled: planning time versus a spreadsheet on the same 8-drop scenario;
sync convergence with zero lost events over 1,000 seeded operations; stock integrity by replaying a
ground-truth ledger with injected duplicates.

## 9. Arabic post — Tamwin

```
برنامج لوجستيك يعمل بلا إنترنت، على حاسوب عادي، بالعربية. هذا ما أبنيه. 📦

المشكلة ليست في أنظمة المقرّات: SAP وGCSS وMaximo موجودة، تكلّف المليارات، ومع ذلك يصل الجندي في الميدان فيعدّ المخزون في ملف Excel، لأن النظام يحتاج اتصالًا ومدرّبًا.

المدقّقون وثّقوا ذلك بأنفسهم: مخزون وزارة الدفاع البريطانية 40.3 مليار جنيه، منها 4.2 مليار لم تتحرّك سنتين؛ ونظام GCSS-Army سجّل أرصدة غير طبيعية بـ703.7 مليون دولار؛ ووجد مكتب المفتّش العام الأمريكي أن عمّال المخازن «يعتمدون على جداول Excel». المشكلة ليست نقص برمجيات، بل غياب طبقة التنفيذ تحت البرمجيات.

لهذا بدأت «تموين» (Tamwin): طبقة تنفيذ مفتوحة المصدر تعمل أولًا بلا اتصال.
• تطبيق ويب يعمل على حاسوب عادي: التسجيل دون إنترنت، والمزامنة لاحقًا عند عودته.
• كل حركة مخزون حدث لا يُحذف؛ الرصيد يُحسب بإعادة تشغيل السجل، فيتحقّق أي مدقّق من الرقم بنفسه.
• واجهة عربية كاملة (RTL) وفرنسية، وسندات تُطبع مع رمز QR وتُقرأ بالماسح.
• تخطيط إمداد على الطرق الحقيقية (OpenStreetMap + OR-Tools): حمولة كل شاحنة، ترتيب المحطات، والوقت المتوقّع.
• عند تعارض بين جهازين لا يُحلّ صامتًا: بطاقة تعارض تعرض الروايتين وتُسجّل القرار.

مفتوح المصدر لأن أي نظام مخزون يجب أن يكون قابلًا للتدقيق، لا صندوقًا أسود.

وللتوضيح: نموذج أولي بحثي، لا تتبنّاه أي جهة، ولا يعمل على بيانات حقيقية. لا ادّعاء أمني ولا عسكري.

الكود على GitHub (الرابط في أول تعليق). أبحث عن مساهمين في Offline-first وOR-Tools وواجهات RTL.

#مصدر_مفتوح #الجزائر #Logistics #OfflineFirst #OpenSource #هندسة_جزائرية
```

**English, three lines:**

> Tamwin — an open-source, offline-first execution layer for depot and resupply work: stock truth from an append-only ledger, Arabic and French first, barcode vouchers, and road-aware convoy planning on OpenStreetMap.
> Auditors have documented the same failure for a decade — the ERP reaches headquarters, the field still counts in spreadsheets.
> A research prototype built in Algeria. No real data, no affiliation, no security claims.

## 10. Sources

- DoD IG GCSS-Army financial audit, 2014 — dodig.mil
- GAO-13-311 (2013), GAO-23-105531 (2023), GAO-21-313 (2021), DODIG-2020-114 — gao.gov, media.defense.gov
- NAO HC 190 (2012) and defence inventory follow-up (2023) — nao.org.uk
- Bundesrechnungshof 2018 — bundesrechnungshof.de
- ANAO general stores audit, Nov 2022 — anao.gov.au
- Cour des comptes and Sénat availability reports — ccomptes.fr, senat.fr
- OpenBoxes docs; Snipe-IT and Fleetbase GitHub, stars checked 8 Dec 2026
