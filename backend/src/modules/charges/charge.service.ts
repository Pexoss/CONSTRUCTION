import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import PDFDocument from "pdfkit";
import { Billing } from "../billings/billing.model";
import { Charge } from "./charge.model";
import { Invoice } from "../invoices/invoice.model";
import { ICharge } from "./charge.types";
import { financialService } from "../financial/financial.service";
import { transactionService } from "../transactions/transaction.service";
import { formatDateBrNoTimezoneShift } from "../../shared/utils/date-display.util";
import { formatCurrencyBr } from "../../shared/utils/money-display.util";
import { formatCpfCnpjForDisplay } from "../../shared/utils/document.utils";
import { resolveBillingTotal } from "../billings/billing.service";
import { setBillingsDeadDebt } from "../../shared/utils/dead-debt-customers.util";
import { tryCompleteRentalsByIds } from "../rentals/rental-auto-complete.util";
import { IBilling } from "../billings/billing.types";

const DOC_HEADER_BRAND_LINES = [
  "ALUGUE EQUIPAMENTOS PARA CONSTRUÇÃO CIVIL",
  "",
  "AV. GOV. VALADARES, 2586 - JD. SÃO CARLOS,",
  "CEP 37137-254 - ALFENAS - MG",
  "TEL. (35) 9 8843-5154 / (35) 9 99761-2424",
  "",
  "CNPJ 28.408.479/0001-19",
];

const DOC_FOOTER_PIX = "Chave PIX: CNPJ 28.408.479/0001-19";
const DOC_FOOTER_BANK_LINES = [
  "Banco: 756 - Sicoob",
  "Agência: 3125",
  "Conta: 935338-0",
  "Titularidade: Alugue Equipamentos",
];

const RENTAL_TYPE_PT_LABEL: Record<string, string> = {
  daily: "Diário",
  weekly: "Semanal",
  biweekly: "Quinzenal",
  monthly: "Mensal",
};

function resolveInvoiceLogoPath(): string {
  return path.join(__dirname, "../../shared/imagens/alugue.png");
}

function resolveSicoobLogoPath(): string {
  return path.join(__dirname, "../../shared/imagens/sicoob.png");
}

class ChargeService {
  async createCharge(
    companyId: string,
    userId: string,
    data: { billingIds: string[]; dueDate?: Date; notes?: string; totalOverride?: number },
  ): Promise<ICharge> {
    let billingIds = [...new Set(data.billingIds)].map((id) => new mongoose.Types.ObjectId(id));
    let billings = await Billing.find({ _id: { $in: billingIds }, companyId });

    if (billings.length !== billingIds.length) {
      throw new Error("Um ou mais fechamentos não foram encontrados");
    }

    const rentalIds = [
      ...new Set(
        billings
          .map((billing) => (billing.rentalId ? String(billing.rentalId) : ""))
          .filter((id) => id && mongoose.Types.ObjectId.isValid(id)),
      ),
    ];
    if (rentalIds.length > 0) {
      const alreadySelected = new Set(billingIds.map((id) => String(id)));
      const serviceBillings = await Billing.find({
        companyId,
        rentalId: { $in: rentalIds.map((id) => new mongoose.Types.ObjectId(id)) },
        status: { $nin: ["paid", "cancelled"] },
        chargeId: null,
        invoiceId: null,
        "services.0": { $exists: true },
        items: { $size: 0 },
      });
      const eligibleServiceBillings = serviceBillings.filter((billing) => {
        const outstanding = Number(billing.outstandingAmount ?? billing.calculation?.total ?? 0);
        return !alreadySelected.has(String(billing._id)) && outstanding > 0.01;
      });
      if (eligibleServiceBillings.length > 0) {
        billingIds = [
          ...billingIds,
          ...eligibleServiceBillings.map((billing) => billing._id as mongoose.Types.ObjectId),
        ];
        billings = [...billings, ...eligibleServiceBillings];
      }
    }

    await this.releaseStaleChargeInvoiceLinks(companyId, billings);
    billings = await Billing.find({
      _id: { $in: billings.map((billing) => billing._id) },
      companyId,
    });

    const customerId = String(billings[0].customerId);
    for (const bill of billings) {
      if (String(bill.customerId) !== customerId) {
        throw new Error("Todos os fechamentos devem ser do mesmo cliente");
      }
      const outstanding = Number(bill.outstandingAmount ?? bill.calculation?.total ?? 0);
      if (bill.status === "paid" || bill.status === "cancelled" || outstanding <= 0.01) {
        throw new Error("Fechamento não está elegível para cobrança");
      }
      if (bill.chargeId || bill.invoiceId) {
        throw new Error("Fechamento já está em cobrança/fatura e não pode ser reutilizado");
      }
    }

    const total = data.totalOverride ?? billings.reduce((acc, b) => acc + (b.outstandingAmount ?? b.calculation.total), 0);

    const inheritDeadDebt =
      billings.length > 0 && billings.every((billing) => Boolean(billing.isDeadDebt));
    const charge = await Charge.create({
      companyId,
      customerId: billings[0].customerId,
      billingIds,
      dueDate: data.dueDate,
      total,
      outstandingAmount: total,
      notes: data.notes,
      createdBy: userId,
      isDeadDebt: inheritDeadDebt,
      deadDebtAt: inheritDeadDebt ? new Date() : undefined,
    });

    for (const billing of billings) {
      await financialService.attachBillingToCharge(billing._id, charge._id);
    }

    return charge;
  }

  async getCharges(companyId: string) {
    return Charge.find({ companyId })
      .populate("customerId")
      .populate("billingIds")
      .sort({ createdAt: -1 });
  }

  async toggleDeadDebt(
    companyId: string,
    chargeId: string,
    isDeadDebt: boolean,
  ): Promise<ICharge> {
    const charge = await Charge.findOne({ _id: chargeId, companyId });
    if (!charge) {
      throw new Error("Cobrança não encontrada");
    }
    if (charge.status === "paid") {
      throw new Error("Não é possível marcar cobrança paga como dívida morta");
    }
    if (charge.status === "cancelled") {
      throw new Error("Não é possível marcar cobrança cancelada como dívida morta");
    }

    charge.isDeadDebt = isDeadDebt;
    charge.deadDebtAt = isDeadDebt ? new Date() : undefined;
    if (!isDeadDebt) charge.deadDebtNote = undefined;
    await charge.save();
    await setBillingsDeadDebt(companyId, charge.billingIds, isDeadDebt);
    return charge;
  }

  async applyPayment(
    companyId: string,
    chargeId: string,
    userId: string,
    data: {
      amount: number;
      discount?: number;
      paymentMethod?: string;
      notes?: string;
      paidAt?: Date;
      additionalAmount?: number;
      additionalAmountReason?: string;
    },
  ) {
    let charge = await Charge.findOne({ _id: chargeId, companyId });
    if (!charge) {
      throw new Error("Cobrança não encontrada");
    }
    if (charge.status === "cancelled" || charge.status === "paid") {
      throw new Error("Cobrança não permite novas baixas");
    }

    const additionalAmount = Math.max(0, Number(data.additionalAmount || 0));
    if (additionalAmount > 0) {
      await this.applyAdditionalToChargeBillings(
        charge,
        companyId,
        additionalAmount,
        data.additionalAmountReason,
      );
      charge = await Charge.findOne({ _id: chargeId, companyId });
      if (!charge) {
        throw new Error("Cobrança não encontrada");
      }
    }

    const paidAt = data.paidAt || new Date();
    const amount = Number(data.amount || 0);
    const discount = Number(data.discount || 0);
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error("Valor da baixa inválido");
    }
    if (!Number.isFinite(discount) || discount < 0) {
      throw new Error("Valor do desconto inválido");
    }

    const net = Number((amount + discount).toFixed(2));
    if (net <= 0) {
      if (additionalAmount <= 0) {
        throw new Error("Informe um valor de baixa, desconto ou adicional maior que zero");
      }
      return charge;
    }
    const chargeOutstanding = Number(charge.outstandingAmount || 0);
    if (net - chargeOutstanding > 0.01) {
      throw new Error("Valor da baixa/desconto não pode exceder o saldo da cobrança");
    }

    const billings = await Billing.find({
      _id: { $in: charge.billingIds },
      companyId,
      status: { $ne: "cancelled" },
    }).sort({ billingDate: 1, billingNumber: 1, _id: 1 });

    const allocations: Array<{
      billingId: mongoose.Types.ObjectId;
      amount: number;
      discount: number;
    }> = [];
    let remainingNet = net;
    let remainingAmount = amount;
    let remainingDiscount = discount;

    for (const billing of billings) {
      if (remainingNet <= 0.01) break;
      const billingOutstanding = Number(
        billing.outstandingAmount ?? billing.calculation?.total ?? 0,
      );
      if (billingOutstanding <= 0) continue;

      const allocationNet = Number(
        Math.min(remainingNet, billingOutstanding).toFixed(2),
      );
      const amountShare =
        remainingNet <= allocationNet
          ? remainingAmount
          : Number(Math.min(remainingAmount, (allocationNet * amount) / net).toFixed(2));
      const discountShare = Number((allocationNet - amountShare).toFixed(2));

      allocations.push({
        billingId: billing._id,
        amount: amountShare,
        discount: discountShare,
      });

      remainingNet = Number((remainingNet - allocationNet).toFixed(2));
      remainingAmount = Number((remainingAmount - amountShare).toFixed(2));
      remainingDiscount = Number((remainingDiscount - discountShare).toFixed(2));
    }

    if (remainingNet > 0.01) {
      throw new Error("Os fechamentos vinculados não possuem saldo suficiente para a baixa");
    }

    if (remainingAmount > 0.01 || remainingDiscount > 0.01) {
      const lastAllocation = allocations[allocations.length - 1];
      if (lastAllocation) {
        lastAllocation.amount = Number((lastAllocation.amount + remainingAmount).toFixed(2));
        lastAllocation.discount = Number((lastAllocation.discount + remainingDiscount).toFixed(2));
      }
    }

    charge.paidAmount += amount;
    const nextChargeOutstanding = Math.max(0, Number((chargeOutstanding - net).toFixed(2)));
    charge.outstandingAmount = nextChargeOutstanding <= 0.01 ? 0 : nextChargeOutstanding;
    charge.status = charge.outstandingAmount === 0 ? "paid" : "partial";
    charge.payments.push({
      amount,
      discount,
      paidAt,
      paymentMethod: data.paymentMethod,
      notes: data.notes,
      createdBy: new mongoose.Types.ObjectId(userId),
    });
    await charge.save();

    for (const allocation of allocations) {
      await financialService.appendBillingPayment(allocation.billingId, {
        amount: allocation.amount,
        discount: allocation.discount,
        paidAt,
        paymentMethod: data.paymentMethod,
        notes: data.notes,
        origin: "charge",
        originId: String(charge._id),
        createdBy: userId,
      });
    }

    await transactionService.createSystemIncomeFromSettlement(companyId, {
      amount,
      description: `Recebimento da cobrança ${charge.chargeNumber}`,
      dueDate: charge.dueDate,
      paidDate: paidAt,
      relatedTo: { type: "other", id: new mongoose.Types.ObjectId(chargeId) },
      paymentMethod: data.paymentMethod,
    }, userId);

    await tryCompleteRentalsByIds(
      companyId,
      billings.map((billing) => billing.rentalId),
    );

    return charge;
  }

  /**
   * Estorna a última baixa da cobrança (somente admin).
   * Reabre saldo da cobrança/fechamentos e cancela o lançamento financeiro correspondente.
   */
  async reverseLastPayment(
    companyId: string,
    chargeId: string,
    isAdmin: boolean,
  ): Promise<ICharge> {
    if (!isAdmin) {
      throw new Error("Apenas administrador pode estornar baixa de cobrança");
    }

    const charge = await Charge.findOne({ _id: chargeId, companyId });
    if (!charge) {
      throw new Error("Cobrança não encontrada");
    }
    if (charge.status === "cancelled") {
      throw new Error("Cobrança cancelada não permite estorno de baixa");
    }
    if (!charge.payments?.length || Number(charge.paidAmount || 0) <= 0) {
      throw new Error("Não há baixa registrada para estornar");
    }

    const payment = charge.payments[charge.payments.length - 1];
    const amount = Number(payment.amount || 0);
    const discount = Number(payment.discount || 0);
    const net = Number((amount + discount).toFixed(2));
    if (net <= 0.01) {
      throw new Error("Baixa inválida para estorno");
    }

    await financialService.reverseBillingPaymentsFromCharge(
      charge.billingIds || [],
      String(charge._id),
      {
        amount,
        discount,
        paidAt: payment.paidAt,
      },
    );

    charge.payments.pop();
    charge.paidAmount = Math.max(
      0,
      Number((Number(charge.paidAmount || 0) - amount).toFixed(2)),
    );
    charge.outstandingAmount = Number(
      (Number(charge.outstandingAmount || 0) + net).toFixed(2),
    );
    if (charge.outstandingAmount > Number(charge.total || 0)) {
      charge.outstandingAmount = Number(charge.total || 0);
    }
    charge.status =
      charge.paidAmount <= 0.01
        ? "pending"
        : charge.outstandingAmount <= 0.01
          ? "paid"
          : "partial";
    if (charge.paidAmount <= 0.01) {
      charge.paidAmount = 0;
    }
    await charge.save();

    await transactionService.cancelSettlementIncomeForChargePayment(
      companyId,
      chargeId,
      { amount, paidAt: payment.paidAt },
    );

    return charge;
  }

  private async applyAdditionalToChargeBillings(
    charge: ICharge,
    companyId: string,
    additionalAmount: number,
    additionalAmountReason?: string,
  ): Promise<void> {
    const billings = await Billing.find({
      _id: { $in: charge.billingIds },
      companyId,
      status: { $nin: ["paid", "cancelled"] },
    }).sort({ billingDate: 1, billingNumber: 1, _id: 1 });

    const target = billings.find((billing) => {
      const outstanding = Number(
        billing.outstandingAmount ?? billing.calculation?.total ?? 0,
      );
      return outstanding > 0.01;
    });
    if (!target) {
      throw new Error("Nenhum fechamento em aberto para aplicar valor adicional");
    }

    if (!target.calculation) {
      throw new Error("Fechamento sem cálculo para aplicar valor adicional");
    }

    const currentAdditional = Number(target.calculation.additionalAmount || 0);
    target.calculation.additionalAmount = Number(
      (currentAdditional + additionalAmount).toFixed(2),
    );
    if (additionalAmountReason?.trim()) {
      const previousReason = target.calculation.additionalAmountReason?.trim();
      target.calculation.additionalAmountReason = previousReason
        ? `${previousReason}; ${additionalAmountReason.trim()}`
        : additionalAmountReason.trim();
    }

    const paidAmount = Math.max(
      0,
      (target.calculation.total || 0) -
        (target.outstandingAmount ?? target.calculation.total ?? 0),
    );
    target.calculation.total = resolveBillingTotal(target.calculation);
    target.outstandingAmount = Math.max(0, target.calculation.total - paidAmount);
    await target.save();

    const related = await Billing.find({ _id: { $in: charge.billingIds }, companyId });
    const totalCharge =
      related.reduce(
        (acc, billing) =>
          acc + Number(billing.outstandingAmount ?? billing.calculation?.total ?? 0),
        0,
      ) + Number(charge.paidAmount || 0);
    charge.total = Number(totalCharge.toFixed(2));
    charge.outstandingAmount = Math.max(0, charge.total - charge.paidAmount);
    charge.status =
      charge.outstandingAmount === 0
        ? "paid"
        : charge.paidAmount > 0
          ? "partial"
          : "pending";
    await charge.save();
  }

  private async releaseStaleChargeInvoiceLinks(
    companyId: string,
    billings: IBilling[],
  ): Promise<void> {
    const staleIds: Array<mongoose.Types.ObjectId | string> = [];
    for (const bill of billings) {
      let stale = false;
      if (bill.chargeId) {
        const linkedCharge = await Charge.findOne({
          _id: bill.chargeId,
          companyId,
        }).select("status");
        if (!linkedCharge || linkedCharge.status === "cancelled") {
          stale = true;
        }
      }
      if (bill.invoiceId) {
        const linkedInvoice = await Invoice.findOne({
          _id: bill.invoiceId,
          companyId,
        }).select("status");
        if (!linkedInvoice || linkedInvoice.status === "cancelled") {
          stale = true;
        }
      }
      if (stale) {
        staleIds.push(bill._id);
      }
    }
    if (staleIds.length) {
      await financialService.releaseBillingsFromCharge(
        companyId,
        "unused",
        staleIds,
        { idsOnly: true },
      );
    }
  }

  async cancelCharge(companyId: string, chargeId: string, isAdmin: boolean) {
    if (!isAdmin) {
      throw new Error("Apenas administrador pode cancelar cobrança");
    }

    const charge = await Charge.findOne({ _id: chargeId, companyId });
    if (!charge) throw new Error("Cobrança não encontrada");
    if (charge.status === "paid") throw new Error("Não é possível cancelar cobrança paga");

    charge.status = "cancelled";
    await charge.save();

    const billingIds = charge.billingIds || [];
    await financialService.releaseBillingsFromCharge(
      companyId,
      charge._id,
      billingIds,
    );

    await Invoice.updateMany(
      {
        companyId,
        status: { $nin: ["paid", "cancelled"] },
        $or: [
          { chargeIds: charge._id },
          ...(billingIds.length ? [{ billingIds: { $in: billingIds } }] : []),
        ],
      },
      { $set: { status: "cancelled" } },
    );

    return charge;
  }

  async updateCharge(
    companyId: string,
    chargeId: string,
    data: { dueDate?: Date; notes?: string; total?: number; billingIds?: string[] }
  ) {
    const charge = await Charge.findOne({ _id: chargeId, companyId });
    if (!charge) throw new Error("Cobrança não encontrada");
    if (charge.status === "paid" || charge.status === "cancelled") {
      throw new Error("Não é possível editar cobrança paga ou cancelada");
    }

    if (data.billingIds) {
      const nextBillingIds = [...new Set(data.billingIds)].map(
        (id) => new mongoose.Types.ObjectId(id),
      );
      const currentIds = new Set((charge.billingIds || []).map((id) => String(id)));
      const nextIds = new Set(nextBillingIds.map((id) => String(id)));
      const removedIds = [...currentIds].filter((id) => !nextIds.has(id));
      const addedIds = [...nextIds].filter((id) => !currentIds.has(id));
      const billingSetChanged = removedIds.length > 0 || addedIds.length > 0;

      if (billingSetChanged) {
        if (charge.paidAmount > 0) {
          throw new Error(
            "Não é possível alterar fechamentos de cobrança com baixa já registrada",
          );
        }

        const billings = await Billing.find({ _id: { $in: nextBillingIds }, companyId });
        if (billings.length !== nextBillingIds.length) {
          throw new Error("Um ou mais fechamentos não foram encontrados");
        }

        const customerId = String(charge.customerId);
        for (const bill of billings) {
          if (String(bill.customerId) !== customerId) {
            throw new Error("Todos os fechamentos devem ser do mesmo cliente da cobrança");
          }
          const billChargeId = bill.chargeId ? String(bill.chargeId) : "";
          const outstanding = Number(bill.outstandingAmount ?? bill.calculation?.total ?? 0);
          if (bill.status === "paid" || bill.status === "cancelled" || outstanding <= 0.01) {
            throw new Error("Fechamento não está elegível para cobrança");
          }
          if ((billChargeId && billChargeId !== String(charge._id)) || bill.invoiceId) {
            throw new Error(
              "Fechamento já pertence a outra cobrança/fatura e não pode ser reutilizado",
            );
          }
        }

        if (removedIds.length > 0) {
          await financialService.releaseBillingsFromCharge(
            companyId,
            charge._id,
            removedIds,
            { idsOnly: true },
          );
        }

        for (const addedId of addedIds) {
          await financialService.attachBillingToCharge(addedId, charge._id);
        }

        charge.billingIds = nextBillingIds as any;

        const recalculatedTotal = Number(
          billings
            .reduce(
              (acc, b) => acc + Number(b.outstandingAmount ?? b.calculation?.total ?? 0),
              0,
            )
            .toFixed(2),
        );
        charge.total = recalculatedTotal;
      } else if (typeof data.total === "number" && data.total >= charge.paidAmount) {
        charge.total = data.total;
      }
    }

    if (data.dueDate) charge.dueDate = data.dueDate;
    if (typeof data.notes === "string") charge.notes = data.notes;
    /** Ajuste de total manual sem mexer nos fechamentos. */
    if (!data.billingIds && typeof data.total === "number" && data.total >= charge.paidAmount) {
      charge.total = data.total;
    }

    charge.outstandingAmount = Math.max(0, Number((charge.total - charge.paidAmount).toFixed(2)));
    charge.status =
      charge.outstandingAmount === 0 ? "paid" : charge.paidAmount > 0 ? "partial" : "pending";
    await charge.save();
    return charge;
  }

  async generateChargePDF(companyId: string, chargeId: string): Promise<Buffer> {
    const charge = await Charge.findOne({ _id: chargeId, companyId })
      .populate("customerId")
      .populate({
        path: "billingIds",
        populate: [{ path: "items.itemId" }],
      });
    if (!charge) throw new Error("Cobrança não encontrada");

    const customer: any = charge.customerId;
    const billings: any[] = charge.billingIds as any[];

    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 36, size: "A4" });
      const chunks: Buffer[] = [];
      doc.on("data", (c) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      const pageW = 595 - 72;
      const left = 36;
      const right = left + pageW;
      const headerTop = 36;
      const logoPath = resolveInvoiceLogoPath();
      const colLeftW = 102;
      const colCenterX = left + colLeftW + 8;
      const colCenterW = 218;
      const colRightX = colCenterX + colCenterW + 12;
      const colRightW = Math.max(120, right - colRightX);

      let yAfterHeader = headerTop;
      let logoBottom = headerTop;
      if (fs.existsSync(logoPath)) {
        try {
          doc.image(logoPath, left, headerTop, { width: 95 });
          logoBottom = headerTop + 72;
        } catch {
          logoBottom = headerTop + 4;
        }
      }

      let cy = headerTop;
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#000000");
      doc.text(DOC_HEADER_BRAND_LINES[0], colCenterX, cy, {
        width: colCenterW,
        align: "center",
      });
      cy = doc.y + 3;
      doc.font("Helvetica").fontSize(7.5).fillColor("#333333");
      for (let i = 1; i < DOC_HEADER_BRAND_LINES.length; i++) {
        const line = DOC_HEADER_BRAND_LINES[i];
        doc.text(line, colCenterX, cy, { width: colCenterW, align: "center" });
        cy = doc.y + (line === "" ? 2 : 3);
      }
      doc.fillColor("#000000");
      const yCenterBottom = cy;

      let ry = headerTop;
      doc.font("Helvetica-Bold").fontSize(12).text("DEMONSTRATIVO DE VALORES", colRightX, ry, {
        width: colRightW,
        align: "right",
      });
      ry = doc.y + 6;
      doc.font("Helvetica").fontSize(9);
      doc.text(`Número da Cobrança: ${charge.chargeNumber}`, colRightX, ry, {
        width: colRightW,
        align: "right",
      });
      ry = doc.y + 5;
      doc.text(
        `Emissão: ${new Date(charge.createdAt || new Date()).toLocaleDateString("pt-BR")}`,
        colRightX,
        ry,
        { width: colRightW, align: "right" },
      );
      ry = doc.y + 5;
      doc.text(
        `Vencimento: ${charge.dueDate ? formatDateBrNoTimezoneShift(charge.dueDate) : "-"}`,
        colRightX,
        ry,
        { width: colRightW, align: "right" },
      );
      const yRightBottom = doc.y + 4;

      yAfterHeader = Math.max(logoBottom, yCenterBottom, yRightBottom) + 10;
      let y = yAfterHeader;

      doc.moveTo(left, y).lineTo(right, y).stroke();
      y += 10;

      doc.font("Helvetica-Bold").fontSize(10).text("DESTINATÁRIO", left, y);
      y += 12;
      doc.font("Helvetica").fontSize(8.5);
      doc.text(`Nome: ${customer?.name || "-"}`, left, y);
      y += 11;
      if (customer?.cpfCnpj) {
        doc.text(`CNPJ / CPF: ${formatCpfCnpjForDisplay(customer.cpfCnpj)}`, left, y);
        y += 11;
      }
      if (customer?.phone) {
        doc.text(`Telefone: ${customer.phone}`, left, y);
        y += 11;
      }
      y += 10;

      doc.moveTo(left, y).lineTo(right, y).stroke();
      y += 8;

      const colDesc = left;
      const colPeriod = left + 200;
      const colType = left + 330;
      const colQ = left + 390;
      const colTot = left + 450;
      const descW = 190;

      doc.font("Helvetica-Bold").fontSize(8);
      doc.text("DESCRIÇÃO", colDesc, y);
      doc.text("PERÍODO", colPeriod, y);
      doc.text("TIPO", colType, y);
      doc.text("QTD", colQ, y);
      doc.text("V. TOTAL", colTot, y, { width: 70, align: "right" });
      y += 14;
      doc.font("Helvetica").fontSize(7.5);

      for (const bill of billings) {
        const period = `${formatDateBrNoTimezoneShift(bill.periodStart)} a ${formatDateBrNoTimezoneShift(bill.periodEnd)}`;
        for (const item of bill.items || []) {
          const itemName = item.itemId?.name || "Item";
          const rowH = Math.max(14, doc.heightOfString(itemName, { width: descW }) + 2);
          if (y + rowH > 760) {
            doc.addPage();
            y = 36;
          }
          doc.text(itemName, colDesc, y, { width: descW });
          doc.text(period, colPeriod, y, { width: 120 });
          const rentalTypeLabel = RENTAL_TYPE_PT_LABEL[String(bill.rentalType || "")] || String(bill.rentalType || "-");
          doc.text(rentalTypeLabel, colType, y, { width: 55 });
          doc.text(String(item.quantity || 1), colQ, y, { width: 35 });
          doc.text(formatCurrencyBr(item.subtotal), colTot, y, { width: 70, align: "right" });
          y += rowH;
          if (y > 760) {
            doc.addPage();
            y = 36;
          }
        }

        for (const service of bill.services || []) {
          const serviceName = service.description || "Serviço";
          const rowH = Math.max(14, doc.heightOfString(serviceName, { width: descW }) + 2);
          if (y + rowH > 760) {
            doc.addPage();
            y = 36;
          }
          doc.text(serviceName, colDesc, y, { width: descW });
          doc.text(period, colPeriod, y, { width: 120 });
          doc.text("Serviço", colType, y, { width: 55 });
          doc.text(String(service.quantity || 1), colQ, y, { width: 35 });
          doc.text(formatCurrencyBr(service.subtotal ?? 0), colTot, y, {
            width: 70,
            align: "right",
          });
          y += rowH;
          if (y > 760) {
            doc.addPage();
            y = 36;
          }
        }
      }

      y += 8;
      doc.moveTo(left, y).lineTo(right, y).stroke();
      y += 10;

      doc.font("Helvetica").fontSize(8.5);
      doc.text("Valor Total:", colDesc, y, { width: colTot - colDesc - 8, align: "right" });
      doc.text(formatCurrencyBr(charge.total), colTot, y, { width: 70, align: "right" });
      y += 12;
      doc.text("Saldo em Aberto:", colDesc, y, { width: colTot - colDesc - 8, align: "right" });
      doc.text(formatCurrencyBr(charge.outstandingAmount), colTot, y, { width: 70, align: "right" });

      y += 16;
      const sicoobPath = resolveSicoobLogoPath();
      if (fs.existsSync(sicoobPath)) {
        try {
          doc.image(sicoobPath, left, y, { width: 72 });
        } catch {}
      }
      doc.font("Helvetica-Bold").fontSize(8).text("Forma de Pagamento", left + 85, y);
      doc.font("Helvetica").fontSize(8);
      doc.text(DOC_FOOTER_PIX, left + 85, y + 12, { width: 210 });
      let by = y + 12;
      for (const line of DOC_FOOTER_BANK_LINES) {
        doc.text(line, right - 170, by, { width: 170 });
        by = doc.y + 2;
      }

      doc.end();
    });
  }
}

export const chargeService = new ChargeService();

