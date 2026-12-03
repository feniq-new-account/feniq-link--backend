const { Schema, model } = require('mongoose');

// Money-Flow V2. Append-only narrative of every financial mutation: who did
// what, when, to which entity, what it looked like before and after, and why.
//
// Distinct from LedgerEntry: an entry is the atomic financial FACT, this is
// the record of the ACTION that produced it (including actions that produce no
// entry at all, like rejecting a return or changing the exchange rate).
// Nothing here is ever updated or deleted - the service exposes no such method.
//
// Scope note: the name says financial, and everything here was until
// 'account.password_reset' was added. That one is a security event riding in a
// financial log because it is the only append-only trail the project has, and
// leaving an admin-performed password reset unrecorded was the worse of the two
// options. If more non-financial admin actions need auditing (approve, reject,
// block, unblock currently record nothing at all), the right move is to split
// this into a general AuditLog rather than keep widening the enum.
const ACTIONS = [
  'order.delivered',            // posts the charge
  'order.charge_reversed',
  // An admin cancelled an UNDELIVERED order (no charge exists) - the
  // pre-launch trial reset, trialOrderReset.service.js.
  'order.admin_cancelled',
  'payment.recorded',
  'payment.reversed',
  'payment.proof_submitted',
  'payment.proof_approved',
  'payment.proof_rejected',
  'return.approved',            // credit-only in V2
  'return.rejected',
  'ledger.manual_credit',
  'ledger.manual_debit',
  'ledger.adjustment_reversed',
  'balance.rebuilt',
  // Platform-side bookkeeping: a warehouse paid the commission it owed.
  // Not a ledger event - see commissionCollection.model.js.
  'commission.collected',
  'commission.contract_activated',
  'commission.quarter_draft_saved', // admin-only unactivated allocation settings
  'commission.allocations_recorded',
  'commission.settlement_confirmed',
  'commission.return_adjusted',
  'commission.return_credit_reserved',
  'commission.return_credit_released',
  'commission.collection_reversed',
  'collection.grant_issued',
  'collection.grant_revoked',
  'collection.receipt_submitted',
  'collection.receipt_approved',
  'collection.receipt_rejected',
  'collection.custody_opened',
  'collection.custody_reconciled',
  'collection.remittance_submitted',
  'collection.remittance_confirmed',
  'collection.remittance_rejected',
  'collection.remittance_reversal_submitted',
  'collection.remittance_reversed',
  // The platform paid a warehouse (discount-code compensation) - a
  // CommissionCollection with direction 'to_warehouse'.
  'commission.payout_recorded',
  'exchangeRate.changed',
  'account.opened',
  'migration.backfill',
  // Not a financial mutation - the one security action recorded here, because
  // this is the project's only append-only audit trail and an admin resetting
  // a user's password is precisely the action that must leave one. See
  // auth.service.js's adminResetPassword, and the note below about this
  // model's scope.
  'account.password_reset',
  // An admin deleted one of the known demo/pilot warehouses and everything
  // scoped to it before real ordering (demoWarehousePurge.service.js). One
  // row per warehouse, with the deleted counts. Pharmacy accounts are never
  // part of it.
  'maintenance.demo_purge',
  // The same, for every warehouse in the system (owner's clean page,
  // 2026-12-01). Pharmacy and admin accounts are still never part of it.
  'maintenance.all_warehouses_purge',
];

const financialAuditLogSchema = new Schema(
  {
    at: { type: Date, required: true, default: Date.now },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // 'system' covers scheduled jobs and the migration backfill.
    actorRole: { type: String, default: null },
    // Set when an admin acts for a warehouse.
    onBehalfOfWarehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse', default: null },

    action: { type: String, enum: ACTIONS, required: true },
    entityType: { type: String, default: null },
    entityId: { type: Schema.Types.ObjectId, default: null },
    accountId: { type: Schema.Types.ObjectId, ref: 'LedgerAccount', default: null },
    ledgerEntryIds: { type: [Schema.Types.ObjectId], default: [] },

    // Minimal relevant snapshots, e.g. {status:'posted'} -> {status:'reversed'},
    // or balance {syp: 700000} -> {syp: 500000}.
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },

    // Mandatory for payment.reversed / manual_* / adjustment_reversed /
    // return.rejected / order.charge_reversed - enforced by the callers.
    reason: { type: String, default: null },
    requestId: { type: String, default: null },
    idempotencyKey: { type: String, default: null },
  },
  { timestamps: false }
);

financialAuditLogSchema.index({ accountId: 1, at: -1 });
financialAuditLogSchema.index({ entityType: 1, entityId: 1, at: -1 });
financialAuditLogSchema.index({ actorId: 1, at: -1 });
financialAuditLogSchema.index({ action: 1, at: -1 });

module.exports = model('FinancialAuditLog', financialAuditLogSchema);
module.exports.ACTIONS = ACTIONS;
