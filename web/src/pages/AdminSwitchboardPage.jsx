import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { AdminWarehouseCreditPage } from './AdminWarehouseCreditPage';
import './AdminSwitchboardPage.css';

// Every on/off choice of the platform on one phone-sized page (owner request
// 2026-12-23). It adds no setting of its own: each switch calls the same
// audited endpoint as the page that owned it before, and shows what the
// server answered, never what was tapped.
const GROUPS = [
  { key: 'sales', features: ['loyalty', 'mutualRatings'] },
  { key: 'field', features: ['repTracking', 'deliverySchedule'] },
  { key: 'reports', features: ['salesReports', 'ownerInsights', 'ownerAlerts', 'overdueReceivables', 'inactivePharmacies'] },
  { key: 'accounts', features: ['accounting', 'ownerMobileAccess'] },
];
const TABS = ['general', 'features', 'credit'];

const isOrderingOpen = (launch) => launch.mode === 'ordering_open'
  && (!launch.orderingClosesAt || Date.parse(launch.orderingClosesAt) > Date.now());

export function AdminSwitchboardPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState('general');
  return <section className="switchboard">
    <header className="switchboard-head">
      <h1>{t('switchboard.title')}</h1>
      <p>{t('switchboard.help')}</p>
    </header>
    <div className="switchboard-tabs" role="group" aria-label={t('switchboard.title')}>
      {TABS.map((key) => <button key={key} type="button" aria-pressed={tab === key}
        className={tab === key ? 'is-on' : ''} onClick={() => setTab(key)}>{t(`switchboard.tabs.${key}`)}</button>)}
    </div>
    {tab === 'general' && <GeneralSwitches />}
    {tab === 'features' && <FeatureSwitches />}
    {tab === 'credit' && <AdminWarehouseCreditPage embedded />}
  </section>;
}

function Switch({ id, title, text, on, busy, disabled, onChange }) {
  const { t } = useTranslation();
  return <div className="switchboard-row">
    <div className="switchboard-text">
      <strong id={`sw-${id}`}>{title}</strong>
      {text && <span>{text}</span>}
    </div>
    <button type="button" role="switch" aria-checked={on} aria-labelledby={`sw-${id}`} aria-busy={busy}
      className="switchboard-switch" disabled={disabled} onClick={() => onChange(!on)}>
      <span className="switchboard-state">{t(on ? 'switchboard.on' : 'switchboard.off')}</span>
      <span className="switchboard-track" aria-hidden="true"><i /></span>
    </button>
  </div>;
}

// One switch at a time: `run` keeps the others still until the server answers.
function useSwitchAction() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const run = async (id, title, next, work, question = t('switchboard.confirmOff', { name: title })) => {
    if (!next && !window.confirm(question)) return;
    setBusy(id); setError(null); setNotice(null);
    try {
      await work();
      setNotice(t(next ? 'switchboard.nowOn' : 'switchboard.nowOff', { name: title }));
    } catch (err) { setError(err.message); }
    finally { setBusy(null); }
  };
  const messages = <>
    {error && <p className="error-text" role="alert">{error}</p>}
    {notice && <p className="switchboard-notice" role="status">{notice}</p>}
  </>;
  return { busy, run, messages };
}

function GeneralSwitches() {
  const { t } = useTranslation();
  const { busy, run, messages } = useSwitchAction();
  const [launch, setLaunch] = useState(null);
  const [approval, setApproval] = useState(null);
  const [pilot, setPilot] = useState(null);
  const [failed, setFailed] = useState(null);
  const load = useCallback(async () => {
    setFailed(null);
    // One part that fails to load must not hide the others.
    const [a, b, c] = await Promise.allSettled([api.getLaunchSettings(), api.registrationStatus(), api.getPilotNotice()]);
    if (a.status === 'fulfilled') setLaunch(a.value.configuration);
    if (b.status === 'fulfilled') setApproval(b.value);
    if (c.status === 'fulfilled') setPilot(c.value.configuration);
    const bad = [a, b, c].find((part) => part.status === 'rejected');
    if (bad) setFailed(bad.reason?.message || t('common.retry'));
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const setOrdering = (next) => run('ordering', t('switchboard.ordering.title'), next, async () => {
    const result = await api.updateLaunchSettings({
      mode: next ? 'ordering_open' : 'registration_only',
      message: next ? 'استقبال الطلبات متاح الآن.' : 'التسجيل والتصفح متاحان. استقبال الطلبات متوقف حالياً.',
      revision: launch.revision,
      orderingClosesAt: null,
    });
    setLaunch(result.configuration);
  });
  // Turning approval off lets in every pharmacy that is waiting right now, so
  // the question says how many.
  const changeApproval = (next) => run('approval', t('switchboard.approval.title'), next, async () => {
    await api.setApprovalRequired(next);
    setApproval(await api.registrationStatus());
  }, approval.pendingPharmacies > 0
    ? t('registration.approval.confirmOff', { count: approval.pendingPharmacies }) : undefined);
  const changePilot = (next) => run('pilot', t('switchboard.pilot.title'), next, async () => {
    const result = await api.savePilotNotice({
      revision: pilot.revision, enabled: next, textAr: pilot.textAr, textEn: pilot.textEn,
    });
    setPilot(result.configuration);
  });

  return <>
    {messages}
    {failed && <div><p className="error-text" role="alert">{failed}</p>
      <button type="button" className="btn-secondary" onClick={load}>{t('common.retry')}</button></div>}
    {!launch && !approval && !pilot && !failed && <p role="status">{t('common.loading')}</p>}
    <div className="switchboard-card">
      {launch && <Switch id="ordering" title={t('switchboard.ordering.title')} text={t('switchboard.ordering.text')}
        on={isOrderingOpen(launch)} busy={busy === 'ordering'} disabled={busy !== null} onChange={setOrdering} />}
      {approval && <Switch id="approval" title={t('switchboard.approval.title')}
        text={approval.approvalRequired === true && approval.pendingPharmacies > 0 ? t('switchboard.approval.waiting', { count: approval.pendingPharmacies }) : t('switchboard.approval.text')}
        on={approval.approvalRequired === true} busy={busy === 'approval'} disabled={busy !== null} onChange={changeApproval} />}
      {pilot && <Switch id="pilot" title={t('switchboard.pilot.title')} text={pilot.textAr || t('switchboard.pilot.text')}
        on={pilot.enabled === true} busy={busy === 'pilot'} disabled={busy !== null} onChange={changePilot} />}
    </div>
    <h2 className="switchboard-title">{t('switchboard.more')}</h2>
    <nav className="switchboard-links" aria-label={t('switchboard.more')}>
      <Link to="/admin/registration">{t('nav.registration')}</Link>
      <Link to="/admin/warehouse-access">{t('warehouseAccess.title')}</Link>
      <Link to="/admin/exchange-rate">{t('nav.exchangeRate')}</Link>
      <Link to="/admin/app-release">{t('appRelease.title')}</Link>
      <Link to="/admin/features">{t('adminUx.featuresAdvanced')}</Link>
    </nav>
  </>;
}

function FeatureSwitches() {
  const { t } = useTranslation();
  const { busy, run, messages } = useSwitchAction();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(null);
  const load = useCallback(async () => {
    setFailed(null);
    try { setData(await api.getFeatureControl()); } catch (err) { setFailed(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (failed) return <div><p className="error-text" role="alert">{failed}</p>
    <button type="button" className="btn-secondary" onClick={load}>{t('common.retry')}</button></div>;
  if (!data) return <p role="status">{t('common.loading')}</p>;

  const names = data.platformFeatureNames || data.featureNames;
  const label = (key) => t(`warehouseAccess.features.${key}`, { defaultValue: key });
  const isOn = (key) => (data.platform.features[key] ?? data.platformFeatureDefaults?.[key]) !== false;
  const known = GROUPS.flatMap((group) => group.features);
  // A feature added on the server later still gets its switch.
  const groups = [...GROUPS, { key: 'other', features: names.filter((key) => !known.includes(key)) }]
    .map((group) => ({ ...group, features: group.features.filter((key) => names.includes(key)) }))
    .filter((group) => group.features.length > 0);
  const change = (key, next) => run(key, label(key), next, async () => {
    try {
      // Only this feature is sent. The audit log needs a reason; the page the
      // change came from and the change itself are the honest one.
      const result = await api.saveFeatureControl({
        revision: data.platform.revision,
        features: { [key]: next },
        reason: `${t('switchboard.title')}: ${label(key)} (${next ? 'ON' : 'OFF'})`,
      });
      setData((current) => ({ ...current, platform: result.platform }));
    } catch (err) {
      // Someone else changed a switch: show the present state, change nothing.
      if (err.code === 'FEATURE_CONTROL_CHANGED') await load();
      throw err;
    }
  });

  return <>
    <p className="switchboard-intro">{t('switchboard.featuresHelp')}</p>
    {messages}
    {groups.map((group) => <div key={group.key}>
      <h2 className="switchboard-title">{t(`switchboard.groups.${group.key}`)}</h2>
      <div className="switchboard-card">
        {group.features.map((key) => <Switch key={key} id={key} title={label(key)}
          text={t(`switchboard.featureText.${key}`, { defaultValue: '' })}
          on={isOn(key)} busy={busy === key} disabled={busy !== null} onChange={(next) => change(key, next)} />)}
      </div>
    </div>)}
  </>;
}
