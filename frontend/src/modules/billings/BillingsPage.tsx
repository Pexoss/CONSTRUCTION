import React, { useMemo, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Layout from "../../components/Layout";
import Skeleton from "../../components/Skeleton";
import { billingService } from "./billing.service";
import { customerService } from "../customers/customer.service";
import { Billing, BillingStatus } from "../../types/billing.types";
import { features } from "../../config/features";
import { useAuth } from "../../hooks/useAuth";
import { canManageFinancial } from "../../utils/financialAccess";
import { toast } from "react-toastify";
import { billingStatusLabel } from "../../utils/statusLabels";
import {
  formatCurrencyBr,
  formatDateNoTimezoneShift,
  formatDocumentForDisplay,
} from "../../utils/formatters";
import { foldAccents } from "../../utils/accentInsensitive";
import SortableTh from "../../components/SortableTh";
import {
  ColumnSort,
  sortedTableRows,
  toggleColumnSort,
} from "../../utils/tableSort";

type CustomersListResult = Awaited<
  ReturnType<typeof customerService.getCustomers>
>;

type BillSortKey =
  | "equipment"
  | "customer"
  | "period"
  | "billingDate"
  | "statusLabel"
  | "total"
  | "open";

const BILLING_LIST_STATUSES: BillingStatus[] = [
  "draft",
  "pending_approval",
  "approved",
  "paid",
  "cancelled",
];

function parseBillingStatusParam(value: string | null): BillingStatus | "" {
  if (value && BILLING_LIST_STATUSES.includes(value as BillingStatus)) {
    return value as BillingStatus;
  }
  return "";
}

function parseBillingPageParam(value: string | null): number {
  const page = Number.parseInt(value || "1", 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

function entityId(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && "_id" in value) {
    return String((value as { _id?: string })._id || "");
  }
  return "";
}

function fechamentoPathForBilling(billing: Billing): string {
  const rentalId = entityId(billing.rentalId);
  if (features.financialUnifiedModule) {
    const params = new URLSearchParams();
    params.set("semcobranca", "0");
    params.set("billing", billing._id);
    const customerId = entityId(billing.customerId);
    if (customerId) params.set("customer", customerId);
    return `/finance?${params.toString()}`;
  }
  return rentalId ? `/rentals/${rentalId}#fechamentos` : "/billings";
}

const BillingsPage: React.FC = () => {
  const queryClient = useQueryClient();
  const location = useLocation();
  const { user } = useAuth();
  const canManageFinancialUser = canManageFinancial(user?.role);
  const [searchParams, setSearchParams] = useSearchParams();
  const billingsReturnTo = `/billings${location.search}`;

  const status = parseBillingStatusParam(searchParams.get("status"));
  const customerId = searchParams.get("customer") || "";
  const startDate = searchParams.get("start") || "";
  const endDate = searchParams.get("end") || "";
  const onlyOverdue = searchParams.get("overdue") === "1";
  const deadDebtOnly = searchParams.get("divida") === "morta";
  const page = parseBillingPageParam(searchParams.get("page"));
  const limit = 20;

  const [billingCustomerSearch, setBillingCustomerSearch] = useState("");
  const [showBillingCustomerDropdown, setShowBillingCustomerDropdown] =
    useState(false);

  const patchSearchParams = (patch: (next: URLSearchParams) => void) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        patch(next);
        return next;
      },
      { replace: true },
    );
  };

  const [tableSort, setTableSort] = useState<ColumnSort<BillSortKey> | null>({
    key: "period",
    dir: "desc",
  });

  const { data: customersData, isLoading: customersCatalogLoading } =
    useQuery<CustomersListResult>({
      queryKey: ["customers", "billing-list", { isBlocked: false }],
      queryFn: () =>
        customerService.getCustomers({ limit: 500, page: 1, isBlocked: false }),
    });

  const { data, isLoading } = useQuery({
    queryKey: [
      "billings",
      { status, customerId, startDate, endDate, onlyOverdue, deadDebtOnly, page, limit },
    ],
    queryFn: () =>
      billingService.getBillings({
        status: status || undefined,
        customerId: customerId || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        onlyOverdue,
        deadDebt: deadDebtOnly ? "only" : undefined,
        page,
        limit,
      }),
  });

  const toggleDeadDebtMutation = useMutation({
    mutationFn: ({ id, isDeadDebt }: { id: string; isDeadDebt: boolean }) =>
      billingService.toggleDeadDebt(id, isDeadDebt),
    onSuccess: (_data, variables) => {
      toast.success(
        variables.isDeadDebt
          ? "Fechamento marcado como dívida morta. Encontre em Dívidas mortas."
          : "Fechamento reativado no dia a dia.",
      );
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (error: any) =>
      toast.error(error?.response?.data?.message || "Falha ao atualizar dívida morta."),
  });

  const syncMissingMutation = useMutation({
    mutationFn: () => billingService.syncMissingRentals(),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      const d = res?.data;
      if (d && (d.created > 0 || d.rentalsProcessed > 0)) {
        toast.success(
          `Sincronizado: ${d.rentalsProcessed} aluguel(is), ${d.created} fechamento(s) criado(s).`,
        );
      } else {
        toast.info("Nenhum fechamento vencido em falta no momento.");
      }
    },
    onError: (err: any) => {
      const message =
        err.response?.data?.message || "Erro ao gerar fechamentos em falta";
      toast.error(message);
    },
  });

  const billings = useMemo(() => (data?.data?.billings || []) as Billing[], [data?.data?.billings]);
  const total = data?.data?.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  const customerPickerOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; cpfCnpj?: string }>();
    for (const c of customersData?.data ?? []) {
      map.set(String(c._id), {
        id: String(c._id),
        name: (c.name || "").trim() || "Cliente",
        cpfCnpj: c.cpfCnpj,
      });
    }
    for (const b of billings) {
      const cid = b.customerId as unknown;
      const id =
        typeof cid === "object" &&
        cid !== null &&
        "_id" in (cid as Record<string, unknown>)
          ? String((cid as { _id?: string })._id ?? "")
          : String(cid ?? "");
      const name =
        typeof cid === "object" &&
        cid !== null &&
        "name" in (cid as Record<string, unknown>)
          ? String((cid as { name?: string }).name || "").trim() || "Cliente"
          : "Cliente";
      if (id && !map.has(id)) {
        map.set(id, { id, name });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "pt-BR"),
    );
  }, [customersData?.data, billings]);

  const selectedBillingCustomerLabel = useMemo(() => {
    if (!customerId) return "";
    const found = customerPickerOptions.find((o) => o.id === customerId);
    return found?.name ?? `Cliente (${customerId.slice(-8)})`;
  }, [customerId, customerPickerOptions]);

  const filteredBillingCustomers = useMemo(() => {
    const raw = billingCustomerSearch.trim();
    const qDigits = raw.replace(/\D/g, "");
    if (!raw && qDigits.length === 0) return [];
    const folded = foldAccents(raw);
    return customerPickerOptions.filter((c) => {
      const matchesName = foldAccents(c.name).includes(folded);
      const docDigits = String(c.cpfCnpj || "").replace(/\D/g, "");
      const matchesDoc = qDigits.length > 0 && docDigits.includes(qDigits);
      return matchesName || matchesDoc;
    });
  }, [billingCustomerSearch, customerPickerOptions]);

  const selectBillingCustomerFilter = (id: string) => {
    setBillingCustomerSearch("");
    setShowBillingCustomerDropdown(false);
    patchSearchParams((next) => {
      next.set("customer", id);
      next.delete("page");
    });
  };

  const clearBillingCustomerFilter = () => {
    setBillingCustomerSearch("");
    setShowBillingCustomerDropdown(false);
    patchSearchParams((next) => {
      next.delete("customer");
      next.delete("page");
    });
  };

  const handleWeekFilter = () => {
    const now = new Date();
    const weekStart = new Date(now);
    const day = weekStart.getDay();
    const diff = weekStart.getDate() - day + (day === 0 ? -6 : 1);
    weekStart.setDate(diff);
    weekStart.setHours(0, 0, 0, 0);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    patchSearchParams((next) => {
      next.set("start", weekStart.toISOString().split("T")[0]);
      next.set("end", weekEnd.toISOString().split("T")[0]);
      next.delete("page");
    });
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return "-";
    return formatDateNoTimezoneShift(dateString) || "-";
  };

  const billingOriginLabel = (notes?: string) => {
    const text = (notes || "").toLowerCase();
    if (text.includes("devolução parcial")) return "Devolução parcial";
    if (text.includes("devolução")) return "Devolução";
    if (text.includes("mudança de tipo") || text.includes("alteração de tipo"))
      return "Mudança de tipo";
    return "";
  };

  const collectionBadge = (billing: Billing) => {
    const total = Number(billing.calculation?.total || 0);
    const outstanding = Number(billing.outstandingAmount ?? total);
    if (billing.status === "paid" || outstanding <= 0) return "Pago";
    if (outstanding < total) return "Parcial";
    return "A receber";
  };

  /** Mesmo critério do filtro “Vencidos” no backend: fim do período (periodEnd) antes de hoje. */
  const parseCalendarDayLocal = (iso?: string): Date | null => {
    if (!iso) return null;
    const part = String(iso).split("T")[0];
    const [y, m, d] = part.split("-").map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d);
  };

  const isBillingOverdue = (billing: Billing): boolean => {
    if (billing.status === "paid" || billing.status === "cancelled") return false;
    const due = parseCalendarDayLocal(billing.periodEnd);
    if (!due) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    due.setHours(0, 0, 0, 0);
    return due.getTime() < today.getTime();
  };

  const billingRowClasses = (billing: Billing): string => {
    if (billing.isDeadDebt) {
      return "bg-amber-50 hover:bg-amber-100/80 dark:bg-amber-950/35 dark:hover:bg-amber-950/45";
    }
    if (billing.status === "paid") {
      return "bg-green-50 hover:bg-green-100/80 dark:bg-green-950/35 dark:hover:bg-green-950/45";
    }
    if (billing.status === "cancelled") {
      return "";
    }
    if (isBillingOverdue(billing)) {
      return "bg-red-50 hover:bg-red-100/80 dark:bg-red-950/35 dark:hover:bg-red-950/45";
    }
    return "";
  };

  const sortedBillings = useMemo(
    () =>
      sortedTableRows(billings, tableSort, {
        equipment: (b) =>
          b.items?.length
            ? b.items
                .map((item) =>
                  typeof item.itemId === "object" ? item.itemId?.name || "" : "",
                )
                .join(", ")
                .toLowerCase()
            : "",
        customer: (b) =>
          (typeof b.customerId === "object" ? b.customerId?.name || "" : "")
            .toLowerCase(),
        period: (b) => (b.periodStart ? new Date(b.periodStart).getTime() : 0),
        billingDate: (b) =>
          b.billingDate ? new Date(b.billingDate).getTime() : 0,
        statusLabel: (b) =>
          `${billingStatusLabel[b.status] || ""}|${collectionBadge(b)}`,
        total: (b) => Number(b.calculation?.total ?? 0),
        open: (b) =>
          Number(b.outstandingAmount ?? b.calculation?.total ?? 0),
      }),
    [billings, tableSort],
  );

  const handleBillingSort = (k: BillSortKey) =>
    setTableSort((prev) => toggleColumnSort(prev, k));

  const handleDownloadPDF = async (billingId: string) => {
    const blob = await billingService.generateBillingPDF(billingId);
    const url = window.URL.createObjectURL(new Blob([blob]));
    const link = document.createElement("a");
    link.href = url;
    link.download = `fechamento-${billingId}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  };

  return (
    <Layout title="Vencimentos próximos" backTo="/dashboard">
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
        <div className="app-container py-8">
          {status === "cancelled" ? (
            <div
              role="status"
              className="mb-4 rounded-lg border border-gray-300 bg-gray-50 px-4 py-3 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
            >
              Mostrando só fechamentos <strong>cancelados</strong>. Use Status ou o
              botão Cancelados para voltar ao dia a dia.
            </div>
          ) : null}
          {deadDebtOnly ? (
            <div
              role="status"
              className="mb-4 rounded-lg border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
            >
              Mostrando só fechamentos marcados como <strong>dívida morta</strong>.
              Desmarque o filtro para voltar ao dia a dia.
            </div>
          ) : null}
          <div className="mb-6 flex flex-wrap gap-2">
            <button
              className={`px-3 py-2 rounded-lg text-sm font-medium ${
                onlyOverdue
                  ? "bg-gray-900 text-white"
                  : "bg-gray-100 text-gray-700"
              }`}
              onClick={() => {
                patchSearchParams((next) => {
                  if (onlyOverdue) next.delete("overdue");
                  else next.set("overdue", "1");
                  next.delete("page");
                });
              }}
            >
              Vencidos
            </button>
            <button
              className={`px-3 py-2 rounded-lg text-sm font-medium ${
                status === "cancelled"
                  ? "bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900"
                  : "bg-gray-100 text-gray-700"
              }`}
              onClick={() => {
                patchSearchParams((next) => {
                  if (status === "cancelled") next.delete("status");
                  else {
                    next.set("status", "cancelled");
                    next.delete("overdue");
                  }
                  next.delete("page");
                });
              }}
            >
              Cancelados
            </button>
            <button
              className={`px-3 py-2 rounded-lg text-sm font-medium ${
                deadDebtOnly
                  ? "bg-amber-600 text-white"
                  : "bg-amber-50 text-amber-900 border border-amber-300"
              }`}
              onClick={() => {
                patchSearchParams((next) => {
                  if (deadDebtOnly) next.delete("divida");
                  else next.set("divida", "morta");
                  next.delete("page");
                });
              }}
            >
              Dívidas mortas
            </button>
            <button
              className="px-3 py-2 rounded-lg text-sm font-medium bg-gray-100 text-gray-700"
              onClick={handleWeekFilter}
            >
              Semana atual
            </button>
            <button
              className="px-3 py-2 rounded-lg text-sm font-medium bg-gray-100 text-gray-700"
              onClick={() => {
                setBillingCustomerSearch("");
                setSearchParams(new URLSearchParams(), { replace: true });
              }}
            >
              Limpar filtros
            </button>
            <button
              type="button"
              className="px-3 py-2 rounded-lg text-sm font-medium bg-blue-600 text-white disabled:opacity-50"
              disabled={syncMissingMutation.isPending}
              onClick={() => syncMissingMutation.mutate()}
            >
              {syncMissingMutation.isPending
                ? "Gerando…"
                : "Gerar fechamentos em falta"}
            </button>
          </div>

          <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-4 mb-6">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                  Status
                </label>
                <select
                  value={status}
                  onChange={(e) => {
                    const value = e.target.value as BillingStatus | "";
                    patchSearchParams((next) => {
                      if (value) next.set("status", value);
                      else next.delete("status");
                      next.delete("page");
                    });
                  }}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                >
                  <option value="">Todos (sem cancelados)</option>
                  <option value="draft">Fechamento previsto</option>
                  <option value="pending_approval">Pendente</option>
                  <option value="approved">A receber</option>
                  <option value="paid">Pago</option>
                  <option value="cancelled">Cancelado</option>
                </select>
              </div>
              <div className="relative min-w-0">
                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                  Cliente
                </label>
                <div className="relative">
                  <input
                    type="text"
                    autoComplete="off"
                    placeholder={
                      customersCatalogLoading
                        ? "Carregando clientes..."
                        : "Nome ou documento — digite para filtrar"
                    }
                    disabled={customersCatalogLoading}
                    value={customerId ? selectedBillingCustomerLabel : billingCustomerSearch}
                    onChange={(e) => {
                      if (customerId) return;
                      setBillingCustomerSearch(e.target.value);
                      setShowBillingCustomerDropdown(true);
                    }}
                    onFocus={() => {
                      if (!customerId) setShowBillingCustomerDropdown(true);
                    }}
                    onBlur={() => {
                      window.setTimeout(() => setShowBillingCustomerDropdown(false), 200);
                    }}
                    className="w-full px-3 py-2 pr-9 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  />
                  {customerId ? (
                    <button
                      type="button"
                      aria-label="Limpar filtro de cliente"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700 dark:text-gray-500 dark:hover:text-gray-200"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={clearBillingCustomerFilter}
                    >
                      ✕
                    </button>
                  ) : null}
                  {showBillingCustomerDropdown &&
                  !customerId &&
                  filteredBillingCustomers.length > 0 ? (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-gray-200 bg-white shadow-lg dark:border-gray-600 dark:bg-gray-800">
                      {filteredBillingCustomers.slice(0, 25).map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => selectBillingCustomerFilter(c.id)}
                        >
                          <span className="font-medium text-gray-900 dark:text-gray-100">
                            {c.name}
                          </span>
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
              <div>
                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                  Início
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    const value = e.target.value;
                    patchSearchParams((next) => {
                      if (value) next.set("start", value);
                      else next.delete("start");
                      next.delete("page");
                    });
                  }}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                  Fim
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => {
                    const value = e.target.value;
                    patchSearchParams((next) => {
                      if (value) next.set("end", value);
                      else next.delete("end");
                      next.delete("page");
                    });
                  }}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                />
              </div>
            </div>
          </div>

          {isLoading ? (
            <Skeleton className="w-full h-48" />
          ) : (
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm overflow-hidden">
              <div className="px-4 py-2 text-xs text-gray-600 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700 flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  <span className="inline-block w-3 h-3 rounded-sm bg-green-200 dark:bg-green-800 align-middle mr-1" />{" "}
                  Pago
                </span>
                <span>
                  <span className="inline-block w-3 h-3 rounded-sm bg-red-200 dark:bg-red-800 align-middle mr-1" />{" "}
                  Vencido (fim do período antes de hoje)
                </span>
                <span>
                  <span className="inline-block px-1 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-100 align-middle mr-1">
                    Cobrança
                  </span>
                  Ainda sem cobrança gerada no financeiro
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-gray-900/50">
                    <tr>
                      <SortableTh<BillSortKey>
                        columnKey="equipment"
                        label="Equipamentos"
                        sort={tableSort}
                        onSort={handleBillingSort}
                      />
                      <SortableTh<BillSortKey>
                        columnKey="customer"
                        label="Cliente"
                        sort={tableSort}
                        onSort={handleBillingSort}
                      />
                      <SortableTh<BillSortKey>
                        columnKey="period"
                        label="Período"
                        sort={tableSort}
                        onSort={handleBillingSort}
                      />
                      <SortableTh<BillSortKey>
                        columnKey="billingDate"
                        label="Cobrança"
                        sort={tableSort}
                        onSort={handleBillingSort}
                      />
                      <SortableTh<BillSortKey>
                        columnKey="statusLabel"
                        label="Status"
                        sort={tableSort}
                        onSort={handleBillingSort}
                      />
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-700 dark:text-gray-300 uppercase">
                        Cobrança
                      </th>
                      <SortableTh<BillSortKey>
                        columnKey="total"
                        label="Total"
                        sort={tableSort}
                        onSort={handleBillingSort}
                      />
                      <SortableTh<BillSortKey>
                        columnKey="open"
                        label="Saldo em aberto"
                        sort={tableSort}
                        onSort={handleBillingSort}
                      />
                      <th className="px-4 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-300 uppercase">
                        Ações
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                    {sortedBillings.length === 0 ? (
                      <tr>
                        <td
                          className="px-4 py-6 text-sm text-gray-500 dark:text-gray-400"
                          colSpan={9}
                        >
                          Nenhum fechamento encontrado.
                        </td>
                      </tr>
                    ) : (
                      sortedBillings.map((billing) => (
                        <tr
                          key={billing._id}
                          className={billingRowClasses(billing)}
                        >
                          <td className="px-4 py-3 text-sm text-gray-800 dark:text-gray-200">
                            {billing.items && billing.items.length > 0
                              ? billing.items
                                  .map((item) =>
                                    typeof item.itemId === "object"
                                      ? item.itemId.name || "Item"
                                      : "Item",
                                  )
                                  .join(", ")
                              : "Sem itens"}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-800 dark:text-gray-200">
                            {typeof billing.customerId === "object"
                              ? billing.customerId.name || "Cliente"
                              : "Cliente"}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">
                            {formatDate(billing.periodStart)} →{" "}
                            {formatDate(billing.periodEnd)}
                            {billingOriginLabel(billing.notes) && (
                              <span className="ml-2 inline-flex px-2 py-0.5 rounded-full text-xs bg-amber-100 text-amber-800">
                                {billingOriginLabel(billing.notes)}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">
                            {formatDate(billing.billingDate)}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">
                            <div className="flex items-center gap-2">
                              <span>{billingStatusLabel[billing.status] || "Fechamento"}</span>
                              {billing.isDeadDebt ? (
                                <span className="inline-flex px-2 py-0.5 rounded-full text-xs bg-amber-200 text-amber-950 dark:bg-amber-900/70 dark:text-amber-100">
                                  Dívida morta
                                </span>
                              ) : null}
                              <span className={`inline-flex px-2 py-0.5 rounded-full text-xs ${
                                collectionBadge(billing) === "Pago"
                                  ? "bg-green-100 text-green-800"
                                  : collectionBadge(billing) === "Parcial"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-blue-100 text-blue-800"
                              }`}>
                                {collectionBadge(billing)}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-800 dark:text-gray-200">
                            {formatCurrencyBr(billing.calculation?.total)}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-800 dark:text-gray-200">
                            {formatCurrencyBr(
                              Number(
                                billing.outstandingAmount ??
                                  billing.calculation?.total ??
                                  0,
                              ),
                            )}
                          </td>
                          <td className="px-4 py-3 text-right text-sm">
                            <div className="flex flex-wrap justify-end gap-1">
                              {entityId(billing.rentalId) ? (
                                <Link
                                  to={`/rentals/${entityId(billing.rentalId)}`}
                                  state={{ returnTo: billingsReturnTo }}
                                  className="px-2 py-0.5 rounded border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                                  title="Abrir o aluguel"
                                >
                                  Aluguel
                                </Link>
                              ) : null}
                              {features.financialUnifiedModule ||
                              entityId(billing.rentalId) ? (
                                <Link
                                  to={fechamentoPathForBilling(billing)}
                                  state={{ returnTo: billingsReturnTo }}
                                  className="px-2 py-0.5 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 text-xs hover:bg-gray-50 dark:hover:bg-gray-700"
                                  title="Abrir o fechamento no financeiro"
                                >
                                  Fechamento
                                </Link>
                              ) : null}
                              <button
                                type="button"
                                className="px-2 py-0.5 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 text-xs hover:bg-gray-50 dark:hover:bg-gray-700"
                                onClick={() => handleDownloadPDF(billing._id)}
                              >
                                PDF
                              </button>
                              {canManageFinancialUser &&
                              billing.status !== "paid" &&
                              billing.status !== "cancelled" ? (
                                <button
                                  type="button"
                                  className="px-2 py-0.5 rounded border border-amber-300 text-amber-800 dark:border-amber-700 dark:text-amber-200 text-xs hover:bg-amber-50 dark:hover:bg-amber-950/30"
                                  disabled={toggleDeadDebtMutation.isPending}
                                  onClick={() => {
                                    const next = !Boolean(billing.isDeadDebt);
                                    const ok = billing.isDeadDebt
                                      ? window.confirm("Reativar este fechamento no dia a dia?")
                                      : window.confirm(
                                          "Marcar este fechamento como dívida morta?\n\nEle some das listas do dia a dia. Para baixar ou tentar cobrar de novo, use o botão Dívidas mortas.",
                                        );
                                    if (!ok) return;
                                    toggleDeadDebtMutation.mutate({
                                      id: billing._id,
                                      isDeadDebt: next,
                                    });
                                  }}
                                >
                                  {billing.isDeadDebt ? "Reativar" : "Dívida morta"}
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-between items-center mt-4 text-sm text-gray-600 dark:text-gray-400">
            <span>
              Página {page} de {totalPages}
            </span>
            <div className="flex gap-2">
              <button
                className="px-3 py-1 border rounded"
                disabled={page <= 1}
                onClick={() =>
                  patchSearchParams((next) => {
                    const nextPage = Math.max(1, page - 1);
                    if (nextPage <= 1) next.delete("page");
                    else next.set("page", String(nextPage));
                  })
                }
              >
                Anterior
              </button>
              <button
                className="px-3 py-1 border rounded"
                disabled={page >= totalPages}
                onClick={() =>
                  patchSearchParams((next) => {
                    const nextPage = Math.min(totalPages, page + 1);
                    if (nextPage <= 1) next.delete("page");
                    else next.set("page", String(nextPage));
                  })
                }
              >
                Próxima
              </button>
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
};

export default BillingsPage;
