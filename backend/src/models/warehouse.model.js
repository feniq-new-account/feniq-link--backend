const { Schema, model } = require('mongoose');

const warehouseSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    commissionEngine: { type: String, enum: ['legacy_delivery', 'collection_v2'], default: 'legacy_delivery' },
    collectionContractId: { type: Schema.Types.ObjectId, ref: 'CollectionContract', default: null },
    collectionContractRevision: { type: Number, default: 0 },
    collectionCustodyRevision: { type: Number, default: 0 },
    collectionPolicyLock: { type: Number, default: 0 },
    memberUserIds: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
    // Serialize member-role changes across different users in this warehouse.
    memberAccessRevision: { type: Number, default: 0 },
    nameAr: { type: String, required: true, trim: true },
    nameEn: { type: String, required: true, trim: true },
    // Companies the warehouse wants at the top of the pharmacy's company list,
    // in this order (owner, 2026-12-02: Pharmasyr and Ibn Sina first for
    // Al-Jadeed). Arabic names as the catalog spells them, matched normalized;
    // every other company follows alphabetically. Set by Ops for now.
    featuredManufacturers: { type: [String], default: [] },
    address: { type: String, required: true },
    city: { type: String, required: true },
    phone: { type: String, required: true },
    logo: { type: String, default: null },
    discountRate: { type: Number, default: 0 },
    commissionRate: { type: Number, default: 0 },
    deliveryStartTime: { type: String, default: null },
    deliveryEndTime: { type: String, default: null },
    inventoryUpdateTime: { type: String, default: null },
    averageRating: { type: Number, default: 0 },
    reviewsCount: { type: Number, default: 0 },
    deliveryType: {
      type: String,
      enum: ['self', 'third_party'],
      default: 'self',
    },
    // Proof-of-delivery: when true, the warehouse can only advance an order
    // to 'delivered' once the pharmacy has uploaded a photo of the shipment
    // seal/stamp ("الختم") - see warehouseOrder.service.js's
    // advanceOrderStatus gate and order.service.js's attachDeliverySealPhoto.
    // OFF by default (owner's decision, 2026-10-05): delivery is one click,
    // no seal photo. A warehouse can still turn it on in its settings.
    requireDeliverySealPhoto: { type: Boolean, default: false },
    // The warehouse's own loyalty discount (utils/loyalty.js): off until it
    // switches it on; tiers of "an order of at least minSyp gets discountSyp
    // off", set by the warehouse and paid by it.
    loyalty: {
      mode: { type: String, enum: ['per_order', 'monthly'], default: 'per_order' },
      revision: { type: Number, default: 0 },
      enabled: { type: Boolean, default: false },
      tiers: {
        type: [new Schema({ minSyp: { type: Number, required: true }, discountSyp: { type: Number, required: true } }, { _id: false })],
        default: [],
      },
    },
    followUp: {
      overdueDays: { type: Number, default: 15, min: 1, max: 180 },
      inactiveDays: { type: Number, default: 15, min: 1, max: 180 },
      revision: { type: Number, default: 0 },
    },
    // Per-warehouse order size limits, in USD - the same currency the cart
    // totals in, so no conversion sits between what the pharmacist sees and
    // what's enforced (order.service.js). Both are opt-in: 0 means "no
    // minimum" and null means "no maximum", which is what every existing
    // warehouse gets by default, leaving them unaffected.
    minOrderAmountUsd: { type: Number, default: 0, min: 0 },
    maxOrderAmountUsd: { type: Number, default: null, min: 0 },
    // Whether this warehouse sells on credit (owner decision 2026-11-18). Off
    // = cash only: marking an order delivered offers "paid in full" or "the
    // rep collected it", never "later" or "part". Everyone starts on cash;
    // the warehouse chooses for itself (PUT /warehouse/settings/credit, owner
    // decision 2026-12-23) and the admin can set it for them
    // (PUT /admin/warehouses/:id/credit).
    allowsCredit: { type: Boolean, default: false },
    // The most weekly parts a pharmacy may ask for (utils/paymentTerms.js).
    creditMaxInstallments: { type: Number, default: 3, min: 1, max: 12 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

warehouseSchema.index({ userId: 1 });
warehouseSchema.index({ memberUserIds: 1 });
warehouseSchema.index({ city: 1 });

// Perf/pagination follow-up: plain single-field indexes backing the
// unanchored regex `$or` name searches (admin.service.js's
// buildAccountSearchOr). Deliberately NOT a text index - see
// product.model.js's note for why and for the measured limit. `city` already
// has its own index above; Warehouse has no `ownerName` field.
warehouseSchema.index({ nameAr: 1 });
warehouseSchema.index({ nameEn: 1 });
warehouseSchema.index({ phone: 1 });

module.exports = model('Warehouse', warehouseSchema);
