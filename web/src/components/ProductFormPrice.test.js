import { describe, expect, it } from 'vitest';
import { pricePayload, priceFieldsFromProduct, productFormFromProduct } from './ProductFormModal';
import {
  productUnitSyp,
  formatProductPrice,
  formatPackageTotal,
  formatPackageLine,
} from '../utils/currency';

// Fixed lira prices (owner's decision, 2026-12-02): the form keeps a price in
// the currency it was typed in, and never converts it - a lira price is saved
// as that exact lira figure.

describe('priceFieldsFromProduct', () => {
  it('opens a lira product on its exact lira price', () => {
    expect(priceFieldsFromProduct({ priceUsd: 2.06, priceCurrency: 'SYP', priceSyp: 330 })).toEqual({
      price: '330',
      priceCurrency: 'SYP',
    });
  });

  it('opens a dollar product (or one from an older server) in dollars', () => {
    expect(priceFieldsFromProduct({ priceUsd: 2.5, priceCurrency: 'USD', priceSyp: null })).toEqual({
      price: '2.5',
      priceCurrency: 'USD',
    });
    expect(priceFieldsFromProduct({ priceUsd: 2.5 })).toEqual({ price: '2.5', priceCurrency: 'USD' });
  });

  it('does not depend on the exchange rate', () => {
    const product = { priceUsd: 2.06, priceCurrency: 'SYP', priceSyp: 330, manuallyDisabled: false };
    expect(productFormFromProduct(product, 150).price).toBe('330');
    expect(productFormFromProduct(product, 210).price).toBe('330');
  });
});

describe('pricePayload', () => {
  const liraInitial = { price: '330', priceCurrency: 'SYP' };
  const dollarInitial = { price: '2.5', priceCurrency: 'USD' };

  it('sends a lira price as is - no conversion, no rate', () => {
    expect(pricePayload({ mode: 'create', form: { price: '330', priceCurrency: 'SYP' }, initial: liraInitial })).toEqual({
      priceSyp: 330,
    });
  });

  it('refuses a lira price that is not a whole lira', () => {
    expect(pricePayload({ mode: 'create', form: { price: '12.5', priceCurrency: 'SYP' }, initial: liraInitial }).error).toBe(
      'productForm.priceWholeLira'
    );
    expect(pricePayload({ mode: 'create', form: { price: '0', priceCurrency: 'SYP' }, initial: liraInitial }).error).toBe(
      'productForm.priceWholeLira'
    );
  });

  it('sends a dollar price as dollars, marked as typed in dollars', () => {
    expect(
      pricePayload({ mode: 'edit', form: { price: '3.456', priceCurrency: 'USD', priceUsd: 2.5 }, initial: dollarInitial })
    ).toEqual({ priceUsd: 3.46, priceCurrency: 'USD' });
  });

  it('sends no price at all for an edit that left it as it opened', () => {
    // So a form opened before an import (or another tab's edit) cannot write
    // the old price back, or turn a lira product into dollars.
    expect(
      pricePayload({ mode: 'edit', form: { price: '2.5', priceCurrency: 'USD', priceUsd: 2.5 }, initial: dollarInitial })
    ).toEqual({});
    expect(pricePayload({ mode: 'edit', form: { price: '330', priceCurrency: 'SYP' }, initial: liraInitial })).toEqual({});
  });

  it('switching the currency is a change even with the same figure', () => {
    expect(pricePayload({ mode: 'edit', form: { price: '330', priceCurrency: 'USD' }, initial: liraInitial })).toEqual({
      priceUsd: 330,
      priceCurrency: 'USD',
    });
  });
});

describe('lira prices in the panel', () => {
  it('a lira product shows its exact lira price at any rate', () => {
    const product = { priceUsd: 2.06, priceCurrency: 'SYP', priceSyp: 330 };
    expect(productUnitSyp(product, 150)).toBe(330);
    expect(productUnitSyp(product, null)).toBe(330);
    expect(formatProductPrice(product, 210)).toBe('330 ل.س');
  });

  it('a dollar product follows the rate', () => {
    const product = { priceUsd: 2, priceCurrency: 'USD', priceSyp: null };
    expect(productUnitSyp(product, 150)).toBe(300);
    expect(productUnitSyp(product, 200)).toBe(400);
    expect(formatProductPrice(product, 200)).toBe('400 ل.س ($2.00)');
  });

  it('a lira package shows its lira total; a line multiplies its lira unit price', () => {
    expect(formatPackageTotal({ totalPriceSyp: 900, totalPriceUsd: 5.63 }, 300)).toBe('900 ل.س');
    expect(formatPackageTotal({ totalPriceSyp: null, totalPriceUsd: 5 }, 200)).toBe('1,000 ل.س');
    expect(formatPackageLine({ unitPriceSyp: 330, quantity: 2 }, 200)).toBe('660 ل.س');
    expect(formatPackageLine({ priceUsd: 2, priceCurrency: 'USD', quantity: 3 }, 200)).toBe('1,200 ل.س');
  });
});
