import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { usePaginatedData } from '../hooks/usePaginatedData';
import { LoadMoreControl } from '../components/LoadMoreControl';

// Who sells on credit and who is cash only, all warehouses on one screen
// (owner request 2026-12-23). The choice is the warehouse owner's; the admin
// only records it here. Same switch as the one on the warehouse's own card in
// AdminWarehouseAccessPage, and the same audited endpoint.
// `embedded`: the same list as a tab of AdminSwitchboardPage, under its title.
export function AdminWarehouseCreditPage({ embedded = false }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  // Saved answers from the server, kept over the listed rows so a change shows
  // at once without reloading (and re-ordering) the list.
  const [saved, setSaved] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const list = usePaginatedData(async (after) => {
    const result = await api.listAdminWarehouseAccess({ search, after });
    // A fresh first page is the truth again: drop what was saved before it.
    if (!after) setSaved({});
    return { rows: result.warehouses, ...result.pagination };
  });
  useEffect(() => { list.reset(); }, [search, list.reset]);

  const change = async (row, next) => {
    const name = row.nameAr || row.nameEn;
    if (!window.confirm(t(next ? 'warehouseCredit.confirmOn' : 'warehouseCredit.confirmOff', { name }))) return;
    setBusyId(row.id); setError(null); setNotice(null);
    try {
      const result = await api.updateAdminWarehouseCredit(row.id, next);
      const allowed = result.warehouse.allowsCredit === true;
      setSaved((current) => ({ ...current, [row.id]: allowed }));
      setNotice(t(allowed ? 'warehouseCredit.nowOn' : 'warehouseCredit.nowOff', { name }));
    } catch (err) { setError(err.message); }
    finally { setBusyId(null); }
  };

  return <section className="warehouse-credit-page">
    {!embedded && <h1>{t('warehouseCredit.title')}</h1>}
    <p className="hint">{t(embedded ? 'switchboard.creditHelp' : 'warehouseCredit.help')}</p>
    <label>{t('common.search')}<input type="search" value={search} disabled={busyId !== null}
      onChange={(event) => setSearch(event.target.value)} /></label>
    {error && <p className="error-text" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {list.error && <div><p className="error-text" role="alert">{list.error}</p>
      <button type="button" className="btn-secondary" onClick={list.reset}>{t('common.retry')}</button></div>}
    {list.isLoading && <p role="status">{t('common.loading')}</p>}
    {!list.isLoading && !list.error && list.data.length === 0 && <p>{t('warehouseAccess.empty')}</p>}
    <ul className="warehouse-credit-list">
      {list.data.map((row) => {
        const allowed = saved[row.id] ?? row.allowsCredit === true;
        const name = row.nameAr || row.nameEn;
        return <li key={row.id}>
          <div>
            <strong>{name}</strong>
            <span className="hint">{row.city}{row.isActive === false ? ` · ${t('warehouseCredit.inactive')}` : ''}</span>
          </div>
          <div className="warehouse-credit-choice" role="group" aria-label={t('warehouseCredit.choiceFor', { name })}>
            <button type="button" className={allowed ? '' : 'is-on'} aria-pressed={!allowed}
              disabled={busyId !== null} onClick={() => { if (allowed) change(row, false); }}>{t('warehouseCredit.cashOnly')}</button>
            <button type="button" className={allowed ? 'is-on' : ''} aria-pressed={allowed}
              disabled={busyId !== null} onClick={() => { if (!allowed) change(row, true); }}>{t('warehouseCredit.creditToo')}</button>
          </div>
        </li>;
      })}
    </ul>
    {list.data.length > 0 && <LoadMoreControl hasMore={list.hasMore} isLoadingMore={list.isLoadingMore} onLoadMore={list.loadMore} pageSize={20} />}
  </section>;
}
