import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';

// Clean page: deletes the three demo warehouses (0930000101..103) - or, with
// the "all" scope (owner's call, 2026-12-01), every warehouse - and everything
// that belongs to them. Pharmacy accounts are
// never touched - the server refuses to, and the preview says how many stay.
// Nothing loads until the admin asks; the delete echoes the previewed plan, so
// a stale screen can never act, and needs the phrase typed by hand.
const MONEY_ROWS = ['receivableSyp', 'payableSyp', 'pharmacyCreditSyp', 'loyaltySyp', 'openCustodySyp', 'pendingRemittanceSyp'];
const formatSyp = (value) => `${Number(value || 0).toLocaleString('en-US')} SYP`;

export function DemoWarehousePurgeCard() {
  const { t } = useTranslation();
  const [scope, setScope] = useState('demo');
  const [preview, setPreview] = useState(null);
  const [phrase, setPhrase] = useState('');
  const [backedUp, setBackedUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  async function loadPreview() {
    setBusy(true); setError(''); setResult(null); setPhrase(''); setBackedUp(false);
    try { setPreview((await api.previewDemoWarehousePurge(scope)).preview); }
    catch (err) { setPreview(null); setError(err.message); }
    finally { setBusy(false); }
  }

  async function execute() {
    if (!preview) return;
    setBusy(true); setError('');
    try {
      const response = await api.executeDemoWarehousePurge({ planToken: preview.planToken, confirm: phrase, scope: preview.scope || scope });
      setResult(response.result);
      setPreview(null);
    } catch (err) {
      setError(err.code === 'DEMO_PURGE_PLAN_CHANGED' ? t('maintenance.demoPurge.changed') : err.message);
    } finally { setBusy(false); }
  }

  function chooseScope(next) {
    setScope(next); setPreview(null); setPhrase(''); setBackedUp(false); setResult(null); setError('');
  }

  const nothing = preview && preview.warehouses.length === 0 && preview.logins.length === 0;
  const canExecute = preview && !nothing && phrase === preview.confirmPhrase && backedUp && !busy;

  return <section className="adm-card" aria-labelledby="demo-purge-title">
    <div className="adm-card-head" id="demo-purge-title">{t('maintenance.demoPurge.title')}</div>
    <div className="adm-maintenance-body">
      <p className="hint">{t(scope === 'all' ? 'maintenance.demoPurge.introAll' : 'maintenance.demoPurge.intro')}</p>
      <fieldset className="adm-maintenance-scope">
        <legend>{t('maintenance.demoPurge.scope')}</legend>
        <label>
          <input type="radio" name="demo-purge-scope" value="demo" checked={scope === 'demo'}
            onChange={() => chooseScope('demo')} disabled={busy} />
          {t('maintenance.demoPurge.scopeDemo')}
        </label>
        <label>
          <input type="radio" name="demo-purge-scope" value="all" checked={scope === 'all'}
            onChange={() => chooseScope('all')} disabled={busy} />
          {t('maintenance.demoPurge.scopeAll')}
        </label>
      </fieldset>
      <button type="button" className="btn btn-secondary" onClick={loadPreview} disabled={busy}>
        {busy ? t('common.loading') : t('maintenance.demoPurge.preview')}
      </button>
      {error && <p role="alert" className="error-text">{error}</p>}
      {preview && <div className="adm-maintenance-readiness" data-testid="demo-purge-preview">
        {nothing ? <p role="status">{t(preview.scope === 'all' ? 'maintenance.demoPurge.nothingAll' : 'maintenance.demoPurge.nothing')}</p> : <>
          <p><strong>{t('maintenance.demoPurge.warehouses')}</strong></p>
          <ul>{preview.warehouses.map(w => <li key={w.id}>{w.nameAr || w.nameEn} · {w.city}</li>)}</ul>
          <p><strong>{t('maintenance.demoPurge.logins')}</strong></p>
          <ul>{preview.logins.map(u => <li key={u.id}><bdi dir="ltr">{u.phone}</bdi> · {u.name} · {u.role}</li>)}</ul>
          <dl className="adm-maintenance-stats">
            {Object.entries(preview.counts).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}
          </dl>
          {preview.money && <>
            <p><strong>{t('maintenance.demoPurge.money')}</strong></p>
            <dl className="adm-maintenance-stats" data-testid="demo-purge-money">
              {MONEY_ROWS.map(key => <div key={key}>
                <dt>{t(`maintenance.demoPurge.moneyRows.${key}`)}</dt>
                <dd><bdi dir="ltr">{formatSyp(preview.money[key])}</bdi></dd>
              </div>)}
            </dl>
            {(preview.money.openCustodyCount > 0 || preview.money.pendingRemittanceCount > 0) &&
              <p role="alert" className="error-text" data-testid="demo-purge-cash-warning">
                {t('maintenance.demoPurge.cashWarning', { custody: preview.money.openCustodyCount,
                  remittances: preview.money.pendingRemittanceCount })}
              </p>}
          </>}
          <p className="adm-maintenance-warning" role="status" data-testid="demo-purge-kept">
            {t('maintenance.demoPurge.pharmaciesKept', { count: preview.pharmacyAccountsKept })}
          </p>
          <label>
            <input type="checkbox" checked={backedUp} onChange={(event) => setBackedUp(event.target.checked)} />
            {t('maintenance.demoPurge.backedUp')}
          </label>
          <label>{t('maintenance.demoPurge.typePhrase', { phrase: preview.confirmPhrase })}
            <input type="text" value={phrase} onChange={(event) => setPhrase(event.target.value)} dir="rtl" />
          </label>
          <button type="button" className="btn btn-reject" onClick={execute} disabled={!canExecute}>
            {t(preview.scope === 'all' ? 'maintenance.demoPurge.executeAll' : 'maintenance.demoPurge.execute', { count: preview.warehouses.length })}
          </button>
        </>}
      </div>}
      {result && <p role="status" className="adm-maintenance-warning" data-testid="demo-purge-result">
        {t('maintenance.demoPurge.done', { warehouses: result.warehouses.length, logins: result.logins.length,
          pharmacies: result.pharmacyAccountsKept })}
      </p>}
    </div>
  </section>;
}
