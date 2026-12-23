import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';

// The warehouse's own choice (owner decision 2026-12-23): cash only, or credit
// too, and over how many weekly parts at most. The cart offers the pharmacist
// up to that many; the warehouse still answers every credit order.
export function CreditSettingsCard() {
  const { t } = useTranslation();
  const [stored, setStored] = useState(null);
  const [allows, setAllows] = useState(false);
  const [max, setMax] = useState(3);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);

  const apply = (settings) => {
    setStored(settings);
    setAllows(settings.allowsCredit === true);
    setMax(settings.creditMaxInstallments ?? 3);
  };

  useEffect(() => {
    let live = true;
    api.warehouseSettings()
      .then((data) => { if (live) apply(data.settings); })
      .catch((err) => { if (live) setError(err.message); });
    return () => { live = false; };
  }, []);

  if (!stored) return error ? <p className="error-text">{error}</p> : null;

  const limit = stored.creditInstallmentsLimit ?? 12;
  const change = (set) => { setSaved(false); setError(null); set(); };
  const save = async () => {
    setIsSaving(true);
    setError(null);
    setSaved(false);
    try {
      apply((await api.updateWarehouseCredit({ allowsCredit: allows, maxInstallments: max })).settings);
      setSaved(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="wh-detail-card wh-settings-card credit-settings" aria-labelledby="credit-settings-title">
      <h2 id="credit-settings-title" className="wh-detail-card-title">{t('warehouseSettings.credit.title')}</h2>
      <p className="hint wh-settings-hint">{t('warehouseSettings.credit.intro')}</p>
      <div className="warehouse-credit-choice" role="group" aria-label={t('warehouseSettings.credit.title')}>
        <button type="button" className={allows ? undefined : 'is-on'} aria-pressed={!allows} disabled={isSaving} onClick={() => change(() => setAllows(false))}>
          {t('warehouseCredit.cashOnly')}
        </button>
        <button type="button" className={allows ? 'is-on' : undefined} aria-pressed={allows} disabled={isSaving} onClick={() => change(() => setAllows(true))}>
          {t('warehouseCredit.creditToo')}
        </button>
      </div>
      {allows && (
        <label className="credit-settings-max">
          {t('warehouseSettings.credit.maxLabel')}
          <select value={max} disabled={isSaving} onChange={(e) => change(() => setMax(Number(e.target.value)))}>
            {Array.from({ length: limit }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>{t('warehouseSettings.credit.parts', { count: n })}</option>
            ))}
          </select>
        </label>
      )}
      <p className="hint">{t(allows ? 'warehouseSettings.credit.onHint' : 'warehouseSettings.credit.offHint')}</p>
      {error && <p className="error-text">{error}</p>}
      {saved && <p className="wh-settings-success" role="status">{t('warehouseSettings.credit.saved')}</p>}
      <button type="button" className="btn-primary" disabled={isSaving} onClick={save}>
        {isSaving ? t('common.saving') : t('warehouseSettings.credit.save')}
      </button>
    </section>
  );
}
