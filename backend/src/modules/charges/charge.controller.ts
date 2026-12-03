import { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { chargeService } from "./charge.service";
import { parseCalendarDate } from "../../shared/utils/date-display.util";

const createChargeSchema = z.object({
  billingIds: z.array(z.string()).min(1),
  dueDate: z.coerce.date().optional(),
  notes: z.string().optional(),
  totalOverride: z.number().nonnegative().optional(),
});

const paymentSchema = z
  .object({
    amount: z.number().nonnegative(),
    discount: z.number().nonnegative().optional(),
    paymentMethod: z.string().optional(),
    notes: z.string().optional(),
    paidAt: z.coerce.date().optional(),
    additionalAmount: z.number().nonnegative().optional(),
    additionalAmountReason: z.string().optional(),
  })
  .refine(
    (data) =>
      (data.amount || 0) + (data.discount || 0) > 0 || (data.additionalAmount || 0) > 0,
    { message: "Informe um valor de baixa, desconto ou adicional maior que zero" },
  );

const updateChargeSchema = z.object({
  dueDate: z.coerce.date().optional(),
  notes: z.string().optional(),
  total: z.number().nonnegative().optional(),
  billingIds: z.array(z.string()).min(1).optional(),
});

function resolveDueDateFromBody(
  raw: unknown,
  parsed?: Date,
): Date | undefined {
  if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    return parseCalendarDate(raw.trim());
  }
  return parsed;
}

class ChargeController {
  async create(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const userId = req.user!._id.toString();
      const payload = createChargeSchema.parse(req.body);
      const charge = await chargeService.createCharge(companyId, userId, {
        ...payload,
        dueDate: resolveDueDateFromBody(req.body.dueDate, payload.dueDate),
      });
      res.status(201).json({ success: true, data: charge });
    } catch (error) {
      next(error);
    }
  }

  async list(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const charges = await chargeService.getCharges(companyId);
      res.json({ success: true, data: charges });
    } catch (error) {
      next(error);
    }
  }

  async applyPayment(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const userId = req.user!._id.toString();
      const data = paymentSchema.parse(req.body);
      const paidAt = resolveDueDateFromBody(req.body.paidAt, data.paidAt);
      const charge = await chargeService.applyPayment(companyId, req.params.id, userId, {
        ...data,
        paidAt,
      });
      res.json({ success: true, data: charge });
    } catch (error) {
      next(error);
    }
  }

  async reverseLastPayment(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const role = req.user?.role;
      const isAdmin = role === "admin" || role === "superadmin";
      const charge = await chargeService.reverseLastPayment(
        companyId,
        req.params.id,
        isAdmin,
      );
      res.json({
        success: true,
        message: "Última baixa estornada com sucesso.",
        data: charge,
      });
    } catch (error) {
      next(error);
    }
  }

  async cancel(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const role = req.user?.role;
      const isAdmin = role === "admin" || role === "superadmin";
      const charge = await chargeService.cancelCharge(companyId, req.params.id, isAdmin);
      res.json({ success: true, data: charge });
    } catch (error) {
      next(error);
    }
  }

  async pdf(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const pdf = await chargeService.generateChargePDF(companyId, req.params.id);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename=charge-${req.params.id}.pdf`);
      res.send(pdf);
    } catch (error) {
      next(error);
    }
  }

  async update(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const data = updateChargeSchema.parse(req.body);
      const charge = await chargeService.updateCharge(companyId, req.params.id, {
        ...data,
        dueDate: resolveDueDateFromBody(req.body.dueDate, data.dueDate),
      });
      res.json({ success: true, data: charge });
    } catch (error) {
      next(error);
    }
  }

  async toggleDeadDebt(req: Request, res: Response, next: NextFunction) {
    try {
      const companyId = req.companyId!;
      const isDeadDebt = req.body?.isDeadDebt;
      if (typeof isDeadDebt !== "boolean") {
        res.status(400).json({ success: false, message: "isDeadDebt must be a boolean" });
        return;
      }
      const charge = await chargeService.toggleDeadDebt(companyId, req.params.id, isDeadDebt);
      res.json({
        success: true,
        data: charge,
        message: isDeadDebt
          ? "Cobrança marcada como dívida morta"
          : "Cobrança reativada no dia a dia",
      });
    } catch (error) {
      next(error);
    }
  }
}

export const chargeController = new ChargeController();

