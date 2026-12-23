// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PaymentTermsBadge, PaymentTermsCard } from './PaymentTermsCard';
import { api } from '../api/client';
import ar from '../locales/ar/translation.json';
import en from '../locales/en/translation.json';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('../api/client', () => ({ api: { decidePaymentTerms: vi.fn() } }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => {
  vi.clearAllMocks();
  window.confirm = vi.fn(() => true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const part = (number, extra) => ({ number, amountSyp: 33300, paidSyp: 0, remainingSyp: 33300, dueDate: null, daysAfterDelivery: 7 * number, state: 'planned', ...extra });
const order = (terms, status = 'pending') => ({ id: 'o1', status, paymentTerms: terms });
const render = (value, onChanged = vi.fn()) => act(async () => root.render(<PaymentTermsCard order={value} onChanged={onChanged} />));
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);

it('shows nothing on an order from before the choice existed', async () => {
  await render(order(null));
  expect(host.textContent).toBe('');
});

it('a request is answered once, after a confirmation, and the order is re-read', async () => {
  let finish;
  api.decidePaymentTerms.mockImplementation(() => new Promise((done) => { finish = done; }));
  const onChanged = vi.fn();
  await render(order({ method: 'credit', installments: 3, status: 'requested', parts: [part(1), part(2), part(3)] }), onChanged);
  expect(host.querySelectorAll('.wh-summary-row')).toHaveLength(3);

  window.confirm.mockReturnValueOnce(false);
  await act(async () => button('paymentTerms.approve').click());
  expect(api.decidePaymentTerms).not.toHaveBeenCalled();

  await act(async () => button('paymentTerms.approve').click());
  expect(button('paymentTerms.toCash').disabled).toBe(true);
  await act(async () => finish({}));
  expect(api.decidePaymentTerms).toHaveBeenCalledExactlyOnceWith('o1', 'approve');
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it('a refused answer says why and still re-reads the order', async () => {
  api.decidePaymentTerms.mockRejectedValue(new Error('Already answered'));
  const onChanged = vi.fn();
  await render(order({ method: 'credit', installments: 1, status: 'requested', parts: [part(1)] }), onChanged);
  await act(async () => button('paymentTerms.toCash').click());
  expect(host.querySelector('[role="alert"]').textContent).toBe('Already answered');
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it('once delivered the parts show their dates and state, with nothing to answer', async () => {
  await render(order({ method: 'credit', installments: 2, status: 'approved', parts: [
    part(1, { dueDate: '2027-01-18', state: 'paid', paidSyp: 33300, remainingSyp: 0 }),
    part(2, { dueDate: '2027-01-25', state: 'late' }),
  ] }, 'delivered'));
  expect(host.textContent).toContain('18/01/2027');
  expect(host.textContent).toContain('paymentTerms.paid');
  expect(host.textContent).toContain('paymentTerms.late');
  expect(host.querySelector('button')).toBeNull();
});

it('the list badge appears for credit only', async () => {
  const show = (terms) => act(async () => root.render(<PaymentTermsBadge terms={terms} />));
  await show({ status: 'requested' }); expect(host.textContent).toBe('paymentTerms.badgeRequested');
  await show({ status: 'approved' }); expect(host.textContent).toBe('paymentTerms.badgeCredit');
  await show({ method: 'cash', status: null }); expect(host.textContent).toBe('');
  await show(null); expect(host.textContent).toBe('');
});

it('every state has its words in both languages', () => {
  const plain = ['title', 'cash', 'requested', 'approved', 'declined', 'part', 'paid', 'late', 'left', 'riskNote',
    'approve', 'toCash', 'confirm_approve', 'confirm_cash', 'badgeRequested', 'badgeCredit', 'answerFirst'];
  for (const locale of [ar, en]) for (const key of plain) expect(locale.paymentTerms[key], key).toBeTruthy();
});
