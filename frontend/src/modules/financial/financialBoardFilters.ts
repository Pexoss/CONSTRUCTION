import { foldAccents } from "../../utils/accentInsensitive";

/** Filtros do quadro financeiro (query params: customer, item, obra, start, end, semcobranca). */
export const WITHOUT_CHARGE_FILTER_PARAM = "semcobranca";
export const DEAD_DEBT_FILTER_PARAM = "divida";
export const DEAD_DEBT_FILTER_VALUE = "morta";
export const CANCELLED_FILTER_PARAM = "cancelados";
export const CANCELLED_FILTER_VALUE = "1";

export const isDeadDebtOnlyFromSearchParams = (
  params: URLSearchParams | { get: (key: string) => string | null },
): boolean => params.get(DEAD_DEBT_FILTER_PARAM) === DEAD_DEBT_FILTER_VALUE;

export const isCancelledOnlyFromSearchParams = (
  params: URLSearchParams | { get: (key: string) => string | null },
): boolean => params.get(CANCELLED_FILTER_PARAM) === CANCELLED_FILTER_VALUE;

/** Padrão da aba Fechamentos: só fechamentos sem cobrança (`semcobranca` ausente ou ≠ `0`). */
export const isWithoutChargeOnlyFromSearchParams = (
  params: URLSearchParams | { get: (key: string) => string | null },
): boolean => params.get(WITHOUT_CHARGE_FILTER_PARAM) !== "0";

export type FinancialBoardUrlFilters = {
  customerId: string;
  itemText: string;
  obraText: string;
  periodStart: string;
  periodEnd: string;
  /** Apenas fechamentos ainda sem cobrança vinculada (`chargeId` vazio). */
  withoutChargeOnly?: boolean;
  /** Só cancelados; no padrão eles ficam fora da listagem. */
  cancelledOnly?: boolean;
};

export function billingMatchesBoardFilters(billing: any, f: FinancialBoardUrlFilters): boolean {
  const normalizedItemFilter = foldAccents(f.itemText.trim());
  const normalizedObraFilter = foldAccents(f.obraText.trim());
  const billingCustomerId = String(billing.customerId?._id || billing.customerId || "");
  const matchesCustomer = !f.customerId || billingCustomerId === f.customerId;

  const itemNames = foldAccents(
    (billing.items || [])
      .map((item: any) => String(item?.itemId?.name || item?.itemId || "").trim())
      .join(" "),
  );
  const matchesItem = !normalizedItemFilter || itemNames.includes(normalizedItemFilter);

  const workAddress = billing.rentalId?.workAddress;
  const obraHaystack = foldAccents(
    `${workAddress?.workName || ""} ${workAddress?.city || ""} ${workAddress?.state || ""}`,
  );
  const matchesObra = !normalizedObraFilter || obraHaystack.includes(normalizedObraFilter);

  const periodStart = billing.periodStart ? new Date(billing.periodStart) : null;
  const periodEnd = billing.periodEnd ? new Date(billing.periodEnd) : null;
  const filterStart = f.periodStart ? new Date(`${f.periodStart}T00:00:00`) : null;
  const filterEnd = f.periodEnd ? new Date(`${f.periodEnd}T23:59:59`) : null;
  const matchesPeriod = Boolean(
    (!filterStart || (periodEnd && periodEnd >= filterStart)) &&
    (!filterEnd || (periodStart && periodStart <= filterEnd)),
  );

  const hasChargeId = !!(billing.chargeId && String(billing.chargeId?._id || billing.chargeId || "").length);
  const matchesWithoutChargeOnly = !f.withoutChargeOnly || !hasChargeId;

  const isCancelled =
    billing.status === "cancelled" || billing.financialStage === "cancelled";
  const matchesCancelled = f.cancelledOnly ? isCancelled : !isCancelled;

  return (
    matchesCustomer &&
    matchesItem &&
    matchesObra &&
    matchesPeriod &&
    matchesWithoutChargeOnly &&
    matchesCancelled
  );
}

export function groupBillingsByFinancialStage(billings: any[]) {
  return {
    pending: billings.filter((b: any) => b.financialStage === "pending"),
    charge: billings.filter((b: any) => b.financialStage === "charge"),
    invoiced: billings.filter((b: any) => b.financialStage === "invoiced"),
    paid: billings.filter((b: any) => b.financialStage === "paid"),
    cancelled: billings.filter((b: any) => b.financialStage === "cancelled"),
  };
}
