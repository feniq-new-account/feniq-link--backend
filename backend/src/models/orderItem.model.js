const { Schema, model } = require('mongoose');

const orderItemSchema = new Schema(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    // Set when this line is part of a package bought as a unit - it is the
    // _id of the matching entry in Order.orderPackageGroups. A line with this
    // set is LOCKED: warehouseOrder.service.js's updateOrderItems refuses to
    // change, remove or duplicate it (PACKAGE_ITEMS_LOCKED), because its
    // quantity and price are dictated by the package's frozen snapshot, not by
    // this row. The whole group's `copies` is the only thing still editable.
    //
    // null on every ordinary line, which is how every pre-existing order
    // already reads - the lock is opt-in per line.
    packageGroupId: { type: Schema.Types.ObjectId, default: null },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    // Snapshotted at order time, so an old invoice stays correct even if the
    // product is later renamed, re-priced, or deleted. English variants are
    // nullable (Section 14 Part 2) - a catalog-linked product commonly has
    // no English name/manufacturer set (Excel import only captures Arabic,
    // see productCatalog.service.js), so the snapshot can't guarantee one
    // either. Callers fall back to the Arabic value for display.
    productNameAr: { type: String, required: true },
    productNameEn: { type: String, default: null },
    manufacturerAr: { type: String, required: true },
    manufacturerEn: { type: String, default: null },
    quantity: { type: Number, required: true, min: 1 },
    // Both SYP, locked in at order time - discountPrice already has any
    // active Offer AND manufacturer discount (Section 15) stacked in, but
    // neither the percentage nor which manufacturer applied is stored here
    // (project owner's decision) - only savingsUsd below carries that this
    // item was discounted at all, as a plain USD amount.
    unitPrice: { type: Number, required: true },
    discountPrice: { type: Number, required: true },
    // USD, not SYP (Section 15 - deliberately the one price-ish field on
    // this model that isn't) - (unitPriceUsd - discountedPriceUsd) *
    // quantity at order time, from the catalog's native currency directly
    // rather than back-converted from the SYP fields above, so it isn't
    // compounding two separate roundings. 0 when nothing was discounted.
    savingsUsd: { type: Number, default: 0 },
    // Money-Flow V2: the same saving in SYP, frozen at order time. V1 stored
    // only the USD figure and re-converted it at the live rate for display, so
    // a pharmacy's "money saved" moved every time the lira did. Frozen here,
    // it does not.
    savingsSyp: { type: Number, default: 0 },
    // Bonus (catalog overhaul Phase 8), frozen at order time: the free units
    // this line earned on top of `quantity` (which stays the CHARGED quantity
    // - free units are never billed), and the tier that earned them. The
    // product's full tier list is kept too, so a warehouse editing this line's
    // quantity later recomputes the free units from the terms the pharmacy
    // ordered under (utils/bonus.js freeQuantityFor), never from today's.
    // 0 / null / [] on a line with no bonus, and on every order placed before
    // bonuses existed.
    freeQuantity: { type: Number, default: 0, min: 0 },
    bonusApplied: {
      type: new Schema({ buy: Number, free: Number }, { _id: false }),
      default: null,
    },
    bonusTiers: { type: [{ _id: false, buy: Number, free: Number }], default: [] },
    // A bonus paid in another product (owner, 2026-12-02), frozen at order
    // time like the fields above: which product, its names then, and how many
    // units of it this line earned (`quantity`, per whole `buy` of
    // bonusTiers). `freeQuantity` stays 0 on such a line - it only ever counts
    // units of this line's own product. Never charged; not returnable (a
    // return credits charged units only). null on every other line, and on
    // every order placed before gifts existed.
    gift: {
      type: new Schema(
        {
          productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
          nameAr: { type: String, required: true },
          nameEn: { type: String, default: null },
          quantity: { type: Number, required: true, min: 0 },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { timestamps: true }
);

orderItemSchema.index({ orderId: 1 });
orderItemSchema.index({ productId: 1 });

module.exports = model('OrderItem', orderItemSchema);
