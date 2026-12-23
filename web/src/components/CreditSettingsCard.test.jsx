// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CreditSettingsCard } from './CreditSettingsCard';
import { api } from '../api/client';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('../api/client', () => ({ api: { warehouseSettings: vi.fn(), updateWarehouseCredit: vi.fn() } }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root, host;
const settings = (x = {}) => ({ settings: { allowsCredit: false, creditMaxInstallments: 3, creditInstallmentsLimit: 12, ...x } });
const button = (key) => [...host.querySelectorAll('button')].find((b) => b.textContent === key);
const press = (key) => act(async () => { button(key).click(); });
const CREDIT = 'warehouseCredit.creditToo';
const SAVE = 'warehouseSettings.credit.save';

beforeEach(async () => {
  vi.clearAllMocks();
  api.warehouseSettings.mockResolvedValue(settings());
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<CreditSettingsCard />); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('starts on what the server holds: cash only shows no number of parts', () => {
  expect(button('warehouseCredit.cashOnly').getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector('select')).toBeNull();
});

it('saves credit with the number of parts the warehouse picked', async () => {
  api.updateWarehouseCredit.mockResolvedValue(settings({ allowsCredit: true, creditMaxInstallments: 5 }));
  await press(CREDIT);
  const select = host.querySelector('select');
  expect(select.options).toHaveLength(12);
  await act(async () => { select.value = '5'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await press(SAVE);
  expect(api.updateWarehouseCredit).toHaveBeenCalledWith({ allowsCredit: true, maxInstallments: 5 });
  expect(host.querySelector('[role="status"]')).not.toBeNull();
});

it('keeps the choice on screen and says why when the save fails', async () => {
  api.updateWarehouseCredit.mockRejectedValue(new Error('Network unavailable'));
  await press(CREDIT);
  await press(SAVE);
  expect(host.textContent).toContain('Network unavailable');
  expect(button(CREDIT).getAttribute('aria-pressed')).toBe('true');
});
