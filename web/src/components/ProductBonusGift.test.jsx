import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import i18next from 'i18next';
import en from '../locales/en/translation.json';
import ar from '../locales/ar/translation.json';
import {
  BonusGiftField,
  EMPTY_PRODUCT_FORM,
  bonusGiftPayload,
  formatProductBonus,
  productFormFromProduct,
  productSaveErrorMessage,
} from './ProductFormModal';

// A bonus paid in another of the warehouse's products - "6+1 نيو كريب كيور"
// (owner, 2026-12-02): how the form opens and saves it, and how the products
// table shows it.

function tFor(lng) {
  const instance = i18next.createInstance();
  instance.init({ lng, fallbackLng: lng, resources: { en: { translation: en }, ar: { translation: ar } } });
  return instance.t.bind(instance);
}

const calcicar = {
  id: 'p1',
  nameAr: 'كالسيكار',
  manufacturerAr: 'ابن سينا',
  priceUsd: 0.81,
  priceCurrency: 'SYP',
  priceSyp: 129,
  bonuses: [{ buy: 6, free: 1 }],
  bonusProductId: 'g1',
  bonusProduct: { id: 'g1', nameAr: 'نيو كريب كيور', nameEn: null, isAvailable: true },
};

describe('bonus gift in the product form', () => {
  it('a new product starts with the bonus in the product itself', () => {
    expect(EMPTY_PRODUCT_FORM.bonusGift).toBe(null);
    expect(productFormFromProduct({ ...calcicar, bonusProductId: null, bonusProduct: null }).bonusGift).toBe(null);
  });

  it('an edit opens on the product\'s gift', () => {
    const form = productFormFromProduct(calcicar);
    expect(form.bonus).toBe('6+1');
    expect(form.bonusGift).toEqual({ id: 'g1', nameAr: 'نيو كريب كيور', nameEn: null, isAvailable: true });
    expect(form.productId).toBe('p1');
  });

  it('saves the gift only from the warehouse\'s form; an edit always says which, so a gift can be removed', () => {
    const form = productFormFromProduct(calcicar);
    expect(bonusGiftPayload({ mode: 'edit', form, giftPickerShown: true })).toEqual({ bonusProductId: 'g1' });
    expect(bonusGiftPayload({ mode: 'edit', form: { ...form, bonusGift: null }, giftPickerShown: true })).toEqual({
      bonusProductId: null,
    });
    // The admin's edit has no picker and leaves the gift alone.
    expect(bonusGiftPayload({ mode: 'edit', form, giftPickerShown: false })).toEqual({});
    // A create with no gift sends nothing.
    expect(bonusGiftPayload({ mode: 'create', form: EMPTY_PRODUCT_FORM, giftPickerShown: true })).toEqual({});
  });

  it('the products table shows the gift beside the tiers', () => {
    expect(formatProductBonus(calcicar)).toBe('6+1 🎁 نيو كريب كيور');
    expect(formatProductBonus({ bonuses: [{ buy: 10, free: 1 }], bonusProductId: null })).toBe('10+1');
    expect(formatProductBonus({ bonuses: [] })).toBe('');
  });

  it('a gift that is not one of the warehouse\'s products has its own message', () => {
    expect(productSaveErrorMessage({ code: 'INVALID_BONUS_PRODUCT' }, tFor('ar'))).toBe('صنف الهدية لازم يكون واحد من أصنافك.');
  });
});

function renderGift(form) {
  const instance = i18next.createInstance();
  instance.use(initReactI18next).init({
    lng: 'ar',
    fallbackLng: 'ar',
    resources: { ar: { translation: ar } },
    interpolation: { escapeValue: false },
  });
  return renderToStaticMarkup(
    <I18nextProvider i18n={instance}>
      <BonusGiftField form={{ ...EMPTY_PRODUCT_FORM, ...form }} setForm={() => {}} search={async () => []} selfId="p1" />
    </I18nextProvider>
  );
}

describe('the gift field', () => {
  it('without a gift: "this product" is chosen and no picker is shown', () => {
    const html = renderGift({});
    expect(html).toContain('من نفس الصنف');
    expect(html).not.toContain('ابحث عن صنف الهدية');
  });

  it('with a gift: its name, the whole-multiples rule, and a warning while it is out', () => {
    const html = renderGift({ bonusGift: { id: 'g1', nameAr: 'نيو كريب كيور', nameEn: null, isAvailable: false } });
    expect(html).toContain('نيو كريب كيور');
    expect(html).toContain('بـ12 اتنين');
    expect(html).toContain('صنف الهدية مش متوفر هلق');
  });
});
