import { NumericInput } from './NumericInput';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { displayName } from '../utils/displayName';
import { sypFromUsd, formatSyp } from '../utils/currency';
import { submitWithRateCheck, withRateUsed } from '../utils/exchangeRate';
import { useExchangeRateActions } from '../context/ExchangeRateContext';
import { RateChangedNotice } from './RateChangedNotice';
import { ImagePicker } from './ImagePicker';
import { MonthYearInput, monthYearValue } from './MonthYearInput';
import { ProductPicker } from './CatalogPickers';

export const EMPTY_PRODUCT_FORM = {
  // The product being edited (null on a create) - never sent; the gift
  // picker leaves it out of its results.
  productId: null,
  masterProductId: null,
  nameAr: '',
  nameEn: '',
  manufacturerAr: '',
  manufacturerEn: '',
  categoryId: '',
  unitAr: '',
  unitEn: '',
  // A code from the fixed unit list (GET /units) - the form's dropdown.
  unit: '',
  // Bonus tiers as typed, e.g. "10+1" or "10+1، 20+3" - parsed by the server.
  bonus: '',
  // The product the free units are paid in when it is not this one ("6+1
  // نيو كريب كيور", 2026-12-02): { id, nameAr, nameEn } of another of the
  // warehouse's products, or null for "this product".
  bonusGift: null,
  // The price as the warehouse types it, in `priceCurrency` (owner's
  // decision, 2026-12-02): 'SYP' is kept as that exact lira figure and never
  // moves with the dollar; 'USD' stays dollars, converted to lira daily.
  // A new product starts in lira. `priceUsd` carries the stored USD figure so
  // an untouched dollar price is re-sent exactly.
  price: '',
  priceCurrency: 'SYP',
  priceUsd: null,
  description: '',
  // The batch on sale now, as yyyy-mm-dd (the date inputs' own format); '' = none.
  productionDate: '',
  expiryDate: '',
  // Images are uploaded, never typed (catalog overhaul Phase 9): the
  // warehouse's current override, the catalog's central image it falls back
  // to, a picked file waiting to upload, and whether the override was removed.
  imageOverride: '',
  catalogImageUrl: null,
  imageFile: null,
  clearImage: false,
  manuallyDisabled: false,
  hiddenByWarehouse: false,
};

// The price field opens in the product's own currency: a lira price as its
// exact lira figure, a dollar price as dollars. A product from an older
// server (no `priceCurrency`) is a dollar product.
export function priceFieldsFromProduct(product) {
  if (product.priceCurrency === 'SYP' && product.priceSyp != null) {
    return { price: String(product.priceSyp), priceCurrency: 'SYP' };
  }
  return { price: product.priceUsd != null ? String(product.priceUsd) : '', priceCurrency: 'USD' };
}

// What a save sends for the price (handleSubmit), or `{ error }`:
//  - an edit that left the price as it opened (same currency, same figure):
//    nothing at all - so a form opened before the price changed elsewhere (an
//    import, another tab) can never write the old price back;
//  - lira: `priceSyp`, a whole lira amount - stored exactly, no rate involved;
//  - dollars: `priceUsd` with `priceCurrency: 'USD'` (typed in dollars, so no
//    rate check).
export function pricePayload({ mode, form, initial }) {
  const untouched =
    mode === 'edit' &&
    form.priceCurrency === initial.priceCurrency &&
    String(form.price) === String(initial.price);
  if (untouched) return {};
  if (form.priceCurrency === 'SYP') {
    const priceSyp = Number(form.price);
    if (!Number.isInteger(priceSyp) || priceSyp <= 0) return { error: 'productForm.priceWholeLira' };
    return { priceSyp };
  }
  const priceUsd = Math.round(Number(form.price) * 100) / 100;
  if (!Number.isFinite(priceUsd) || priceUsd < 0.01) return { error: 'productForm.pricePositive' };
  return { priceUsd, priceCurrency: 'USD' };
}

// (Callers still pass the rate as a second argument; the form no longer
// needs it - the price opens in the product's own currency.)
export function productFormFromProduct(product) {
  return {
    productId: product.id ?? null,
    masterProductId: product.masterProductId ?? null,
    nameAr: product.nameAr,
    nameEn: product.nameEn,
    manufacturerAr: product.manufacturerAr,
    manufacturerEn: product.manufacturerEn,
    // `?? ''` for the same reason unitAr has it: an Excel-imported product
    // carries neither (the import format has no category/unit columns, see
    // warehouseProduct.service.js's importProductsFromExcel), and the
    // required-field check below calls .trim() on this value.
    categoryId: product.categoryId ?? '',
    unitAr: product.unitAr ?? '',
    unitEn: product.unitEn ?? '',
    unit: product.unit ?? '',
    bonus: formatBonusTiers(product.bonuses),
    bonusGift: product.bonusProductId
      ? {
          id: product.bonusProductId,
          nameAr: product.bonusProduct?.nameAr ?? null,
          nameEn: product.bonusProduct?.nameEn ?? null,
          isAvailable: product.bonusProduct?.isAvailable ?? true,
        }
      : null,
    ...priceFieldsFromProduct(product),
    priceUsd: product.priceUsd,
    description: product.description ?? '',
    // Shown and saved as a whole month (MonthYearInput): '2026-03-15' -> '2026-03-01'.
    productionDate: product.productionDate ? `${product.productionDate.slice(0, 7)}-01` : '',
    expiryDate: product.expiryDate ? `${product.expiryDate.slice(0, 7)}-01` : '',
    // An older server sends only `image`, which was the override itself.
    imageOverride: ('imageOverride' in product ? product.imageOverride : product.image) ?? '',
    catalogImageUrl: product.catalogImageUrl ?? null,
    imageFile: null,
    clearImage: false,
    manuallyDisabled: product.manuallyDisabled,
    hiddenByWarehouse: product.hiddenByWarehouse === true,
  };
}

// Section 7: isAvailable is derived (not manually paused) - the badge
// reflects that. Shared by the warehouse's own product table and the
// admin's cross-warehouse one.
// TODO(re-enable-stock): was also gated on stock > 0, with "Out of stock"
// called out distinctly from "Paused" - quantity tracking is on hold, see
// backend/src/models/product.model.js.
// `t` is threaded in explicitly (not a hook itself) since this runs outside
// component render in some call sites (table cell helpers).
// The save refusals that need their own wording rather than the server's
// English fallback: the medicine was withdrawn from the central catalog, the
// admin disabled this warehouse's product, or someone else saved the product
// while this form was open.
export function productSaveErrorMessage(err, t) {
  if (err?.code === 'CATALOG_ITEM_WITHDRAWN') return t('productForm.errorWithdrawn');
  if (err?.code === 'PRODUCT_DISABLED_BY_ADMIN') return t('productForm.errorDisabledByAdmin');
  if (err?.code === 'PRODUCT_CHANGED') return t('productForm.errorChanged');
  if (err?.code === 'INVALID_BONUS') return t('productForm.errorBonus');
  if (err?.code === 'INVALID_BONUS_PRODUCT') return t('productForm.errorBonusProduct');
  if (err?.code === 'INVALID_IMAGE_URL' || err?.code === 'INVALID_MEDIA_TYPE') return t('productForm.errorImage');
  return err?.message || t('common.unexpectedError');
}

// The description and image keys of a save (catalog overhaul Phase 9, L3).
// An emptied description on an edit is sent (empty), which clears it -
// dropping the key used to leave the old text in place. The image is only
// ever sent as null, to remove the override; a new image is uploaded after
// the save, never sent as a link.
export function descriptionAndImageFields({ mode, form, initial, imagesEnabled }) {
  const description = form.description.trim();
  return {
    description: mode === 'edit' ? description : description || undefined,
    image: imagesEnabled && form.clearImage && initial.imageOverride ? null : undefined,
  };
}

// Bonus tiers -> the text the form and the product tables show ("10+1، 20+3").
export function formatBonusTiers(tiers) {
  return (tiers ?? []).map((tier) => `${tier.buy}+${tier.free}`).join('، ');
}

// A product's bonus as its tables show it: "6+1" for free units of the
// product itself, "6+1 🎁 نيو كريب كيور" when they are another product
// (2026-12-02). '' when there is none.
export function formatProductBonus(product) {
  const tiers = formatBonusTiers(product?.bonuses);
  if (!tiers) return '';
  if (!product.bonusProductId) return tiers;
  const giftName = displayName(product.bonusProduct?.nameEn, product.bonusProduct?.nameAr) || '…';
  return `${tiers} 🎁 ${giftName}`;
}

// What a save sends for the gift: only when the form shows the gift picker
// (the warehouse's own form - the admin's edit leaves it as it is). null is
// "this product"; an edit always sends it, so switching back clears a gift.
export function bonusGiftPayload({ mode, form, giftPickerShown }) {
  if (!giftPickerShown) return {};
  const id = form.bonusGift?.id ?? null;
  if (mode === 'create' && !id) return {};
  return { bonusProductId: id };
}

// Hidden from the catalog outranks unavailable: pharmacists see neither, but
// a hidden product does not show at all.
export function productAvailabilityLabel(product, t) {
  if (product.hiddenByWarehouse) return t('products.hidden');
  return product.manuallyDisabled ? t('products.paused') : t('products.available');
}

export function productAvailabilityClass(product) {
  if (product.hiddenByWarehouse) return 'availability-hidden';
  return product.isAvailable ? 'availability-available' : 'availability-paused';
}

// Section 14 Part 2: a medicine's name/manufacturer are only ever chosen by
// searching the central catalog, never typed - this is the search+select UI
// for that, used only when creating a product (an existing one's link isn't
// re-editable, see ProductFormModal below).
function CatalogSearchField({ onSelect }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return undefined;
    }
    setIsSearching(true);
    // A slower response for an older query must never overwrite a newer one:
    // once the query changes, this effect's results are dropped.
    let stale = false;
    const timeout = setTimeout(async () => {
      try {
        const data = await api.warehouseCatalogSearch(query.trim());
        if (!stale) setResults(data.items);
      } catch {
        if (!stale) setResults([]);
      } finally {
        if (!stale) setIsSearching(false);
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timeout);
    };
  }, [query]);

  return (
    <label>
      {t('productForm.searchMedicine')}
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('productForm.searchPlaceholder')}
        dir="rtl"
      />
      {isSearching && <p className="hint">{t('productForm.searching')}</p>}
      {results.length > 0 && (
        <ul className="catalog-search-results">
          {results.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onSelect(item)}>
                <strong>{item.nameAr}</strong>
                <span className="hint"> — {item.manufacturerAr}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!isSearching && query.trim() && results.length === 0 && (
        <p className="hint">{t('productForm.noMatch')}</p>
      )}
    </label>
  );
}

// The warehouse's override image: a preview of what the pharmacist will see
// (the picked file, else the override, else the catalog's central image), the
// shared image picker (a JPEG/PNG/WEBP file or a camera photo - the server
// re-checks the bytes) and a remove button that falls back to the catalog
// image.
export function ProductImageField({ form, setForm }) {
  const { t } = useTranslation();
  const fileUrl = useMemo(() => (form.imageFile ? URL.createObjectURL(form.imageFile) : null), [form.imageFile]);
  useEffect(() => () => fileUrl && URL.revokeObjectURL(fileUrl), [fileUrl]);

  const override = form.clearImage ? '' : form.imageOverride;
  const preview = fileUrl || override || form.catalogImageUrl;
  const showsCatalogImage = !fileUrl && !override && Boolean(form.catalogImageUrl);

  return (
    <div className="product-image-field">
      <span>{t('productForm.imageOptional')}</span>
      {preview ? (
        <img src={preview} alt="" className="product-image-preview" />
      ) : (
        <p className="hint">{t('productForm.noImage')}</p>
      )}
      {showsCatalogImage && <p className="hint">{t('productForm.catalogImageHint')}</p>}
      {/* A file from the gallery or a photo from the camera: either waits in
          imageFile and uploads after the product saves. */}
      <ImagePicker onFile={(file) => setForm((prev) => ({ ...prev, imageFile: file }))} />
      {(fileUrl || override) && (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setForm((prev) => ({ ...prev, imageFile: null, clearImage: true }))}
        >
          {t('productForm.removeImage')}
        </button>
      )}
    </div>
  );
}

// Who gets the bonus's free units: this product (the default), or another of
// the warehouse's own products - "6+1 نيو كريب كيور" (2026-12-02). Given per
// whole 6 only; while the gift is unavailable the pharmacists see the product
// without a bonus, and it comes back on its own.
export function BonusGiftField({ form, setForm, search, selfId }) {
  const { t } = useTranslation();
  const isGift = form.bonusGift !== null && form.bonusGift !== undefined;
  const [choosing, setChoosing] = useState(false);
  const searchOthers = async (q) => (await search(q)).filter((product) => String(product.id) !== String(selfId));
  const setGift = (gift) => setForm((prev) => ({ ...prev, bonusGift: gift }));

  return (
    <fieldset className="bonus-gift-field">
      <legend>{t('productForm.bonusGiftTitle')}</legend>
      <label className="checkbox-row">
        <input
          type="radio"
          name="bonusGift"
          checked={!isGift && !choosing}
          onChange={() => {
            setChoosing(false);
            setGift(null);
          }}
        />
        {t('productForm.bonusGiftSame')}
      </label>
      <label className="checkbox-row">
        <input type="radio" name="bonusGift" checked={isGift || choosing} onChange={() => setChoosing(true)} />
        {t('productForm.bonusGiftOther')}
      </label>
      {(isGift || choosing) && (
        <ProductPicker
          search={searchOthers}
          selected={form.bonusGift}
          onChange={(product) =>
            setGift(
              product
                ? { id: product.id, nameAr: product.nameAr, nameEn: product.nameEn, isAvailable: product.isAvailable }
                : null
            )
          }
          renderLabel={(product) => displayName(product.nameEn, product.nameAr)}
          placeholder={t('productForm.bonusGiftSearch')}
        />
      )}
      {isGift && form.bonusGift.isAvailable === false && (
        <p className="hint warning-text">{t('productForm.bonusGiftUnavailable')}</p>
      )}
      {(isGift || choosing) && <p className="hint">{t('productForm.bonusGiftHint')}</p>}
    </fieldset>
  );
}

// The form itself is identical whether a warehouse is creating/editing its
// own product or an admin is editing someone else's (Section 13c: admin
// edits/deletes, it never creates) - only WHERE the submission goes differs,
// so that's left entirely to the caller via onSubmit rather than hardcoded
// here.
// `onUploadImage(productId, file)`, when given, shows the image section (the
// warehouse's override image, uploaded after the product saves); without it
// (the admin's edit) the form never touches the image.
// `searchGiftProducts(q)`, when given, shows the bonus gift picker (a bonus
// paid in another of the warehouse's own products); the admin's edit has none.
export function ProductFormModal({
  mode,
  initialForm,
  categories,
  usdToSyp,
  onClose,
  onSaved,
  onSubmit,
  onUploadImage,
  searchGiftProducts,
}) {
  const { t } = useTranslation();
  const rateActions = useExchangeRateActions();
  const [form, setForm] = useState(initialForm);
  // The form as it opened - what "the price was not touched" is measured
  // against. Held here rather than read off the `initialForm` prop: the parent
  // rebuilds that prop at whatever rate is current, so after the rate moves
  // an untouched price would no longer match it and would be re-converted.
  const [initial] = useState(initialForm);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState(null);
  // Set by a RATE_CHANGED refusal until the next submit - see RateChangedNotice.
  const [rateChange, setRateChange] = useState(null);
  const [units, setUnits] = useState([]);
  // Set once the product itself saved but its image upload failed: submitting
  // again only retries the upload (a second create would be refused).
  const [savedProductId, setSavedProductId] = useState(null);

  useEffect(() => {
    api
      .units()
      .then((data) => setUnits(data.units))
      .catch(() => setUnits([]));
  }, []);

  // The price field is in the product's own currency (priceFieldsFromProduct),
  // so a rate that moves while the form is open changes nothing in it.

  const setField = (field, value) => setForm((prev) => ({ ...prev, [field]: value }));

  const handleCatalogSelect = (item) => {
    setForm((prev) => ({
      ...prev,
      masterProductId: item.id,
      nameAr: item.nameAr,
      nameEn: item.nameEn,
      manufacturerAr: item.manufacturerAr,
      manufacturerEn: item.manufacturerEn,
    }));
  };

  const handleChangeSelection = () => {
    setForm((prev) => ({
      ...prev,
      masterProductId: null,
      nameAr: '',
      nameEn: '',
      manufacturerAr: '',
      manufacturerEn: '',
    }));
  };

  // The whole body runs inside one try/catch, not just the network call: a
  // throw anywhere in the validation/conversion above it (a null field
  // reaching .trim(), say) used to escape the handler entirely, leaving the
  // modal open with no error shown and no save - indistinguishable from a
  // dead button. Anything unexpected now surfaces as a message.
  const handleSubmit = async (event) => {
    event.preventDefault();
    setError(null);

    try {
      await submitForm();
    } catch (err) {
      setError(err?.message || t('common.unexpectedError'));
      setIsSaving(false);
    }
  };

  const uploadPickedImage = async (productId) => {
    try {
      await onUploadImage(productId, form.imageFile);
      onSaved();
    } catch (err) {
      setSavedProductId(productId);
      setError(`${t('productForm.imageUploadFailed')} ${productSaveErrorMessage(err, t)}`);
    }
  };

  const submitForm = async () => {
    if (savedProductId) {
      setIsSaving(true);
      await uploadPickedImage(savedProductId);
      setIsSaving(false);
      return;
    }
    if (mode === 'create' && !form.masterProductId) {
      setError(t('productForm.selectMedicineRequired'));
      return;
    }

    // A unit from the list is required - except on an edit of an older
    // product that still carries its free-text unit, which may keep it.
    const hasLegacyUnit = mode === 'edit' && form.unitAr.trim() && form.unitEn.trim();
    if (!form.categoryId.trim() || (!form.unit && !hasLegacyUnit)) {
      setError(t('common.requiredFields'));
      return;
    }
    // The price is sent in the currency it was typed in and never converted
    // here (pricePayload) - so no rate is involved and none is sent.
    const price = pricePayload({ mode, form, initial });
    if (price.error) {
      setError(t(price.error));
      return;
    }
    const rateUsed = null;

    const payload = withRateUsed(
      {
        masterProductId: mode === 'create' ? form.masterProductId : undefined,
        categoryId: form.categoryId,
        ...(form.unit ? { unit: form.unit } : { unitAr: form.unitAr.trim(), unitEn: form.unitEn.trim() }),
        // An emptied bonus field on an edit clears the bonus; on a create
        // there is nothing to clear.
        bonus: mode === 'edit' || form.bonus.trim() ? form.bonus.trim() : undefined,
        ...bonusGiftPayload({ mode, form, giftPickerShown: Boolean(searchGiftProducts) }),
        ...price,
        // An emptied date on an edit clears it; on a create there is nothing to clear.
        productionDate: monthYearValue(form.productionDate) || (mode === 'edit' ? null : undefined),
        expiryDate: monthYearValue(form.expiryDate) || (mode === 'edit' ? null : undefined),
        ...descriptionAndImageFields({ mode, form, initial, imagesEnabled: Boolean(onUploadImage) }),
        manuallyDisabled: form.manuallyDisabled,
        hiddenByWarehouse: form.hiddenByWarehouse,
      },
      rateUsed
    );

    setIsSaving(true);
    setRateChange(null);
    try {
      // Sent once. A RATE_CHANGED refusal moves the panel's rate on and comes
      // back as `changed`; the price then waits for the user to confirm it.
      const { result, rateChange: changed } = await submitWithRateCheck(() => onSubmit(payload), {
        rateUsed,
        actions: rateActions,
      });
      if (changed) {
        setRateChange(changed);
        return;
      }
      const productId = result?.product?.id;
      if (onUploadImage && form.imageFile && productId) {
        await uploadPickedImage(productId);
        return;
      }
      onSaved();
    } catch (err) {
      setError(productSaveErrorMessage(err, t));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2>{mode === 'create' ? t('productForm.addTitle') : t('productForm.editTitle')}</h2>
        <form onSubmit={handleSubmit} className="product-form">
          {mode === 'create' && !form.masterProductId ? (
            <CatalogSearchField onSelect={handleCatalogSelect} />
          ) : (
            <div className="catalog-selected-display">
              <p>
                <strong>{displayName(form.nameEn, form.nameAr)}</strong>
              </p>
              <p className="hint">{displayName(form.manufacturerEn, form.manufacturerAr)}</p>
              {mode === 'create' && (
                <button type="button" className="btn-secondary" onClick={handleChangeSelection}>
                  {t('productForm.change')}
                </button>
              )}
            </div>
          )}
          <div className="form-row">
            <label>
              {t('productForm.unit')}
              <select value={form.unit} onChange={(e) => setField('unit', e.target.value)}>
                <option value="">
                  {form.unit === '' && form.unitAr ? `${form.unitAr} (${t('productForm.legacyUnit')})` : '—'}
                </option>
                {units.map((unit) => (
                  <option key={unit.code} value={unit.code}>
                    {unit.nameAr} · {unit.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('productForm.bonus')}
              <input
                value={form.bonus}
                onChange={(e) => setField('bonus', e.target.value)}
                placeholder="10+1"
                dir="ltr"
              />
            </label>
          </div>
          {searchGiftProducts && (
            <BonusGiftField
              form={form}
              setForm={setForm}
              search={searchGiftProducts}
              selfId={initial.productId}
            />
          )}
          <div className="form-row">
            <label>
              {t('common.category')}
              <select value={form.categoryId} onChange={(e) => setField('categoryId', e.target.value)} required>
                <option value="" disabled>
                  {t('productForm.selectCategory')}
                </option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.nameEn}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-row">
            <label>
              {form.priceCurrency === 'SYP' ? t('productForm.priceSyp') : t('productForm.priceUsd')}
              <NumericInput
                type="number"
                min={form.priceCurrency === 'SYP' ? '1' : '0.01'}
                step={form.priceCurrency === 'SYP' ? '1' : '0.01'}
                value={form.price}
                onChange={(e) => setField('price', e.target.value)}
                required
              />
            </label>
            <label>
              {t('productForm.priceCurrency')}
              <select
                value={form.priceCurrency}
                onChange={(e) => setForm((prev) => ({ ...prev, priceCurrency: e.target.value, price: '' }))}
              >
                <option value="SYP">{t('productForm.currencySyp')}</option>
                <option value="USD">{t('productForm.currencyUsd')}</option>
              </select>
            </label>
          </div>
          {form.priceCurrency === 'SYP' && <p className="hint">{t('productForm.sypFixedHint')}</p>}
          {form.priceCurrency === 'USD' && usdToSyp != null && Number(form.price) > 0 && (
            <p className="hint">
              {t('productForm.approxSyp', { amount: formatSyp(sypFromUsd(Number(form.price), usdToSyp)) })}
            </p>
          )}
          <div className="form-row">
            <label>
              {t('productForm.productionDate')}
              <MonthYearInput value={form.productionDate} onChange={(v) => setField('productionDate', v)} />
            </label>
            <label>
              {t('productForm.expiryDate')}
              <MonthYearInput value={form.expiryDate} onChange={(v) => setField('expiryDate', v)} />
            </label>
          </div>
          <label>
            {t('productForm.descriptionOptional')}
            <textarea
              value={form.description}
              onChange={(e) => setField('description', e.target.value)}
              rows={2}
            />
          </label>
          {onUploadImage && <ProductImageField form={form} setForm={setForm} />}
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.manuallyDisabled}
              onChange={(e) => setField('manuallyDisabled', e.target.checked)}
            />
            {t('productForm.temporarilyPaused')}
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.hiddenByWarehouse}
              onChange={(e) => setField('hiddenByWarehouse', e.target.checked)}
            />
            {t('productForm.hiddenFromCatalog')}
          </label>

          <RateChangedNotice rateChange={rateChange} />
          {error && <p className="error-text">{error}</p>}

          <div className="modal-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="btn-primary" disabled={isSaving}>
              {isSaving
                ? t('common.saving')
                : rateChange
                  ? t('exchangeRateChange.confirmButton')
                  : mode === 'create'
                    ? t('products.addProduct')
                    : t('productForm.saveChanges')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
