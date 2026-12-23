import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { formatSyp } from '../utils/currency';
import { formatBusinessDate } from '../utils/businessDate';

// How the order is paid: cash, or on credit in weekly parts, as many as the
// warehouse offers (owner decisions 2026-12-22 and 2026-12-23). A credit request waits here for the warehouse's answer
// before the order can move on; once delivered, each part shows its date and
// what is left of it, read off the pharmacy's account by the server.
export function PaymentTermsCard({ order, onChanged }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const terms = order.paymentTerms;
  if (!terms) return null;

  const count = terms.installments;
  const waiting = terms.status === 'requested' && order.status !== 'cancelled';
  const decide = async (decision) => {
    if (busy || !window.confirm(t(`paymentTerms.confirm_${decision}`))) return;
    setBusy(true);
    setError(null);
    try {
      await api.decidePaymentTerms(order.id, decision);
    } catch (err) {
      setError(err.message);
    } finally {
      await onChanged?.();
      setBusy(false);
    }
  };

  return (
    <div className="wh-detail-card" id="payment-terms">
      <h2 className="wh-detail-card-title">{t('paymentTerms.title')}</h2>
      <p style={{ margin: '0 0 8px', fontWeight: 600 }}>
        {t(`paymentTerms.${terms.status ?? 'cash'}`, { parts: t('paymentTerms.parts', { count }) })}
      </p>
      {terms.parts.map((part) => (
        <div className="wh-summary-row" key={part.number}>
          <span>
            {t('paymentTerms.part', { number: part.number })}
            <span className="wh-table-sub" style={{ display: 'block' }}>
              {part.dueDate
                ? formatBusinessDate(part.dueDate)
                : t('paymentTerms.daysAfterDelivery', { count: part.daysAfterDelivery })}
            </span>
          </span>
          <span className="wh-num" style={{ textAlign: 'end' }}>
            {formatSyp(part.amountSyp)}
            {part.state === 'paid' && <span className="wh-table-sub" style={{ display: 'block' }}>{t('paymentTerms.paid')}</span>}
            {part.state === 'late' && (
              <span className="error-text" style={{ display: 'block', margin: 0 }}>
                {t('paymentTerms.late', { amount: formatSyp(part.remainingSyp) })}
              </span>
            )}
            {part.state === 'open' && part.paidSyp > 0 && (
              <span className="wh-table-sub" style={{ display: 'block' }}>
                {t('paymentTerms.left', { amount: formatSyp(part.remainingSyp) })}
              </span>
            )}
          </span>
        </div>
      ))}
      {waiting && (
        <>
          <p className="hint">{t('paymentTerms.riskNote')}</p>
          <div className="return-actions">
            <button type="button" className="btn-approve" disabled={busy} onClick={() => decide('approve')}>
              {t('paymentTerms.approve')}
            </button>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => decide('cash')}>
              {t('paymentTerms.toCash')}
            </button>
          </div>
        </>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}

// The same, in a word, for the orders list.
export function PaymentTermsBadge({ terms }) {
  const { t } = useTranslation();
  if (terms?.status === 'requested') return <span className="status-badge status-pending">{t('paymentTerms.badgeRequested')}</span>;
  if (terms?.status === 'approved') return <span className="status-badge">{t('paymentTerms.badgeCredit')}</span>;
  return null;
}
