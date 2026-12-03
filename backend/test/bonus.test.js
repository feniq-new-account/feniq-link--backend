// utils/bonus.js and utils/importValues.js - pure parsing, no database
// (catalog overhaul §8.1, §4.1-4.2).
const test = require('node:test');
const assert = require('node:assert');
const { parseBonus, freeQuantityFor, normalizeBonusTiers, formatBonus } = require('../src/utils/bonus');
const { parsePriceCell, resolveRowCurrency } = require('../src/utils/importValues');
const { fieldForHeader } = require('../src/config/importSynonyms');

const tiers = (text) => {
  const result = parseBonus(text);
  assert.ok(result.ok, `expected "${text}" to parse`);
  return result.tiers.map((t) => [t.buy, t.free]);
};

test('bonus: the brief\'s spellings all read as buy 10 get 1', () => {
  for (const text of ['10+1', '10 + 1', '١٠+١', 'بونص 10+1', '10+1 بونص', '1+10', 'العرض 10:1', 'bonus 10+1']) {
    assert.deepStrictEqual(tiers(text), [[10, 1]], text);
  }
});

test('bonus: several tiers, any separator, sorted by the buy threshold', () => {
  assert.deepStrictEqual(tiers('10+1، 20+3'), [[10, 1], [20, 3]]);
  assert.deepStrictEqual(tiers('20+3 ; 10+1'), [[10, 1], [20, 3]]);
  assert.deepStrictEqual(tiers('10+1 | 20+3 / 50+10'), [[10, 1], [20, 3], [50, 10]]);
  assert.deepStrictEqual(tiers('10+1\n20+3'), [[10, 1], [20, 3]]);
});

test('bonus: 0, -, "لا يوجد" and empty mean no bonus', () => {
  for (const text of ['0', '-', 'لا يوجد', '', '  ', null, undefined]) assert.deepStrictEqual(tiers(text), [], String(text));
});

test('bonus: garbage is invalid, never guessed', () => {
  for (const text of ['abc', '10', '10+', '+1', '10++1', '10+1+2', '0+1', 'عشرة وواحد', '10+1، ثلاثة']) {
    assert.strictEqual(parseBonus(text).ok, false, text);
  }
});

test('bonus: free quantity is proportional to the quantity, rounded to whole units', () => {
  // The owner's example: 10+4 on 5 units is 2 free, not nothing.
  assert.strictEqual(freeQuantityFor([{ buy: 10, free: 4 }], 5).freeQuantity, 2);
  assert.strictEqual(freeQuantityFor([{ buy: 10, free: 4 }], 10).freeQuantity, 4);
  assert.strictEqual(freeQuantityFor([{ buy: 10, free: 4 }], 1).freeQuantity, 0);
  assert.strictEqual(freeQuantityFor([{ buy: 10, free: 4 }], 2).freeQuantity, 1);
  assert.strictEqual(freeQuantityFor([{ buy: 10, free: 1 }], 25).freeQuantity, 3, 'halves round up');
  assert.deepStrictEqual(freeQuantityFor([{ buy: 1, free: 1 }], 7), { freeQuantity: 7, tier: { buy: 1, free: 1 } });
  const two = [{ buy: 10, free: 1 }, { buy: 20, free: 3 }];
  assert.deepStrictEqual(freeQuantityFor(two, 45), { freeQuantity: 7, tier: { buy: 20, free: 3 } });
  assert.strictEqual(freeQuantityFor(two, 19).freeQuantity, 2);
  assert.deepStrictEqual(freeQuantityFor(two, 9), { freeQuantity: 1, tier: { buy: 10, free: 1 } }, 'below every tier: the smallest');
  assert.strictEqual(freeQuantityFor([], 100).freeQuantity, 0);
});

test('bonus: structured tiers are validated the same way', () => {
  assert.deepStrictEqual(normalizeBonusTiers([{ buy: 1, free: 10 }]).tiers, [{ buy: 10, free: 1 }]);
  assert.strictEqual(normalizeBonusTiers([{ buy: 0, free: 1 }]).ok, false);
  assert.strictEqual(normalizeBonusTiers([{ buy: 2.5, free: 1 }]).ok, false);
  assert.deepStrictEqual(normalizeBonusTiers(null).tiers, []);
  assert.strictEqual(normalizeBonusTiers(undefined).tiers, undefined);
  assert.strictEqual(formatBonus([{ buy: 10, free: 1 }, { buy: 20, free: 3 }]), '10+1، 20+3');
});

test('price cells: Arabic digits, thousands separators and currency text', () => {
  assert.strictEqual(parsePriceCell('1,500').value, 1500);
  assert.strictEqual(parsePriceCell('١٬٥٠٠').value, 1500);
  assert.deepStrictEqual(parsePriceCell('13000 ل.س'), { value: 13000, currencyMarker: 'SYP' });
  assert.deepStrictEqual(parsePriceCell('$2.5'), { value: 2.5, currencyMarker: 'USD' });
  assert.deepStrictEqual(parsePriceCell('2.5 دولار'), { value: 2.5, currencyMarker: 'USD' });
  assert.strictEqual(parsePriceCell(7.25).value, 7.25);
  assert.strictEqual(parsePriceCell(0).value, 0);
  assert.strictEqual(parsePriceCell('ثلاثة').value, null);
  assert.strictEqual(parsePriceCell('').empty, true);
});

test('currency is mandatory: column, else a marker in the price cell, else review', () => {
  assert.deepStrictEqual(resolveRowCurrency('ليرة سورية', null), { currency: 'SYP' });
  assert.deepStrictEqual(resolveRowCurrency('S.P', null), { currency: 'SYP' });
  assert.deepStrictEqual(resolveRowCurrency('US', null), { currency: 'USD' });
  assert.deepStrictEqual(resolveRowCurrency('', 'USD'), { currency: 'USD' });
  assert.deepStrictEqual(resolveRowCurrency('', null), { problem: 'missing_currency' });
  assert.deepStrictEqual(resolveRowCurrency('يورو', null), { problem: 'unknown_currency' });
});

test('header synonyms match after normalization, including headers that contain one', () => {
  assert.strictEqual(fieldForHeader('اسم الصنف'), 'name');
  assert.strictEqual(fieldForHeader('Product Name'), 'name');
  assert.strictEqual(fieldForHeader('السعر الإفرادي'), 'price');
  assert.strictEqual(fieldForHeader('الشركه المصنعه'), 'manufacturer');
  assert.strictEqual(fieldForHeader('الشكل الصيدلاني'), 'unit');
  assert.strictEqual(fieldForHeader('العرض'), 'bonus');
  assert.strictEqual(fieldForHeader('Currency'), 'currency');
  assert.strictEqual(fieldForHeader('ملاحظات'), null);
});

test('bonus: a gift in another product - tiers first, the rest is its name (only where a name can be resolved)', () => {
  const gift = (text) => {
    const result = parseBonus(text, { allowGift: true });
    assert.ok(result.ok, `expected "${text}" to parse`);
    return [result.tiers.map((t) => [t.buy, t.free]), result.giftName];
  };
  assert.deepStrictEqual(gift('6+1 نيو كريب كيور'), [[[6, 1]], 'نيو كريب كيور']);
  assert.deepStrictEqual(gift('بونص ٦+١ هدية نيو كريب كيور'), [[[6, 1]], 'نيو كريب كيور']);
  assert.deepStrictEqual(gift('6+1، 12+3 نيو كريب كيور مجاناً'), [[[6, 1], [12, 3]], 'نيو كريب كيور']);
  // The name keeps its own punctuation.
  assert.deepStrictEqual(gift('2+1 سينا سيروم بخاخ / ابن سينا'), [[[2, 1]], 'سينا سيروم بخاخ / ابن سينا']);
  assert.deepStrictEqual(gift('4+1 CATASINA-50 CTD TAB. (20 TAB)'), [[[4, 1]], 'catasina-50 ctd tab. (20 tab)']);
  // Nothing but tiers and filler: no gift, exactly the old reading.
  for (const text of ['10+1', '10+1 بونص', '6 + 1 هدية', '6+1 مجاناً', 'العرض 10:1', '10+1 | 20+3 / 50+10']) {
    assert.strictEqual(parseBonus(text, { allowGift: true }).giftName, null, text);
  }
  // Still invalid: no tier first, or a broken one.
  for (const text of ['نيو كريب كيور 6+1', 'abc', '10+1+2', '10++1', '6+1 ...']) {
    assert.strictEqual(parseBonus(text, { allowGift: true }).ok, false, text);
  }
  // Everywhere else a trailing name stays invalid - never read as 6+1 of the same product.
  assert.strictEqual(parseBonus('6+1 نيو كريب كيور').ok, false);
  assert.strictEqual(normalizeBonusTiers('6+1 نيو كريب كيور').ok, false);
});

test('bonus: a gift is earned per whole `buy` only (owner, 2026-12-02)', () => {
  const whole = (tiers, quantity) => freeQuantityFor(tiers, quantity, { wholeMultiples: true });
  const six = [{ buy: 6, free: 1 }];
  assert.deepStrictEqual(whole(six, 5), { freeQuantity: 0, tier: null }, 'below the first tier: nothing');
  assert.strictEqual(whole(six, 3).freeQuantity, 0, 'never the proportional 0.5 -> 1');
  assert.strictEqual(whole(six, 6).freeQuantity, 1);
  assert.strictEqual(whole(six, 11).freeQuantity, 1);
  assert.strictEqual(whole(six, 12).freeQuantity, 2);
  const two = [{ buy: 6, free: 1 }, { buy: 12, free: 3 }];
  assert.deepStrictEqual(whole(two, 25), { freeQuantity: 6, tier: { buy: 12, free: 3 } });
  assert.deepStrictEqual(whole(two, 11), { freeQuantity: 1, tier: { buy: 6, free: 1 } });
  // The same-product rule is unchanged.
  assert.strictEqual(freeQuantityFor(six, 3).freeQuantity, 1);
});

test('bonus: bonusTermsFor - offer first, then a gift only while it is available', () => {
  const { bonusTermsFor, legacyBonusTiers, giftBonusPayload } = require('../src/utils/bonus');
  const giftId = '6a0c00000000000000000001';
  const product = { _id: '6a0c00000000000000000002', bonuses: [{ buy: 6, free: 1 }], bonusProductId: giftId };
  const available = new Map([[giftId, { _id: giftId, nameAr: 'نيو كريب كيور', nameEn: null, isActive: true, isAvailable: true }]]);
  const terms = bonusTermsFor(product, null, available);
  assert.strictEqual(terms.gift.nameAr, 'نيو كريب كيور');
  assert.deepStrictEqual(legacyBonusTiers(terms), []);
  assert.deepStrictEqual(giftBonusPayload(terms).tiers, [{ buy: 6, free: 1 }]);
  for (const gone of [new Map(), null, new Map([[giftId, { _id: giftId, nameAr: 'x', isAvailable: false }]]),
    new Map([[giftId, { _id: giftId, nameAr: 'x', hiddenByWarehouse: true }]])]) {
    assert.deepStrictEqual(bonusTermsFor(product, null, gone), { tiers: [], gift: null });
  }
  const offer = { offerType: 'bonus', bonuses: [{ buy: 10, free: 2 }] };
  assert.deepStrictEqual(bonusTermsFor(product, offer, available), { tiers: [{ buy: 10, free: 2 }], gift: null });
  // Pointing at itself is a same-product bonus.
  assert.deepStrictEqual(bonusTermsFor({ ...product, bonusProductId: product._id }, null, available).gift, null);
});
