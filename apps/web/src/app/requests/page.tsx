'use client';

import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@/components/Icon';
import { useStore } from '@/components/StoreProvider';
import { Code, ScreenHead, Strip } from '@/components/ui';
import { CORRIDOR, PLANNER_DEMO_PLAN, PLANNER_MATRIX, PLANNER_SCENARIO, TRUCKS } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';
import { derivePlannerScenario } from '@/lib/planner/derive';
import { PlanRequestError, postPlan } from '@/lib/sync/hubClient';

interface PlanSummaryVehicle {
  plate?: string;
  vehicle_id?: string;
  route_distance_m?: number;
  stops?: { label_fr?: string; label_ar?: string; drop_point_id?: string; drop_index?: number }[];
}
interface PlanLike {
  status?: string;
  served?: number;
  requested?: number;
  total_distance_m?: number;
  violations?: string[];
  vehicles?: PlanSummaryVehicle[];
}
interface SavedPlan {
  savedAt: string;
  source: string;
  plan: PlanLike;
}
const PLAN_STORAGE_KEY = 'tamwin-last-plan';

/**
 * Requests table is store-backed (P0): rows come from the requests /
 * drop_points tables seeded once from fixtures. Planner (P0
 * integration): "live" derives a scenario from the store (open requests
 * + lines x item weight/volume) and POSTs it with the bundled prepared
 * spike matrix to the hub /plan; any refusal (no lines, missing
 * weights, incomplete drops/vehicles) or an unreachable hub falls back
 * to the labelled spike demo plan — never invented live data. The
 * spike-scenario button POSTs the bundled spike scenario+matrix.
 */
export default function RequestsPage() {
  const { lang, t } = useLang();
  const localeNum = (n: number): string => n.toLocaleString(lang === 'ar' ? 'ar-DZ' : 'fr-FR');
  const { ready, error, requests, requestLines, items, dropPoints } = useStore();
  const [planBusy, setPlanBusy] = useState(false);
  const [planMsg, setPlanMsg] = useState('');
  const [planErr, setPlanErr] = useState(false);
  const [showDemo, setShowDemo] = useState(false);
  const [livePlan, setLivePlan] = useState<PlanLike | null>(null);
  // Origin of the displayed plan, drives the heading label: a refused or
  // unreachable live attempt resets it to the demo fallback (and clears
  // any earlier plan) so the heading never keeps claiming a verified
  // live plan from an earlier click.
  const [planOrigin, setPlanOrigin] = useState<'live' | 'hub-demo' | 'demo-fallback' | null>(null);
  const [savedPlan, setSavedPlan] = useState<SavedPlan | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem(PLAN_STORAGE_KEY);
        if (raw) setSavedPlan(JSON.parse(raw) as SavedPlan);
      } catch {
        // corrupted snapshot is ignored, demo fallback remains
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const persistPlan = (plan: PlanLike, source: string): void => {
    const saved: SavedPlan = { savedAt: new Date().toISOString(), source, plan };
    setSavedPlan(saved);
    try {
      window.localStorage.setItem(PLAN_STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // storage unavailable: snapshot stays in memory for this session
    }
  };

  const refuseMsg = (code: string, skus?: string[]): string => {
    if (code === 'ERR_PLAN_ITEM_WEIGHT') {
      return `${t('plan.errItemWeight')} ${(skus ?? []).join(', ')}`;
    }
    if (code === 'ERR_PLAN_NO_LINES') return t('plan.noLines');
    if (code === 'ERR_PLAN_DROP_INCOMPLETE') return t('plan.dropIncomplete');
    if (code === 'ERR_PLAN_VEHICLE_INCOMPLETE') return t('plan.vehicleIncomplete');
    return t('plan.infeasible');
  };

  const runLivePlan = async (): Promise<void> => {
    setPlanBusy(true);
    setPlanMsg('');
    setPlanErr(false);
    const scenarioDepot = (PLANNER_SCENARIO as { depot?: { window_start_min?: number; window_end_min?: number } }).depot;
    const derived = derivePlannerScenario({
      requests,
      requestLines,
      items,
      dropPoints,
      vehicles: TRUCKS.map((tr) => ({
        vehicle_id: tr.id,
        plate: tr.id,
        capacity_kg: tr.capacityKg,
        capacity_m3: tr.capacityM3 ?? null,
        range_km: tr.rangeKm ?? null,
      })),
      depotWindow: scenarioDepot ?? null,
    });
    if (!derived.ok) {
      setPlanMsg(`${refuseMsg(derived.code, derived.skus)} ${t('plan.demoFallback')}`);
      setPlanErr(true);
      setLivePlan(null);
      setPlanOrigin('demo-fallback');
      setShowDemo(true);
      setPlanBusy(false);
      return;
    }
    try {
      const plan = (await postPlan({
        matrix: PLANNER_MATRIX,
        scenario: derived.scenario,
      })) as PlanLike;
      setLivePlan(plan);
      setPlanOrigin('live');
      setShowDemo(false);
      persistPlan(plan, 'live');
      setPlanMsg(t('plan.feasible'));
    } catch (err) {
      if (err instanceof PlanRequestError) {
        const payload = (err.payload ?? {}) as { error?: string; detail?: string; plan?: PlanLike };
        if (payload.error === 'ERR_PLAN_INFEASIBLE' && payload.plan) {
          setLivePlan(payload.plan);
          setPlanOrigin('live');
          setShowDemo(false);
          setPlanMsg(t('plan.infeasible'));
          setPlanErr(true);
        } else {
          setPlanMsg(`${t('plan.hubUnreachable')} ${t('plan.demoFallback')}`);
          setPlanErr(true);
          setLivePlan(null);
          setPlanOrigin('demo-fallback');
          setShowDemo(true);
        }
      } else {
        setPlanMsg(`${t('plan.hubUnreachable')} ${t('plan.demoFallback')}`);
        setPlanErr(true);
        setLivePlan(null);
        setPlanOrigin('demo-fallback');
        setShowDemo(true);
      }
    } finally {
      setPlanBusy(false);
    }
  };

  const runDemoPlan = async (): Promise<void> => {
    setPlanBusy(true);
    setPlanMsg('');
    setPlanErr(false);
    try {
      const plan = (await postPlan({
        matrix: PLANNER_MATRIX,
        scenario: PLANNER_SCENARIO,
      })) as PlanLike;
      setLivePlan(plan);
      setPlanOrigin('hub-demo');
      setShowDemo(false);
      persistPlan(plan, 'spike-demo-via-hub');
      setPlanMsg(`${t('plan.feasible')} ${t('plan.demoFallback')}`);
    } catch (err) {
      if (err instanceof PlanRequestError) {
        const payload = (err.payload ?? {}) as { plan?: PlanLike };
        if (payload.plan) {
          setLivePlan(payload.plan);
          setPlanOrigin('hub-demo');
          setShowDemo(false);
          setPlanMsg(t('plan.infeasible'));
          setPlanErr(true);
          setPlanBusy(false);
          return;
        }
      }
      setPlanMsg(`${t('plan.hubUnreachable')} ${t('plan.demoFallback')}`);
      setPlanErr(true);
      setLivePlan(null);
      setPlanOrigin('demo-fallback');
      setShowDemo(true);
    } finally {
      setPlanBusy(false);
    }
  };

  const displayedPlan: PlanLike | null =
    livePlan ?? (showDemo ? (PLANNER_DEMO_PLAN as unknown as PlanLike) : null);

  const dropLabelById = useMemo(
    () =>
      new Map(
        dropPoints.map((d) => [d.id, lang === 'ar' ? d.labelAr : d.labelFr]),
      ),
    [dropPoints, lang],
  );

  return (
    <section className="screen" id="screen-requests">
      <ScreenHead title={t('req.title')} sub={t('req.sub')} />
      <Strip tone="warn">{t('req.strip')}</Strip>

      {error ? (
        <div className="section" role="alert">
          <p>{t('store.error')}</p>
          <p>
            <Code>{error}</Code>
          </p>
        </div>
      ) : null}
      {!ready && !error ? <p role="status">{t('store.loading')}</p> : null}

      {ready && !error ? (
        <div className="tablewrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('col.req')}</th>
                <th>{t('col.unit')}</th>
                <th className="col-drop">{t('col.drop')}</th>
                <th>{t('col.prio')}</th>
                <th>{t('col.need')}</th>
                <th>{t('col.state')}</th>
                <th>{t('col.action')}</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => {
                const prioCls =
                  r.priority === 'urgent' ? 'bad' : r.priority === 'high' ? 'warn' : 'neutral';
                return (
                  <tr key={r.id}>
                    <td className="cell-meta" data-label={t('col.req')}>
                      <Code>{r.id}</Code>
                    </td>
                    <td className="cell-title">{lang === 'ar' ? r.unitAr : r.unitFr}</td>
                    <td className="cell-meta col-drop" data-label={t('col.drop')}>{dropLabelById.get(r.dropPointId) ?? r.dropPointId}</td>
                    <td className="cell-type">
                      <span className={`chip ${prioCls}`}>{t(`prio.${r.priority}`)}</span>
                    </td>
                    <td className="cell-meta" data-label={t('col.need')}>{lang === 'ar' ? r.neededByAr : r.neededByFr}</td>
                    <td className="cell-state">
                      <span className={`chip ${r.status === 'planned' ? 'ok' : 'neutral'}`}>
                        {t(`reqState.${r.status}`)}
                      </span>
                    </td>
                    <td className="cell-action">
                      <a className="btn sm" href="#planner">
                        <Icon id="icon-route" variant="stroke" size="sm" />
                        {t('req.plan')}
                      </a>
                    </td>
                  </tr>
                );
              })}
              {requests.length === 0 ? (
                <tr>
                  <td colSpan={7}>{t('req.empty')}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* Corridor schematic: never mirrored (dir=ltr), numbers/codes stay LTR.
          Stop labels are HTML overlay chips at fixed rendered px sizes
          (Designer spec §4); the SVG keeps only corridor geometry. */}
      <div className="mapwrap corridor" dir="ltr">
        <svg viewBox="0 0 700 260" preserveAspectRatio="none" role="img" aria-label={t('map.aria')}>
          <defs>
            <marker id="arrow" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto">
              <path d="M0,0 L0,6 L9,3 z" fill="#167A4A" />
            </marker>
          </defs>
          <polyline
            points={CORRIDOR.polyline}
            fill="none"
            stroke="#9FC6D2"
            strokeWidth="14"
            strokeLinecap="round"
          />
          <polyline
            points={CORRIDOR.polyline}
            fill="none"
            stroke="#167A4A"
            strokeWidth="4"
            strokeLinecap="round"
            markerEnd="url(#arrow)"
          />
        </svg>
        {CORRIDOR.stops.map((s) => {
          const label = lang === 'ar' ? s.labelAr : s.label;
          return (
            <button
              key={s.n}
              type="button"
              className="stopbtn"
              style={{ left: `${s.x / 7}%`, top: `${s.y / 2.6}%` }}
              aria-label={label}
              title={label}
            >
              <span className="stopdot" aria-hidden="true">
                {s.n}
              </span>
              <span className="stopchip">
                <span className="stopfull">{label}</span>
                <span className="stopshort">{s.code}</span>
              </span>
            </button>
          );
        })}
        <div className="routeleg" style={{ padding: '0 12px 10px' }}>
          {t('req.map')}
        </div>
      </div>

      <div className="section" style={{ marginTop: 18 }}>
        <div className="sec-head">
          <h2>{t('req.loads')}</h2>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {TRUCKS.map((tr) => {
            const pct = Math.round((tr.usedKg / tr.capacityKg) * 100);
            return (
              <div
                key={tr.id}
                style={{
                  flex: '1 1 230px',
                  border: '1px solid var(--line)',
                  borderRadius: 'var(--radius)',
                  padding: 12,
                  background: 'var(--surface)',
                  boxShadow: 'var(--shadow)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <div style={{ fontWeight: 800 }}>
                    <Code>{tr.id}</Code>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }} className="num" dir="ltr">
                    {localeNum(tr.capacityKg)} kg
                  </div>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
                  <bdi dir="auto">{(lang === 'ar' ? (tr.stopsAr ?? tr.stops) : tr.stops).join(' → ')}</bdi>
                </div>
                <div
                  style={{ background: '#EEF2F1', height: 8, borderRadius: 4, overflow: 'hidden', marginBottom: 6 }}
                  role="img"
                  aria-label={`${pct}%`}
                >
                  <div style={{ background: 'var(--green)', width: `${pct}%`, height: '100%' }} />
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  <span className="num" dir="ltr">
                    {localeNum(tr.usedKg)} / {localeNum(tr.capacityKg)} kg
                  </span>{' '}
                  · <span className="num" dir="ltr">{tr.eta}</span>
                </div>
                <div
                  style={{
                    marginTop: 8,
                    fontSize: 12,
                    borderTop: '1px solid var(--line)',
                    paddingTop: 8,
                    color: 'var(--green-dark)',
                    fontWeight: 700,
                  }}
                >
                  {tr.why[lang]}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="section" style={{ marginTop: 18 }} id="planner">
        <div className="sec-head">
          <h2>{t('plan.title')}</h2>
        </div>
        <p style={{ fontSize: 13 }}>{t('plan.hint')}</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="btn primary" disabled={planBusy || !ready} onClick={() => void runLivePlan()}>
            <Icon id="icon-route" variant="stroke" size="sm" />
            {t('plan.liveBtn')}
          </button>
          <button type="button" className="btn" disabled={planBusy} onClick={() => void runDemoPlan()}>
            <Icon id="icon-route" variant="stroke" size="sm" />
            {t('plan.demoBtn')}
          </button>
        </div>
        {savedPlan && !livePlan ? (
          <p style={{ fontSize: 12, marginTop: 10 }} role="status">
            {t('plan.savedDraft')} · {new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-FR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(savedPlan.savedAt))} · <bdi dir="ltr">{savedPlan.source}</bdi>
          </p>
        ) : null}
        {planMsg ? (
          <p style={{ fontSize: 13, fontWeight: 800, marginTop: 10 }} role={planErr ? 'alert' : 'status'}>
            {planMsg}
          </p>
        ) : null}
        {displayedPlan ? (
          <div style={{ marginTop: 12 }}>
            <p style={{ fontWeight: 800, margin: 0 }}>
              {displayedPlan.status === 'INFEASIBLE'
                ? t('plan.infeasible')
                : planOrigin === 'live'
                  ? t('plan.feasible')
                  : t('plan.demoFallback')}{' '}
              <span className="num" dir="ltr">
                {displayedPlan.served ?? displayedPlan.vehicles?.reduce((a, v) => a + (v.stops?.length ?? 0), 0) ?? 0}/{displayedPlan.requested ?? requests.length}
              </span>{' '}
              {t('plan.served')}
              {typeof displayedPlan.total_distance_m === 'number' ? (
                <>
                  {' '}· <span className="num" dir="ltr">{localeNum(displayedPlan.total_distance_m)}</span> m
                </>
              ) : null}
            </p>
            {(displayedPlan.vehicles ?? []).map((v, i) => (
              <p key={`${v.plate ?? v.vehicle_id ?? i}`} style={{ fontSize: 13, margin: '6px 0' }}>
                <Code>{v.plate ?? v.vehicle_id ?? `V${i + 1}`}</Code>{' '}
                <bdi dir="ltr">
                  {(v.stops ?? [])
                    .map((s) => (lang === 'ar' ? (s.label_ar ?? s.label_fr) : s.label_fr) ?? s.drop_point_id ?? String(s.drop_index ?? ''))
                    .join(' → ')}
                </bdi>
              </p>
            ))}
            {(displayedPlan.violations ?? []).length > 0 ? (
              <p style={{ fontSize: 12 }} role="alert">
                {(displayedPlan.violations ?? []).join(' · ')}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
