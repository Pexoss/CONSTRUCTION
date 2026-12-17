import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "react-toastify";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import Layout from "../../components/Layout";
import { useAuth } from "../../hooks/useAuth";
import { features } from "../../config/features";
import { canManageFinancial } from "../../utils/financialAccess";
import { financialService } from "./financial.service";
import { chargeService } from "../charges/charge.service";
import { invoiceService } from "../invoices/invoice.service";
import { billingService } from "../billings/billing.service";
import { customerService } from "../customers/customer.service";
import {
  billingMatchesBoardFilters,
  CANCELLED_FILTER_PARAM,
  CANCELLED_FILTER_VALUE,
  DEAD_DEBT_FILTER_PARAM,
  DEAD_DEBT_FILTER_VALUE,
  FinancialBoardUrlFilters,
  isCancelledOnlyFromSearchParams,
  isDeadDebtOnlyFromSearchParams,
  isWithoutChargeOnlyFromSearchParams,
  WITHOUT_CHARGE_FILTER_PARAM,
} from "./financialBoardFilters";
import {
  companyService,
  EMPTY_COMPANY_INVOICE_ISSUERS,
  type CompanyInvoiceIssuerRow,
} from "../company/company.service";
import { rentalTypeLabel } from "../../utils/statusLabels";
import {
  DEFAULT_INVOICE_PAYMENT_METHOD,
  DEFAULT_PAYMENT_METHOD,
  formatPaymentMethodLabel,
} from "../../constants/paymentMethods";
import PaymentMethodSelect from "../../components/PaymentMethodSelect";
import {
  formatDateNoTimezoneShift,
  formatDocumentForDisplay,
  formatCurrencyBr,
  formatMoneyInputBrLive,
  formatMoneyInputBr,
  formatPhoneForDisplay,
  getBillingOutstandingAmount,
  parseMoneyBr,
  toDateInputValue,
  todayDateInputValue,
} from "../../utils/formatters";
import { foldAccents } from "../../utils/accentInsensitive";
import { selectInputText } from "../../utils/selectInputText";
import SortableTh from "../../components/SortableTh";
import {
  ColumnSort,
  sortedTableRows,
  toggleColumnSort,
} from "../../utils/tableSort";
import { getBillingCompositionLabels, getBillingCompositionLabelsText } from "../../utils/billingDisplayOrder";

const stageLabel: Record<string, string> = {
  pending: "Pendentes",
  charge: "Cobrança",
  invoiced: "Faturado",
  paid: "Pago",
  cancelled: "Cancelado",
};

const chargeStatusLabel: Record<string, string> = {
  pending: "Pendente",
  partial: "Parcial",
  paid: "Pago",
  cancelled: "Cancelado",
};

/** Maior `paidAt` entre as baixas registradas na cobrança (para lista). */
const getChargeLatestPaymentPaidAtIso = (charge: any): string | undefined => {
  const list = charge?.payments;
  if (!Array.isArray(list) || list.length === 0) return undefined;
  let bestMs = 0;
  let bestIso: string | undefined;
  for (const p of list) {
    if (!p?.paidAt) continue;
    const t = new Date(p.paidAt).getTime();
    if (!Number.isFinite(t)) continue;
    if (t >= bestMs) {
      bestMs = t;
      bestIso = String(p.paidAt);
    }
  }
  return bestIso;
};

const isChargeEditLocked = (charge: any): boolean =>
  charge?.status === "paid" || charge?.status === "cancelled";

const billingHasRentalLink = (billing: any): boolean => {
  const rental = billing?.rentalId;
  if (rental == null || rental === "") return false;
  if (typeof rental === "object") {
    return Boolean(rental._id || rental.id);
  }
  return String(rental).trim().length > 0;
};

type StandaloneServiceRow = {
  description: string;
  quantity: string;
  price: string;
};

const emptyStandaloneServiceRow = (): StandaloneServiceRow => ({
  description: "",
  quantity: "1",
  price: "",
});

const invoiceStatusLabel: Record<string, string> = {
  draft: "Rascunho",
  sent: "Enviada",
  paid: "Paga",
  cancelled: "Cancelada",
};

const formatInvoiceHeading = (invoice: {
  invoiceNumber?: string;
  issuerCnpj?: string;
}): string => {
  const number = invoice.invoiceNumber?.trim() || "—";
  const cnpj = invoice.issuerCnpj?.trim()
    ? formatDocumentForDisplay(invoice.issuerCnpj)
    : "";
  return cnpj ? `${cnpj} · Fatura ${number}` : `Fatura ${number}`;
};

const getBillingOutstanding = getBillingOutstandingAmount;

const billingPeriodSortMs = (billing: { periodStart?: unknown }) =>
  billing.periodStart ? new Date(billing.periodStart as string).getTime() : 0;

function sortBillingsByPeriodOldestFirst<T extends { periodStart?: unknown }>(
  rows: readonly T[],
): T[] {
  return sortedTableRows([...rows], { key: "period", dir: "asc" }, {
    period: billingPeriodSortMs,
  });
}

/** Nomes dos equipamentos e serviços (ex.: frete) ligados ao fechamento, com quantidade. */
const getBillingItemNamesLabel = (billing: any): string =>
  getBillingCompositionLabelsText(
    { items: billing?.items ?? [], services: billing?.services ?? [] },
    (it: any) => {
      const ref = it?.itemId;
      if (ref && typeof ref === "object" && ref.name) return String(ref.name).trim();
      return "Item";
    },
  );

const getBillingWorkNameLabel = (billing: any): string =>
  String(billing?.rentalId?.workAddress?.workName || "").trim();

const getChargeRentalLinks = (
  charge: any,
): Array<{ id: string; label: string }> => {
  const links: Array<{ id: string; label: string }> = [];
  const seen = new Set<string>();
  for (const bill of charge?.billingIds || []) {
    if (!bill || typeof bill !== "object") continue;
    const rental = bill.rentalId;
    const id =
      typeof rental === "object" && rental !== null
        ? String(rental._id || "")
        : String(rental || "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const number =
      typeof rental === "object" && rental?.rentalNumber
        ? String(rental.rentalNumber).trim()
        : "";
    links.push({
      id,
      label: number ? `Aluguel ${number}` : "Ver aluguel",
    });
  }
  return links;
};

/** Obras distintas dos fechamentos vinculados à cobrança (board já popula rentalId.workAddress). */
const getChargeWorkNamesLabel = (charge: any): string => {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const bill of charge?.billingIds || []) {
    if (!bill || typeof bill !== "object") continue;
    const label = getBillingWorkNameLabel(bill);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    names.push(label);
  }
  return names.join(", ");
};

type ChargeContactInfo = {
  name?: string;
  phone?: string;
  fromFinancialResponsible: boolean;
};

const getChargeContactInfo = (charge: any): ChargeContactInfo => {
  for (const bill of charge?.billingIds || []) {
    const fromRental = bill?.rentalId?.financialResponsibleContact;
    if (fromRental?.name) {
      const phone = String(fromRental.phone || "").trim();
      return {
        name: String(fromRental.name).trim(),
        phone: phone || undefined,
        fromFinancialResponsible: true,
      };
    }
  }

  const customerResponsibles = charge?.customerId?.responsibles;
  if (Array.isArray(customerResponsibles)) {
    const financial = customerResponsibles.find(
      (resp: any) => resp?.role === "financial" && resp?.name,
    );
    if (financial?.name) {
      const phone = String(financial.phone || "").trim();
      return {
        name: String(financial.name).trim(),
        phone: phone || undefined,
        fromFinancialResponsible: true,
      };
    }
  }

  const customerPhone = String(charge?.customerId?.phone || "").trim();
  return {
    phone: customerPhone || undefined,
    fromFinancialResponsible: false,
  };
};

const getChargeFinancialResponsibleLabel = (charge: any): string => {
  const info = getChargeContactInfo(charge);
  if (!info.fromFinancialResponsible || !info.name) return "";
  const phone = info.phone ? formatPhoneForDisplay(info.phone) : "";
  return phone ? `${info.name} (${phone})` : info.name;
};

const billingPeriodRangeKey = (billing: {
  periodStart?: unknown;
  periodEnd?: unknown;
}): string => {
  const start = billing.periodStart
    ? formatDateNoTimezoneShift(billing.periodStart as string)
    : "";
  const end = billing.periodEnd
    ? formatDateNoTimezoneShift(billing.periodEnd as string)
    : "";
  return `${start}|${end}`;
};

/** Vencimento da cobrança ou, se ausente, período único dos fechamentos vinculados. */
const getChargeDueOrPeriodLabel = (charge: any): string | null => {
  if (charge?.dueDate) {
    const due = formatDateNoTimezoneShift(charge.dueDate);
    if (due) return `Vencimento: ${due}`;
  }

  const billings = (charge?.billingIds || []).filter(
    (bill: any) =>
      bill &&
      typeof bill === "object" &&
      (bill.periodStart != null || bill.periodEnd != null),
  );
  if (!billings.length) return null;

  const periodKeys = new Set(billings.map((bill: any) => billingPeriodRangeKey(bill)));
  if (periodKeys.size !== 1) return null;

  const first = billings[0];
  const start = first.periodStart
    ? formatDateNoTimezoneShift(first.periodStart)
    : "—";
  const end = first.periodEnd ? formatDateNoTimezoneShift(first.periodEnd) : "—";
  return `Período: ${start} até ${end}`;
};

const resolveLinkedDocumentId = (value: unknown): string | null => {
  if (value == null || value === "") return null;
  if (typeof value === "object") {
    const id =
      (value as { _id?: unknown; id?: unknown })._id ??
      (value as { id?: unknown }).id;
    if (id == null || id === "") return null;
    return String(id);
  }
  const normalized = String(value).trim();
  if (!normalized || normalized === "null" || normalized === "undefined") {
    return null;
  }
  return normalized;
};

const billingHasInvoiceLink = (billing: any): boolean =>
  resolveLinkedDocumentId(billing?.invoiceId) != null ||
  billing?.financialStage === "invoiced";

const isBillingEligibleForCharge = (billing: any): boolean => {
  const stage = String(billing?.financialStage || "pending");
  const stageAllowsCharge =
    stage === "pending" || stage === "charge" || stage === "";
  return (
    stageAllowsCharge &&
    billing?.status !== "paid" &&
    billing?.status !== "cancelled" &&
    !resolveLinkedDocumentId(billing?.chargeId) &&
    !billingHasInvoiceLink(billing) &&
    getBillingOutstanding(billing) > 0.01
  );
};

const canMarkAsDeadDebt = (status?: string): boolean =>
  status !== "paid" && status !== "cancelled";

const confirmToggleDeadDebt = (
  kind: "fechamento" | "cobrança",
  currentlyDead: boolean,
): boolean => {
  if (currentlyDead) {
    return window.confirm(
      kind === "fechamento"
        ? "Reativar este fechamento no dia a dia?"
        : "Reativar esta cobrança no dia a dia? Os fechamentos vinculados também voltam a aparecer.",
    );
  }
  return window.confirm(
    kind === "fechamento"
      ? "Marcar este fechamento como dívida morta?\n\nEle some das listas do dia a dia. Para baixar ou tentar cobrar de novo, use o botão Dívidas mortas."
      : "Marcar esta cobrança como dívida morta?\n\nA cobrança e os fechamentos vinculados somem do dia a dia. Para baixar ou tentar cobrar de novo, use o botão Dívidas mortas.",
  );
};

/** Nova fatura (documento fiscal): permite fechamento já quitado, desde que não cancelado nem já vinculado a NF. */
const isBillingEligibleForInvoiceDocument = (billing: any): boolean => {
  if (!billing || typeof billing !== "object") return false;
  if (billing.status === "cancelled") return false;
  return !billingHasInvoiceLink(billing);
};

const resolveInvoiceForCharge = (
  chargeBillingIds: string[],
  linkedBillings: any[],
  allInvoices: any[],
): any | null => {
  const billingIdSet = new Set(chargeBillingIds.map(String).filter(Boolean));
  if (!billingIdSet.size) return null;

  const activeInvoices = allInvoices.filter((inv) => inv?.status !== "cancelled");

  const invoiceIdsFromBillings = new Set<string>();
  for (const bill of linkedBillings) {
    const invId = resolveLinkedDocumentId(bill?.invoiceId);
    if (invId) invoiceIdsFromBillings.add(invId);
  }
  if (invoiceIdsFromBillings.size === 1) {
    const invId = Array.from(invoiceIdsFromBillings)[0];
    const fromBoard = activeInvoices.find((inv) => String(inv._id) === invId);
    if (fromBoard) return fromBoard;
  }

  const overlapping = activeInvoices.filter((inv) => {
    const ids = (inv.billingIds || []).map((b: any) => String(b?._id || b));
    return ids.some((id: string) => billingIdSet.has(id));
  });

  const fullCoverage = overlapping.find((inv) => {
    const ids = new Set((inv.billingIds || []).map((b: any) => String(b?._id || b)));
    return Array.from(billingIdSet).every((id) => ids.has(id));
  });
  if (fullCoverage) return fullCoverage;

  if (overlapping.length === 1) return overlapping[0];

  if (overlapping.length > 1) {
    return overlapping.sort((a, b) => {
      const countOverlap = (inv: any) =>
        (inv.billingIds || []).filter((bid: any) =>
          billingIdSet.has(String(bid?._id || bid)),
        ).length;
      return countOverlap(b) - countOverlap(a);
    })[0];
  }

  return null;
};

type FinBillSortKey =
  | "customer"
  | "period"
  | "type"
  | "items"
  | "work"
  | "stage"
  | "outstanding";

const FinancialCenterPage: React.FC = () => {
  const queryClient = useQueryClient();
  const location = useLocation();
  const { user } = useAuth();
  const canManageFinancialUser = canManageFinancial(user?.role);
  const [searchParams, setSearchParams] = useSearchParams();
  const returnToFromOrigin = (() => {
    const raw = (location.state as { returnTo?: string } | null)?.returnTo;
    if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) {
      return null;
    }
    if (raw === "/billings" || raw.startsWith("/billings?")) return raw;
    if (raw === "/rentals" || raw.startsWith("/rentals?")) return raw;
    return null;
  })();
  const returnToRef = useRef(returnToFromOrigin);
  if (returnToFromOrigin) returnToRef.current = returnToFromOrigin;
  const financeBackTo = returnToRef.current || "/dashboard";
  const financeBackLabel = financeBackTo.startsWith("/billings")
    ? "Voltar aos vencimentos"
    : "Voltar";
  const [selectedBillingIds, setSelectedBillingIds] = useState<string[]>([]);
  const tabParam = searchParams.get("tab");
  const activeTab: "billings" | "charges" | "invoices" =
    tabParam === "charges" || tabParam === "invoices" || tabParam === "billings"
      ? tabParam
      : "billings";
  const setActiveTab = (tab: "billings" | "charges" | "invoices") => {
    const next = new URLSearchParams(searchParams);
    if (tab === "billings") {
      next.delete("tab");
    } else {
      next.set("tab", tab);
    }
    setSearchParams(next, { replace: true });
  };
  const financeReturnTo = `/finance${
    searchParams.toString() ? `?${searchParams.toString()}` : ""
  }`;
  const [finBillSort, setFinBillSort] = useState<ColumnSort<FinBillSortKey> | null>({
    key: "period",
    dir: "asc",
  });
  const [boardCustomerSearch, setBoardCustomerSearch] = useState("");
  const [showBoardCustomerDropdown, setShowBoardCustomerDropdown] = useState(false);
  /** Campos para registrar baixa no modal da cobrança (aba Cobranças). */
  const [chargePartialAmount, setChargePartialAmount] = useState<string>("");
  const [chargePartialDiscount, setChargePartialDiscount] = useState<string>("");
  const [chargePayAdditionalAmount, setChargePayAdditionalAmount] = useState<string>("");
  const [chargePayAdditionalReason, setChargePayAdditionalReason] = useState<string>("");
  /** Desconto reduz valor a partir do saldo total (não do valor já reduzido). */
  const chargePartialDiscountLinksAmountRef = useRef(false);
  const chargePartialPrevAdditionalRef = useRef(0);
  const [chargePartialMethod, setChargePartialMethod] = useState<string>(DEFAULT_PAYMENT_METHOD);
  const [chargePaymentDate, setChargePaymentDate] = useState<string>(todayDateInputValue());
  const [invoiceDueDate, setInvoiceDueDate] = useState<string>("");
  const [invoicePaymentMethod, setInvoicePaymentMethod] = useState<string>(
    DEFAULT_INVOICE_PAYMENT_METHOD,
  );
  /** Filtro exclusivo da lista na aba Cobranças */
  const [chargeStatusFilter, setChargeStatusFilter] = useState<string>("");
  const [chargeModal, setChargeModal] = useState<any | null>(null);
  const [invoiceModal, setInvoiceModal] = useState<any | null>(null);
  const [chargeModalNotes, setChargeModalNotes] = useState<string>("");
  const [chargeModalDueDate, setChargeModalDueDate] = useState<string>("");
  const [chargeModalTotal, setChargeModalTotal] = useState<string>("");
  const [chargeModalBillingIds, setChargeModalBillingIds] = useState<string[]>([]);
  const [chargeModalBillingsEditMode, setChargeModalBillingsEditMode] = useState(false);
  const [chargeModalBillingIdsSnapshot, setChargeModalBillingIdsSnapshot] = useState<
    string[]
  >([]);
  const [invoiceModalNotes, setInvoiceModalNotes] = useState<string>("");
  const [showStandaloneServiceModal, setShowStandaloneServiceModal] = useState(false);
  const [standaloneCustomerSearch, setStandaloneCustomerSearch] = useState("");
  const [standaloneCustomerId, setStandaloneCustomerId] = useState("");
  const [standaloneCustomerName, setStandaloneCustomerName] = useState("");
  const [standaloneCustomerIsDeadDebt, setStandaloneCustomerIsDeadDebt] = useState(false);
  const [standaloneShowCustomerDropdown, setStandaloneShowCustomerDropdown] = useState(false);
  const [standaloneServices, setStandaloneServices] = useState<StandaloneServiceRow[]>([
    emptyStandaloneServiceRow(),
  ]);
  const [standaloneNotes, setStandaloneNotes] = useState("");
  const [standaloneServiceDate, setStandaloneServiceDate] = useState(todayDateInputValue());
  const [standaloneDueDate, setStandaloneDueDate] = useState(todayDateInputValue());
  const [refreshPreviewModal, setRefreshPreviewModal] = useState<{
    billingId: string;
    billingNumber: string;
    customerName: string;
    current: { total: number; outstandingAmount: number };
    next: { total: number; outstandingAmount: number };
    diff: { total: number; outstandingAmount: number };
  } | null>(null);
  const highlightBillingId = searchParams.get("billing") || "";
  const customerFilter = searchParams.get("customer") || "";
  const itemFilter = searchParams.get("item") || "";
  const obraFilter = searchParams.get("obra") || "";
  const periodStartFilter = searchParams.get("start") || "";
  const periodEndFilter = searchParams.get("end") || "";
  const withoutChargeOnlyFilter = isWithoutChargeOnlyFromSearchParams(searchParams);
  const deadDebtOnlyFilter = isDeadDebtOnlyFromSearchParams(searchParams);
  const cancelledOnlyFilter = isCancelledOnlyFromSearchParams(searchParams);
  const emitenteInvoiceBoardFilter = searchParams.get("emitente") || "";

  const [invoiceBillingIssuerForCreate, setInvoiceBillingIssuerForCreate] = useState<string>("");

  const filterParamsShared: Omit<FinancialBoardUrlFilters, "withoutChargeOnly"> = useMemo(
    () => ({
      customerId: customerFilter,
      itemText: itemFilter,
      obraText: obraFilter,
      periodStart: periodStartFilter,
      periodEnd: periodEndFilter,
    }),
    [customerFilter, itemFilter, obraFilter, periodStartFilter, periodEndFilter],
  );

  const filterParamsBillings: FinancialBoardUrlFilters = useMemo(
    () => ({
      ...filterParamsShared,
      withoutChargeOnly: cancelledOnlyFilter ? false : withoutChargeOnlyFilter,
      cancelledOnly: cancelledOnlyFilter,
    }),
    [filterParamsShared, withoutChargeOnlyFilter, cancelledOnlyFilter],
  );

  const updateFilterParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value.trim()) {
      next.set(key, value.trim());
    } else {
      next.delete(key);
    }
    setSearchParams(next, { replace: true });
  };

  const { data: invoiceIssuerBoardOptionsRaw } = useQuery<
    CompanyInvoiceIssuerRow[]
  >({
    queryKey: ["company-invoice-issuers"],
    queryFn: () => companyService.getInvoiceIssuers(),
    enabled: features.financialUnifiedModule,
  });
  const invoiceIssuerBoardOptions: CompanyInvoiceIssuerRow[] =
    invoiceIssuerBoardOptionsRaw ?? EMPTY_COMPANY_INVOICE_ISSUERS;

  useEffect(() => {
    if (invoiceIssuerBoardOptions.length > 0 && !invoiceBillingIssuerForCreate) {
      setInvoiceBillingIssuerForCreate(invoiceIssuerBoardOptions[0].id);
    }
  }, [invoiceIssuerBoardOptions, invoiceBillingIssuerForCreate]);

  const financialBoardQueryKey = useMemo(
    () =>
      [
        "financial-board",
        customerFilter,
        itemFilter,
        obraFilter,
        periodStartFilter,
        periodEndFilter,
        emitenteInvoiceBoardFilter,
        deadDebtOnlyFilter,
      ] as const,
    [
      customerFilter,
      itemFilter,
      obraFilter,
      periodStartFilter,
      periodEndFilter,
      emitenteInvoiceBoardFilter,
      deadDebtOnlyFilter,
    ],
  );

  const fetchFinancialBoard = useCallback(
    () =>
      financialService.getBoard({
        customerId: customerFilter || undefined,
        startDate: periodStartFilter || undefined,
        endDate: periodEndFilter || undefined,
        billingIssuerId: emitenteInvoiceBoardFilter || undefined,
        deadDebt: deadDebtOnlyFilter ? "only" : undefined,
      }),
    [
      customerFilter,
      periodStartFilter,
      periodEndFilter,
      emitenteInvoiceBoardFilter,
      deadDebtOnlyFilter,
    ],
  );

  const applyChargeModalState = useCallback((charge: any) => {
    setChargeModal(charge);
    setChargeModalBillingsEditMode(false);
    setChargeModalNotes(String(charge.notes || ""));
    setChargeModalDueDate(toDateInputValue(charge.dueDate));
    setChargeModalTotal(formatMoneyInputBr(Number(charge.total || 0)));
    setChargeModalBillingIds((charge.billingIds || []).map((b: any) => String(b?._id || b)));
    const outstanding = Math.max(0, Number(charge.outstandingAmount || 0));
    setChargePartialAmount(formatMoneyInputBr(outstanding));
    setChargePartialDiscount(formatMoneyInputBr(0));
    setChargePayAdditionalAmount("");
    setChargePayAdditionalReason("");
    chargePartialPrevAdditionalRef.current = 0;
    chargePartialDiscountLinksAmountRef.current = false;
    setChargePartialMethod(DEFAULT_PAYMENT_METHOD);
    setChargePaymentDate(todayDateInputValue());
  }, []);

  const chargePartialEffectiveSettleBase = useMemo(() => {
    const outstanding = Math.max(0, Number(chargeModal?.outstandingAmount || 0));
    const additionalRaw = parseMoneyBr(chargePayAdditionalAmount);
    const additional =
      Number.isFinite(additionalRaw) && additionalRaw > 0 ? additionalRaw : 0;
    return Math.round((outstanding + additional) * 100) / 100;
  }, [chargeModal, chargePayAdditionalAmount]);

  const boardQuery = useQuery({
    queryKey: financialBoardQueryKey,
    queryFn: fetchFinancialBoard,
    enabled: features.financialUnifiedModule,
  });
  const boardData = boardQuery.data?.data;

  const charges = useMemo(() => boardData?.charges || [], [boardData]);
  const invoices = useMemo(() => boardData?.invoices || [], [boardData]);
  const billings = useMemo(() => {
    const raw = boardData?.billings || [];
    const cancelledChargeIds = new Set(
      charges
        .filter((charge: any) => charge?.status === "cancelled")
        .map((charge: any) => String(charge._id)),
    );
    const cancelledInvoiceIds = new Set(
      invoices
        .filter((invoice: any) => invoice?.status === "cancelled")
        .map((invoice: any) => String(invoice._id)),
    );
    if (!cancelledChargeIds.size && !cancelledInvoiceIds.size) {
      return raw;
    }
    return raw.map((bill: any) => {
      const chargeId = resolveLinkedDocumentId(bill.chargeId);
      const invoiceId = resolveLinkedDocumentId(bill.invoiceId);
      const dropCharge = Boolean(chargeId && cancelledChargeIds.has(chargeId));
      const dropInvoice = Boolean(invoiceId && cancelledInvoiceIds.has(invoiceId));
      if (!dropCharge && !dropInvoice) return bill;
      const stage = String(bill.financialStage || "pending");
      const nextStage =
        dropInvoice && stage === "invoiced"
          ? "pending"
          : dropCharge && (stage === "charge" || stage === "")
            ? "pending"
            : bill.financialStage;
      return {
        ...bill,
        chargeId: dropCharge ? null : bill.chargeId,
        invoiceId: dropInvoice ? null : bill.invoiceId,
        financialStage: nextStage,
      };
    });
  }, [boardData, charges, invoices]);

  const {
    data: boardCustomersCatalog,
    isLoading: boardCustomersCatalogLoading,
  } = useQuery({
    queryKey: ["financial-board-customers-catalog", { isBlocked: false }],
    queryFn: () =>
      customerService.getCustomers({ limit: 500, page: 1, isBlocked: false }),
    enabled: features.financialUnifiedModule,
  });

  const customerPickerOptions = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; cpfCnpj?: string; isDeadDebt?: boolean }
    >();
    for (const c of boardCustomersCatalog?.data ?? []) {
      map.set(String(c._id), {
        id: String(c._id),
        name: c.name?.trim() || "Cliente",
        cpfCnpj: c.cpfCnpj,
        isDeadDebt: Boolean(c.isDeadDebt),
      });
    }
    for (const billing of billings) {
      const id = String(billing.customerId?._id || billing.customerId || "");
      const name = String(billing.customerId?.name || "Cliente").trim() || "Cliente";
      if (id && !map.has(id)) {
        map.set(id, { id, name });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [boardCustomersCatalog, billings]);

  const selectedBoardCustomerLabel = useMemo(() => {
    if (!customerFilter) return "";
    const found = customerPickerOptions.find((o) => o.id === customerFilter);
    return found?.name ?? `Cliente (${customerFilter.slice(-8)})`;
  }, [customerFilter, customerPickerOptions]);

  const filteredBoardCustomers = useMemo(() => {
    const raw = boardCustomerSearch.trim();
    const qDigits = raw.replace(/\D/g, "");
    if (!raw && qDigits.length === 0) {
      return [];
    }
    const folded = foldAccents(raw);
    return customerPickerOptions.filter((c) => {
      const matchesName = foldAccents(c.name).includes(folded);
      const docDigits = String(c.cpfCnpj || "").replace(/\D/g, "");
      const matchesDoc = qDigits.length > 0 && docDigits.includes(qDigits);
      return matchesName || matchesDoc;
    });
  }, [boardCustomerSearch, customerPickerOptions]);
  const selectedBillings = billings.filter((bill: any) => selectedBillingIds.includes(bill._id));
  const selectedEligibleBillingIds = selectedBillings
    .filter(isBillingEligibleForCharge)
    .map((bill: any) => bill._id);
  const selectedBillingsOutstandingTotal = selectedBillings.reduce(
    (acc: number, bill: any) => acc + getBillingOutstanding(bill),
    0,
  );
  const selectedCustomerIds = Array.from(
    new Set(selectedBillings.map((bill: any) => String(bill.customerId?._id || bill.customerId))),
  );
  const hasMixedCustomers = selectedCustomerIds.length > 1;

  const filteredStandaloneCustomers = useMemo(() => {
    const raw = standaloneCustomerSearch.trim();
    const qDigits = raw.replace(/\D/g, "");
    if (!raw && qDigits.length === 0) {
      return [];
    }
    const folded = foldAccents(raw);
    return customerPickerOptions.filter((c) => {
      const matchesName = foldAccents(c.name).includes(folded);
      const docDigits = String(c.cpfCnpj || "").replace(/\D/g, "");
      const matchesDoc = qDigits.length > 0 && docDigits.includes(qDigits);
      return matchesName || matchesDoc;
    });
  }, [standaloneCustomerSearch, customerPickerOptions]);

  const resetStandaloneServiceForm = () => {
    setStandaloneCustomerSearch("");
    setStandaloneCustomerId("");
    setStandaloneCustomerName("");
    setStandaloneCustomerIsDeadDebt(false);
    setStandaloneShowCustomerDropdown(false);
    setStandaloneServices([emptyStandaloneServiceRow()]);
    setStandaloneNotes("");
    setStandaloneServiceDate(todayDateInputValue());
    setStandaloneDueDate(todayDateInputValue());
  };

  const createChargeMutation = useMutation({
    mutationFn: () =>
      chargeService.create({
        billingIds: selectedEligibleBillingIds,
      }),
    onSuccess: () => {
      setSelectedBillingIds([]);
      toast.success("Cobrança criada com sucesso.");
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) => {
      const message = error?.response?.data?.message || "Não foi possível criar a cobrança.";
      toast.error(message);
    },
  });

  const createStandaloneServiceMutation = useMutation({
    mutationFn: () => {
      const services = standaloneServices
        .map((row) => ({
          description: row.description.trim(),
          quantity: Math.max(1, Math.round(Number(row.quantity) || 0)),
          price: parseMoneyBr(row.price),
        }))
        .filter((row) => row.description && Number.isFinite(row.price) && row.price > 0);
      return billingService.createStandaloneService({
        customerId: standaloneCustomerId,
        services,
        notes: standaloneNotes.trim() || undefined,
        serviceDate: standaloneServiceDate || undefined,
        dueDate: standaloneDueDate || undefined,
      });
    },
    onSuccess: () => {
      toast.success(
        "Serviço lançado. A cobrança já está na aba Cobranças; dali você gera a fatura.",
      );
      setShowStandaloneServiceModal(false);
      resetStandaloneServiceForm();
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      queryClient.invalidateQueries({ queryKey: ["charges"] });
      setActiveTab("charges");
    },
    onError: (error: any) => {
      toast.error(
        error?.response?.data?.message || "Não foi possível lançar o serviço avulso.",
      );
    },
  });

  const payChargeMutation = useMutation({
    mutationFn: async ({
      chargeId,
      amount,
      discount,
      method,
      paidAt,
      additionalAmount,
      additionalAmountReason,
    }: {
      chargeId: string;
      amount: number;
      discount?: number;
      method?: string;
      paidAt?: string;
      additionalAmount?: number;
      additionalAmountReason?: string;
    }) => {
      return chargeService.pay(chargeId, {
        amount,
        discount,
        paymentMethod: method || DEFAULT_PAYMENT_METHOD,
        paidAt,
        additionalAmount,
        additionalAmountReason,
      });
    },
    onSuccess: async (_result, { chargeId }) => {
      toast.success("Baixa registrada com sucesso.");
      await queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["rental"] });
      const boardResult = await queryClient.fetchQuery({
        queryKey: financialBoardQueryKey,
        queryFn: fetchFinancialBoard,
      });
      const updatedCharge = (boardResult?.data?.charges || []).find(
        (c: any) => String(c._id) === String(chargeId),
      );
      if (
        !updatedCharge ||
        Number(updatedCharge.outstandingAmount || 0) <= 0.01 ||
        updatedCharge.status === "paid"
      ) {
        setChargeModal(null);
        setChargeModalBillingsEditMode(false);
        return;
      }
      applyChargeModalState(updatedCharge);
    },
    onError: (error: any) => {
      const message = error?.response?.data?.message || "Não foi possível registrar a baixa.";
      toast.error(message);
    },
  });

  const reverseLastPaymentMutation = useMutation({
    mutationFn: async (chargeId: string) => chargeService.reverseLastPayment(chargeId),
    onSuccess: async (result) => {
      toast.success(result?.message || "Última baixa estornada com sucesso.");
      await queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      await queryClient.invalidateQueries({ queryKey: ["transactions"] });
      const chargeId = result?.data?._id;
      if (chargeId) {
        await refreshChargeModalFromBoard(String(chargeId));
      }
    },
    onError: (error: any) => {
      const message =
        error?.response?.data?.message || "Não foi possível estornar a baixa.";
      toast.error(message);
    },
  });

  const generateInvoiceMutation = useMutation({
    mutationFn: async ({ chargeId, billingIds }: { chargeId: string; billingIds: string[] }) => {
      return invoiceService.createInvoiceFromBillings({
        billingIds,
        dueDate: invoiceDueDate || undefined,
        paymentMethod: invoicePaymentMethod || undefined,
        billingIssuerId:
          invoiceIssuerBoardOptions.length > 0
            ? invoiceBillingIssuerForCreate || undefined
            : undefined,
      });
    },
    onSuccess: async (response) => {
      toast.success(`Fatura ${response.data.invoiceNumber} gerada com sucesso.`);
      await queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      if (chargeModal?._id) {
        await refreshChargeModalFromBoard(chargeModal._id);
      }
    },
    onError: (error: any) => {
      const message = error?.response?.data?.message || "Não foi possível gerar a fatura.";
      toast.error(message);
    },
  });

  const printChargeMutation = useMutation({
    mutationFn: (chargeId: string) => chargeService.pdf(chargeId),
    onSuccess: (blob: Blob, chargeId) => {
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `demonstrativo-${chargeId}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success("PDF gerado com sucesso.");
    },
    onError: (error: any) => {
      const message = error?.response?.data?.message || "Não foi possível gerar o PDF da cobrança.";
      toast.error(message);
    },
  });

  const printBillingMutation = useMutation({
    mutationFn: (billingId: string) => billingService.generateBillingPDF(billingId),
    onSuccess: (blob: Blob, billingId) => {
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `fechamento-${billingId}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success("PDF do fechamento gerado.");
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao imprimir fechamento."),
  });

  const editBillingMutation = useMutation({
    mutationFn: ({
      billingId,
      notes,
      additionalAmount,
      additionalAmountReason,
    }: {
      billingId: string;
      notes?: string;
      additionalAmount?: number;
      additionalAmountReason?: string;
    }) =>
      billingService.updateBilling(billingId, {
        notes,
        additionalAmount,
        additionalAmountReason,
      }),
    onSuccess: () => {
      toast.success("Fechamento atualizado.");
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao editar fechamento."),
  });

  const cancelBillingMutation = useMutation({
    mutationFn: (billingId: string) => billingService.cancelBilling(billingId),
    onSuccess: () => {
      toast.success("Fechamento cancelado.");
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao cancelar fechamento."),
  });

  const toggleBillingDeadDebtMutation = useMutation({
    mutationFn: ({ billingId, isDeadDebt }: { billingId: string; isDeadDebt: boolean }) =>
      billingService.toggleDeadDebt(billingId, isDeadDebt),
    onSuccess: (_data, variables) => {
      toast.success(
        variables.isDeadDebt
          ? "Fechamento marcado como dívida morta. Encontre em Dívidas mortas."
          : "Fechamento reativado no dia a dia.",
      );
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
    },
    onError: (error: any) =>
      toast.error(error?.response?.data?.message || "Falha ao atualizar dívida morta."),
  });

  const toggleChargeDeadDebtMutation = useMutation({
    mutationFn: ({ chargeId, isDeadDebt }: { chargeId: string; isDeadDebt: boolean }) =>
      chargeService.toggleDeadDebt(chargeId, isDeadDebt),
    onSuccess: (_data, variables) => {
      toast.success(
        variables.isDeadDebt
          ? "Cobrança marcada como dívida morta. Encontre em Dívidas mortas."
          : "Cobrança reativada no dia a dia.",
      );
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      if (variables.isDeadDebt && !deadDebtOnlyFilter) {
        setChargeModal(null);
      } else {
        setChargeModal((current: any) =>
          current && current._id === variables.chargeId
            ? { ...current, isDeadDebt: variables.isDeadDebt }
            : current,
        );
      }
    },
    onError: (error: any) =>
      toast.error(error?.response?.data?.message || "Falha ao atualizar dívida morta."),
  });

  const refreshBillingMutation = useMutation({
    mutationFn: (billingId: string) => billingService.refreshBilling(billingId),
    onSuccess: () => {
      toast.success("Fechamento atualizado com os dados atuais do aluguel.");
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) =>
      toast.error(error?.response?.data?.message || "Falha ao atualizar fechamento."),
  });

  const handlePreviewAndRefreshBilling = async (billingId: string) => {
    try {
      const preview = await billingService.previewRefreshBilling(billingId);
      setRefreshPreviewModal(preview.data);
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Não foi possível carregar o preview do fechamento.");
    }
  };

  const editChargeMutation = useMutation({
    mutationFn: ({
      chargeId,
      notes,
      dueDate,
      total,
      billingIds,
    }: {
      chargeId: string;
      notes?: string;
      dueDate?: string;
      total?: number;
      billingIds?: string[];
    }) => chargeService.update(chargeId, { notes, dueDate, total, billingIds }),
    onSuccess: () => {
      toast.success("Cobrança atualizada.");
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao editar cobrança."),
  });

  const cancelChargeMutation = useMutation({
    mutationFn: (chargeId: string) => chargeService.cancel(chargeId),
    onSuccess: () => {
      toast.success("Cobrança cancelada. Os fechamentos voltaram para a lista e podem entrar em outra cobrança.");
      setChargeModal(null);
      setChargeModalBillingsEditMode(false);
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      queryClient.invalidateQueries({ queryKey: ["charges"] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao cancelar cobrança."),
  });

  const printInvoiceMutation = useMutation({
    mutationFn: (invoiceId: string) => invoiceService.generateInvoicePDF(invoiceId),
    onSuccess: (blob: Blob, invoiceId) => {
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `fatura-${invoiceId}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success("PDF da fatura gerado.");
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao imprimir fatura."),
  });

  const editInvoiceMutation = useMutation({
    mutationFn: ({ invoiceId, notes }: { invoiceId: string; notes: string }) =>
      invoiceService.updateInvoice(invoiceId, { notes }),
    onSuccess: () => {
      toast.success("Fatura atualizada.");
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao editar fatura."),
  });

  const cancelInvoiceMutation = useMutation({
    mutationFn: (invoiceId: string) => invoiceService.updateInvoiceStatus(invoiceId, "cancelled"),
    onSuccess: () => {
      toast.success("Fatura cancelada.");
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message || "Falha ao cancelar fatura."),
  });

  const handleFinBillSort = (key: FinBillSortKey) =>
    setFinBillSort((prev) => toggleColumnSort(prev, key));

  const billingsFilteredForTable = useMemo(
    () =>
      billings.filter((b: any) => billingMatchesBoardFilters(b, filterParamsBillings)),
    [billings, filterParamsBillings],
  );

  const tableBillings = useMemo(() => {
    return sortedTableRows(
      billingsFilteredForTable,
      finBillSort,
      {
        customer: (b: any) => String(b.customerId?.name || "").toLowerCase(),
        period: (b: any) => billingPeriodSortMs(b),
        type: (b: any) =>
          String(
            rentalTypeLabel[String(b.rentalType || "")] || b.rentalType || "",
          ).toLowerCase(),
        items: (b: any) =>
          (b.items || [])
            .map((item: any) => item?.itemId?.name || "")
            .filter(Boolean)
            .join(", ")
            .toLowerCase(),
        work: (b: any) =>
          String(b.rentalId?.workAddress?.workName || "").toLowerCase(),
        stage: (b: any) =>
          String(
            stageLabel[String(b.financialStage)] || b.financialStage || "",
          ).toLowerCase(),
        outstanding: (b: any) => getBillingOutstanding(b),
      },
      { tieBreaker: { key: "period", dir: "asc" } },
    );
  }, [billingsFilteredForTable, finBillSort]);

  useEffect(() => {
    if (!highlightBillingId) return;
    const el = document.getElementById(`billing-${highlightBillingId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightBillingId, tableBillings]);

  const billingMatchesGlobalFilter = useCallback(
    (billing: any) => billingMatchesBoardFilters(billing, filterParamsShared),
    [filterParamsShared],
  );

  const filteredCharges = useMemo(() => {
    return charges.filter((charge: any) => {
      const chargeStatus = String(charge.status || "");
      if (cancelledOnlyFilter) {
        if (chargeStatus !== "cancelled") return false;
      } else if (chargeStatusFilter) {
        if (chargeStatus !== chargeStatusFilter) return false;
      } else if (chargeStatus === "cancelled") {
        return false;
      }
      const chargeCustomerId = String(charge.customerId?._id || charge.customerId || "");
      const customerMatches = !customerFilter || chargeCustomerId === customerFilter;
      if (!customerMatches) return false;
      const relatedBillings = (charge.billingIds || []).filter((b: any) => !!b);
      if (!relatedBillings.length) return !itemFilter && !obraFilter && !periodStartFilter && !periodEndFilter;
      return relatedBillings.some((billing: any) => billingMatchesGlobalFilter(billing));
    });
  }, [
    charges,
      chargeStatusFilter,
      cancelledOnlyFilter,
      customerFilter,
    itemFilter,
    obraFilter,
    periodStartFilter,
    periodEndFilter,
    billingMatchesGlobalFilter,
  ]);

  const filteredInvoices = useMemo(() => {
    return invoices.filter((invoice: any) => {
      const invoiceStatus = String(invoice.status || "");
      if (cancelledOnlyFilter) {
        if (invoiceStatus !== "cancelled") return false;
      } else if (invoiceStatus === "cancelled") {
        return false;
      }
      const invoiceCustomerId = String(invoice.customerId?._id || invoice.customerId || "");
      const customerMatches = !customerFilter || invoiceCustomerId === customerFilter;
      if (!customerMatches) return false;
      const relatedBillings = (invoice.billingIds || []).filter((b: any) => !!b);
      if (!relatedBillings.length) return !itemFilter && !obraFilter && !periodStartFilter && !periodEndFilter;
      return relatedBillings.some((billing: any) => billingMatchesGlobalFilter(billing));
    });
  }, [
    invoices,
    cancelledOnlyFilter,
    customerFilter,
    itemFilter,
    obraFilter,
    periodStartFilter,
    periodEndFilter,
    billingMatchesGlobalFilter,
  ]);

  const refreshChargeModalFromBoard = useCallback(
    async (chargeId: string) => {
      await queryClient.invalidateQueries({ queryKey: ["financial-board"] });
      const boardResult = await queryClient.fetchQuery({
        queryKey: financialBoardQueryKey,
        queryFn: fetchFinancialBoard,
      });
      const updatedCharge = (boardResult?.data?.charges || []).find(
        (c: any) => String(c._id) === String(chargeId),
      );
      if (updatedCharge) {
        applyChargeModalState(updatedCharge);
      }
    },
    [queryClient, financialBoardQueryKey, fetchFinancialBoard, applyChargeModalState],
  );

  const availableBillingsForChargeModal = useMemo(() => {
    if (!chargeModal) return [];
    const customerId = String(chargeModal.customerId?._id || chargeModal.customerId || "");
    const currentIds = new Set([
      ...(chargeModal.billingIds || []).map((b: any) => String(b?._id || b)),
      ...chargeModalBillingIds,
    ]);
    return sortBillingsByPeriodOldestFirst(
      billings.filter((bill: any) => {
      const billCustomerId = String(bill.customerId?._id || bill.customerId || "");
      if (billCustomerId !== customerId) return false;
      const billId = String(bill._id);
      if (currentIds.has(billId)) return true;
      return isBillingEligibleForCharge(bill);
    }),
    );
  }, [chargeModal, chargeModalBillingIds, billings]);

  const handleCreateCharge = () => {
    if (selectedBillingIds.length < 1) {
      toast.info("Selecione ao menos um fechamento.");
      return;
    }
    if (selectedEligibleBillingIds.length !== selectedBillingIds.length) {
      toast.warning("Selecione apenas fechamentos pendentes, em aberto e sem cobrança/fatura.");
      setSelectedBillingIds(selectedEligibleBillingIds);
      return;
    }
    if (hasMixedCustomers) {
      toast.warning("Não é permitido agrupar fechamentos de clientes diferentes na mesma cobrança.");
      return;
    }
    createChargeMutation.mutate();
  };

  const handlePayChargePartialFromModal = () => {
    if (!chargeModal) return;
    const outstanding = Number(chargeModal.outstandingAmount || 0);
    const amount = parseMoneyBr(chargePartialAmount);
    const discount = parseMoneyBr(chargePartialDiscount);
    const additionalAmount = parseMoneyBr(chargePayAdditionalAmount);
    const additional =
      Number.isFinite(additionalAmount) && additionalAmount > 0 ? additionalAmount : 0;
    if (!Number.isFinite(amount) || amount < 0) {
      toast.warning("Informe um valor de baixa válido.");
      return;
    }
    if (!Number.isFinite(discount) || discount < 0) {
      toast.warning("Informe um desconto válido.");
      return;
    }
    if (amount + discount + additional <= 0) {
      toast.warning("Informe baixa, desconto ou valor adicional maior que zero.");
      return;
    }
    const effectiveOutstanding = Number((outstanding + additional).toFixed(2));
    if (amount + discount - effectiveOutstanding > 0.01) {
      toast.warning("Baixa + desconto não pode exceder o saldo da cobrança (incluindo adicional).");
      return;
    }
    if (!chargePaymentDate) {
      toast.warning("Informe a data de pagamento.");
      return;
    }
    payChargeMutation.mutate({
      chargeId: chargeModal._id,
      amount,
      discount: Number.isFinite(discount) && discount > 0 ? discount : 0,
      method: chargePartialMethod,
      paidAt: chargePaymentDate,
      additionalAmount: additional > 0 ? additional : undefined,
      additionalAmountReason:
        additional > 0 && chargePayAdditionalReason.trim()
          ? chargePayAdditionalReason.trim()
          : undefined,
    });
  };

  const openChargeModal = (charge: any) => {
    applyChargeModalState(charge);
  };

  const chargePartialAmountIsFullSettle = (amount: number) =>
    Math.abs(amount - chargePartialEffectiveSettleBase) < 0.01;

  const applyChargePayAdditionalAmount = (raw: string, finalize: boolean) => {
    const formatted = finalize
      ? formatMoneyInputBr(parseMoneyBr(raw))
      : formatMoneyInputBrLive(raw);
    const nextAdditional = parseMoneyBr(formatted);
    const safeAdditional =
      Number.isFinite(nextAdditional) && nextAdditional > 0 ? nextAdditional : 0;
    const outstanding = Math.max(0, Number(chargeModal?.outstandingAmount || 0));
    const prevAdditional = chargePartialPrevAdditionalRef.current;
    const prevEffectiveBase = Math.round((outstanding + prevAdditional) * 100) / 100;
    const nextEffectiveBase = Math.round((outstanding + safeAdditional) * 100) / 100;
    const currentAmount = parseMoneyBr(chargePartialAmount);
    const discount = parseMoneyBr(chargePartialDiscount);
    const safeDiscount = Number.isFinite(discount) && discount > 0 ? discount : 0;
    const safeAmount = Number.isFinite(currentAmount) ? Math.max(0, currentAmount) : 0;
    const atFullSettle =
      Math.abs(safeAmount + safeDiscount - prevEffectiveBase) < 0.01 ||
      Math.abs(safeAmount - prevEffectiveBase) < 0.01 ||
      chargePartialDiscountLinksAmountRef.current;

    chargePartialPrevAdditionalRef.current = safeAdditional;
    setChargePayAdditionalAmount(formatted);

    if (atFullSettle) {
      const nextAmount = Math.max(0, nextEffectiveBase - safeDiscount);
      setChargePartialAmount(formatMoneyInputBr(nextAmount));
    }
  };

  const applyChargePartialDiscount = (
    discountRaw: string,
    amountRawForCheck: string,
    finalize: boolean,
  ) => {
    const discountFormatted = finalize
      ? formatMoneyInputBr(parseMoneyBr(discountRaw))
      : formatMoneyInputBrLive(discountRaw);
    const discount = parseMoneyBr(discountFormatted);
    const currentAmount = parseMoneyBr(amountRawForCheck);
    const safeAmount = Number.isFinite(currentAmount) ? Math.max(0, currentAmount) : 0;

    if (!Number.isFinite(discount)) {
      setChargePartialDiscount(discountFormatted);
      return;
    }

    if (chargePartialAmountIsFullSettle(safeAmount)) {
      chargePartialDiscountLinksAmountRef.current = true;
    }

    if (chargePartialDiscountLinksAmountRef.current) {
      const cappedDiscount = Math.min(Math.max(0, discount), chargePartialEffectiveSettleBase);
      const nextAmount = Math.max(0, chargePartialEffectiveSettleBase - cappedDiscount);
      setChargePartialDiscount(
        finalize
          ? formatMoneyInputBr(cappedDiscount)
          : cappedDiscount !== discount
            ? formatMoneyInputBr(cappedDiscount)
            : discountFormatted,
      );
      setChargePartialAmount(formatMoneyInputBr(nextAmount));
      return;
    }

    const maxDiscount = Math.max(0, chargePartialEffectiveSettleBase - safeAmount);
    const cappedDiscount = Math.min(Math.max(0, discount), maxDiscount);
    setChargePartialDiscount(
      finalize
        ? formatMoneyInputBr(cappedDiscount)
        : cappedDiscount !== discount
          ? formatMoneyInputBr(cappedDiscount)
          : discountFormatted,
    );
  };

  const syncChargePartialFromDiscount = (discountRaw: string) => {
    applyChargePartialDiscount(discountRaw, chargePartialAmount, false);
  };

  const finalizeChargePartialFromDiscount = (discountRaw: string) => {
    applyChargePartialDiscount(discountRaw, chargePartialAmount, true);
  };

  const syncChargePartialFromAmount = (amountRaw: string) => {
    chargePartialDiscountLinksAmountRef.current = false;
    setChargePartialAmount(formatMoneyInputBrLive(amountRaw));
  };

  const finalizeChargePartialFromAmount = (amountRaw: string) => {
    chargePartialDiscountLinksAmountRef.current = false;
    const amount = parseMoneyBr(amountRaw);
    const cappedAmount = Number.isFinite(amount)
      ? Math.min(Math.max(0, amount), chargePartialEffectiveSettleBase)
      : 0;
    setChargePartialAmount(formatMoneyInputBr(cappedAmount));
  };

  const chargeModalLinkedBillings = useMemo(() => {
    if (!chargeModal) return [];
    const idSet = new Set(chargeModalBillingIds);
    const fromBoard = billings.filter((b: any) => idSet.has(String(b._id)));
    if (fromBoard.length >= idSet.size) return sortBillingsByPeriodOldestFirst(fromBoard);
    const boardIds = new Set(fromBoard.map((b: any) => String(b._id)));
    const fromCharge = (chargeModal.billingIds || []).filter(
      (b: any) => b && typeof b === "object" && idSet.has(String(b._id)) && !boardIds.has(String(b._id)),
    );
    return sortBillingsByPeriodOldestFirst([...fromBoard, ...fromCharge]);
  }, [chargeModal, chargeModalBillingIds, billings]);

  const chargeModalObraLabel = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const bill of chargeModalLinkedBillings) {
      const label = getBillingWorkNameLabel(bill);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      names.push(label);
    }
    return names.join(", ");
  }, [chargeModalLinkedBillings]);

  const chargeModalContact = useMemo(() => {
    if (!chargeModal) return null;
    const info = getChargeContactInfo({
      ...chargeModal,
      billingIds: chargeModalLinkedBillings.length
        ? chargeModalLinkedBillings
        : chargeModal.billingIds,
    });
    if (!info.name && !info.phone) return null;
    return info;
  }, [chargeModal, chargeModalLinkedBillings]);

  const chargeModalExistingInvoice = useMemo(
    () =>
      chargeModal
        ? resolveInvoiceForCharge(
            chargeModalBillingIds,
            chargeModalLinkedBillings,
            invoices,
          )
        : null,
    [chargeModal, chargeModalBillingIds, chargeModalLinkedBillings, invoices],
  );

  const chargeModalCanGenerateInvoice = useMemo(() => {
    if (
      !canManageFinancialUser ||
      !chargeModal ||
      chargeModal.status === "cancelled" ||
      chargeModalExistingInvoice
    ) {
      return false;
    }
    return chargeModalBillingIds.some((billingId) => {
      const billing =
        chargeModalLinkedBillings.find((b: any) => String(b._id) === String(billingId)) ||
        billings.find((b: any) => String(b._id) === String(billingId));
      return !billing || isBillingEligibleForInvoiceDocument(billing);
    });
  }, [
    canManageFinancialUser,
    chargeModal,
    chargeModalExistingInvoice,
    chargeModalBillingIds,
    chargeModalLinkedBillings,
    billings,
  ]);

  const handleGenerateInvoiceFromCharge = () => {
    if (!chargeModal) return;
    if (invoiceIssuerBoardOptions.length > 0 && !invoiceBillingIssuerForCreate.trim()) {
      toast.warning("Selecione o CNPJ emissor da fatura.");
      return;
    }

    const resolveBillingRecord = (billingId: string) =>
      chargeModalLinkedBillings.find((b: any) => String(b._id) === billingId) ||
      billings.find((b: any) => String(b._id) === billingId) ||
      (chargeModal.billingIds || []).find(
        (b: any) => b && typeof b === "object" && String(b._id) === billingId,
      );

    const billingIdCandidates = Array.from(
      new Set(
        chargeModalBillingIds
          .map((id) => String(id).trim())
          .filter((id) => id && id !== "null" && id !== "undefined"),
      ),
    );

    if (!billingIdCandidates.length) {
      toast.warning("Esta cobrança não possui fechamentos vinculados.");
      return;
    }

    const eligibleBillingIds: string[] = [];
    for (const billingId of billingIdCandidates) {
      const billing = resolveBillingRecord(billingId);
      if (!billing) {
        eligibleBillingIds.push(billingId);
        continue;
      }
      if (isBillingEligibleForInvoiceDocument(billing)) {
        eligibleBillingIds.push(billingId);
      }
    }

    if (!eligibleBillingIds.length) {
      toast.warning(
        "Nenhum fechamento disponível para fatura (cancelados ou já vinculados a uma fatura).",
      );
      return;
    }

    if (eligibleBillingIds.length < billingIdCandidates.length) {
      toast.info("A fatura incluirá apenas fechamentos ainda sem nota fiscal vinculada.");
    }

    generateInvoiceMutation.mutate({
      chargeId: chargeModal._id,
      billingIds: eligibleBillingIds,
    });
  };

  const startChargeModalBillingsEdit = () => {
    setChargeModalBillingIdsSnapshot([...chargeModalBillingIds]);
    setChargeModalBillingsEditMode(true);
  };

  const cancelChargeModalBillingsEdit = () => {
    setChargeModalBillingIds(chargeModalBillingIdsSnapshot);
    setChargeModalBillingsEditMode(false);
  };

  const finishChargeModalBillingsEdit = () => {
    if (!chargeModal) {
      setChargeModalBillingsEditMode(false);
      return;
    }
    const snapshotSet = new Set(chargeModalBillingIdsSnapshot.map(String));
    const billingsChanged =
      chargeModalBillingIds.length !== chargeModalBillingIdsSnapshot.length ||
      chargeModalBillingIds.some((id) => !snapshotSet.has(String(id)));

    if (!billingsChanged) {
      setChargeModalBillingsEditMode(false);
      return;
    }
    if (isChargeEditLocked(chargeModal)) {
      toast.info("Esta cobrança não pode mais ser alterada.");
      return;
    }
    if (chargeModalBillingIds.length === 0) {
      toast.warning("Selecione ao menos um fechamento para a cobrança.");
      return;
    }

    editChargeMutation.mutate(
      {
        chargeId: chargeModal._id,
        billingIds: chargeModalBillingIds,
        total: parseMoneyBr(chargeModalTotal),
      } as any,
      {
        onSuccess: async () => {
          setChargeModalBillingsEditMode(false);
          await refreshChargeModalFromBoard(chargeModal._id);
        },
      },
    );
  };

  const openInvoiceModal = (invoice: any) => {
    setInvoiceModal(invoice);
    setInvoiceModalNotes(String(invoice.notes || ""));
  };

  const handleSaveChargeFromModal = () => {
    if (!chargeModal) return;
    if (isChargeEditLocked(chargeModal)) {
      toast.info("Esta cobrança não pode mais ser alterada.");
      return;
    }
    if (chargeModalBillingIds.length === 0) {
      toast.warning("Selecione ao menos um fechamento para a cobrança.");
      return;
    }
    editChargeMutation.mutate(
      {
        chargeId: chargeModal._id,
        notes: chargeModalNotes,
        dueDate: chargeModalDueDate || undefined,
        total: parseMoneyBr(chargeModalTotal),
        billingIds: chargeModalBillingIds,
      } as any,
      {
        onSuccess: () => {
          setChargeModal(null);
        },
      },
    );
  };

  const handleSaveInvoiceFromModal = () => {
    if (!invoiceModal) return;
    editInvoiceMutation.mutate(
      { invoiceId: invoiceModal._id, notes: invoiceModalNotes },
      {
        onSuccess: () => setInvoiceModal(null),
      },
    );
  };

  const chargeModalViewOnly =
    !canManageFinancialUser ||
    Boolean(chargeModal && isChargeEditLocked(chargeModal));
  const chargeModalCanReverseBaixa = Boolean(
    canManageFinancialUser &&
      chargeModal &&
      chargeModal.status !== "cancelled" &&
      Number(chargeModal.paidAmount || 0) > 0.01 &&
      Array.isArray(chargeModal.payments) &&
      chargeModal.payments.length > 0,
  );
  /** Cobrança cancelada não gera NF a partir deste fluxo; quitada (paga) pode — só gestores. */
  const chargeModalShowInvoiceSection = Boolean(
    canManageFinancialUser &&
      chargeModal &&
      chargeModal.status !== "cancelled",
  );
  const invoiceModalReadOnly = !canManageFinancialUser;

  /** Soma dos fechamentos marcados no modal da cobrança — atualiza o valor total antes de salvar. */
  const chargeModalSelectedBillingsTotal = useMemo(() => {
    if (!chargeModal) return 0;
    const idSet = new Set(chargeModalBillingIds);
    return billings
      .filter((b: any) => idSet.has(String(b._id)))
      .reduce((acc: number, b: any) => acc + getBillingOutstanding(b), 0);
  }, [billings, chargeModal, chargeModalBillingIds]);

  useEffect(() => {
    if (!chargeModal || chargeModalViewOnly) return;
    setChargeModalTotal(formatMoneyInputBr(chargeModalSelectedBillingsTotal));
  }, [chargeModal, chargeModalSelectedBillingsTotal, chargeModalViewOnly]);

  const chargePartialBaixaSummary = useMemo(() => {
    const outstanding = Math.max(0, Number(chargeModal?.outstandingAmount || 0));
    const amount = parseMoneyBr(chargePartialAmount);
    const discount = parseMoneyBr(chargePartialDiscount);
    const additionalRaw = parseMoneyBr(chargePayAdditionalAmount);
    const additional =
      Number.isFinite(additionalRaw) && additionalRaw > 0 ? additionalRaw : 0;
    const received = Number.isFinite(amount) && amount > 0 ? amount : 0;
    const discountValue = Number.isFinite(discount) && discount > 0 ? discount : 0;
    const totalSettled = Math.round((received + discountValue) * 100) / 100;
    const effectiveOutstanding = Math.round((outstanding + additional) * 100) / 100;
    const remaining = Math.max(0, Math.round((effectiveOutstanding - totalSettled) * 100) / 100);
    return {
      outstanding,
      additional,
      effectiveOutstanding,
      received,
      discountValue,
      totalSettled,
      remaining,
    };
  }, [chargeModal, chargePartialAmount, chargePartialDiscount, chargePayAdditionalAmount]);

  const selectBoardCustomerFilter = (id: string) => {
    updateFilterParam("customer", id);
    setBoardCustomerSearch("");
    setShowBoardCustomerDropdown(false);
  };

  const clearBoardCustomerFilter = () => {
    updateFilterParam("customer", "");
    setBoardCustomerSearch("");
    setShowBoardCustomerDropdown(false);
  };

  if (!features.financialUnifiedModule) {
    return (
      <Layout title="Financeiro" backTo={financeBackTo} backLabel={financeBackLabel}>
        <p className="text-sm text-gray-600">Módulo financeiro unificado está desabilitado por feature flag.</p>
      </Layout>
    );
  }

  return (
    <Layout title="Financeiro" backTo={financeBackTo} backLabel={financeBackLabel}>
      <div className="space-y-6">
        {!canManageFinancialUser ? (
          <div
            className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-100"
            role="status"
          >
            Modo consulta: você pode filtrar listas e gerar PDF de fechamentos, cobranças e
            faturas. Alterações financeiras são restritas a administradores.
          </div>
        ) : null}

        <details className="border rounded-md p-4 bg-white dark:bg-gray-800">
          <summary className="cursor-pointer font-semibold">
            Filtros (cliente, item, obra e período — todas as abas)
          </summary>
          <div className="mt-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="relative min-w-0">
              <label className="block text-2xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                Cliente
              </label>
              <div className="relative">
                <input
                  type="text"
                  autoComplete="off"
                  placeholder={
                    boardCustomersCatalogLoading
                      ? "Carregando clientes..."
                      : "Nome ou documento — digite para filtrar"
                  }
                  disabled={boardCustomersCatalogLoading}
                  value={customerFilter ? selectedBoardCustomerLabel : boardCustomerSearch}
                  onChange={(e) => {
                    if (customerFilter) return;
                    setBoardCustomerSearch(e.target.value);
                    setShowBoardCustomerDropdown(true);
                  }}
                  onFocus={() => {
                    if (!customerFilter) setShowBoardCustomerDropdown(true);
                  }}
                  onBlur={() => {
                    window.setTimeout(() => setShowBoardCustomerDropdown(false), 200);
                  }}
                  className="w-full border rounded-md px-2 py-2 pr-9 text-sm bg-white dark:bg-gray-900"
                />
                {customerFilter ? (
                  <button
                    type="button"
                    aria-label="Limpar filtro de cliente"
                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1.5 text-gray-400 hover:text-gray-700 dark:text-gray-500 dark:hover:text-gray-200"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={clearBoardCustomerFilter}
                  >
                    ✕
                  </button>
                ) : null}
                {showBoardCustomerDropdown &&
                !customerFilter &&
                filteredBoardCustomers.length > 0 ? (
                  <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-gray-200 bg-white shadow-lg dark:border-gray-600 dark:bg-gray-800">
                    {filteredBoardCustomers.slice(0, 25).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectBoardCustomerFilter(c.id)}
                      >
                        <span className="font-medium text-gray-900 dark:text-gray-100">{c.name}</span>
                        {c.cpfCnpj ? (
                          <span className="mt-0.5 block text-2xs text-gray-500 dark:text-gray-400">
                            {formatDocumentForDisplay(String(c.cpfCnpj))}
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            <input
              value={itemFilter}
              onChange={(e) => updateFilterParam("item", e.target.value)}
              className="border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
              placeholder="Filtrar por item"
            />

            <input
              value={obraFilter}
              onChange={(e) => updateFilterParam("obra", e.target.value)}
              className="border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
              placeholder="Filtrar por obra"
            />

            <input
              type="date"
              value={periodStartFilter}
              onChange={(e) => updateFilterParam("start", e.target.value)}
              className="border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
            />

            <input
              type="date"
              value={periodEndFilter}
              onChange={(e) => updateFilterParam("end", e.target.value)}
              className="border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
            />
          </div>
          <label className="mt-4 flex items-center gap-2 text-sm cursor-pointer select-none">
            <input
              type="checkbox"
              className="rounded border-gray-300"
              checked={cancelledOnlyFilter}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.checked) {
                  next.set(CANCELLED_FILTER_PARAM, CANCELLED_FILTER_VALUE);
                  next.set(WITHOUT_CHARGE_FILTER_PARAM, "0");
                } else {
                  next.delete(CANCELLED_FILTER_PARAM);
                }
                setSearchParams(next, { replace: true });
              }}
            />
            <span>Só cancelados (escondidos da listagem do dia a dia)</span>
          </label>
          <label className="mt-4 flex items-center gap-2 text-sm cursor-pointer select-none">
            <input
              type="checkbox"
              className="rounded border-gray-300"
              checked={deadDebtOnlyFilter}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.checked) {
                  next.set(DEAD_DEBT_FILTER_PARAM, DEAD_DEBT_FILTER_VALUE);
                  next.set(WITHOUT_CHARGE_FILTER_PARAM, "0");
                } else {
                  next.delete(DEAD_DEBT_FILTER_PARAM);
                }
                setSearchParams(next, { replace: true });
              }}
            />
            <span>
              Só dívidas mortas (clientes marcados — para baixa ou nova tentativa de cobrança)
            </span>
          </label>
          <label className="mt-4 flex items-center gap-2 text-sm cursor-pointer select-none">
            <input
              type="checkbox"
              className="rounded border-gray-300"
              checked={withoutChargeOnlyFilter}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.checked) {
                  next.delete(WITHOUT_CHARGE_FILTER_PARAM);
                } else {
                  next.set(WITHOUT_CHARGE_FILTER_PARAM, "0");
                }
                setSearchParams(next, { replace: true });
              }}
            />
            <span>
              Na aba Fechamentos: apenas sem cobrança gerada (não afeta Cobranças nem Faturas)
            </span>
          </label>

          <div className="mt-3">
            <button
              type="button"
              onClick={() => {
                setBoardCustomerSearch("");
                setShowBoardCustomerDropdown(false);
                setSearchParams({}, { replace: true });
              }}
              className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-md text-sm"
            >
              Limpar filtros
            </button>
          </div>
        </details>

        {cancelledOnlyFilter ? (
          <div
            role="status"
            className="rounded-lg border border-gray-300 bg-gray-50 px-4 py-3 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
          >
            Exibindo só registros <strong>cancelados</strong>. Para voltar ao dia a dia,
            desmarque o filtro.
          </div>
        ) : null}
        {deadDebtOnlyFilter ? (
          <div
            role="status"
            className="rounded-lg border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
          >
            Exibindo só fechamentos e cobranças marcados como <strong>dívida morta</strong>.
            Baixe ou tente cobrar por aqui. Para voltar ao dia a dia, desmarque o filtro.
          </div>
        ) : null}

        <div className="border rounded-md p-2">
          <div className="flex flex-wrap gap-2 mb-3 items-center">
            <button
              className={`px-3 py-1.5 rounded-md text-sm ${activeTab === "billings" ? "bg-indigo-600 text-white" : "border"}`}
              onClick={() => setActiveTab("billings")}
            >
              Fechamentos
            </button>
            <button
              className={`px-3 py-1.5 rounded-md text-sm ${activeTab === "charges" ? "bg-indigo-600 text-white" : "border"}`}
              onClick={() => setActiveTab("charges")}
            >
              Cobranças
            </button>
            <button
              className={`px-3 py-1.5 rounded-md text-sm ${activeTab === "invoices" ? "bg-indigo-600 text-white" : "border"}`}
              onClick={() => setActiveTab("invoices")}
            >
              Faturas
            </button>
            {canManageFinancialUser ? (
              <button
                type="button"
                className="px-3 py-1.5 rounded-md text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => {
                  resetStandaloneServiceForm();
                  setShowStandaloneServiceModal(true);
                }}
              >
                Cobrar serviço avulso
              </button>
            ) : null}
            <button
              type="button"
              className={`ml-auto px-3 py-1.5 rounded-md text-sm font-medium ${
                cancelledOnlyFilter
                  ? "bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900"
                  : "border border-gray-300 text-gray-700 dark:border-gray-600 dark:text-gray-200"
              }`}
              onClick={() => {
                const next = new URLSearchParams(searchParams);
                if (cancelledOnlyFilter) {
                  next.delete(CANCELLED_FILTER_PARAM);
                } else {
                  next.set(CANCELLED_FILTER_PARAM, CANCELLED_FILTER_VALUE);
                  next.set(WITHOUT_CHARGE_FILTER_PARAM, "0");
                }
                setSearchParams(next, { replace: true });
              }}
              title="Mostrar só fechamentos, cobranças e faturas cancelados"
            >
              Cancelados
            </button>
            <button
              type="button"
              className={`px-3 py-1.5 rounded-md text-sm font-medium ${
                deadDebtOnlyFilter
                  ? "bg-amber-600 text-white"
                  : "border border-amber-400 text-amber-800 dark:text-amber-200"
              }`}
              onClick={() => {
                const next = new URLSearchParams(searchParams);
                if (deadDebtOnlyFilter) {
                  next.delete(DEAD_DEBT_FILTER_PARAM);
                } else {
                  next.set(DEAD_DEBT_FILTER_PARAM, DEAD_DEBT_FILTER_VALUE);
                  next.set(WITHOUT_CHARGE_FILTER_PARAM, "0");
                }
                setSearchParams(next, { replace: true });
              }}
              title="Fechamentos e cobranças marcados como dívida morta — escondidos do dia a dia"
            >
              Dívidas mortas
            </button>
          </div>

          {activeTab === "billings" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex flex-col gap-1 min-w-[200px]">
                  <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Lista de fechamentos</p>
                  <p className="text-2xs text-gray-500 dark:text-gray-400">
                    {canManageFinancialUser
                      ? "Marque linhas elegíveis e use Criar cobrança. Dívida morta esconde o fechamento do dia a dia."
                      : "Consulte os fechamentos e use o botão PDF em cada linha."}
                  </p>
                </div>
                {canManageFinancialUser ? (
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={handleCreateCharge}
                      disabled={
                        selectedEligibleBillingIds.length === 0 || createChargeMutation.isPending
                      }
                      className="px-4 py-2 bg-indigo-600 text-white rounded-md text-sm font-medium shadow-sm hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      {createChargeMutation.isPending ? "Criando…" : "Criar cobrança"}
                    </button>
                    {selectedEligibleBillingIds.length > 0 && (
                      <span className="text-2xs text-gray-500 dark:text-gray-400 text-right max-w-[260px]">
                        {selectedEligibleBillingIds.length} fechamento(s) elegível(is) para nova cobrança
                        <span className="block mt-0.5 font-medium tabular-nums text-gray-700 dark:text-gray-200">
                          Soma em aberto: {formatCurrencyBr(selectedBillingsOutstandingTotal)}
                        </span>
                      </span>
                    )}
                    {hasMixedCustomers && (
                      <p className="text-2xs text-amber-600 dark:text-amber-400 text-right max-w-[260px]">
                        Fechamentos de clientes diferentes — agrupe apenas o mesmo cliente.
                      </p>
                    )}
                  </div>
                ) : null}
              </div>

              <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-gray-700">
                  <table className="min-w-[960px] w-full text-sm text-left">
                    <thead className="bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200">
                      <tr>
                        {canManageFinancialUser ? (
                          <th className="px-2 py-2 w-10 text-center">Sel.</th>
                        ) : null}
                        <SortableTh<FinBillSortKey>
                          columnKey="customer"
                          label="Cliente"
                          sort={finBillSort}
                          onSort={handleFinBillSort}
                          thClassName="px-2 py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
                        />
                        <SortableTh<FinBillSortKey>
                          columnKey="period"
                          label="Período"
                          sort={finBillSort}
                          onSort={handleFinBillSort}
                          thClassName="px-2 py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
                        />
                        <SortableTh<FinBillSortKey>
                          columnKey="type"
                          label="Tipo"
                          sort={finBillSort}
                          onSort={handleFinBillSort}
                          thClassName="px-2 py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
                        />
                        <SortableTh<FinBillSortKey>
                          columnKey="items"
                          label="Itens"
                          sort={finBillSort}
                          onSort={handleFinBillSort}
                          thClassName="px-2 py-2 min-w-[140px] text-sm font-medium text-gray-700 dark:text-gray-200"
                        />
                        <SortableTh<FinBillSortKey>
                          columnKey="work"
                          label="Obra"
                          sort={finBillSort}
                          onSort={handleFinBillSort}
                          thClassName="px-2 py-2 min-w-[120px] text-sm font-medium text-gray-700 dark:text-gray-200"
                        />
                        <SortableTh<FinBillSortKey>
                          columnKey="stage"
                          label="Etapa"
                          sort={finBillSort}
                          onSort={handleFinBillSort}
                          thClassName="px-2 py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
                        />
                        <SortableTh<FinBillSortKey>
                          columnKey="outstanding"
                          label="Em aberto"
                          align="right"
                          sort={finBillSort}
                          onSort={handleFinBillSort}
                          thClassName="px-2 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 whitespace-nowrap"
                        />
                        <th className="px-2 py-2 min-w-[200px] text-sm font-medium text-gray-700 dark:text-gray-200">
                          Ações
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700 bg-white dark:bg-gray-900">
                      {tableBillings.length === 0 ? (
                        <tr>
                          <td
                            colSpan={canManageFinancialUser ? 9 : 8}
                            className="px-3 py-6 text-center text-gray-500"
                          >
                            Nenhum fechamento com os filtros atuais.
                          </td>
                        </tr>
                      ) : (
                        tableBillings.map((bill: any) => {
                          const rentalIdStr = String(bill.rentalId?._id || bill.rentalId || "");
                          const itemLabels = getBillingCompositionLabels(
                            { items: bill.items ?? [], services: bill.services ?? [] },
                            (it: any) =>
                              typeof it.itemId === "object" && it.itemId?.name
                                ? it.itemId.name
                                : "Item",
                          );
                          const tipo = !billingHasRentalLink(bill)
                            ? "Serviço"
                            : rentalTypeLabel[String(bill.rentalType || "")] || bill.rentalType || "—";
                          const canSelectForCharge = isBillingEligibleForCharge(bill);
                          const isHighlighted = highlightBillingId === String(bill._id);
                          const billingIsDeadDebt = Boolean(
                            bill.isDeadDebt || bill.customerId?.isDeadDebt,
                          );
                          return (
                            <tr
                              key={bill._id}
                              id={`billing-${bill._id}`}
                              className={
                                isHighlighted
                                  ? "bg-indigo-50 dark:bg-indigo-950/40 ring-2 ring-inset ring-indigo-300 dark:ring-indigo-700 scroll-mt-24"
                                  : billingIsDeadDebt
                                    ? "bg-amber-50/80 dark:bg-amber-950/30 hover:bg-amber-100/80 dark:hover:bg-amber-950/45"
                                    : "hover:bg-gray-50 dark:hover:bg-gray-800/80"
                              }
                            >
                              {canManageFinancialUser ? (
                                <td className="px-2 py-2 text-center">
                                  {canSelectForCharge ? (
                                    <input
                                      type="checkbox"
                                      checked={selectedBillingIds.includes(bill._id)}
                                      onChange={(e) => {
                                        setSelectedBillingIds((current) =>
                                          e.target.checked
                                            ? [...current, bill._id]
                                            : current.filter((id) => id !== bill._id),
                                        );
                                      }}
                                      aria-label={`Selecionar fechamento ${bill.billingNumber || bill._id}`}
                                    />
                                  ) : (
                                    <span className="text-gray-300 dark:text-gray-600">—</span>
                                  )}
                                </td>
                              ) : null}
                              <td className="px-2 py-2 font-medium">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span>{bill.customerId?.name || "Cliente"}</span>
                                  {billingIsDeadDebt ? (
                                    <span className="inline-flex px-1.5 py-0.5 rounded text-2xs font-medium bg-amber-200 text-amber-950 dark:bg-amber-900/70 dark:text-amber-100">
                                      Dívida morta
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td className="px-2 py-2 whitespace-nowrap">
                                {bill.periodStart
                                  ? formatDateNoTimezoneShift(bill.periodStart)
                                  : "—"}{" "}
                                –{" "}
                                {bill.periodEnd
                                  ? formatDateNoTimezoneShift(bill.periodEnd)
                                  : "—"}
                              </td>
                              <td className="px-2 py-2 whitespace-nowrap">{tipo}</td>
                              <td className="px-2 py-2 text-gray-700 dark:text-gray-300 max-w-[220px]">
                                {itemLabels.length > 0 ? (
                                  <div className="max-h-16 overflow-y-auto pr-1 space-y-0.5 text-2xs leading-tight">
                                    {itemLabels.map((label: string, index: number) => (
                                      <div key={`${bill._id}-item-${index}`} className="truncate" title={label}>
                                        {label}
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <span>—</span>
                                )}
                              </td>
                              <td className="px-2 py-2 max-w-[160px] truncate" title={bill.rentalId?.workAddress?.workName || ""}>
                                {bill.rentalId?.workAddress?.workName ||
                                  (!billingHasRentalLink(bill) ? "Serviço avulso" : "—")}
                              </td>
                              <td className="px-2 py-2 whitespace-nowrap">
                                {stageLabel[String(bill.financialStage)] || bill.financialStage || "—"}
                              </td>
                              <td className="px-2 py-2 text-right whitespace-nowrap">
                                <div>
                                  {formatCurrencyBr(getBillingOutstanding(bill))}
                                  {Number(bill.calculation?.additionalAmount || 0) > 0.01 ? (
                                    <div
                                      className="text-2xs text-amber-700 dark:text-amber-300"
                                      title={
                                        bill.calculation?.additionalAmountReason ||
                                        "Valor adicional"
                                      }
                                    >
                                      +{" "}
                                      {formatCurrencyBr(
                                        bill.calculation?.additionalAmount || 0,
                                      )}{" "}
                                      adicional
                                    </div>
                                  ) : null}
                                </div>
                              </td>
                              <td className="px-2 py-2">
                                <div className="flex flex-wrap gap-1">
                                  {rentalIdStr ? (
                                    <Link
                                      to={`/rentals/${rentalIdStr}`}
                                      state={{
                                        returnTo: `/finance${
                                          searchParams.toString()
                                            ? `?${searchParams.toString()}`
                                            : ""
                                        }`,
                                      }}
                                      className="px-2 py-0.5 rounded border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                                      title="Abrir o aluguel (consulta, edição e devoluções de itens)"
                                    >
                                      Aluguel / devoluções
                                    </Link>
                                  ) : null}
                                  <button
                                    type="button"
                                    className="px-2 py-0.5 border rounded text-xs"
                                    onClick={() => printBillingMutation.mutate(bill._id)}
                                  >
                                    PDF
                                  </button>
                                  {canManageFinancialUser ? (
                                    <>
                                      <button
                                        type="button"
                                        className="px-2 py-0.5 border rounded text-xs"
                                        onClick={() => {
                                          const notes = window.prompt(
                                            "Editar observações do fechamento:",
                                            bill.notes || "",
                                          );
                                          if (notes !== null)
                                            editBillingMutation.mutate({ billingId: bill._id, notes });
                                        }}
                                      >
                                        Obs.
                                      </button>
                                      {bill.status !== "paid" && bill.status !== "cancelled" ? (
                                        <button
                                          type="button"
                                          className="px-2 py-0.5 border rounded text-xs text-amber-800 dark:text-amber-200"
                                          onClick={() => {
                                            const amountStr = window.prompt(
                                              "Valor adicional (R$) — somado ao fechamento:",
                                              formatMoneyInputBr(
                                                bill.calculation?.additionalAmount || 0,
                                              ),
                                            );
                                            if (amountStr === null) return;
                                            const reason =
                                              window.prompt(
                                                "Motivo do adicional (danos, defeitos…):",
                                                bill.calculation?.additionalAmountReason || "",
                                              ) ?? "";
                                            const additionalAmount = parseMoneyBr(amountStr);
                                            if (
                                              !Number.isFinite(additionalAmount) ||
                                              additionalAmount < 0
                                            ) {
                                              toast.error("Valor adicional inválido.");
                                              return;
                                            }
                                            editBillingMutation.mutate({
                                              billingId: bill._id,
                                              additionalAmount,
                                              additionalAmountReason: reason.trim(),
                                            });
                                          }}
                                        >
                                          Adicional
                                        </button>
                                      ) : null}
                                      {bill.status !== "paid" &&
                                      bill.status !== "cancelled" ? (
                                      <button
                                        type="button"
                                        className="px-2 py-0.5 border rounded text-xs text-red-600"
                                        onClick={() => {
                                          const ok = window.confirm(
                                            billingHasRentalLink(bill)
                                              ? "Cancelar este fechamento? Depois você pode gerar um novo em “Atualizar fechamentos” no aluguel."
                                              : "Cancelar este fechamento de serviço avulso?",
                                          );
                                          if (!ok) return;
                                          cancelBillingMutation.mutate(bill._id);
                                        }}
                                      >
                                        Cancelar
                                      </button>
                                      ) : null}
                                      {bill.status !== "paid" &&
                                      bill.status !== "cancelled" &&
                                      billingHasRentalLink(bill) ? (
                                        <button
                                          type="button"
                                          className="px-2 py-0.5 border rounded text-xs"
                                          onClick={() => void handlePreviewAndRefreshBilling(bill._id)}
                                        >
                                          Atualizar
                                        </button>
                                      ) : null}
                                      {canMarkAsDeadDebt(bill.status) ? (
                                        <button
                                          type="button"
                                          className={`px-2 py-0.5 border rounded text-xs ${
                                            bill.isDeadDebt
                                              ? "border-amber-400 text-amber-900 dark:text-amber-200"
                                              : "border-amber-300 text-amber-800 dark:text-amber-200"
                                          }`}
                                          disabled={toggleBillingDeadDebtMutation.isPending}
                                          onClick={() => {
                                            const next = !Boolean(bill.isDeadDebt);
                                            if (!confirmToggleDeadDebt("fechamento", Boolean(bill.isDeadDebt))) {
                                              return;
                                            }
                                            toggleBillingDeadDebtMutation.mutate({
                                              billingId: bill._id,
                                              isDeadDebt: next,
                                            });
                                          }}
                                        >
                                          {bill.isDeadDebt ? "Reativar" : "Dívida morta"}
                                        </button>
                                      ) : null}
                                    </>
                                  ) : null}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
            </div>
          )}

          {activeTab === "charges" && (
            <div className="border rounded-md p-4">
              <h3 className="font-semibold mb-1">Cobranças</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                Duplo clique em uma cobrança para abrir detalhes completos e ações.
              </p>
              <div className="mb-4 max-w-xs">
                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                  Status da cobrança
                </label>
                <select
                  value={chargeStatusFilter}
                  onChange={(e) => setChargeStatusFilter(e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                >
                  <option value="">Todos (sem cancelados)</option>
                  {Object.entries(chargeStatusLabel).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              {filteredCharges.length === 0 ? (
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  {charges.length === 0
                    ? "Nenhuma cobrança criada ainda."
                    : "Nenhuma cobrança com os filtros atuais."}
                </p>
              ) : (
                <div className="space-y-2">
                  {filteredCharges.map((charge: any) => {
                    const chargeObraLabel = getChargeWorkNamesLabel(charge);
                    const chargeDueOrPeriodLabel = getChargeDueOrPeriodLabel(charge);
                    const chargeFinancialResponsibleLabel =
                      getChargeFinancialResponsibleLabel(charge);
                    const chargeRentalLinks = getChargeRentalLinks(charge);
                    const chargeIsDeadDebt = Boolean(
                      charge.isDeadDebt || charge.customerId?.isDeadDebt,
                    );
                    return (
                    <div
                      key={charge._id}
                      className={`border rounded-md p-3 flex flex-col md:flex-row md:items-center md:justify-between gap-2 cursor-pointer ${
                        charge.status === "cancelled"
                          ? "bg-gray-100 border-gray-300 text-gray-500 dark:bg-gray-800/80 dark:border-gray-600 dark:text-gray-400 hover:bg-gray-200/80 dark:hover:bg-gray-700/60 opacity-80"
                          : charge.status === "paid"
                            ? "bg-emerald-50 border-emerald-200/90 dark:bg-emerald-950/40 dark:border-emerald-800/50 hover:bg-emerald-100/90 dark:hover:bg-emerald-900/45"
                            : chargeIsDeadDebt
                              ? "bg-amber-50/80 border-amber-300 dark:bg-amber-950/30 dark:border-amber-800 hover:bg-amber-100/80 dark:hover:bg-amber-950/45"
                            : "hover:bg-gray-50 dark:hover:bg-gray-800/60"
                      }`}
                      onDoubleClick={() => openChargeModal(charge)}
                      title="Duplo clique para abrir detalhes"
                    >
                      <div className="min-w-0">
                        <p
                          className={`text-base font-semibold truncate ${
                            charge.status === "cancelled"
                              ? "text-gray-500 dark:text-gray-400"
                              : "text-gray-900 dark:text-white"
                          }`}
                        >
                          {charge.customerId?.name || "Cliente"}
                          {chargeIsDeadDebt ? (
                            <span className="ml-2 inline-flex align-middle px-1.5 py-0.5 rounded text-2xs font-medium bg-amber-200 text-amber-950 dark:bg-amber-900/70 dark:text-amber-100">
                              Dívida morta
                            </span>
                          ) : null}
                        </p>
                        {chargeObraLabel ? (
                          <p
                            className={`text-xs mt-0.5 truncate ${
                              charge.status === "cancelled"
                                ? "text-gray-400 dark:text-gray-500"
                                : "text-gray-600 dark:text-gray-300"
                            }`}
                            title={chargeObraLabel}
                          >
                            Obra{chargeObraLabel.includes(",") ? "s" : ""}: {chargeObraLabel}
                          </p>
                        ) : null}
                        {chargeFinancialResponsibleLabel ? (
                          <p
                            className={`text-xs mt-0.5 truncate ${
                              charge.status === "cancelled"
                                ? "text-gray-400 dark:text-gray-500"
                                : "text-gray-600 dark:text-gray-300"
                            }`}
                          >
                            Responsável financeiro: {chargeFinancialResponsibleLabel}
                          </p>
                        ) : null}
                        {chargeDueOrPeriodLabel ? (
                          <p
                            className={`text-xs mt-0.5 tabular-nums ${
                              charge.status === "cancelled"
                                ? "text-gray-400 dark:text-gray-500"
                                : "text-gray-600 dark:text-gray-300"
                            }`}
                          >
                            {chargeDueOrPeriodLabel}
                          </p>
                        ) : null}
                        <p
                          className={`text-2xs mt-0.5 ${
                            charge.status === "cancelled"
                              ? "text-gray-400 dark:text-gray-500"
                              : "text-gray-500 dark:text-gray-400"
                          }`}
                        >
                          <span
                            className={`font-medium tabular-nums ${
                              charge.status === "cancelled"
                                ? "text-gray-500 dark:text-gray-400"
                                : "text-gray-600 dark:text-gray-300"
                            }`}
                          >
                            {charge.chargeNumber}
                          </span>
                          {" · "}
                          {chargeStatusLabel[String(charge.status)] || charge.status}
                          {" · "}
                          Em aberto{" "}
                          <span className="tabular-nums font-medium">
                            {formatCurrencyBr(charge.outstandingAmount || 0)}
                          </span>
                          {Number(charge.paidAmount || 0) > 0.01 ? (
                            <>
                              {" · "}
                              Pago{" "}
                              <span
                                className={`tabular-nums font-medium ${
                                  charge.status === "cancelled"
                                    ? "text-gray-500 dark:text-gray-400"
                                    : "text-gray-700 dark:text-gray-200"
                                }`}
                              >
                                {formatCurrencyBr(charge.paidAmount || 0)}
                              </span>
                              {(() => {
                                const lastIso = getChargeLatestPaymentPaidAtIso(charge);
                                const lastLabel = lastIso
                                  ? formatDateNoTimezoneShift(lastIso)
                                  : "";
                                return lastLabel ? (
                                  <>
                                    {" · "}Última baixa:{" "}
                                    <span className="tabular-nums">{lastLabel}</span>
                                  </>
                                ) : null;
                              })()}
                            </>
                          ) : null}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {chargeRentalLinks.map((rentalLink) => (
                          <Link
                            key={rentalLink.id}
                            to={`/rentals/${rentalLink.id}`}
                            state={{ returnTo: financeReturnTo }}
                            onClick={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => e.stopPropagation()}
                            className="px-3 py-1.5 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 rounded-md text-sm hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                            title="Abrir o aluguel vinculado a esta cobrança"
                          >
                            {rentalLink.label}
                          </Link>
                        ))}
                        <button
                          type="button"
                          onClick={() => openChargeModal(charge)}
                          className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-md text-sm"
                        >
                          Abrir
                        </button>
                        <button
                          type="button"
                          onClick={() => printChargeMutation.mutate(charge._id)}
                          className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-md text-sm"
                        >
                          PDF
                        </button>
                        {canManageFinancialUser && canMarkAsDeadDebt(charge.status) ? (
                          <button
                            type="button"
                            className="px-3 py-1.5 border border-amber-300 text-amber-800 dark:border-amber-700 dark:text-amber-200 rounded-md text-sm"
                            disabled={toggleChargeDeadDebtMutation.isPending}
                            onClick={(e) => {
                              e.stopPropagation();
                              const next = !Boolean(charge.isDeadDebt);
                              if (!confirmToggleDeadDebt("cobrança", Boolean(charge.isDeadDebt))) {
                                return;
                              }
                              toggleChargeDeadDebtMutation.mutate({
                                chargeId: charge._id,
                                isDeadDebt: next,
                              });
                            }}
                          >
                            {charge.isDeadDebt ? "Reativar" : "Dívida morta"}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === "invoices" && (
            <div className="border rounded-md p-4">
              <h3 className="font-semibold mb-1">Faturas</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                Duplo clique em uma fatura para abrir detalhes completos e ações.
              </p>
              <div className="mb-4 max-w-xs">
                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                  CNPJ gerador
                </label>
                <select
                  value={emitenteInvoiceBoardFilter}
                  onChange={(e) => updateFilterParam("emitente", e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                >
                  <option value="">Todos</option>
                  <option value="legacy">Sem emitente cadastrado (antigas)</option>
                  {invoiceIssuerBoardOptions.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.label} · {formatDocumentForDisplay(row.cnpj)}
                    </option>
                  ))}
                </select>
              </div>
              {filteredInvoices.length === 0 ? (
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  {invoices.length === 0
                    ? "Nenhuma fatura gerada ainda."
                    : "Nenhuma fatura com os filtros atuais."}
                </p>
              ) : (
                <div className="space-y-2">
                  {filteredInvoices.map((invoice: any) => (
                    <div
                      key={invoice._id}
                      className="border rounded-md p-3 flex flex-col md:flex-row md:items-center md:justify-between gap-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/60"
                      onDoubleClick={() => openInvoiceModal(invoice)}
                      title="Duplo clique para abrir detalhes"
                    >
                      <div>
                        <p className="font-medium">{formatInvoiceHeading(invoice)}</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          Cliente: {invoice.customerId?.name || "Cliente"}
                          {invoice.issuerLabel ? (
                            <> | Emitente: {invoice.issuerLabel}</>
                          ) : null}{" "}
                          | Status: {invoiceStatusLabel[String(invoice.status)] || invoice.status} |
                          Total: {formatCurrencyBr(invoice.total || 0)}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          className="px-3 py-1.5 border border-gray-300 rounded-md text-sm"
                          onClick={() => openInvoiceModal(invoice)}
                        >
                          Abrir
                        </button>
                        <button
                          type="button"
                          className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-md text-sm"
                          onClick={() => printInvoiceMutation.mutate(invoice._id)}
                        >
                          PDF
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="border rounded-md p-4">
          <h3 className="font-semibold mb-2">Fluxo recomendado nesta tela</h3>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {canManageFinancialUser ? (
              <>
                Selecione fechamentos elegíveis na lista abaixo e use <strong>Criar cobrança</strong>. Em seguida, na
                aba <strong>Cobranças</strong>, abra a cobrança para registrar baixa (valor + desconto opcional), PDF ou
                cancelamento; em <strong>Faturas</strong>, trate o documento fiscal.
              </>
            ) : (
              <>
                Consulte fechamentos, cobranças e faturas nas abas acima. Use o botão <strong>PDF</strong> em cada
                linha ou dentro do detalhe para imprimir os documentos.
              </>
            )}
          </p>
        </div>
      </div>

      {chargeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-gray-900 shadow-xl border border-gray-200 dark:border-gray-700">
            <div className="sticky top-0 z-10 px-5 py-4 border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 gap-y-1">
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Cobrança {chargeModal.chargeNumber}
                  </h3>
                  <span
                    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      chargeModal.status === "paid"
                        ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100"
                        : chargeModal.status === "partial"
                          ? "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100"
                          : chargeModal.status === "cancelled"
                            ? "bg-gray-200 text-gray-800 dark:bg-gray-700 dark:text-gray-100"
                            : "bg-indigo-100 text-indigo-900 dark:bg-indigo-900/40 dark:text-indigo-100"
                    }`}
                  >
                    {chargeStatusLabel[String(chargeModal.status)] || chargeModal.status}
                  </span>
                  {chargeModal.isDeadDebt || chargeModal.customerId?.isDeadDebt ? (
                    <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium bg-amber-200 text-amber-950 dark:bg-amber-900/70 dark:text-amber-100">
                      Dívida morta
                    </span>
                  ) : null}
                </div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mt-1 truncate">
                  {chargeModal.customerId?.name || "Cliente"}
                </p>
                {chargeModalObraLabel ? (
                    <p
                      className="text-sm text-gray-600 dark:text-gray-400 mt-0.5 truncate"
                      title={chargeModalObraLabel}
                    >
                      Obra{chargeModalObraLabel.includes(",") ? "s" : ""}: {chargeModalObraLabel}
                    </p>
                  ) : null}
              </div>
              <div className="flex items-start gap-3 shrink-0">
                {chargeModalContact ? (
                  <div className="min-w-0 max-w-[16rem] text-left sm:text-right">
                    {chargeModalContact.fromFinancialResponsible &&
                    chargeModalContact.name ? (
                      <p
                        className="text-sm font-medium text-gray-900 dark:text-white truncate"
                        title={chargeModalContact.name}
                      >
                        {chargeModalContact.name}
                      </p>
                    ) : null}
                    {chargeModalContact.phone ? (
                      <p className="text-sm text-gray-600 dark:text-gray-400 truncate">
                        {formatPhoneForDisplay(chargeModalContact.phone)}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {getChargeRentalLinks(chargeModal).map((rentalLink) => (
                  <Link
                    key={rentalLink.id}
                    to={`/rentals/${rentalLink.id}`}
                    state={{ returnTo: financeReturnTo }}
                    className="shrink-0 px-3 py-2 rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-sm font-medium hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                    title="Abrir o aluguel vinculado a esta cobrança"
                  >
                    {rentalLink.label}
                  </Link>
                ))}
                <button
                  type="button"
                  className="shrink-0 px-4 py-2.5 rounded-lg border-2 border-gray-900 dark:border-gray-100 bg-white dark:bg-gray-800 text-gray-900 dark:text-white text-sm font-bold shadow-md hover:bg-gray-100 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900"
                  onClick={() => setChargeModal(null)}
                >
                  Fechar
                </button>
              </div>
            </div>
            <div className="px-5 py-5 space-y-6">
              {chargeModalViewOnly ? (
                <div
                  className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100"
                  role="status"
                >
                  {!canManageFinancialUser
                    ? "Modo consulta: você pode visualizar os dados e imprimir o PDF. Alterações são restritas a administradores."
                    : chargeModal.status === "paid"
                      ? "Esta cobrança está quitada: não é possível alterar dados nem fechamentos. Se a baixa foi registrada por engano, use “Estornar última baixa” abaixo e registre uma nova."
                      : "Esta cobrança foi cancelada e não pode ser alterada."}
                </div>
              ) : null}

              {chargeModalCanReverseBaixa ? (
                <section className="rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                        Estornar baixa (admin)
                      </h4>
                      <p className="text-xs text-amber-900/90 dark:text-amber-200/90 mt-0.5">
                        Remove a última baixa registrada
                        {(() => {
                          const last =
                            chargeModal.payments[chargeModal.payments.length - 1];
                          if (!last) return "";
                          const net =
                            Number(last.amount || 0) + Number(last.discount || 0);
                          const when = last.paidAt
                            ? formatDateNoTimezoneShift(last.paidAt)
                            : "";
                          return ` (${formatCurrencyBr(net)}${
                            when ? ` em ${when}` : ""
                          })`;
                        })()}
                        . Depois você poderá registrar a baixa correta.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="shrink-0 px-4 py-2 rounded-lg text-sm font-medium bg-amber-700 hover:bg-amber-800 text-white disabled:opacity-50"
                      disabled={reverseLastPaymentMutation.isPending}
                      onClick={() => {
                        if (
                          !window.confirm(
                            "Estornar a última baixa desta cobrança? Os fechamentos e o saldo serão reabertos para uma nova baixa.",
                          )
                        ) {
                          return;
                        }
                        reverseLastPaymentMutation.mutate(chargeModal._id);
                      }}
                    >
                      {reverseLastPaymentMutation.isPending
                        ? "Estornando…"
                        : "Estornar última baixa"}
                    </button>
                  </div>
                </section>
              ) : null}

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/80 dark:bg-gray-800/50 px-4 py-3">
                  <p className="text-2xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Total
                  </p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-gray-900 dark:text-white">
                    {formatCurrencyBr(chargeModal.total || 0)}
                  </p>
                </div>
                <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/80 dark:bg-gray-800/50 px-4 py-3">
                  <p className="text-2xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Recebido
                  </p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-gray-900 dark:text-white">
                    {formatCurrencyBr(chargeModal.paidAmount || 0)}
                  </p>
                </div>
                <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/80 dark:bg-gray-800/50 px-4 py-3 col-span-2 lg:col-span-1">
                  <p className="text-2xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Em aberto
                  </p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-indigo-700 dark:text-indigo-300">
                    {formatCurrencyBr(chargeModal.outstandingAmount || 0)}
                  </p>
                </div>
                <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/80 dark:bg-gray-800/50 px-4 py-3 col-span-2 lg:col-span-1">
                  <p className="text-2xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Vencimento
                  </p>
                  <p className="mt-1 text-sm font-medium text-gray-900 dark:text-white">
                    {chargeModalDueDate
                      ? formatDateNoTimezoneShift(chargeModalDueDate)
                      : chargeModal.dueDate
                        ? formatDateNoTimezoneShift(chargeModal.dueDate)
                        : "—"}
                  </p>
                </div>
              </div>

              {Array.isArray(chargeModal.payments) && chargeModal.payments.length > 0 ? (
                <section className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                  <div className="bg-gray-50/90 dark:bg-gray-800/60 px-4 py-2.5 border-b border-gray-200 dark:border-gray-700">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-300">
                      Pagamentos registrados
                    </h4>
                  </div>
                  <div className="divide-y divide-gray-200 dark:divide-gray-700">
                    {chargeModal.payments.map((payment: any, index: number) => {
                      const amount = Number(payment.amount || 0);
                      const discount = Number(payment.discount || 0);
                      return (
                        <div
                          key={`${chargeModal._id}-pay-${index}`}
                          className="px-4 py-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm"
                        >
                          <p className="text-gray-800 dark:text-gray-200">
                            <span className="font-medium tabular-nums">
                              {payment.paidAt
                                ? formatDateNoTimezoneShift(payment.paidAt)
                                : "—"}
                            </span>
                            {payment.paymentMethod ? (
                              <span className="text-gray-500 dark:text-gray-400">
                                {" "}
                                · {formatPaymentMethodLabel(payment.paymentMethod)}
                              </span>
                            ) : null}
                          </p>
                          <p className="tabular-nums text-gray-900 dark:text-white">
                            {formatCurrencyBr(amount)}
                            {discount > 0.01 ? (
                              <span className="text-gray-500 dark:text-gray-400">
                                {" "}
                                + desc. {formatCurrencyBr(discount)}
                              </span>
                            ) : null}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              <section className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="bg-gray-50/90 dark:bg-gray-800/60 px-4 py-2.5 border-b border-gray-200 dark:border-gray-700">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-300">
                    Dados da cobrança
                  </h4>
                </div>
                <div className="p-4 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                        Data de vencimento
                      </label>
                      <input
                        type="date"
                        className={`w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900 ${
                          chargeModalViewOnly ? "opacity-70 cursor-not-allowed" : ""
                        }`}
                        disabled={chargeModalViewOnly}
                        value={chargeModalDueDate}
                        onChange={(e) => setChargeModalDueDate(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                        Valor total (R$)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        className={`w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900 tabular-nums ${
                          chargeModalViewOnly ? "opacity-70 cursor-not-allowed" : ""
                        }`}
                        disabled={chargeModalViewOnly}
                        value={chargeModalTotal}
                        onFocus={selectInputText}
                        onClick={selectInputText}
                        onChange={(e) => setChargeModalTotal(formatMoneyInputBrLive(e.target.value))}
                        onBlur={(e) =>
                          setChargeModalTotal(formatMoneyInputBr(e.target.value))
                        }
                        placeholder="0,00"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                      Observações
                    </label>
                    <textarea
                      rows={3}
                      className={`w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900 resize-y min-h-[4.5rem] ${
                        chargeModalViewOnly ? "opacity-70 cursor-not-allowed" : ""
                      }`}
                      disabled={chargeModalViewOnly}
                      value={chargeModalNotes}
                      onChange={(e) => setChargeModalNotes(e.target.value)}
                      placeholder="Notas internas sobre esta cobrança…"
                    />
                  </div>
                </div>
              </section>

              <section className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="bg-gray-50/90 dark:bg-gray-800/60 px-4 py-2.5 border-b border-gray-200 dark:border-gray-700 flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-300">
                      Fechamentos vinculados
                    </h4>
                    {chargeModalBillingsEditMode && !chargeModalViewOnly ? (
                      <p className="text-2xs text-gray-500 dark:text-gray-400 mt-0.5">
                        Mesmo cliente: marque ou desmarque fechamentos e clique em Concluir
                        edição para salvar os vínculos.
                      </p>
                    ) : null}
                  </div>
                  {!chargeModalViewOnly && !chargeModalBillingsEditMode ? (
                    <button
                      type="button"
                      className="shrink-0 px-3 py-1.5 text-xs font-medium rounded-md border border-indigo-300 text-indigo-700 dark:border-indigo-600 dark:text-indigo-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                      onClick={startChargeModalBillingsEdit}
                    >
                      Editar fechamentos
                    </button>
                  ) : null}
                  {chargeModalBillingsEditMode && !chargeModalViewOnly ? (
                    <div className="flex flex-wrap gap-2 shrink-0">
                      <button
                        type="button"
                        className="px-3 py-1.5 text-xs font-medium rounded-md border border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800"
                        onClick={cancelChargeModalBillingsEdit}
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        className="px-3 py-1.5 text-xs font-medium rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        onClick={finishChargeModalBillingsEdit}
                        disabled={editChargeMutation.isPending}
                      >
                        {editChargeMutation.isPending ? "Salvando…" : "Concluir edição"}
                      </button>
                    </div>
                  ) : null}
                </div>
                <div className="p-3 max-h-64 overflow-y-auto space-y-2">
                  {chargeModalBillingsEditMode && !chargeModalViewOnly ? (
                    availableBillingsForChargeModal.length === 0 ? (
                      <p className="text-sm text-gray-500 dark:text-gray-400 px-1">
                        Nenhum outro fechamento elegível para este cliente.
                      </p>
                    ) : (
                      availableBillingsForChargeModal.map((bill: any) => {
                        const billId = String(bill._id);
                        const itemNames = getBillingItemNamesLabel(bill);
                        const obraName = getBillingWorkNameLabel(bill);
                        return (
                          <label
                            key={billId}
                            className="flex items-start gap-3 text-sm rounded-lg border border-gray-200 dark:border-gray-600 p-3 bg-white dark:bg-gray-900/40 cursor-pointer hover:border-indigo-300 dark:hover:border-indigo-600"
                          >
                            <input
                              type="checkbox"
                              className="mt-1 rounded border-gray-300"
                              checked={chargeModalBillingIds.includes(billId)}
                              onChange={(e) => {
                                setChargeModalBillingIds((curr) =>
                                  e.target.checked
                                    ? [...curr, billId]
                                    : curr.filter((id) => id !== billId),
                                );
                              }}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="font-medium text-gray-900 dark:text-white">
                                {bill.billingNumber || bill._id}
                              </span>
                              {itemNames ? (
                                <span className="text-gray-600 dark:text-gray-300">
                                  {" "}
                                  — {itemNames}
                                </span>
                              ) : null}
                              <span className="block text-xs text-gray-500 dark:text-gray-400 mt-1">
                                {obraName ? (
                                  <>
                                    Obra: {obraName}
                                    {" · "}
                                  </>
                                ) : null}
                                {bill.periodStart
                                  ? formatDateNoTimezoneShift(bill.periodStart)
                                  : "-"}{" "}
                                até{" "}
                                {bill.periodEnd
                                  ? formatDateNoTimezoneShift(bill.periodEnd)
                                  : "-"}{" "}
                                ·{" "}
                                <span className="tabular-nums font-medium">
                                  {formatCurrencyBr(getBillingOutstanding(bill))}
                                </span>
                              </span>
                            </span>
                          </label>
                        );
                      })
                    )
                  ) : chargeModalLinkedBillings.length === 0 ? (
                    <p className="text-sm text-gray-500 dark:text-gray-400 px-1">
                      Nenhum fechamento vinculado a esta cobrança.
                    </p>
                  ) : (
                    chargeModalLinkedBillings.map((bill: any) => {
                      const billId = String(bill._id);
                      const itemNames = getBillingItemNamesLabel(bill);
                      const obraName = getBillingWorkNameLabel(bill);
                      return (
                        <div
                          key={billId}
                          className="text-sm rounded-lg border border-gray-200 dark:border-gray-600 p-3 bg-white dark:bg-gray-900/40"
                        >
                          <span className="font-medium text-gray-900 dark:text-white">
                            {bill.billingNumber || bill._id}
                          </span>
                          {itemNames ? (
                            <span className="text-gray-600 dark:text-gray-300"> — {itemNames}</span>
                          ) : null}
                          <span className="block text-xs text-gray-500 dark:text-gray-400 mt-1">
                            {obraName ? (
                              <>
                                Obra: {obraName}
                                {" · "}
                              </>
                            ) : null}
                            {bill.periodStart
                              ? formatDateNoTimezoneShift(bill.periodStart)
                              : "-"}{" "}
                            até{" "}
                            {bill.periodEnd
                              ? formatDateNoTimezoneShift(bill.periodEnd)
                              : "-"}{" "}
                            ·{" "}
                            <span className="tabular-nums font-medium">
                              {formatCurrencyBr(getBillingOutstanding(bill))}
                            </span>
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {!chargeModalViewOnly && Number(chargeModal.outstandingAmount || 0) > 0.01 ? (
                <section>
                  <div className="mb-2 px-0.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                      Registrar baixa
                    </h4>
                    <p className="text-2xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Informe a data em que o pagamento ocorreu, junto com o valor e o desconto.
                      Alterar o valor não muda o desconto. O desconto só reduz o valor quando ele
                      estiver igual ao saldo a quitar (
                      {formatCurrencyBr(chargePartialEffectiveSettleBase)}
                      {chargePartialBaixaSummary.additional > 0.01
                        ? ", incluindo adicional"
                        : ""}
                      ). Valor + desconto abatem o saldo. Ao informar adicional com quitação total,
                      o valor da baixa é ajustado automaticamente.
                    </p>
                  </div>
                  <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-slate-50/80 dark:bg-gray-800/40 overflow-hidden flex flex-col max-w-full lg:max-w-3xl">
                    <div className="px-4 py-2.5 border-b border-gray-200 dark:border-gray-700">
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-300">
                        Valores da baixa
                      </h4>
                    </div>
                    <div className="p-4 space-y-3 flex-1 flex flex-col">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                            Data de pagamento
                          </label>
                          <input
                            type="date"
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900"
                            max={todayDateInputValue()}
                            value={chargePaymentDate}
                            onChange={(e) => setChargePaymentDate(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                            Valor (R$)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900 tabular-nums"
                            placeholder="0,00"
                            value={chargePartialAmount}
                            onFocus={selectInputText}
                            onClick={selectInputText}
                            onChange={(e) => syncChargePartialFromAmount(e.target.value)}
                            onBlur={(e) => finalizeChargePartialFromAmount(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                            Desconto (R$)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900 tabular-nums"
                            placeholder="0,00"
                            value={chargePartialDiscount}
                            onFocus={selectInputText}
                            onClick={selectInputText}
                            onChange={(e) => syncChargePartialFromDiscount(e.target.value)}
                            onBlur={(e) => finalizeChargePartialFromDiscount(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                            Forma
                          </label>
                          <PaymentMethodSelect
                            value={chargePartialMethod}
                            onChange={setChargePartialMethod}
                            fallback={DEFAULT_PAYMENT_METHOD}
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                            Valor adicional (R$)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900 tabular-nums"
                            placeholder="0,00"
                            value={chargePayAdditionalAmount}
                            onFocus={selectInputText}
                            onClick={selectInputText}
                            onChange={(e) => applyChargePayAdditionalAmount(e.target.value, false)}
                            onBlur={(e) => applyChargePayAdditionalAmount(e.target.value, true)}
                          />
                        </div>
                        <div className="space-y-1.5 sm:col-span-2">
                          <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                            Motivo do adicional
                          </label>
                          <input
                            type="text"
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900"
                            placeholder="Ex.: dano no equipamento"
                            value={chargePayAdditionalReason}
                            onChange={(e) => setChargePayAdditionalReason(e.target.value)}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={payChargeMutation.isPending}
                        className="w-full sm:w-auto px-4 py-2.5 bg-green-600 text-white rounded-lg text-sm font-medium disabled:opacity-50 hover:bg-green-700"
                        onClick={() => handlePayChargePartialFromModal()}
                      >
                        {payChargeMutation.isPending ? "Registrando…" : "Registrar baixa"}
                      </button>
                      <div className="rounded-md border border-gray-200 dark:border-gray-600 bg-white/80 dark:bg-gray-900/50 px-3 py-2.5 space-y-1.5 text-xs text-gray-600 dark:text-gray-300">
                        {chargePartialBaixaSummary.additional > 0.01 ? (
                          <p>
                            Valor adicional nesta operação:{" "}
                            <span className="font-semibold tabular-nums text-amber-800 dark:text-amber-200">
                              + {formatCurrencyBr(chargePartialBaixaSummary.additional)}
                            </span>
                          </p>
                        ) : null}
                        <p>
                          Total desta baixa (valor + desconto):{" "}
                          <span className="font-semibold tabular-nums text-gray-900 dark:text-white">
                            {formatCurrencyBr(chargePartialBaixaSummary.totalSettled)}
                          </span>
                        </p>
                        {chargePartialBaixaSummary.remaining > 0.01 ? (
                          <p>
                            Saldo remanescente após esta baixa:{" "}
                            <span className="font-semibold tabular-nums text-indigo-700 dark:text-indigo-300">
                              {formatCurrencyBr(chargePartialBaixaSummary.remaining)}
                            </span>
                          </p>
                        ) : chargePartialBaixaSummary.totalSettled > 0.01 ||
                          chargePartialBaixaSummary.additional > 0.01 ? (
                          <p className="text-emerald-700 dark:text-emerald-300 font-medium">
                            {chargePartialBaixaSummary.totalSettled > 0.01
                              ? "Esta baixa quita o saldo em aberto da cobrança."
                              : "O adicional foi aplicado ao saldo da cobrança."}
                          </p>
                        ) : null}
                        <p className="text-2xs text-gray-500 dark:text-gray-400 pt-0.5 border-t border-gray-100 dark:border-gray-700">
                          Saldo em aberto antes da baixa:{" "}
                          <span className="tabular-nums font-medium">
                            {formatCurrencyBr(chargePartialBaixaSummary.outstanding)}
                          </span>
                          {chargePartialBaixaSummary.additional > 0.01 ? (
                            <>
                              {" "}
                              · Saldo com adicional:{" "}
                              <span className="tabular-nums font-medium">
                                {formatCurrencyBr(chargePartialBaixaSummary.effectiveOutstanding)}
                              </span>
                            </>
                          ) : null}
                        </p>
                      </div>
                    </div>
                  </div>
                </section>
              ) : null}

              {chargeModalShowInvoiceSection && chargeModalExistingInvoice ? (
                <section className="rounded-lg border border-indigo-200 dark:border-indigo-800 overflow-hidden">
                  <div className="bg-indigo-50/90 dark:bg-indigo-950/40 px-4 py-2.5 border-b border-indigo-200 dark:border-indigo-800">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-indigo-800 dark:text-indigo-200">
                      Fatura vinculada a esta cobrança
                    </h4>
                  </div>
                  <div className="p-4 space-y-2 text-sm text-gray-700 dark:text-gray-300">
                    <p>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {formatInvoiceHeading(chargeModalExistingInvoice)}
                      </span>
                      {" · "}
                      Total: {formatCurrencyBr(chargeModalExistingInvoice.total || 0)}
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      Status:{" "}
                      {invoiceStatusLabel[String(chargeModalExistingInvoice.status)] ||
                        chargeModalExistingInvoice.status}
                      {chargeModalExistingInvoice.dueDate
                        ? ` · Vencimento: ${formatDateNoTimezoneShift(chargeModalExistingInvoice.dueDate)}`
                        : ""}
                    </p>
                  </div>
                </section>
              ) : null}

              {chargeModalShowInvoiceSection && chargeModalCanGenerateInvoice ? (
                <section className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                  <div className="bg-gray-50/90 dark:bg-gray-800/60 px-4 py-2.5 border-b border-gray-200 dark:border-gray-700">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-300">
                      Ao gerar fatura a partir desta cobrança
                    </h4>
                  </div>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {invoiceIssuerBoardOptions.length > 0 ? (
                      <div className="space-y-1.5 sm:col-span-2">
                        <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                          CNPJ emissor na fatura (obrigatório)
                        </label>
                        <select
                          value={invoiceBillingIssuerForCreate}
                          onChange={(e) => setInvoiceBillingIssuerForCreate(e.target.value)}
                          className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900"
                        >
                          {invoiceIssuerBoardOptions.map((row) => (
                            <option key={row.id} value={row.id}>
                              {row.label} · {formatDocumentForDisplay(row.cnpj)}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <p className="text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-md px-3 py-2 sm:col-span-2">
                        Cadastre os CNPJs emissores em{" "}
                        <Link to="/company/settings" className="underline font-medium">
                          Configurações da empresa
                        </Link>{" "}
                        para escolher o emitente ao gerar a fatura e numerar por CNPJ.
                      </p>
                    )}
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                        Vencimento na fatura (opcional)
                      </label>
                      <input
                        type="date"
                        value={invoiceDueDate}
                        onChange={(e) => setInvoiceDueDate(e.target.value)}
                        className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600 dark:text-gray-400">
                        Forma de pagamento na fatura
                      </label>
                      <PaymentMethodSelect
                        value={invoicePaymentMethod}
                        onChange={setInvoicePaymentMethod}
                        fallback={DEFAULT_INVOICE_PAYMENT_METHOD}
                        className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2.5 text-sm bg-white dark:bg-gray-900"
                      />
                    </div>
                  </div>
                </section>
              ) : null}

              <div className="flex flex-col gap-3 pt-4 border-t border-gray-200 dark:border-gray-700">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <span className="text-2xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Ações
                  </span>
                  <div className="flex flex-wrap gap-2 sm:justify-end">
                    {!chargeModalViewOnly ? (
                      <button
                        type="button"
                        className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700"
                        onClick={handleSaveChargeFromModal}
                      >
                        Salvar cobrança
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800"
                      onClick={() => printChargeMutation.mutate(chargeModal._id)}
                    >
                      Imprimir PDF
                    </button>
                    {chargeModalShowInvoiceSection && chargeModalExistingInvoice ? (
                      <>
                        <button
                          type="button"
                          className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700"
                          onClick={() => openInvoiceModal(chargeModalExistingInvoice)}
                        >
                          Visualizar fatura
                        </button>
                        <button
                          type="button"
                          className="px-4 py-2 border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 rounded-lg text-sm font-medium hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                          onClick={() =>
                            printInvoiceMutation.mutate(chargeModalExistingInvoice._id)
                          }
                        >
                          PDF da fatura
                        </button>
                      </>
                    ) : null}
                    {chargeModalShowInvoiceSection && chargeModalCanGenerateInvoice ? (
                      <button
                        type="button"
                        className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700"
                        onClick={() => handleGenerateInvoiceFromCharge()}
                      >
                        Gerar fatura
                      </button>
                    ) : null}
                    {canManageFinancialUser && canMarkAsDeadDebt(chargeModal.status) ? (
                      <button
                        type="button"
                        className="px-4 py-2 border border-amber-300 text-amber-800 dark:border-amber-700 dark:text-amber-200 rounded-lg text-sm font-medium hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-50"
                        disabled={toggleChargeDeadDebtMutation.isPending}
                        onClick={() => {
                          const next = !Boolean(chargeModal.isDeadDebt);
                          if (!confirmToggleDeadDebt("cobrança", Boolean(chargeModal.isDeadDebt))) {
                            return;
                          }
                          toggleChargeDeadDebtMutation.mutate({
                            chargeId: chargeModal._id,
                            isDeadDebt: next,
                          });
                        }}
                      >
                        {toggleChargeDeadDebtMutation.isPending
                          ? "Salvando…"
                          : chargeModal.isDeadDebt
                            ? "Reativar no dia a dia"
                            : "Dívida morta"}
                      </button>
                    ) : null}
                    {!chargeModalViewOnly ? (
                      <button
                        type="button"
                        className="px-4 py-2 border border-red-300 text-red-600 dark:border-red-800 dark:text-red-400 rounded-lg text-sm font-medium hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 disabled:cursor-not-allowed"
                        onClick={() => {
                          const ok = window.confirm(
                            "Tem certeza que deseja cancelar esta cobrança?\n\nOs fechamentos voltam para a lista e poderão ser incluídos em outra cobrança.",
                          );
                          if (!ok) return;
                          cancelChargeMutation.mutate(chargeModal._id);
                        }}
                        disabled={cancelChargeMutation.isPending}
                      >
                        {cancelChargeMutation.isPending ? "Cancelando…" : "Cancelar cobrança"}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {invoiceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-gray-900 shadow-xl border border-gray-200 dark:border-gray-700">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-gray-700 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  {formatInvoiceHeading(invoiceModal)}
                </h3>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Cliente: {invoiceModal.customerId?.name || "Cliente"}
                  {invoiceModal.issuerLabel ? (
                    <> | Emitente: {invoiceModal.issuerLabel}</>
                  ) : null}{" "}
                  | Status:{" "}
                  {invoiceStatusLabel[String(invoiceModal.status)] || invoiceModal.status}
                </p>
              </div>
              <button
                type="button"
                className="px-2 py-1 border rounded text-sm"
                onClick={() => setInvoiceModal(null)}
              >
                Fechar
              </button>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
                <div className="border rounded p-2">Total: {formatCurrencyBr(invoiceModal.total || 0)}</div>
                <div className="border rounded p-2">
                  Emissao: {invoiceModal.issueDate ? formatDateNoTimezoneShift(invoiceModal.issueDate) : "-"}
                </div>
                <div className="border rounded p-2">
                  Vencimento: {invoiceModal.dueDate ? formatDateNoTimezoneShift(invoiceModal.dueDate) : "-"}
                </div>
              </div>
              <textarea
                className="w-full border rounded-md px-2 py-2 text-sm min-h-24 disabled:opacity-70 disabled:cursor-not-allowed"
                value={invoiceModalNotes}
                onChange={(e) => setInvoiceModalNotes(e.target.value)}
                placeholder="Observações"
                readOnly={invoiceModalReadOnly}
                disabled={invoiceModalReadOnly}
              />
              <div className="flex flex-wrap gap-2">
                {!invoiceModalReadOnly ? (
                  <>
                    <button
                      type="button"
                      className="px-3 py-1.5 bg-indigo-600 text-white rounded-md text-sm"
                      onClick={handleSaveInvoiceFromModal}
                    >
                      Salvar fatura
                    </button>
                    <button
                      type="button"
                      className="px-3 py-1.5 border border-red-300 text-red-600 rounded-md text-sm"
                      onClick={() => cancelInvoiceMutation.mutate(invoiceModal._id)}
                    >
                      Cancelar fatura
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className="px-3 py-1.5 border border-gray-300 rounded-md text-sm"
                  onClick={() => printInvoiceMutation.mutate(invoiceModal._id)}
                >
                  Imprimir PDF
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showStandaloneServiceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-gray-900 shadow-xl border border-gray-200 dark:border-gray-700">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                Cobrar serviço avulso
              </h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                Gera um fechamento e uma cobrança sem aluguel. Depois, na aba Cobranças, emita a fatura.
              </p>
            </div>
            <div className="px-5 py-4 space-y-4">
              <div className="relative">
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                  Cliente
                </label>
                <input
                  value={standaloneCustomerId ? standaloneCustomerName : standaloneCustomerSearch}
                  onChange={(e) => {
                    if (standaloneCustomerId) return;
                    setStandaloneCustomerSearch(e.target.value);
                    setStandaloneShowCustomerDropdown(true);
                  }}
                  onFocus={() => {
                    if (!standaloneCustomerId) setStandaloneShowCustomerDropdown(true);
                  }}
                  onBlur={() => {
                    window.setTimeout(() => setStandaloneShowCustomerDropdown(false), 200);
                  }}
                  placeholder="Buscar cliente por nome ou documento"
                  className="w-full border rounded-md px-2 py-2 pr-9 text-sm bg-white dark:bg-gray-900"
                />
                {standaloneCustomerId ? (
                  <button
                    type="button"
                    className="absolute right-1 bottom-1 rounded p-1.5 text-gray-400 hover:text-gray-700"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setStandaloneCustomerId("");
                      setStandaloneCustomerName("");
                      setStandaloneCustomerIsDeadDebt(false);
                      setStandaloneCustomerSearch("");
                    }}
                  >
                    ✕
                  </button>
                ) : null}
                {standaloneShowCustomerDropdown &&
                !standaloneCustomerId &&
                filteredStandaloneCustomers.length > 0 ? (
                  <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-gray-200 bg-white shadow-lg dark:border-gray-600 dark:bg-gray-800">
                    {filteredStandaloneCustomers.slice(0, 25).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setStandaloneCustomerId(c.id);
                          setStandaloneCustomerName(c.name);
                          setStandaloneCustomerIsDeadDebt(Boolean(c.isDeadDebt));
                          setStandaloneCustomerSearch("");
                          setStandaloneShowCustomerDropdown(false);
                        }}
                      >
                        <span className="font-medium text-gray-900 dark:text-gray-100">{c.name}</span>
                        {c.cpfCnpj ? (
                          <span className="mt-0.5 block text-2xs text-gray-500">
                            {formatDocumentForDisplay(String(c.cpfCnpj))}
                          </span>
                        ) : null}
                        {c.isDeadDebt ? (
                          <span className="mt-0.5 block text-2xs text-amber-700">Dívida morta</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : null}
                {standaloneCustomerIsDeadDebt ? (
                  <p className="mt-1 text-2xs text-amber-700 dark:text-amber-300">
                    Este cliente está marcado como dívida morta. Confirme com cuidado ao lançar.
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                    Data do serviço
                  </label>
                  <input
                    type="date"
                    value={standaloneServiceDate}
                    onChange={(e) => setStandaloneServiceDate(e.target.value)}
                    className="w-full border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                    Vencimento da cobrança
                  </label>
                  <input
                    type="date"
                    value={standaloneDueDate}
                    onChange={(e) => setStandaloneDueDate(e.target.value)}
                    className="w-full border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-medium text-gray-600 dark:text-gray-300">Serviços</p>
                {standaloneServices.map((row, index) => (
                  <div key={index} className="grid grid-cols-12 gap-2 items-start">
                    <input
                      value={row.description}
                      onChange={(e) => {
                        const next = [...standaloneServices];
                        next[index] = { ...next[index], description: e.target.value };
                        setStandaloneServices(next);
                      }}
                      placeholder="Ex.: Manutenção de betoneira"
                      className="col-span-6 border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                    />
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={row.quantity}
                      onChange={(e) => {
                        const next = [...standaloneServices];
                        next[index] = { ...next[index], quantity: e.target.value };
                        setStandaloneServices(next);
                      }}
                      className="col-span-2 border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                    />
                    <input
                      value={row.price}
                      onChange={(e) => {
                        const next = [...standaloneServices];
                        next[index] = {
                          ...next[index],
                          price: formatMoneyInputBrLive(e.target.value),
                        };
                        setStandaloneServices(next);
                      }}
                      onBlur={(e) => {
                        const next = [...standaloneServices];
                        next[index] = {
                          ...next[index],
                          price: formatMoneyInputBr(e.target.value),
                        };
                        setStandaloneServices(next);
                      }}
                      placeholder="R$ 0,00"
                      className="col-span-3 border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                    />
                    {standaloneServices.length > 1 ? (
                      <button
                        type="button"
                        className="col-span-1 text-red-600 text-sm py-2"
                        onClick={() =>
                          setStandaloneServices(standaloneServices.filter((_, i) => i !== index))
                        }
                      >
                        ✕
                      </button>
                    ) : (
                      <span className="col-span-1" />
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  className="text-sm text-indigo-600 dark:text-indigo-400"
                  onClick={() =>
                    setStandaloneServices([...standaloneServices, emptyStandaloneServiceRow()])
                  }
                >
                  + Adicionar serviço
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                  Observações
                </label>
                <textarea
                  value={standaloneNotes}
                  onChange={(e) => setStandaloneNotes(e.target.value)}
                  rows={2}
                  className="w-full border rounded-md px-2 py-2 text-sm bg-white dark:bg-gray-900"
                  placeholder="Opcional"
                />
              </div>
            </div>
            <div className="px-5 py-4 border-t border-gray-200 dark:border-gray-700 flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 border rounded-md text-sm"
                onClick={() => {
                  setShowStandaloneServiceModal(false);
                  resetStandaloneServiceForm();
                }}
                disabled={createStandaloneServiceMutation.isPending}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="px-4 py-1.5 bg-emerald-600 text-white rounded-md text-sm disabled:opacity-50"
                disabled={createStandaloneServiceMutation.isPending}
                onClick={() => {
                  if (!standaloneCustomerId) {
                    toast.info("Selecione o cliente.");
                    return;
                  }
                  const valid = standaloneServices.filter((row) => {
                    const price = parseMoneyBr(row.price);
                    return row.description.trim() && Number.isFinite(price) && price > 0;
                  });
                  if (!valid.length) {
                    toast.info("Informe descrição e valor de ao menos um serviço.");
                    return;
                  }
                  if (standaloneCustomerIsDeadDebt) {
                    const ok = window.confirm(
                      "Este cliente está marcado como dívida morta. Lançar o serviço mesmo assim?",
                    );
                    if (!ok) return;
                  }
                  createStandaloneServiceMutation.mutate();
                }}
              >
                {createStandaloneServiceMutation.isPending ? "Lançando…" : "Gerar cobrança"}
              </button>
            </div>
          </div>
        </div>
      )}

      {refreshPreviewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-gray-900 shadow-xl border border-gray-200 dark:border-gray-700">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                Confirmar atualização do fechamento
              </h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                {refreshPreviewModal.billingNumber} - {refreshPreviewModal.customerName}
              </p>
            </div>

            <div className="px-5 py-4 space-y-4">
              <div className="grid grid-cols-3 gap-2 text-sm">
                <div className="font-medium text-gray-600 dark:text-gray-300">Campo</div>
                <div className="font-medium text-gray-600 dark:text-gray-300">Atual</div>
                <div className="font-medium text-gray-600 dark:text-gray-300">Novo</div>

                <div className="text-gray-700 dark:text-gray-200">Total</div>
                <div className="text-gray-700 dark:text-gray-200">
                  {formatCurrencyBr(refreshPreviewModal.current.total)}
                </div>
                <div className="text-gray-900 dark:text-white font-semibold">
                  {formatCurrencyBr(refreshPreviewModal.next.total)}
                </div>

                <div className="text-gray-700 dark:text-gray-200">Em aberto</div>
                <div className="text-gray-700 dark:text-gray-200">
                  {formatCurrencyBr(refreshPreviewModal.current.outstandingAmount)}
                </div>
                <div className="text-gray-900 dark:text-white font-semibold">
                  {formatCurrencyBr(refreshPreviewModal.next.outstandingAmount)}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div
                  className={`rounded-md p-3 text-sm ${
                    refreshPreviewModal.diff.total >= 0
                      ? "bg-red-50 text-red-700 border border-red-200"
                      : "bg-green-50 text-green-700 border border-green-200"
                  }`}
                >
                  Diferença no total: {formatCurrencyBr(refreshPreviewModal.diff.total)}
                </div>
                <div
                  className={`rounded-md p-3 text-sm ${
                    refreshPreviewModal.diff.outstandingAmount >= 0
                      ? "bg-red-50 text-red-700 border border-red-200"
                      : "bg-green-50 text-green-700 border border-green-200"
                  }`}
                >
                  Diferença em aberto: {formatCurrencyBr(refreshPreviewModal.diff.outstandingAmount)}
                </div>
              </div>
            </div>

            <div className="px-5 py-4 border-t border-gray-200 dark:border-gray-700 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefreshPreviewModal(null)}
                className="px-3 py-1.5 border border-gray-300 rounded-md text-sm"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const billingId = refreshPreviewModal.billingId;
                  setRefreshPreviewModal(null);
                  refreshBillingMutation.mutate(billingId);
                }}
                className="px-3 py-1.5 bg-indigo-600 text-white rounded-md text-sm"
              >
                Confirmar atualização
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};

export default FinancialCenterPage;

