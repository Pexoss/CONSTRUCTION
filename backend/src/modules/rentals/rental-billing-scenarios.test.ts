import { describe, it, expect } from "vitest";
import {
  calculateBillingPeriod,
  calculateRentalLineAmount,
  periodRateFromInventory,
  registeredPeriodRateFromInventory,
} from "../billings/billing.service";
import {
  simulateNonDailyPeriodicClosures,
  simulateAdvancePeriodicClosures,
  formatYmdLocal,
} from "./rental-billing-simulation";
import { unpaidReturnChargeWindow } from "../../shared/utils/rental-period.util";
import {
  rentalLineKeyFamily,
  rentalLineKeysShareSegment,
} from "../../shared/utils/rental-line-key.util";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const dt = (y: number, m: number, day: number, h: number, min: number) =>
  new Date(y, m - 1, day, h, min, 0, 0);

describe("rental billing — cálculo único (billing.service)", () => {
  it("periodRateFromInventory: valor quinzenal cadastrado prevalece sobre derivação semanal/mensal", () => {
    expect(
      periodRateFromInventory(
        { monthlyRate: 168, weeklyRate: 39.2, biweeklyRate: 13 },
        "biweekly",
      ).rate,
    ).toBe(13);
  });

  it("registeredPeriodRateFromInventory: semanal sem cadastro não usa derivação da diária", () => {
    const pricing = { dailyRate: 10, monthlyRate: 200 };
    expect(registeredPeriodRateFromInventory(pricing, "weekly")).toBe(0);
    expect(periodRateFromInventory(pricing, "weekly").rate).toBe(70);
    expect(registeredPeriodRateFromInventory(pricing, "daily")).toBe(10);
    expect(registeredPeriodRateFromInventory(pricing, "monthly")).toBe(200);
  });

  it("calculateRentalLineAmount quinzenal: tarifa cadastrada (13) vence derivação a partir do mensal", () => {
    const period = calculateBillingPeriod(
      d(2026, 4, 1),
      d(2026, 4, 15),
      "biweekly",
    );
    const { amount, periodRate } = calculateRentalLineAmount(
      { monthlyRate: 168, weeklyRate: 39.2, biweeklyRate: 13 },
      "biweekly",
      period,
    );
    expect(periodRate).toBe(13);
    expect(amount).toBe(13);
  });

  it("createPeriodicBillingForItem usa calculateBillingPeriod + calculateRentalLineAmount (mensal 01/04→30/04)", () => {
    const start = d(2026, 4, 1);
    const end = d(2026, 4, 30);
    const period = calculateBillingPeriod(start, end, "monthly");
    const { amount } = calculateRentalLineAmount(
      { monthlyRate: 15 },
      "monthly",
      period,
    );
    expect(amount).toBe(15);
    expect(amount * 50).toBe(750);
  });

  it("diária inclusiva: 01/04 → 03/04 = 3 dias / 3 diárias", () => {
    const period = calculateBillingPeriod(d(2026, 4, 1), d(2026, 4, 3), "daily");
    expect(period.daysPassed).toBe(3);
    const { amount } = calculateRentalLineAmount({ dailyRate: 10 }, "daily", period);
    expect(amount).toBe(30);
  });

  describe("diária com horário (24h + 2h tolerância por diária extra)", () => {
    it("Ex.1 — 01/05 10h → 02/05 09h (23h, dois dias de calendário) = 1 diária", () => {
      const period = calculateBillingPeriod(
        dt(2026, 5, 1, 10, 0),
        dt(2026, 5, 2, 9, 0),
        "daily",
      );
      expect(period.daysPassed).toBe(1);
      const { amount } = calculateRentalLineAmount({ dailyRate: 100 }, "daily", period);
      expect(amount).toBe(100);
    });

    it("Ex.2 — 01/05 08h30 → 03/05 10h (~49,5h) = 2 diárias", () => {
      const period = calculateBillingPeriod(
        dt(2026, 5, 1, 8, 30),
        dt(2026, 5, 3, 10, 0),
        "daily",
      );
      expect(period.daysPassed).toBe(2);
      const { amount } = calculateRentalLineAmount({ dailyRate: 50 }, "daily", period);
      expect(amount).toBe(100);
    });

    it("Ex.3 — 01/05 14h → 03/05 17h (27h após marca de 48h da retirada) = 3 diárias", () => {
      const period = calculateBillingPeriod(
        dt(2026, 5, 1, 14, 0),
        dt(2026, 5, 3, 17, 0),
        "daily",
      );
      expect(period.daysPassed).toBe(3);
      const { amount } = calculateRentalLineAmount({ dailyRate: 40 }, "daily", period);
      expect(amount).toBe(120);
    });
  });

  it("quinzenal exige tarifa quinzenal explícita no cadastro (não deriva só da semanal)", () => {
    const start = d(2026, 4, 1);
    const end = d(2026, 4, 15);
    const period = calculateBillingPeriod(start, end, "biweekly");
    expect(period.extraDays).toBe(0);
    const { amount } = calculateRentalLineAmount(
      { weeklyRate: 70, biweeklyRate: 150 },
      "biweekly",
      period,
    );
    expect(amount).toBe(150);
  });

  /* Primeira fatia < ciclo cobra 1 quinzena inteira quando não há período completo antes (ex.: 14 dias corrido na quinzena de 15) */
  it("quinzenal 01/04–14/04 com biweekly cadastrado: valor = 1 quinzena (não 14× diária derivada)", () => {
    const period = calculateBillingPeriod(d(2026, 4, 1), d(2026, 4, 14), "biweekly");
    expect(period.periodsCompleted).toBe(0);
    expect(period.extraDays).toBeGreaterThan(0);
    const { amount } = calculateRentalLineAmount(
      { biweeklyRate: 13 },
      "biweekly",
      period,
    );
    expect(amount).toBe(13);
  });

  it("quinzenal: período cheio + 1 dia conta como dois períodos inteiros (sem diárias)", () => {
    const period = calculateBillingPeriod(
      d(2026, 4, 1),
      d(2026, 4, 16),
      "biweekly",
    );
    expect(period.periodsCompleted).toBe(1);
    expect(period.extraDays).toBe(1);
    const { amount } = calculateRentalLineAmount(
      { biweeklyRate: 150 },
      "biweekly",
      period,
    );
    expect(amount).toBe(300);
  });

  it("mensal: trecho menor que 30 dias cobra um mês inteiro (valor do período, não proporcional aos dias)", () => {
    const period = calculateBillingPeriod(
      d(2026, 4, 1),
      d(2026, 4, 14),
      "monthly",
    );
    expect(period.daysPassed).toBe(14);
    expect(period.periodsCompleted).toBe(0);
    const floored = calculateRentalLineAmount(
      { monthlyRate: 450, dailyRate: 6 },
      "monthly",
      period,
    );
    expect(floored.amount).toBe(450);
  });
});

describe("cenário exemplo — fechamentos periódicos (simulação = processDueBillings)", () => {
  const nowBaseline = d(2026, 5, 6);

  it("50 Andaimes mensal desde 01/04: abr fechado + maio proporcional até 06/05 + rascunho do ciclo seguinte", () => {
    const rows = simulateNonDailyPeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "monthly",
      },
      nowBaseline,
    );
    const approved = rows.filter((r) => r.kind === "approved");
    const draft = rows.filter((r) => r.kind === "draft");
    expect(approved).toHaveLength(2);
    expect(formatYmdLocal(approved[0].periodStart)).toBe("2026-04-01");
    expect(formatYmdLocal(approved[0].periodEnd)).toBe("2026-04-30");
    expect(formatYmdLocal(approved[1].periodStart)).toBe("2026-05-01");
    expect(formatYmdLocal(approved[1].periodEnd)).toBe("2026-05-06");
    expect(draft).toHaveLength(1);
    expect(formatYmdLocal(draft[0].periodStart)).toBe("2026-05-07");
    expect(formatYmdLocal(draft[0].periodEnd)).toBe("2026-06-05");
  });

  it("Container semanal desde 01/04: 5 períodos aprovados até 05/05 + 1 rascunho 06/05–12/05 (data simulada 06/05/2026)", () => {
    const rows = simulateNonDailyPeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "weekly",
      },
      nowBaseline,
    );
    const approved = rows.filter((r) => r.kind === "approved");
    const draft = rows.filter((r) => r.kind === "draft");
    expect(approved).toHaveLength(5);
    expect(draft).toHaveLength(1);
    const ends = approved.map((r) => formatYmdLocal(r.periodEnd));
    expect(ends).toEqual([
      "2026-04-07",
      "2026-04-14",
      "2026-04-21",
      "2026-04-28",
      "2026-05-05",
    ]);
    expect(formatYmdLocal(draft[0].periodStart)).toBe("2026-05-06");
    expect(formatYmdLocal(draft[0].periodEnd)).toBe("2026-05-12");
  });

  it("Betoneira quinzenal desde 01/04 em 06/05/2026: 3 aprovados (abr + trecho proporcional até 06/05) + rascunho", () => {
    const rows = simulateNonDailyPeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "biweekly",
      },
      nowBaseline,
    );
    const approved = rows.filter((r) => r.kind === "approved");
    const draft = rows.filter((r) => r.kind === "draft");
    expect(approved).toHaveLength(3);
    expect(formatYmdLocal(approved[0].periodEnd)).toBe("2026-04-15");
    expect(formatYmdLocal(approved[1].periodEnd)).toBe("2026-04-30");
    expect(formatYmdLocal(approved[2].periodEnd)).toBe("2026-05-06");
    expect(draft).toHaveLength(1);
    expect(formatYmdLocal(draft[0].periodStart)).toBe("2026-05-07");
    expect(formatYmdLocal(draft[0].periodEnd)).toBe("2026-05-21");
  });

  describe("alteração 1 — devolução Container em 14/04/2026", () => {
    it("só 01/04–07/04 e 08/04–14/04; sem rascunho posterior nem outros afetados (lógica de horizonte)", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "weekly",
          returnActual: d(2026, 4, 14),
        },
        nowBaseline,
      );
      expect(rows.every((r) => r.kind === "approved")).toBe(true);
      expect(rows).toHaveLength(2);
      expect(formatYmdLocal(rows[0].periodEnd)).toBe("2026-04-07");
      expect(formatYmdLocal(rows[1].periodEnd)).toBe("2026-04-14");
    });
  });

  describe("alteração 2 — Betoneira passa a mensal", () => {
    it("abril fechado + maio proporcional até 06/05 aprovado + rascunho do ciclo seguinte", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "monthly",
        },
        nowBaseline,
      );
      const a = rows.filter((r) => r.kind === "approved");
      const dr = rows.filter((r) => r.kind === "draft");
      expect(a).toHaveLength(2);
      expect(dr).toHaveLength(1);
      expect(formatYmdLocal(a[0].periodEnd)).toBe("2026-04-30");
      expect(formatYmdLocal(a[1].periodEnd)).toBe("2026-05-06");
      expect(formatYmdLocal(dr[0].periodStart)).toBe("2026-05-07");
      expect(formatYmdLocal(dr[0].periodEnd)).toBe("2026-06-05");
    });
  });

  describe("alteração 3 — andames em duas linhas (30 mensal + 20 quinzenal)", () => {
    it("linha 30 mensal: 2 aprovados (abr + partial mai até 06/05) + rascunho seguinte", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "monthly",
        },
        nowBaseline,
      );
      expect(rows).toHaveLength(3);
    });

    it("quinzenal prevista 14/04: tail 01/04–14/04 aprovado (antes do ciclo inteiro até 15/04)", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "biweekly",
          returnScheduled: d(2026, 4, 14),
        },
        nowBaseline,
      );
      const approved = rows.filter((r) => r.kind === "approved");
      expect(approved).toHaveLength(1);
      expect(formatYmdLocal(approved[0].periodStart)).toBe("2026-04-01");
      expect(formatYmdLocal(approved[0].periodEnd)).toBe("2026-04-14");
    });

    it("quinzenal devolução registrada em 07/04: apenas 01/04–07/04 aprovado", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "biweekly",
          returnActual: d(2026, 4, 7),
        },
        d(2026, 5, 6),
      );
      const approved = rows.filter((r) => r.kind === "approved");
      expect(approved).toHaveLength(1);
      expect(formatYmdLocal(approved[0].periodStart)).toBe("2026-04-01");
      expect(formatYmdLocal(approved[0].periodEnd)).toBe("2026-04-07");
    });

    it("linha 20 quinzenal com devolução prevista 15/04: só 01/04–15/04 aprovado (horizonte na devolução)", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "biweekly",
          returnScheduled: d(2026, 4, 15),
        },
        nowBaseline,
      );
      const approved = rows.filter((r) => r.kind === "approved");
      const draft = rows.filter((r) => r.kind === "draft");
      expect(approved).toHaveLength(1);
      expect(formatYmdLocal(approved[0].periodStart)).toBe("2026-04-01");
      expect(formatYmdLocal(approved[0].periodEnd)).toBe("2026-04-15");
      expect(draft).toHaveLength(0);
    });
  });

  describe("contrato vigente — sem tail aprovado até hoje", () => {
    it("mensal: após abril fechado, com devolução em Junho e hoje em 11/05: só rascunho 01/05–30/05 (sem 01/05–11/05 aprovado)", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "monthly",
          lastBillingDate: d(2026, 4, 30),
          nextBillingDate: d(2026, 5, 30),
          returnScheduled: d(2026, 6, 30),
        },
        d(2026, 5, 11),
      );
      const approved = rows.filter((r) => r.kind === "approved");
      const draft = rows.filter((r) => r.kind === "draft");
      expect(approved).toHaveLength(0);
      expect(draft).toHaveLength(1);
      expect(formatYmdLocal(draft[0].periodStart)).toBe("2026-05-01");
      expect(formatYmdLocal(draft[0].periodEnd)).toBe("2026-05-30");
    });
  });

  describe("retroactive + devolução prevista — teto dos rascunhos", () => {
    it("não gera rascunho com início após returnScheduled mesmo com cobrança em aberto (retroactive)", () => {
      const rows = simulateNonDailyPeriodicClosures(
        {
          pickupScheduled: d(2026, 4, 1),
          rentalType: "monthly",
          lastBillingDate: d(2026, 4, 30),
          retroactiveOpenBilling: true,
          returnScheduled: d(2026, 5, 11),
        },
        d(2026, 5, 12),
      );
      expect(rows.filter((r) => r.kind === "draft")).toHaveLength(0);
      const approved = rows.filter((r) => r.kind === "approved");
      expect(approved.length).toBeGreaterThanOrEqual(1);
    });
  });
});

describe("antecipação de fechamentos futuros (simulação)", () => {
  it("mensal: não duplica abril já devido; antecipa maio–julho cheios e deixa rascunho em agosto", () => {
    const rows = simulateAdvancePeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "monthly",
      },
      d(2026, 5, 6),
      d(2026, 7, 31),
    );
    const approved = rows.filter((r) => r.kind === "approved");
    const draft = rows.filter((r) => r.kind === "draft");
    expect(approved.map((r) => formatYmdLocal(r.periodEnd))).toEqual([
      "2026-04-30",
      "2026-05-30",
      "2026-06-29",
      "2026-07-29",
      "2026-08-28",
    ]);
    expect(draft).toHaveLength(1);
    expect(formatYmdLocal(draft[0].periodStart)).toBe("2026-08-29");
    expect(formatYmdLocal(draft[0].periodEnd)).toBe("2026-09-27");
  });

  it("com lastBillingDate já no futuro, só continua depois do trecho antecipado", () => {
    const rows = simulateAdvancePeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "monthly",
        lastBillingDate: d(2026, 5, 30),
        nextBillingDate: d(2026, 6, 30),
      },
      d(2026, 5, 6),
      d(2026, 7, 31),
    );
    const approved = rows.filter((r) => r.kind === "approved");
    expect(approved.map((r) => formatYmdLocal(r.periodEnd))).toEqual([
      "2026-06-29",
      "2026-07-29",
      "2026-08-28",
    ]);
  });

  it("não gera ciclo que começa depois da devolução real", () => {
    const rows = simulateAdvancePeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "weekly",
        returnActual: d(2026, 4, 14),
      },
      d(2026, 5, 6),
      d(2026, 6, 30),
    );
    const approved = rows.filter((r) => r.kind === "approved");
    expect(approved.map((r) => formatYmdLocal(r.periodEnd))).toEqual([
      "2026-04-07",
      "2026-04-14",
    ]);
    expect(rows.filter((r) => r.kind === "draft")).toHaveLength(0);
  });

  it("item em campo: antecipa ciclo que começa depois da devolução prevista no contrato", () => {
    const rows = simulateAdvancePeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "monthly",
        returnScheduled: d(2026, 4, 30),
        lastBillingDate: d(2026, 4, 30),
      },
      d(2026, 5, 6),
      d(2026, 5, 31),
    );
    const approved = rows.filter((r) => r.kind === "approved");
    expect(approved.map((r) => formatYmdLocal(r.periodStart))).toContain(
      "2026-05-01",
    );
  });
});

describe("devolução parcial quantitativa — saldo continua no mesmo período", () => {
  it("10 mensal desde 01/04, devolve 5 em 30/04: o cursor do saldo não apaga o 1º mês; o 2º mês vence em 30/05", () => {
    const remainderAfterPartialReturn = simulateNonDailyPeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "monthly",
        lastBillingDate: d(2026, 4, 30),
      },
      d(2026, 4, 30),
    );
    const approvedOnReturnDay = remainderAfterPartialReturn.filter(
      (r) => r.kind === "approved",
    );
    const draftOnReturnDay = remainderAfterPartialReturn.filter(
      (r) => r.kind === "draft",
    );
    expect(approvedOnReturnDay).toHaveLength(0);
    expect(draftOnReturnDay).toHaveLength(1);
    expect(formatYmdLocal(draftOnReturnDay[0].periodStart)).toBe("2026-05-01");
    expect(formatYmdLocal(draftOnReturnDay[0].periodEnd)).toBe("2026-05-30");

    const remainderWhenSecondMonthDue = simulateNonDailyPeriodicClosures(
      {
        pickupScheduled: d(2026, 4, 1),
        rentalType: "monthly",
        lastBillingDate: d(2026, 4, 30),
      },
      d(2026, 5, 30),
    );
    const approvedLater = remainderWhenSecondMonthDue.filter(
      (r) => r.kind === "approved",
    );
    expect(approvedLater).toHaveLength(1);
    expect(formatYmdLocal(approvedLater[0].periodStart)).toBe("2026-05-01");
    expect(formatYmdLocal(approvedLater[0].periodEnd)).toBe("2026-05-30");
  });
});

describe("devolução após fechamentos pagos — só o período não pago", () => {
  it("2 meses mensais pagos e devolução no 3º mês cobra só o saldo, sem voltar à retirada", () => {
    const pickup = d(2026, 4, 1);
    const lastPaidEnd = d(2026, 5, 30);
    const returnAt = d(2026, 6, 15);
    const window = unpaidReturnChargeWindow({
      pickup,
      returnAt,
      lastCovered: lastPaidEnd,
      rentalType: "monthly",
    });

    expect(window.alreadyCovered).toBe(false);
    expect(formatYmdLocal(window.periodStart)).toBe("2026-05-31");
    expect(formatYmdLocal(window.periodEnd)).toBe("2026-06-15");

    const charged = calculateBillingPeriod(
      window.periodStart,
      window.periodEnd,
      "monthly",
    );
    const periodsCharged =
      charged.periodsCompleted + (charged.extraDays > 0 ? 1 : 0);
    expect(periodsCharged).toBe(1);

    const wrongWholeSpan = calculateBillingPeriod(pickup, returnAt, "monthly");
    const wrongPeriods =
      wrongWholeSpan.periodsCompleted +
      (wrongWholeSpan.extraDays > 0 ? 1 : 0);
    expect(wrongPeriods).toBeGreaterThanOrEqual(2);
  });

  it("cursor avançado além da devolução não reancora na retirada", () => {
    const window = unpaidReturnChargeWindow({
      pickup: d(2026, 4, 1),
      returnAt: d(2026, 6, 15),
      lastCovered: d(2026, 6, 30),
      rentalType: "monthly",
    });
    expect(window.alreadyCovered).toBe(true);
    expect(formatYmdLocal(window.periodStart)).toBe("2026-07-01");
    expect(formatYmdLocal(window.periodEnd)).toBe("2026-06-15");
  });

  it("devolução no último dia já pago não gera nova janela", () => {
    const window = unpaidReturnChargeWindow({
      pickup: d(2026, 4, 1),
      returnAt: d(2026, 5, 30),
      lastCovered: d(2026, 5, 30),
      rentalType: "monthly",
    });
    expect(window.alreadyCovered).toBe(true);
    expect(formatYmdLocal(window.periodStart)).toBe("2026-05-31");
  });

  it("sem cobertura prévia a janela começa na retirada", () => {
    const pickup = d(2026, 4, 1);
    const window = unpaidReturnChargeWindow({
      pickup,
      returnAt: d(2026, 4, 20),
      rentalType: "monthly",
    });
    expect(window.alreadyCovered).toBe(false);
    expect(formatYmdLocal(window.periodStart)).toBe("2026-04-01");
    expect(formatYmdLocal(window.periodEnd)).toBe("2026-04-20");
  });

  it("diária no mesmo dia (08:00→16:30) cobra um único período da retirada à devolução", () => {
    const pickup = dt(2026, 12, 8, 8, 0);
    const returned = dt(2026, 12, 8, 16, 30);
    const window = unpaidReturnChargeWindow({
      pickup,
      returnAt: returned,
      rentalType: "daily",
    });
    expect(window.alreadyCovered).toBe(false);
    expect(window.periodStart.getTime()).toBe(pickup.getTime());
    expect(window.periodEnd.getTime()).toBe(returned.getTime());
  });
});

describe("chave de linha — devolução no mesmo dia", () => {
  it("família ignora a data de devolução prevista para não duplicar o fechamento diário", () => {
    const before =
      "item1|no-unit|daily|2026-12-08|2026-12-20|line-a";
    const after =
      "item1|no-unit|daily|2026-12-08|2026-12-08|line-a";
    expect(rentalLineKeyFamily(before)).toBe(rentalLineKeyFamily(after));
    expect(rentalLineKeysShareSegment(before, after)).toBe(true);
    expect(
      rentalLineKeysShareSegment(
        before,
        "item1|no-unit|daily|2026-12-08|2026-12-08|line-b",
      ),
    ).toBe(false);
  });
});
