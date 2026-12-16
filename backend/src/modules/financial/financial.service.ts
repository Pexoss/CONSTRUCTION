import mongoose from "mongoose";
import { Billing } from "../billings/billing.model";
import { FinancialPaymentEntry, FinancialStage } from "./financial.types";
import { Charge } from "../charges/charge.model";
import { Invoice } from "../invoices/invoice.model";
import { mergeInvoiceIssuerFilter } from "../invoices/invoiceIssuerQuery.util";
import {
  applyDeadDebtCustomerFilter,
  deadDebtCustomerIds,
  parseDeadDebtMode,
  type DeadDebtMode,
} from "../../shared/utils/dead-debt-customers.util";

class FinancialService {
  async moveBillingStage(billingId: mongoose.Types.ObjectId | string, stage: FinancialStage) {
    await Billing.updateOne({ _id: billingId }, { $set: { financialStage: stage } });
  }

  async attachBillingToCharge(
    billingId: mongoose.Types.ObjectId | string,
    chargeId: mongoose.Types.ObjectId | string,
  ) {
    await Billing.updateOne(
      { _id: billingId },
      {
        $set: {
          chargeId,
          financialStage: "charge",
          governance: "charge",
        },
      },
    );
  }

  /**
   * Devolve fechamentos em aberto à fila de cobrança após cancelar a cobrança.
   * Limpa chargeId/invoiceId (inclusive null residual) para poderem entrar em outra cobrança.
   */
  async releaseBillingsFromCharge(
    companyId: string,
    chargeId: mongoose.Types.ObjectId | string,
    billingIds: Array<mongoose.Types.ObjectId | string> = [],
    options?: { idsOnly?: boolean },
  ): Promise<void> {
    const ids = (billingIds || [])
      .map((id) => {
        if (id && typeof id === "object" && "_id" in id) {
          return (id as { _id: mongoose.Types.ObjectId })._id;
        }
        return id;
      })
      .filter(Boolean);
    const or: Record<string, unknown>[] = [];
    if (!options?.idsOnly) {
      or.push({ chargeId });
    }
    if (ids.length) {
      or.push({ _id: { $in: ids } });
    }
    if (!or.length) {
      return;
    }
    await Billing.updateMany(
      {
        companyId,
        status: { $ne: "paid" },
        $or: or,
      },
      {
        $unset: { chargeId: "", invoiceId: "" },
        $set: { financialStage: "pending", governance: "charge" },
      },
    );
  }

  async attachBillingToInvoice(
    billingId: mongoose.Types.ObjectId | string,
    invoiceId: mongoose.Types.ObjectId | string,
  ) {
    await Billing.updateOne(
      { _id: billingId },
      {
        $set: {
          invoiceId,
          financialStage: "invoiced",
          governance: "invoice",
        },
      },
    );
  }

  async appendBillingPayment(billingId: mongoose.Types.ObjectId | string, entry: FinancialPaymentEntry) {
    const billing = await Billing.findById(billingId);
    if (!billing) {
      return;
    }

    const amount = Number(entry.amount || 0);
    const discount = Number(entry.discount || 0);
    const settlement = Number((amount + discount).toFixed(2));
    if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(discount) || discount < 0) {
      throw new Error("Valores de baixa inválidos");
    }
    if (settlement <= 0) {
      return;
    }

    const currentOutstanding = Number(billing.outstandingAmount ?? billing.calculation.total ?? 0);
    if (settlement - currentOutstanding > 0.01) {
      throw new Error("Valor de baixa + desconto não pode ser maior que o saldo em aberto");
    }

    const calculatedOutstanding = Math.max(0, Number((currentOutstanding - settlement).toFixed(2)));
    const nextOutstanding = calculatedOutstanding <= 0.01 ? 0 : calculatedOutstanding;
    const nextStage: FinancialStage = nextOutstanding === 0 ? "paid" : "charge";

    billing.outstandingAmount = nextOutstanding;
    billing.paymentHistory = [...(billing.paymentHistory || []), {
      ...entry,
      amount,
      discount,
    }];
    billing.financialStage = nextStage;
    if (nextOutstanding === 0) {
      billing.status = "paid";
      billing.paymentDate = entry.paidAt;
      if (entry.paymentMethod) billing.paymentMethod = entry.paymentMethod;
    }
    await billing.save();
  }

  /**
   * Remove baixas de cobrança nos fechamentos (ex.: estorno da última baixa).
   * Restaura saldo e reabre fechamento quitado.
   */
  async reverseBillingPaymentsFromCharge(
    billingIds: Array<mongoose.Types.ObjectId | string>,
    chargeId: string,
    payment: { amount: number; discount?: number; paidAt: Date },
  ): Promise<void> {
    const chargeIdStr = String(chargeId);
    const paidAtMs = new Date(payment.paidAt).getTime();
    const expectedNet = Number(
      (Number(payment.amount || 0) + Number(payment.discount || 0)).toFixed(2),
    );
    let reversedNet = 0;

    for (const billingId of billingIds) {
      const billing = await Billing.findById(billingId);
      if (!billing) continue;

      const history = [...(billing.paymentHistory || [])];
      const keep: typeof history = [];
      let restored = 0;

      for (const entry of history) {
        const sameOrigin =
          entry.origin === "charge" && String(entry.originId) === chargeIdStr;
        const sameMoment =
          Math.abs(new Date(entry.paidAt).getTime() - paidAtMs) < 2_000;
        if (sameOrigin && sameMoment) {
          restored = Number(
            (
              restored +
              Number(entry.amount || 0) +
              Number(entry.discount || 0)
            ).toFixed(2),
          );
          continue;
        }
        keep.push(entry);
      }

      if (restored <= 0.01) {
        continue;
      }

      billing.paymentHistory = keep;
      const currentOutstanding = Number(
        billing.outstandingAmount ?? billing.calculation?.total ?? 0,
      );
      const nextOutstanding = Number((currentOutstanding + restored).toFixed(2));
      const total = Number(billing.calculation?.total ?? 0);
      billing.outstandingAmount = Math.min(nextOutstanding, total > 0 ? total : nextOutstanding);
      if (billing.outstandingAmount > 0.01) {
        billing.status = billing.status === "cancelled" ? billing.status : "approved";
        billing.financialStage = "charge";
        billing.paymentDate = undefined;
      }
      await billing.save();
      reversedNet = Number((reversedNet + restored).toFixed(2));
    }

    if (Math.abs(reversedNet - expectedNet) > 0.05) {
      throw new Error(
        "Não foi possível localizar nos fechamentos o valor completo da baixa a estornar.",
      );
    }
  }

  async getUnifiedBoard(
    companyId: string,
    filters: {
      customerId?: string;
      status?: string;
      startDate?: Date;
      endDate?: Date;
      billingIssuerId?: string;
      deadDebt?: DeadDebtMode | string;
    },
  ) {
    const billingQuery: any = { companyId };
    if (filters.customerId) billingQuery.customerId = filters.customerId;
    if (filters.status) billingQuery.financialStage = filters.status;
    if (filters.startDate || filters.endDate) {
      billingQuery.billingDate = {};
      if (filters.startDate) billingQuery.billingDate.$gte = filters.startDate;
      if (filters.endDate) billingQuery.billingDate.$lte = filters.endDate;
    }

    const invoiceQuery: Record<string, unknown> = { companyId };
    if (filters.customerId) invoiceQuery.customerId = filters.customerId;
    mergeInvoiceIssuerFilter(invoiceQuery, filters.billingIssuerId);

    const deadDebtMode = parseDeadDebtMode(filters.deadDebt);
    const deadIds = await deadDebtCustomerIds(companyId);
    applyDeadDebtCustomerFilter(billingQuery, deadDebtMode, deadIds);
    const chargeQuery: Record<string, unknown> = { companyId };
    if (filters.customerId) chargeQuery.customerId = filters.customerId;
    applyDeadDebtCustomerFilter(chargeQuery, deadDebtMode, deadIds);
    applyDeadDebtCustomerFilter(invoiceQuery, deadDebtMode, deadIds);

    const [billings, charges, invoices] = await Promise.all([
      Billing.find(billingQuery)
        .populate("customerId", "name phone responsibles isDeadDebt")
        .populate("items.itemId", "name")
        .populate("rentalId", "workAddress rentalNumber")
        .sort({ billingDate: -1 }),
      Charge.find(chargeQuery)
        .populate("customerId", "name phone responsibles isDeadDebt")
        .populate({
          path: "billingIds",
          populate: [
            { path: "items.itemId", select: "name" },
            {
              path: "rentalId",
              select:
                "workAddress rentalNumber financialResponsibleContact workResponsibleContact",
            },
          ],
        })
        .sort({ createdAt: -1 }),
      Invoice.find(invoiceQuery)
        .populate("customerId", "name phone responsibles isDeadDebt")
        .populate({
          path: "billingIds",
          populate: [
            { path: "items.itemId", select: "name" },
            {
              path: "rentalId",
              select:
                "workAddress rentalNumber financialResponsibleContact workResponsibleContact",
            },
          ],
        })
        .sort({ issueDate: -1 }),
    ]);

    return {
      billings,
      charges,
      invoices,
    };
  }

  async getDashboard(companyId: string) {
    const hideDead: Record<string, unknown> = { companyId };
    applyDeadDebtCustomerFilter(
      hideDead,
      "hide",
      await deadDebtCustomerIds(companyId),
    );
    const [billings, charges, invoices] = await Promise.all([
      Billing.find(hideDead).populate("customerId").populate("items.itemId"),
      Charge.find(hideDead).populate("customerId"),
      Invoice.find(hideDead),
    ]);

    const byCustomer = new Map<string, { customerName: string; pending: number; overdue: number; paid: number }>();
    for (const bill of billings) {
      const customerKey = String((bill.customerId as any)?._id || bill.customerId);
      if (!byCustomer.has(customerKey)) {
        byCustomer.set(customerKey, {
          customerName: (bill.customerId as any)?.name || "Cliente",
          pending: 0,
          overdue: 0,
          paid: 0,
        });
      }
      const row = byCustomer.get(customerKey)!;
      const outstanding = bill.outstandingAmount ?? bill.calculation.total;
      if (bill.status === "paid") row.paid += bill.calculation.total;
      else row.pending += outstanding;
      if (bill.periodEnd < new Date() && bill.status !== "paid" && bill.status !== "cancelled") row.overdue += outstanding;
    }

    const revenueByItem = new Map<string, number>();
    for (const bill of billings) {
      if (bill.status !== "paid") continue;
      for (const it of bill.items || []) {
        const key = (it as any).itemId?.name || "Item";
        revenueByItem.set(key, (revenueByItem.get(key) || 0) + Number(it.subtotal || 0));
      }
    }

    const last12Months = Array.from({ length: 12 }).map((_, idx) => {
      const d = new Date();
      d.setMonth(d.getMonth() - (11 - idx));
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      return { month: key, paid: 0, invoiced: 0 };
    });
    for (const invoice of invoices) {
      const dt = new Date(invoice.issueDate);
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
      const bucket = last12Months.find((m) => m.month === key);
      if (bucket) {
        bucket.invoiced += invoice.total;
        if (invoice.status === "paid") bucket.paid += invoice.total;
      }
    }

    return {
      byCustomer: [...byCustomer.values()],
      byItem: [...revenueByItem.entries()].map(([item, total]) => ({ item, total })),
      temporal: last12Months,
      totals: {
        pending: charges.reduce((acc, c) => acc + c.outstandingAmount, 0),
        paid: charges.reduce((acc, c) => acc + c.paidAmount, 0),
      },
    };
  }
}

export const financialService = new FinancialService();

