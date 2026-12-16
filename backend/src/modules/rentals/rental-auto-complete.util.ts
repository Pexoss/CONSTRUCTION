import mongoose from "mongoose";
import { Billing } from "../billings/billing.model";
import { Charge } from "../charges/charge.model";
import { Rental } from "./rental.model";
import { IRental } from "./rental.types";

export function rentalHasAllItemsReturned(rental: IRental): boolean {
  return (
    Boolean(rental.items?.length) &&
    rental.items.every((item) => Boolean(item.returnActual))
  );
}

export async function rentalFinancialsAreSettled(
  companyId: string,
  rentalId: string,
): Promise<boolean> {
  const billings = await Billing.find({
    companyId,
    rentalId,
    status: { $nin: ["cancelled", "draft"] },
  }).select("status outstandingAmount calculation");

  const unpaidBilling = billings.find((billing) => {
    if (billing.status === "paid") return false;
    const outstanding = Number(
      billing.outstandingAmount ?? billing.calculation?.total ?? 0,
    );
    return outstanding > 0.01;
  });
  if (unpaidBilling) {
    return false;
  }

  const billingIds = billings.map((billing) => billing._id);
  if (!billingIds.length) {
    return true;
  }

  const openCharge = await Charge.findOne({
    companyId,
    billingIds: { $in: billingIds },
    status: { $nin: ["cancelled", "paid"] },
    outstandingAmount: { $gt: 0.01 },
  }).select("_id");
  return !openCharge;
}

/**
 * Finaliza sozinho quando todos os itens foram devolvidos e não há
 * fechamento/cobrança em aberto. Caso contrário, só marca pronto para fechar.
 */
export async function tryCompleteRentalIfReturnedAndSettled(
  companyId: string,
  rentalId: string,
): Promise<IRental | null> {
  const rental = await Rental.findOne({ _id: rentalId, companyId });
  if (!rental) {
    return null;
  }
  if (rental.status === "completed" || rental.status === "cancelled") {
    return rental;
  }
  if (!rentalHasAllItemsReturned(rental)) {
    return rental;
  }

  const settled = await rentalFinancialsAreSettled(companyId, rentalId);
  if (!settled) {
    if (rental.status !== "ready_to_close") {
      rental.status = "ready_to_close";
      await rental.save();
    }
    return rental;
  }

  // Sempre passa por ready_to_close para não devolver estoque de novo
  // (itens já voltaram em closeRentalItem / returnRentalItems).
  if (rental.status !== "ready_to_close") {
    rental.status = "ready_to_close";
    await rental.save();
  }

  rental.status = "completed";
  rental.dates.returnActual = rental.dates.returnActual || new Date();
  rental.pricing.total = Math.max(0, rental.pricing.total || 0);
  await rental.save();
  return rental;
}

export async function tryCompleteRentalsByIds(
  companyId: string,
  rentalIds: Array<string | mongoose.Types.ObjectId | null | undefined>,
): Promise<void> {
  const unique = [
    ...new Set(
      rentalIds
        .map((id) => {
          if (id == null) return "";
          if (typeof id === "object" && "_id" in (id as object)) {
            return String((id as { _id: unknown })._id);
          }
          return String(id);
        })
        .filter(Boolean),
    ),
  ];
  for (const rentalId of unique) {
    await tryCompleteRentalIfReturnedAndSettled(companyId, rentalId);
  }
}
