// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { AdminSwitchboardPage } from './AdminSwitchboardPage';

vi.mock('react-i18next', () => {
  const t = (key, options) => (options?.name ? `${key}:${options.name}` : key);
  return { useTranslation: () => ({ t }) };
});
vi.mock('../api/client', () => ({ api: {
  getLaunchSettings: vi.fn(), updateLaunchSettings: vi.fn(), registrationStatus: vi.fn(), setApprovalRequired: vi.fn(),
  getPilotNotice: vi.fn(), savePilotNotice: vi.fn(), getFeatureControl: vi.fn(), saveFeatureControl: vi.fn(),
  listAdminWarehouseAccess: vi.fn(), updateAdminWarehouseCredit: vi.fn(),
} }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host, root;
beforeEach(() => {
  vi.clearAllMocks();
  window.confirm = vi.fn(() => true);
  api.getLaunchSettings.mockResolvedValue({ configuration: { mode: 'ordering_open', revision: 4, orderingClosesAt: null } });
  api.registrationStatus.mockResolvedValue({ approvalRequired: true, pendingPharmacies: 2 });
  api.getPilotNotice.mockResolvedValue({ configuration: { revision: 1, enabled: false, textAr: 'نص', textEn: 'text' } });
  api.getFeatureControl.mockResolvedValue({
    platform: { revision: 7, features: { loyalty: false } }, platformFeatureDefaults: { mutualRatings: true },
    platformFeatureNames: ['loyalty', 'mutualRatings', 'repTracking', 'newFeature'], featureNames: ['loyalty'],
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const render = () => act(async () => { root.render(<MemoryRouter><AdminSwitchboardPage /></MemoryRouter>); });
const sw = (id) => host.querySelector(`[role=switch][aria-labelledby="sw-${id}"]`);
const press = (node) => act(async () => { node.click(); });
const openTab = (key) => press([...host.querySelectorAll('.switchboard-tabs button')].find((b) => b.textContent === `switchboard.tabs.${key}`));

it('shows the state the server holds and turns ordering off with the loaded revision', async () => {
  api.updateLaunchSettings.mockResolvedValue({ configuration: { mode: 'registration_only', revision: 5 } });
  await render();
  expect(sw('ordering').getAttribute('aria-checked')).toBe('true');
  expect(sw('pilot').getAttribute('aria-checked')).toBe('false');
  await press(sw('ordering'));
  expect(api.updateLaunchSettings).toHaveBeenCalledWith(expect.objectContaining({ mode: 'registration_only', revision: 4, orderingClosesAt: null }));
  expect(sw('ordering').getAttribute('aria-checked')).toBe('false');
});

it('a timed opening that has passed is shown as off', async () => {
  api.getLaunchSettings.mockResolvedValue({ configuration: { mode: 'ordering_open', revision: 4, orderingClosesAt: '2020-01-01T00:00:00Z' } });
  await render();
  expect(sw('ordering').getAttribute('aria-checked')).toBe('false');
});

it('changes nothing when the question is refused, and warns about waiting pharmacies', async () => {
  window.confirm = vi.fn(() => false);
  await render();
  await press(sw('approval'));
  expect(window.confirm).toHaveBeenCalledTimes(1);
  expect(window.confirm).toHaveBeenCalledWith('registration.approval.confirmOff');
  expect(api.setApprovalRequired).not.toHaveBeenCalled();
});

it('keeps the texts when the notice bar is switched on', async () => {
  api.savePilotNotice.mockResolvedValue({ configuration: { revision: 2, enabled: true, textAr: 'نص', textEn: 'text' } });
  await render();
  await press(sw('pilot'));
  expect(api.savePilotNotice).toHaveBeenCalledWith({ revision: 1, enabled: true, textAr: 'نص', textEn: 'text' });
  expect(sw('pilot').getAttribute('aria-checked')).toBe('true');
});

it('sends only the tapped feature, with revision and reason, and lists features added later', async () => {
  api.saveFeatureControl.mockResolvedValue({ platform: { revision: 8, features: { loyalty: true } } });
  await render(); await openTab('features');
  expect(sw('loyalty').getAttribute('aria-checked')).toBe('false');
  expect(sw('mutualRatings').getAttribute('aria-checked')).toBe('true');
  expect(sw('newFeature')).not.toBeNull();
  await press(sw('loyalty'));
  const body = api.saveFeatureControl.mock.calls[0][0];
  expect(body).toMatchObject({ revision: 7, features: { loyalty: true } });
  expect(body.reason).toContain('ON');
  expect(sw('loyalty').getAttribute('aria-checked')).toBe('true');
});

it('a refused change leaves the switch as it was and reloads after a conflict', async () => {
  api.saveFeatureControl.mockRejectedValue(Object.assign(new Error('changed'), { code: 'FEATURE_CONTROL_CHANGED' }));
  await render(); await openTab('features');
  await press(sw('repTracking'));
  expect(sw('repTracking').getAttribute('aria-checked')).toBe('true');
  expect(host.querySelector('[role=alert]').textContent).toBe('changed');
  expect(api.getFeatureControl).toHaveBeenCalledTimes(2);
});

it('holds the cash or credit choice of every warehouse as its third tab', async () => {
  api.listAdminWarehouseAccess.mockResolvedValue({ warehouses: [{ id: 'w1', nameAr: 'مستودع', city: 'Latakia', allowsCredit: true }], pagination: { hasMore: false } });
  await render(); await openTab('credit');
  expect(host.querySelectorAll('h1')).toHaveLength(1);
  expect(host.querySelector('.warehouse-credit-choice .is-on').textContent).toBe('warehouseCredit.creditToo');
});
