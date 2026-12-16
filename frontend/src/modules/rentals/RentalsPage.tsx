import React, { useState, useEffect, useMemo } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { createPortal } from "react-dom";
import {
  keepPreviousData,
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { rentalService } from "./rental.service";
import {
  Rental,
  RentalFilters,
  RentalItem,
  RentalStatus,
} from "../../types/rental.types";
import Layout from "../../components/Layout";
import { rentalStatusLabel } from "../../utils/statusLabels";
import { formatDateNoTimezoneShift, formatCurrencyBr } from "../../utils/formatters";
import SortableTh from "../../components/SortableTh";
import {
  ColumnSort,
  sortedTableRows,
  toggleColumnSort,
} from "../../utils/tableSort";

type RentalSortKey =
  | "createdAt"
  | "customer"
  | "work"
  | "itemsCount"
  | "period"
  | "value"
  | "status";

type RentalsListResult = Awaited<ReturnType<typeof rentalService.getRentals>>;

function getRentalListItemName(item: RentalItem): string {
  if (typeof item.itemId === "object" && item.itemId) {
    if (item.itemId.name) return item.itemId.name;
    if (item.itemId.sku) return item.itemId.sku;
  }
  return "Item";
}

function getRentalListItemSku(item: RentalItem): string | undefined {
  if (typeof item.itemId === "object" && item.itemId?.sku) {
    return item.itemId.sku;
  }
  return undefined;
}

function getRentalListItemMeta(item: RentalItem): string {
  const parts: string[] = [];
  const sku = getRentalListItemSku(item);
  if (sku) parts.push(sku);
  if (item.unitId?.trim()) {
    parts.push(`un. ${item.unitId.trim()}`);
  } else if (Number(item.quantity) > 1) {
    parts.push(`${item.quantity} un.`);
  }
  if (item.isLoan) parts.push("empréstimo");
  if (item.returnActual) parts.push("devolvido");
  return parts.join(" · ");
}

const RENTAL_LIST_STATUSES: RentalStatus[] = [
  "reserved",
  "active",
  "overdue",
  "completed",
  "cancelled",
  "ready_to_close",
];

function parseRentalStatusParam(value: string | null): RentalStatus | undefined {
  if (!value) return undefined;
  return RENTAL_LIST_STATUSES.includes(value as RentalStatus)
    ? (value as RentalStatus)
    : undefined;
}

function parseRentalPageParam(value: string | null): number {
  const page = Number.parseInt(value || "1", 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

const RentalsPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusFilter = parseRentalStatusParam(searchParams.get("status"));
  const searchFilter = (searchParams.get("q") || "").trim();
  const pageFilter = parseRentalPageParam(searchParams.get("page"));
  const filters: RentalFilters = useMemo(
    () => ({
      page: pageFilter,
      limit: 20,
      status: statusFilter,
      search: searchFilter || undefined,
    }),
    [pageFilter, statusFilter, searchFilter],
  );
  const [searchTerm, setSearchTerm] = useState(searchFilter);
  const rentalsListReturnTo = `/rentals${location.search}`;
  const [itemsPopover, setItemsPopover] = useState<{
    rentalId: string;
    top: number;
    left: number;
    placement: "above" | "below";
  } | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [showModal, setShowModal] = useState(false);
  const [newRentalId, setNewRentalId] = useState<string | null>(null);
  const [rentalSort, setRentalSort] = useState<ColumnSort<RentalSortKey> | null>(
    {
      key: "createdAt",
      dir: "desc",
    },
  );

  useEffect(() => {
    const state = location.state as
      | { showSuccessModal?: boolean; newRentalId?: string }
      | null;
    if (state?.showSuccessModal) {
      setShowModal(true);
      setNewRentalId(state.newRentalId ?? null);
      navigate(`${location.pathname}${location.search}`, {
        replace: true,
        state: {},
      });
    }
  }, [location.state, location.pathname, location.search, navigate]);

  const { data, isLoading, error } = useQuery<RentalsListResult>({
    queryKey: ["rentals", filters],
    queryFn: () => rentalService.getRentals(filters),
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    const trimmed = searchTerm.trim();
    const timeoutId = window.setTimeout(() => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const currentQ = next.get("q") || "";
          if (currentQ === trimmed) return prev;
          if (trimmed) next.set("q", trimmed);
          else next.delete("q");
          next.delete("page");
          return next;
        },
        { replace: true },
      );
    }, 350);
    return () => window.clearTimeout(timeoutId);
  }, [searchTerm, setSearchParams]);

  useEffect(() => {
    if (!itemsPopover) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setItemsPopover(null);
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("[data-rental-items-trigger]") ||
        target?.closest("[data-rental-items-popover]")
      ) {
        return;
      }
      setItemsPopover(null);
    };
    const onViewportChange = () => setItemsPopover(null);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [itemsPopover]);

  useEffect(() => {
    setItemsPopover((current) => (current ? null : current));
  }, [viewMode, filters.page, filters.status, filters.search]);

  const handleFilterChange = (key: keyof RentalFilters, value: any) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(String(key), String(value));
        else next.delete(String(key));
        next.delete("page");
        return next;
      },
      { replace: true },
    );
  };

  const goToPage = (page: number) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (page <= 1) next.delete("page");
        else next.set("page", String(page));
        return next;
      },
      { replace: true },
    );
  };

  const toggleItemsPopover = (
    event: React.SyntheticEvent<HTMLElement>,
    rentalId: string,
  ) => {
    event.stopPropagation();
    if (itemsPopover?.rentalId === rentalId) {
      setItemsPopover(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 320;
    const estimatedHeight = 260;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openAbove = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    const left = Math.max(
      8,
      Math.min(rect.left, window.innerWidth - width - 8),
    );
    setItemsPopover({
      rentalId,
      top: openAbove ? rect.top - 6 : rect.bottom + 6,
      left,
      placement: openAbove ? "above" : "below",
    });
  };

  const getStatusColor = (status: RentalStatus) => {
    const colors = {
      reserved: "bg-blue-100 text-blue-800",
      active: "bg-green-100 text-green-800",
      overdue: "bg-red-100 text-red-800",
      completed: "bg-gray-100 text-gray-800",
      cancelled: "bg-yellow-100 text-yellow-800",
      ready_to_close: "bg-purple-100 text-purple-800",
    };
    return colors[status];
  };

  const getStatusLabel = (status: RentalStatus) => {
    return rentalStatusLabel[status] || status;
  };

  const handleDownloadRentalPDF = async (rentalId: string) => {
    try {
      const blob = await rentalService.generateRentalPDF(rentalId);
      const url = window.URL.createObjectURL(
        new Blob([blob], { type: "application/pdf" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `locacao-${rentalId}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      // silêncio para não quebrar o fluxo
    }
  };

  const queryClient = useQueryClient();

  const updateStatusMutation = useMutation({
    mutationFn: (data: { rentalId: string; status: RentalStatus }) =>
      rentalService.updateRentalStatus(data.rentalId, {
        status: data.status,
      }),

    onSuccess: () => {
      setShowModal(false);
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
    },
  });

  const rentals = useMemo<Rental[]>(() => data?.data ?? [], [data?.data]);
  const pagination = data?.pagination;

  const sortedRentalsList = useMemo(
    () =>
      sortedTableRows(rentals, rentalSort, {
        createdAt: (r) => {
          if (!r.createdAt) return 0;
          const t = new Date(r.createdAt).getTime();
          return Number.isFinite(t) ? t : 0;
        },
        customer: (r) =>
          (typeof r.customerId === "object" && r.customerId?.name
            ? r.customerId.name
            : ""
          ).toLowerCase(),
        work: (r) => (r.workAddress?.workName || "").toLowerCase(),
        itemsCount: (r) => r.items?.length ?? 0,
        period: (r) =>
          r.dates?.pickupScheduled
            ? new Date(r.dates.pickupScheduled).getTime()
            : 0,
        value: (r) => Number(r.pricing?.total ?? 0),
        status: (r) => rentalStatusLabel[r.status] || r.status,
      }),
    [rentals, rentalSort],
  );

  const handleRentalSort = (k: RentalSortKey) =>
    setRentalSort((prev) => toggleColumnSort(prev, k));

  if (isLoading) {
    return (
      <Layout title="Aluguéis e Reservas" backTo="/dashboard">
        <div className="flex justify-center items-center h-64">
          <div className="text-gray-600">Carregando aluguéis...</div>
        </div>
      </Layout>
    );
  }

  if (error) {
    return (
      <Layout title="Aluguéis e Reservas" backTo="/dashboard">
        <div className="bg-red-50 border border-red-200 rounded-md p-4">
          <p className="text-red-800">
            Erro ao carregar aluguéis. Tente novamente.
          </p>
        </div>
      </Layout>
    );
  }

  // Simple calendar view
  const renderCalendarView = () => {
    const year = selectedDate.getFullYear();
    const month = selectedDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const daysInMonth = lastDay.getDate();
    const startingDayOfWeek = firstDay.getDay();

    const days = [];
    for (let i = 0; i < startingDayOfWeek; i++) {
      days.push(null);
    }
    for (let i = 1; i <= daysInMonth; i++) {
      days.push(new Date(year, month, i));
    }

    const rentalsByDate: Record<string, typeof rentals> = {};
    rentals.forEach((rental) => {
      const pickupDate = new Date(rental.dates.pickupScheduled).toDateString();
      const returnDate = new Date(rental.dates.returnScheduled).toDateString();

      if (!rentalsByDate[pickupDate]) rentalsByDate[pickupDate] = [];
      rentalsByDate[pickupDate].push(rental);

      if (pickupDate !== returnDate) {
        if (!rentalsByDate[returnDate]) rentalsByDate[returnDate] = [];
        rentalsByDate[returnDate].push(rental);
      }
    });

    return (
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row justify-between items-center gap-3 sm:gap-4 mb-4 sm:mb-6">
          <h2 className="text-lg sm:text-xl font-semibold text-gray-900 dark:text-white">
            {selectedDate.toLocaleDateString("pt-BR", {
              month: "long",
              year: "numeric",
            })}
          </h2>
          <div className="flex gap-2 w-full sm:w-auto">
            <button
              onClick={() => setSelectedDate(new Date(year, month - 1, 1))}
              className="flex-1 sm:flex-none px-3 py-1.5 sm:py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              ←
            </button>
            <button
              onClick={() => setSelectedDate(new Date())}
              className="flex-1 sm:flex-none px-3 py-1.5 sm:py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              Hoje
            </button>
            <button
              onClick={() => setSelectedDate(new Date(year, month + 1, 1))}
              className="flex-1 sm:flex-none px-3 py-1.5 sm:py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              →
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((day) => (
            <div
              key={day}
              className="text-center text-xs sm:text-sm font-semibold text-gray-700 dark:text-gray-300 py-2"
            >
              <span className="hidden sm:inline">{day}</span>
              <span className="sm:hidden">{day.charAt(0)}</span>
            </div>
          ))}
          {days.map((date, index) => {
            if (!date) {
              return (
                <div
                  key={index}
                  className="h-20 sm:h-24 border border-gray-200 dark:border-gray-700 rounded-lg"
                ></div>
              );
            }
            const dateStr = date.toDateString();
            const dayRentals = rentalsByDate[dateStr] || [];
            const isToday = date.toDateString() === new Date().toDateString();

            return (
              <div
                key={index}
                className={`h-20 sm:h-24 border rounded-lg p-1 sm:p-2 ${
                  isToday
                    ? "bg-blue-50 dark:bg-blue-900/20 border-blue-300 dark:border-blue-700"
                    : "border-gray-200 dark:border-gray-700"
                }`}
              >
                <div className="text-xs sm:text-sm font-medium mb-1">
                  {date.getDate()}
                </div>
                <div className="space-y-0.5 sm:space-y-1 overflow-hidden">
                  {dayRentals.slice(0, 2).map((rental) => (
                    <div
                      key={rental._id}
                      role="button"
                      tabIndex={0}
                      data-rental-items-trigger={rental._id}
                      className={`text-3xs sm:text-xs p-1 sm:p-1.5 rounded truncate cursor-pointer ${getStatusColor(rental.status)}`}
                      title={`${rental.rentalNumber} — ${(rental.items || [])
                        .map((item) => getRentalListItemName(item))
                        .join(", ") || "sem itens"}`}
                      onClick={(event) =>
                        toggleItemsPopover(event, rental._id)
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          toggleItemsPopover(event, rental._id);
                        }
                      }}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        navigate(`/rentals/${rental._id}`, {
                          state: { returnTo: rentalsListReturnTo },
                        });
                      }}
                    >
                      {rental.rentalNumber}
                    </div>
                  ))}
                  {dayRentals.length > 2 && (
                    <div className="text-3xs sm:text-xs text-gray-500 dark:text-gray-400">
                      +{dayRentals.length - 2}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // Layout principal ajustado
  const itemsPopoverRental = itemsPopover
    ? rentals.find((rental) => rental._id === itemsPopover.rentalId)
    : undefined;
  const itemsPopoverLines = itemsPopoverRental?.items || [];

  return (
    <Layout title="Aluguéis e Reservas" backTo="/dashboard">
      {/* Header - Corrigido espaçamento */}
      <div className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700">
        <div className="app-container py-4 sm:py-5 lg:py-6">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 sm:gap-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white">
                Aluguéis e Reservas
              </h1>
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                Gerenciar aluguéis e reservas
              </p>
            </div>
            <Link
              to="/rentals/new"
              className="mt-2 sm:mt-0 w-full sm:w-auto bg-gray-800 hover:bg-gray-900 dark:bg-gray-700 dark:hover:bg-gray-600 text-white px-4 py-2.5 rounded-lg text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500 dark:focus:ring-offset-gray-900 text-center active:bg-gray-900 dark:active:bg-gray-500"
            >
              + Novo Aluguel
            </Link>
          </div>
        </div>
      </div>

      {filters.status === "cancelled" ? (
        <div className="app-container mt-4">
          <div
            role="status"
            className="rounded-lg border border-gray-300 bg-gray-50 px-4 py-3 text-sm text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
          >
            Mostrando só aluguéis <strong>cancelados</strong>. Use o status ou o
            botão Cancelados para voltar ao dia a dia.
          </div>
        </div>
      ) : null}

      {/* Filters */}
      <div className="app-container mt-4 sm:mt-6">
        <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
          <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 sm:items-center">
            <div className="flex gap-2">
              <button
                onClick={() => setViewMode("list")}
                className={`flex-1 sm:flex-none px-3 sm:px-4 py-2 rounded-lg text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 ${
                  viewMode === "list"
                    ? "bg-gray-800 dark:bg-gray-700 text-white focus:ring-gray-500 dark:focus:ring-gray-400"
                    : "border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 focus:ring-gray-400 dark:focus:ring-gray-500"
                } active:scale-95`}
              >
                Lista
              </button>
              <button
                onClick={() => setViewMode("calendar")}
                className={`flex-1 sm:flex-none px-3 sm:px-4 py-2 rounded-lg text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 ${
                  viewMode === "calendar"
                    ? "bg-gray-800 dark:bg-gray-700 text-white focus:ring-gray-500 dark:focus:ring-gray-400"
                    : "border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 focus:ring-gray-400 dark:focus:ring-gray-500"
                } active:scale-95`}
              >
                Calendário
              </button>
            </div>
            <input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Cliente, obra, valor ou data"
              className="w-full sm:flex-1 sm:min-w-[220px] sm:max-w-md border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-400 focus:border-gray-400 dark:bg-gray-700 dark:text-white dark:focus:ring-gray-500 dark:focus:border-gray-500"
            />
            <select
              value={filters.status || ""}
              onChange={(e) =>
                handleFilterChange("status", e.target.value || undefined)
              }
              className="w-full sm:w-auto border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-gray-400 focus:border-gray-400 dark:bg-gray-700 dark:text-white dark:focus:ring-gray-500 dark:focus:border-gray-500"
            >
              <option value="">Todos (sem cancelados)</option>
              <option value="reserved">Reservado</option>
              <option value="active">Ativo</option>
              <option value="overdue">Atrasado</option>
              <option value="completed">Finalizado</option>
              <option value="cancelled">Cancelado</option>
            </select>
            <button
              type="button"
              onClick={() =>
                handleFilterChange(
                  "status",
                  filters.status === "cancelled" ? undefined : "cancelled",
                )
              }
              className={`w-full sm:w-auto px-3 py-2 rounded-lg text-sm font-medium ${
                filters.status === "cancelled"
                  ? "bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900"
                  : "border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300"
              }`}
            >
              Cancelados
            </button>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="app-container mt-4 sm:mt-6 pb-6">
        {viewMode === "calendar" ? (
          renderCalendarView()
        ) : (
          <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
            {/* Container com scroll horizontal para mobile */}
            <div className="overflow-x-auto -mx-2 sm:mx-0">
              <div className="inline-block min-w-full align-middle px-2 sm:px-0">
                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-gray-700">
                    <tr>
                      <SortableTh<RentalSortKey>
                        columnKey="createdAt"
                        label="Cadastro"
                        sort={rentalSort}
                        onSort={handleRentalSort}
                        thClassName="px-4 py-3 text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap"
                      />
                      <SortableTh<RentalSortKey>
                        columnKey="customer"
                        label="Cliente"
                        sort={rentalSort}
                        onSort={handleRentalSort}
                        thClassName="px-4 py-3 text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap"
                      />
                      <SortableTh<RentalSortKey>
                        columnKey="work"
                        label="Obra"
                        sort={rentalSort}
                        onSort={handleRentalSort}
                        thClassName="px-4 py-3 text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap"
                      />
                      <SortableTh<RentalSortKey>
                        columnKey="itemsCount"
                        label="Itens"
                        sort={rentalSort}
                        onSort={handleRentalSort}
                        thClassName="px-4 py-3 text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap"
                      />
                      <SortableTh<RentalSortKey>
                        columnKey="period"
                        label="Período"
                        sort={rentalSort}
                        onSort={handleRentalSort}
                        thClassName="px-4 py-3 text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap"
                      />
                      <SortableTh<RentalSortKey>
                        columnKey="value"
                        label="Valor"
                        sort={rentalSort}
                        onSort={handleRentalSort}
                        thClassName="px-4 py-3 text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap"
                      />
                      <SortableTh<RentalSortKey>
                        columnKey="status"
                        label="Status"
                        sort={rentalSort}
                        onSort={handleRentalSort}
                        thClassName="px-4 py-3 text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap"
                      />
                      <th className="px-4 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap">
                        Ações
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
                    {sortedRentalsList.length === 0 ? (
                      <tr>
                        <td
                          colSpan={8}
                          className="px-4 sm:px-6 py-8 text-center text-gray-500 dark:text-gray-400"
                        >
                          Nenhum aluguel encontrado
                        </td>
                      </tr>
                    ) : (
                      sortedRentalsList.map((rental) => {
                        const customer =
                          typeof rental.customerId === "object"
                            ? rental.customerId
                            : { name: "Cliente" };
                        return (
                          <tr
                            key={rental._id}
                            className="hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors cursor-pointer"
                            onDoubleClick={() =>
                              navigate(`/rentals/${rental._id}`, {
                                state: { returnTo: rentalsListReturnTo },
                              })
                            }
                          >
                            <td className="px-4 py-4 whitespace-nowrap">
                              <div className="text-sm text-gray-600 dark:text-gray-300">
                                {rental.createdAt
                                  ? formatDateNoTimezoneShift(rental.createdAt)
                                  : "—"}
                              </div>
                            </td>
                            <td className="px-4 py-4 whitespace-nowrap">
                              <div className="text-sm text-gray-900 dark:text-white">
                                {customer.name}
                              </div>
                            </td>
                            <td className="px-4 py-4 max-w-[200px]">
                              <div
                                className="text-sm text-gray-700 dark:text-gray-300 truncate"
                                title={rental.workAddress?.workName || ""}
                              >
                                {rental.workAddress?.workName?.trim() || "—"}
                              </div>
                            </td>
                            <td className="px-4 py-4 max-w-[240px]">
                              {(() => {
                                const lines = rental.items || [];
                                const preview = lines.slice(0, 2);
                                const extra = lines.length - preview.length;
                                const isOpen =
                                  itemsPopover?.rentalId === rental._id;
                                return (
                                  <button
                                    type="button"
                                    data-rental-items-trigger={rental._id}
                                    onClick={(event) =>
                                      toggleItemsPopover(event, rental._id)
                                    }
                                    onDoubleClick={(event) =>
                                      event.stopPropagation()
                                    }
                                    aria-expanded={isOpen}
                                    aria-haspopup="dialog"
                                    aria-label={`Ver itens do aluguel ${rental.rentalNumber}`}
                                    className="w-full text-left rounded-md px-1 -mx-1 py-0.5 hover:bg-gray-100 dark:hover:bg-gray-700/80 focus:outline-none focus:ring-2 focus:ring-gray-400"
                                  >
                                    {preview.length === 0 ? (
                                      <div className="text-sm text-gray-500 dark:text-gray-400">
                                        Sem itens
                                      </div>
                                    ) : (
                                      preview.map((item, index) => (
                                        <div
                                          key={`${rental._id}-preview-${index}`}
                                          className="text-sm text-gray-900 dark:text-white truncate"
                                        >
                                          {getRentalListItemName(item)}
                                          {Number(item.quantity) > 1 &&
                                          !item.unitId
                                            ? ` (${item.quantity})`
                                            : ""}
                                        </div>
                                      ))
                                    )}
                                    <div className="text-xs text-gray-500 dark:text-gray-400">
                                      {extra > 0
                                        ? `+${extra} · ver todos (${lines.length})`
                                        : `ver itens (${lines.length})`}
                                    </div>
                                  </button>
                                );
                              })()}
                            </td>
                            <td className="px-4 py-4 whitespace-nowrap">
                              <div className="text-sm text-gray-600 dark:text-gray-300">
                                {formatDateNoTimezoneShift(rental.dates.pickupScheduled)}{" "}
                                -{" "}
                                {formatDateNoTimezoneShift(rental.dates.returnScheduled)}
                              </div>
                            </td>
                            <td className="px-4 py-4 whitespace-nowrap">
                              <div className="text-sm font-medium text-gray-900 dark:text-white">
                                {formatCurrencyBr(rental.pricing.total)}
                              </div>
                            </td>
                            <td className="px-4 py-4 whitespace-nowrap">
                              <span
                                className={`px-3 py-1 inline-flex text-xs leading-5 font-medium rounded-full border ${getStatusColor(
                                  rental.status,
                                )}`}
                              >
                                {getStatusLabel(rental.status)}
                              </span>
                            </td>
                            <td
                              className="px-4 py-4 whitespace-nowrap text-right text-sm font-medium"
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex justify-end items-center gap-2">
                                {/* PDF */}
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDownloadRentalPDF(rental._id)
                                  }
                                  className="relative group p-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition"
                                >
                                  {/* Ícone download */}
                                  <svg
                                    xmlns="http://www.w3.org/2000/svg"
                                    className="w-4 h-4"
                                    fill="none"
                                    viewBox="0 0 24 24"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                  >
                                    <path
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      d="M12 3v12m0 0l-4-4m4 4l4-4m-9 8h10"
                                    />
                                  </svg>

                                  {/* Tooltip */}
                                  <span className="absolute bottom-full mb-2 hidden group-hover:block bg-gray-900 text-white text-xs px-2 py-1 rounded whitespace-nowrap">
                                    Baixar PDF
                                  </span>
                                </button>

                                {/* Ver detalhes */}
                                <Link
                                  to={`/rentals/${rental._id}`}
                                  state={{ returnTo: rentalsListReturnTo }}
                                  className="relative group p-2 border rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition"
                                >
                                  {/* Ícone olho */}
                                  <svg
                                    xmlns="http://www.w3.org/2000/svg"
                                    className="w-4 h-4 text-gray-700 dark:text-gray-300"
                                    fill="none"
                                    viewBox="0 0 24 24"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                  >
                                    <path
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                                    />
                                    <path
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      d="M2.458 12C3.732 7.943 7.523 5 12 5c4.477 0 8.268 2.943 9.542 7-.001.003-.002.005-.003.008-.001.003-.002.005-.003.008C20.263 16.057 16.472 19 12 19c-4.477 0-8.268-2.943-9.542-7z"
                                    />
                                  </svg>

                                  {/* Tooltip */}
                                  <span className="absolute bottom-full mb-2 hidden group-hover:block bg-gray-900 text-white text-xs px-2 py-1 rounded whitespace-nowrap">
                                    Ver detalhes
                                  </span>
                                </Link>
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
          </div>
        )}

        {/* Pagination */}
        {viewMode === "list" && pagination && pagination.totalPages > 1 && (
          <div className="mt-4 sm:mt-6 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
            <div className="flex flex-col sm:flex-row justify-between items-center gap-4">
              <div className="text-sm text-gray-600 dark:text-gray-400 text-center sm:text-left">
                Mostrando {(pagination.page - 1) * pagination.limit + 1} a{" "}
                {Math.min(pagination.page * pagination.limit, pagination.total)}{" "}
                de {pagination.total} aluguéis
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => goToPage(pagination.page - 1)}
                  disabled={pagination.page === 1}
                  className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors active:bg-gray-100 dark:active:bg-gray-500"
                >
                  Anterior
                </button>
                <button
                  onClick={() => goToPage(pagination.page + 1)}
                  disabled={pagination.page >= pagination.totalPages}
                  className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors active:bg-gray-100 dark:active:bg-gray-500"
                >
                  Próxima
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {itemsPopover &&
        createPortal(
          <div
            data-rental-items-popover
            role="dialog"
            aria-label={
              itemsPopoverRental
                ? `Itens do aluguel ${itemsPopoverRental.rentalNumber}`
                : "Itens do aluguel"
            }
            className="fixed z-[10040] w-[min(20rem,calc(100vw-16px))] max-h-[min(22rem,70vh)] overflow-hidden rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-xl"
            style={{
              top: itemsPopover.top,
              left: itemsPopover.left,
              transform:
                itemsPopover.placement === "above"
                  ? "translateY(-100%)"
                  : undefined,
            }}
          >
            <div className="flex items-start justify-between gap-2 px-3 py-2 border-b border-gray-200 dark:border-gray-700">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                  {itemsPopoverRental?.rentalNumber || "Aluguel"}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {itemsPopoverLines.length}{" "}
                  {itemsPopoverLines.length === 1 ? "item" : "itens"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setItemsPopover(null)}
                className="text-gray-500 hover:text-gray-800 dark:hover:text-white text-sm leading-none px-1"
                aria-label="Fechar"
              >
                ✕
              </button>
            </div>
            <ul className="max-h-[16rem] overflow-y-auto py-1">
              {itemsPopoverLines.length === 0 ? (
                <li className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">
                  Sem itens neste aluguel
                </li>
              ) : (
                itemsPopoverLines.map((item, index) => {
                  const meta = getRentalListItemMeta(item);
                  return (
                    <li
                      key={
                        item.lineId ||
                        `${itemsPopover.rentalId}-${item.unitId || index}`
                      }
                      className="px-3 py-2 border-b border-gray-100 dark:border-gray-700 last:border-b-0"
                    >
                      <div className="text-sm text-gray-900 dark:text-white">
                        {getRentalListItemName(item)}
                      </div>
                      {meta ? (
                        <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                          {meta}
                        </div>
                      ) : null}
                    </li>
                  );
                })
              )}
            </ul>
            {itemsPopoverRental && (
              <div className="px-3 py-2 border-t border-gray-200 dark:border-gray-700">
                <Link
                  to={`/rentals/${itemsPopoverRental._id}`}
                  state={{ returnTo: rentalsListReturnTo }}
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                  onClick={() => setItemsPopover(null)}
                >
                  Abrir aluguel
                </Link>
              </div>
            )}
          </div>,
          document.body,
        )}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-800 rounded-lg p-6 w-full max-w-md relative shadow-lg">
            {/*Botão fechar*/}
            <button
              onClick={() => setShowModal(false)}
              className="absolute top-3 right-3 text-gray-500 hover:text-gray-800 dark:hover:text-white text-lg"
            >
              ✕
            </button>

            <div className="flex flex-col items-center text-center">
              <div className="bg-green-100 dark:bg-green-900/30 p-3 rounded-full mb-2">
                <span className="text-green-600 text-xl">✓</span>
              </div>

              <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                Aluguel criado com sucesso
              </h2>
            </div>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              O aluguel foi criado com status <strong>Reservado</strong>. Se
              tudo estiver correto, você já pode deixá-lo como{" "}
              <strong>ativo</strong>.
            </p>

            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              O recibo foi gerado automaticamente.{" "}
              <button
                onClick={() => handleDownloadRentalPDF(newRentalId!)}
                className="text-indigo-600 hover:underline font-medium"
              >
                Clique aqui para baixar novamente
              </button>
            </p>

            {/*Ações */}
            <div className="mt-5 flex flex-col gap-2">
              <button
                onClick={() =>
                  updateStatusMutation.mutate({
                    rentalId: newRentalId!,
                    status: "active" as RentalStatus,
                  })
                }
                disabled={updateStatusMutation.isPending}
                className={`w-full py-2 rounded-md text-white font-medium transition ${
                  updateStatusMutation.isPending
                    ? "bg-green-400 cursor-not-allowed"
                    : "bg-green-600 hover:bg-green-700"
                }`}
              >
                {updateStatusMutation.isPending
                  ? "Ativando..."
                  : "Ativar aluguel"}
              </button>

              <button
                onClick={() => setShowModal(false)}
                className="w-full border border-gray-300 dark:border-gray-600 py-2 rounded-md text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
              >
                Depois eu faço isso
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};

export default RentalsPage;
