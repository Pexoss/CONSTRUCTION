import mongoose from "mongoose";
import { Billing } from "../../modules/billings/billing.model";
import { Charge } from "../../modules/charges/charge.model";
import { Customer } from "../../modules/customers/customer.model";

export type DeadDebtMode = "hide" | "only" | "all";

export function parseDeadDebtMode(value: unknown): DeadDebtMode {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();
  if (normalized === "only" || normalized === "1" || normalized === "true") {
    return "only";
  }
  if (normalized === "all" || normalized === "include") {
    return "all";
  }
  return "hide";
}

export async function deadDebtCustomerIds(
  companyId: string,
): Promise<mongoose.Types.ObjectId[]> {
  const rows = await Customer.find({ companyId, isDeadDebt: true })
    .select("_id")
    .lean();
  return rows.map((row) => row._id as mongoose.Types.ObjectId);
}

function hasSpecificCustomerId(query: Record<string, unknown>): boolean {
  const value = query.customerId;
  if (value == null || value === "") return false;
  if (typeof value === "object") return false;
  return true;
}

/**
 * Esconde/mostra dívida morta no dia a dia.
 * - hide: some documentos marcados e clientes marcados (cliente específico na query sempre passa, para cobrança).
 * - only: só documentos marcados ou de clientes marcados.
 */
export function applyDeadDebtCustomerFilter(
  query: Record<string, unknown>,
  mode: DeadDebtMode,
  deadIds: mongoose.Types.ObjectId[],
): void {
  if (mode === "all") return;

  const specificCustomer = hasSpecificCustomerId(query);

  if (mode === "hide") {
    if (specificCustomer) return;
    query.isDeadDebt = { $ne: true };
    if (deadIds.length > 0) {
      query.customerId = { $nin: deadIds };
    }
    return;
  }

  if (mode === "only") {
    const or: Record<string, unknown>[] = [{ isDeadDebt: true }];
    if (deadIds.length > 0) {
      or.push({ customerId: { $in: deadIds } });
    }
    const existingAnd = Array.isArray(query.$and) ? query.$and : [];
    query.$and = [...existingAnd, { $or: or }];
  }
}

export async function syncChargeDeadDebtFromBillings(
  companyId: string,
  chargeId: unknown,
): Promise<void> {
  if (!chargeId) return;
  const charge = await Charge.findOne({ _id: chargeId, companyId });
  if (!charge) return;
  if (charge.status === "paid" || charge.status === "cancelled") {
    if (charge.isDeadDebt) {
      charge.isDeadDebt = false;
      charge.deadDebtAt = undefined;
      await charge.save();
    }
    return;
  }
  const openBillings = await Billing.find({
    _id: { $in: charge.billingIds },
    companyId,
    status: { $nin: ["paid", "cancelled"] },
  }).select("isDeadDebt");
  const allDead =
    openBillings.length > 0 && openBillings.every((billing) => Boolean(billing.isDeadDebt));
  if (Boolean(charge.isDeadDebt) === allDead) return;
  charge.isDeadDebt = allDead;
  charge.deadDebtAt = allDead ? new Date() : undefined;
  await charge.save();
}

export async function setBillingsDeadDebt(
  companyId: string,
  billingIds: mongoose.Types.ObjectId[],
  isDeadDebt: boolean,
): Promise<void> {
  if (billingIds.length === 0) return;
  const now = new Date();
  if (isDeadDebt) {
    await Billing.updateMany(
      {
        _id: { $in: billingIds },
        companyId,
        status: { $nin: ["paid", "cancelled"] },
      },
      { $set: { isDeadDebt: true, deadDebtAt: now } },
    );
    return;
  }
  await Billing.updateMany(
    { _id: { $in: billingIds }, companyId },
    { $set: { isDeadDebt: false }, $unset: { deadDebtAt: 1, deadDebtNote: 1 } },
  );
}
