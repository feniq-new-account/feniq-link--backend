// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminWarehouseCreditPage } from './AdminWarehouseCreditPage';
import { api } from '../api/client';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key, values) => values?.name ? `${key}:${values.name}` : key }) }));
vi.mock('../api/client', () => ({ api: { listAdminWarehouseAccess: vi.fn(), updateAdminWarehouseCredit: vi.fn() } }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root, host, confirm;
const row = (name) => [...host.querySelectorAll('li')].find((li) => li.textContent.includes(name));
const choice = (name) => [...row(name).querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed') === 'true');
const press = (name, index) => act(async () => { row(name).querySelectorAll('button')[index].click(); });

beforeEach(async () => {
  vi.clearAllMocks();
  confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  api.listAdminWarehouseAccess.mockResolvedValue({ warehouses: [
    { id: 'w1', nameAr: 'Cash House', city: 'Latakia', isActive: true, allowsCredit: false },
    { id: 'w2', nameAr: 'Credit House', city: 'Jableh', isActive: true, allowsCredit: true },
  ], pagination: { hasMore: false, nextCursor: null } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<AdminWarehouseCreditPage />); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); confirm.mockRestore(); });

describe('cash or credit per warehouse', () => {
  it('shows every warehouse with its current choice', () => {
    expect(choice('Cash House')).toEqual([true, false]);
    expect(choice('Credit House')).toEqual([false, true]);
  });

  it('opens and closes credit for that warehouse only, after confirming', async () => {
    api.updateAdminWarehouseCredit.mockImplementation(async (id, allowsCredit) => ({ warehouse: { id, allowsCredit } }));
    await press('Cash House', 1);
    expect(confirm).toHaveBeenCalledWith('warehouseCredit.confirmOn:Cash House');
    expect(api.updateAdminWarehouseCredit).toHaveBeenLastCalledWith('w1', true);
    expect(choice('Cash House')).toEqual([false, true]);
    expect(choice('Credit House')).toEqual([false, true]);
    await press('Credit House', 0);
    expect(api.updateAdminWarehouseCredit).toHaveBeenLastCalledWith('w2', false);
    expect(choice('Credit House')).toEqual([true, false]);
    expect(host.textContent).toContain('warehouseCredit.nowOff:Credit House');
  });

  it('sends nothing when not confirmed, or when the choice is already the current one', async () => {
    confirm.mockReturnValue(false);
    await press('Cash House', 1);
    await press('Credit House', 1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.updateAdminWarehouseCredit).not.toHaveBeenCalled();
    expect(choice('Cash House')).toEqual([true, false]);
  });

  it('keeps the old choice and shows the reason when saving fails', async () => {
    api.updateAdminWarehouseCredit.mockRejectedValue(new Error('Network unavailable'));
    await press('Cash House', 1);
    expect(host.querySelector('[role="alert"]').textContent).toBe('Network unavailable');
    expect(choice('Cash House')).toEqual([true, false]);
  });
});
