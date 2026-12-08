import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useNavigate, useLocation } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { rentalService } from "./rental.service";
import {
  RentalStatus,
  ChecklistData,
  RentalWorkAddress,
  RentalTypeUI,
  Rental,
  RentalItem,
  RentalResponsibleContact,
} from "../../types/rental.types";
import { billingService } from "../billings/billing.service";
import { Billing, EMPTY_BILLINGS } from "../../types/billing.types";
import { EMPTY_ITEMS, Item, ItemUnit } from "../../types/inventory.types";
import {
  customerService,
  customerFromUpdateResponse,
  findAddedResponsible,
} from "../customers/customer.service";
import { CustomerResponsible } from "../../types/customer.types";
import Layout from "../../components/Layout";
import ErrorBoundary from "../../components/ErrorBoundary";
import { SuccessToast } from "../../components/SuccessToast";
import { useAuth } from "hooks/useAuth";
import { toast } from "react-toastify";
import { useItems } from "../../hooks/useInventory";
import { createPortal } from "react-dom";
import {
  formatDocumentForDisplay,
  formatPhoneForDisplay,
  formatPhoneInputBr,
  formatDateNoTimezoneShift,
  formatDateTimeForDisplay,
  formatRentalTypeLabel,
  formatCurrencyBr,
  formatMoneyInputBr,
  formatMoneyInputBrLive,
  getBillingOutstandingAmount,
  parseMoneyBr,
  todayDateInputValue,
} from "../../utils/formatters";
import { selectInputText } from "../../utils/selectInputText";
import { matchesAnyAccentInsensitive } from "../../utils/accentInsensitive";
import {
  periodRateFromInventory,
  registeredPeriodRateFromInventory,
  type RentalTypePricing,
} from "../../utils/rental-pricing.util";
import {
  maxOwnStockForRentalLine,
  ownQuantityFromLine,
  rentalLineDeliveryShortfall,
} from "../../utils/rental-partner-qty.util";
import { canManageFinancial } from "../../utils/financialAccess";
import { partnerService } from "../partners/partner.service";
import { Partner } from "../../types/partner.types";
import CreatePartnerModal from "../partners/CreatePartnerModal";
import RentalLineQtyFields from "./RentalLineQtyFields";
import { features } from "../../config/features";
import SortableTh from "../../components/SortableTh";
import {
  ColumnSort,
  sortedTableRows,
  toggleColumnSort,
} from "../../utils/tableSort";
import {
  getBillingCompositionRowsOrdered,
  formatBillingCompositionRowLabel,
  sortBillingDocumentsFreteClosureGroupLastStable,
} from "../../utils/billingDisplayOrder";

type RentalByIdResult = Awaited<ReturnType<typeof rentalService.getRentalById>>;
type RentalBillingsResult = Awaited<ReturnType<typeof billingService.getBillings>>;

function resolveBillingItemDisplayForFreteGrouping(item: any, rental: any): string {
  if (item.itemId && typeof item.itemId === "object" && item.itemId.name) {
    return item.itemId.name;
  }
  const billingItemId =
    typeof item.itemId === "string" ? item.itemId : item.itemId?._id;
  const rentalItem = rental?.items?.find((ri: any) => {
    const rentalItemId =
      typeof ri.itemId === "string" ? ri.itemId : ri.itemId?._id;
    return rentalItemId === billingItemId;
  });
  if (rentalItem && typeof rentalItem.itemId === "object") {
    return rentalItem.itemId.name || "Item";
  }
  return "Item";
}

function getRentalEntityId(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const obj = value as { _id?: { toString?: () => string } | string };
    if (typeof obj._id === "string") return obj._id;
    if (obj._id && typeof obj._id.toString === "function") {
      return obj._id.toString();
    }
  }
  return "";
}

function normalizeRentalBillingDateKey(value?: string | Date | null): string {
  if (value === undefined || value === null || value === "") return "na";
  if (typeof value === "string") {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  }
  const date =
    value instanceof Date
      ? value
      : new Date(typeof value === "string" ? value : String(value));
  if (Number.isNaN(date.getTime())) return "na";
  const y = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

function buildRentalLineKeyFromItem(item: RentalItem): string {
  const base = [
    getRentalEntityId(item.itemId),
    item.unitId ? String(item.unitId) : "no-unit",
    item.rentalType || "daily",
    normalizeRentalBillingDateKey(item.pickupScheduled),
    normalizeRentalBillingDateKey(item.returnScheduled),
  ].join("|");
  if (typeof item.lineId === "string" && item.lineId.trim().length > 0) {
    return `${base}|${item.lineId.trim()}`;
  }
  return base;
}

function getSavedPartnerQuantity(line?: RentalItem): number {
  return Math.max(0, Number(line?.partnerSupply?.quantity ?? 0));
}

function maxOwnForDetailLine(
  inventoryItem?: Item,
  savedLine?: RentalItem,
): number {
  return maxOwnStockForRentalLine({
    warehouseAvailable: inventoryItem?.quantity?.available,
    savedLineQuantity: savedLine?.quantity,
    savedPartnerQuantity: getSavedPartnerQuantity(savedLine),
  });
}

function getRentalLineForEditRow(
  rentalItems: RentalItem[],
  row: { itemId: string; unitId?: string; lineId?: string },
): RentalItem | undefined {
  const targetItemId = String(row.itemId);
  const targetUnitId = row.unitId ? String(row.unitId) : "";
  const targetLineId = row.lineId?.trim() || "";

  if (targetLineId) {
    const byLine = rentalItems.find((rentalItem) => {
      const rentalItemId = getRentalEntityId(rentalItem.itemId);
      const rentalLineId =
        typeof rentalItem.lineId === "string" ? rentalItem.lineId.trim() : "";
      return rentalItemId === targetItemId && rentalLineId === targetLineId;
    });
    if (byLine) return byLine;
  }

  return rentalItems.find((rentalItem) => {
    const rentalItemId = getRentalEntityId(rentalItem.itemId);
    if (rentalItemId !== targetItemId) return false;

    const rentalUnitId = rentalItem.unitId ? String(rentalItem.unitId) : "";
    if (rentalUnitId !== targetUnitId) return false;

    const rentalLineId =
      typeof rentalItem.lineId === "string" ? rentalItem.lineId.trim() : "";
    if (targetLineId) {
      return rentalLineId === targetLineId;
    }

    return true;
  });
}

function unitsSelectableForEditLine(
  catalog: Item | undefined,
  currentUnitId: string | undefined,
  takenUnitIds: Set<string>,
): ItemUnit[] {
  const current = currentUnitId?.trim() || "";
  const units = catalog?.units || [];
  const fromCatalog = units.filter((unit) => {
    if (unit.unitId === current) return true;
    if (takenUnitIds.has(unit.unitId)) return false;
    return unit.status === "available";
  });
  if (current && !fromCatalog.some((unit) => unit.unitId === current)) {
    return [{ unitId: current, status: "rented" }, ...fromCatalog];
  }
  return fromCatalog;
}

function findClosureBillingForReturnedItem(
  billings: Billing[],
  rentalItem: RentalItem,
): Billing | undefined {
  const lineKey = buildRentalLineKeyFromItem(rentalItem);
  const itemId = getRentalEntityId(rentalItem.itemId);
  const unitId = rentalItem.unitId || "";
  const rentalType = rentalItem.rentalType || "daily";

  const matching = billings
    .filter((billing) => billing.status !== "cancelled")
    .filter((billing) =>
      (billing.items || []).some((billingItem) => {
        if (billingItem.rentalLineKey) {
          return billingItem.rentalLineKey === lineKey;
        }
        const sameItem = getRentalEntityId(billingItem.itemId) === itemId;
        const sameUnit = (billingItem.unitId || "") === unitId;
        const sameType = billing.rentalType === rentalType;
        return sameItem && sameUnit && sameType;
      }),
    );

  if (matching.length === 0) return undefined;
  return [...matching].sort(
    (a, b) =>
      new Date(b.periodEnd || 0).getTime() - new Date(a.periodEnd || 0).getTime(),
  )[0];
}

type RentalDetailBillingSortKey = "period" | "rentalType" | "status" | "total";

type EditServiceFormRow = {
  description: string;
  price: number;
  priceInput: string;
  quantity: number;
  subtotal: number;
  category: string;
  notes: string;
};

const emptyEditServiceRow = (): EditServiceFormRow => ({
  description: "",
  price: 0,
  priceInput: "",
  quantity: 1,
  subtotal: 0,
  category: "",
  notes: "",
});
const rentalTypeUiToApiMap: Record<RentalTypeUI, RentalTypePricing> = {
  diario: "daily",
  semanal: "weekly",
  quinzenal: "biweekly",
  mensal: "monthly",
};

const rentalTypeUiShortLabels: Record<RentalTypeUI, string> = {
  diario: "diário",
  semanal: "semanal",
  quinzenal: "quinzenal",
  mensal: "mensal",
};

const getCatalogPeriodRateForItem = (
  itemData: Item | null | undefined,
  rentalType: RentalTypeUI,
): number => {
  if (!itemData?.pricing) return 0;
  return registeredPeriodRateFromInventory(
    itemData.pricing,
    rentalTypeUiToApiMap[rentalType],
  );
};

const buildPeriodRateInputForEdit = (
  rentalItem: RentalItem,
  itemData: Item | null | undefined,
  rentalType: RentalTypeUI,
): string => {
  const override = Number(rentalItem.periodRateOverride ?? 0);
  if (override > 0) return formatMoneyInputBr(override);
  const catalog = getCatalogPeriodRateForItem(itemData, rentalType);
  return catalog > 0 ? formatMoneyInputBr(catalog) : "";
};

const RentalDetailPage: React.FC = () => {
  const rentalTypeApiToUi: Record<string, RentalTypeUI> = {
    daily: "diario",
    weekly: "semanal",
    biweekly: "quinzenal",
    monthly: "mensal",
  };

  const computeReturnFromPickupAndType = (
    pickup: string,
    type: RentalTypeUI,
  ): string => {
    if (!pickup) return "";
    const [y, m, d] = pickup.split("-").map(Number);
    const start = new Date(y, m - 1, d);
    let add = 1;
    switch (type) {
      case "diario":
        add = 1;
        break;
      case "semanal":
        add = 6;
        break;
      case "quinzenal":
        add = 14;
        break;
      case "mensal":
        add = 29;
        break;
      default:
        add = 1;
    }
    const end = new Date(start);
    end.setDate(end.getDate() + add);
    const yy = end.getFullYear();
    const mm = String(end.getMonth() + 1).padStart(2, "0");
    const dd = String(end.getDate()).padStart(2, "0");
    return `${yy}-${mm}-${dd}`;
  };
  const rentalTypeUiToApi: Record<RentalTypeUI, string> = {
    diario: "daily",
    semanal: "weekly",
    quinzenal: "biweekly",
    mensal: "monthly",
  };

  const toDateInput = (value?: string | Date | null) => {
    if (!value) return "";
    const str = value instanceof Date ? value.toISOString() : String(value);
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
  };

  const toTimeInput = (value?: string | Date | null) => {
    if (!value) return "";
    if (typeof value === "string" && /T00:00:00(?:\.000)?Z$/.test(value)) {
      return "";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return `${String(date.getHours()).padStart(2, "0")}:${String(
      date.getMinutes(),
    ).padStart(2, "0")}`;
  };

  const toLocalDateTimeIso = (date: string, time = "00:00") => {
    if (!date) return undefined;
    const [year, month, day] = date.split("-").map(Number);
    const [hours, minutes] = time.split(":").map(Number);
    return new Date(
      year,
      month - 1,
      day,
      hours || 0,
      minutes || 0,
    ).toISOString();
  };

  const formatTimeForDisplay = (value?: string | Date | null) => {
    if (!value) return "";
    if (typeof value === "string" && /T00:00:00(?:\.000)?Z$/.test(value)) {
      return "";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const formatPickupDateForDisplay = (value?: string | Date | null) => {
    if (!value) return "";
    if (typeof value === "string" && /T00:00:00(?:\.000)?Z$/.test(value)) {
      return formatDateNoTimezoneShift(value);
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return formatDateNoTimezoneShift(value);
    return date.toLocaleDateString("pt-BR");
  };

  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const returnToFromOrigin = (() => {
    const raw = (location.state as { returnTo?: string } | null)?.returnTo;
    if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) {
      return null;
    }
    if (raw.startsWith("/finance")) return raw;
    if (raw === "/rentals" || raw.startsWith("/rentals?")) return raw;
    if (raw === "/billings" || raw.startsWith("/billings?")) return raw;
    return null;
  })();
  const rentalListBackTo = returnToFromOrigin || "/rentals";
  const rentalDetailBackTo = returnToFromOrigin || "/dashboard";
  const backLinkLabel = returnToFromOrigin?.startsWith("/finance")
    ? "Voltar ao financeiro"
    : returnToFromOrigin?.startsWith("/billings")
      ? "Voltar aos vencimentos"
      : "Voltar para Aluguéis";
  const queryClient = useQueryClient();
  // const [showStatusModal, setShowStatusModal] = useState(false);
  const [showExtendModal] = useState(false);
  const [showChecklistModal, setShowChecklistModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [checklistType, setChecklistType] = useState<"pickup" | "return">(
    "pickup",
  );
  const [serverError, setServerError] = useState<string | null>(null);
  // const [newReturnDate, setNewReturnDate] = useState("");
  const [checklistData, setChecklistData] = useState<ChecklistData>({
    photos: [],
    conditions: {},
    notes: "",
  });
  // const [showRecalculateModal, setShowRecalculateModal] = useState(false);
  const [modalFinalizarAluguel, setModalFinalizarAluguel] = useState(false);
  const [newStatusAluguel, setNewStatusAluguel] = useState<RentalStatus | null>(
    null,
  );
  const [showConfirmFinalClosure, setShowConfirmFinalClosure] = useState(false);
  const [loadingConfirmClosure, setLoadingConfirmClosure] = useState(false);

  const [closePreview] = useState<{
    originalTotal: number;
    recalculatedTotal: number;
    usedDays: number;
    contractedDays: number;
    rentalType: string;
  } | null>(null);

  const [loadingPreview] = useState(false);
  const [closeForm, setCloseForm] = useState({
    returnDate: "",
    rentalType: "daily",
    equipmentSubtotal: "",
    servicesSubtotal: "",
    discount: "",
    lateFee: "",
    total: "",
    notes: "",
  });
  const [closeItemModal, setCloseItemModal] = useState(false);
  const [closeItemMode, setCloseItemMode] = useState<"close" | "correct">(
    "close",
  );
  const [closeItemReturnDate, setCloseItemReturnDate] = useState("");
  const [closeItemReturnTime, setCloseItemReturnTime] = useState("");
  const [closeItemInformativeDate, setCloseItemInformativeDate] = useState("");
  const [closeItemReturnedQuantity, setCloseItemReturnedQuantity] = useState(1);
  const [closeItemNewRentalType, setCloseItemNewRentalType] = useState<
    "daily" | "weekly" | "biweekly" | "monthly" | ""
  >("");
  const [closeItemBillingRentalType, setCloseItemBillingRentalType] = useState<
    "daily" | "weekly" | "biweekly" | "monthly" | ""
  >("");
  const [closeItemAdditionalAmount, setCloseItemAdditionalAmount] = useState("");
  const [closeItemAdditionalReason, setCloseItemAdditionalReason] = useState("");
  const [closeItemPreview, setCloseItemPreview] = useState<{
    originalTotal: number;
    recalculatedTotal: number;
    expectedBillingAmount?: number;
    usedDays: number;
    periodsCharged?: number;
    contractedDays: number;
    rentalType: string;
    billingRentalTypeUsed?: string;
    rentalTotalAfterClose: number;
    periodStart?: string | null;
    periodEnd?: string | null;
    isLoan?: boolean;
    baseBillingAmount?: number;
    additionalAmount?: number;
    cheapestSuggestion?: {
      expectedBillingAmount: number;
      baseBillingAmount: number;
      savings: number;
      billingRentalType: string;
      usedDays: number;
      periodsCharged: number;
      periodStart: string;
      periodEnd: string;
      title: string;
      explanation: string;
      actions: {
        billingRentalType: "" | "daily" | "weekly" | "biweekly" | "monthly";
        returnDate: string;
        returnTime: string;
      };
    } | null;
  } | null>(null);
  const [closeItemPreviewError, setCloseItemPreviewError] = useState<string | null>(
    null,
  );
  const [closeItemLoading, setCloseItemLoading] = useState(false);
  const [selectedCloseItem, setSelectedCloseItem] = useState<{
    itemId: string;
    unitId?: string;
    lineId?: string;
    name: string;
    quantity: number;
    rentalType?: "daily" | "weekly" | "biweekly" | "monthly";
    pickupScheduled?: string;
  } | null>(null);
  const [editForm, setEditForm] = useState({
    notes: "",
    pickupDate: "",
    pickupTime: "",
    pickedUpBy: "",
    returnDate: "",
    items: [] as Array<{
      itemId: string;
      unitId?: string;
      quantity: number;
      rentalType: RentalTypeUI;
      pickupDate: string;
      pickupTime: string;
      returnDate: string;
      returnActualDate?: string;
      historicalDelivery?: boolean;
      recalculateOnSave?: boolean;
      lineId?: string;
      isLoan?: boolean;
      periodRateInput?: string;
      usePartnerSupply?: boolean;
      partnerId?: string;
      partnerQuantity?: number;
      ownQuantity?: number;
      partnerAgreedCostInput?: string;
    }>,
    workAddress: {
      street: "",
      number: "",
      complement: "",
      neighborhood: "",
      city: "",
      state: "",
      zipCode: "",
      workName: "",
      workId: "",
    } as RentalWorkAddress,
    services: [] as EditServiceFormRow[],
    financialResponsibleId: "",
    workResponsibleId: "",
  });
  const [newItemForm, setNewItemForm] = useState<{
    itemId: string;
    unitId?: string;
    quantity: number;
    rentalType: RentalTypeUI;
    pickupDate: string;
    pickupTime: string;
    returnDate: string;
    isLoan?: boolean;
    usePartnerSupply?: boolean;
    partnerId?: string;
    partnerQuantity?: number;
    ownQuantity?: number;
    partnerAgreedCostInput?: string;
  }>({
    itemId: "",
    unitId: "",
    quantity: 1,
    ownQuantity: 1,
    partnerQuantity: 0,
    rentalType: "diario",
    pickupDate: "",
    pickupTime: "",
    returnDate: "",
    isLoan: false,
    usePartnerSupply: false,
  });
  const [showAddItemModal, setShowAddItemModal] = useState(false);
  const [addItemSearch, setAddItemSearch] = useState("");
  const [rentalBillingSort, setRentalBillingSort] = useState<
    ColumnSort<RentalDetailBillingSortKey> | null
  >({ key: "period", dir: "asc" });
  const [saveWorkAddress, setSaveWorkAddress] = useState(false);
  const [selectedWorkAddressId, setSelectedWorkAddressId] =
    useState<string>("");
  const [showAddResponsibleModal, setShowAddResponsibleModal] = useState(false);
  const [partnerModalTarget, setPartnerModalTarget] = useState<
    { kind: "edit"; index: number } | { kind: "new" } | null
  >(null);
  const [newResponsibleForm, setNewResponsibleForm] = useState<{
    name: string;
    phone: string;
    role: CustomerResponsible["role"];
    workName: string;
  }>({
    name: "",
    phone: "",
    role: "financial",
    workName: "",
  });

  const { data, isLoading } = useQuery<RentalByIdResult>({
    queryKey: ["rental", id],
    queryFn: () => rentalService.getRentalById(id!),
    enabled: !!id,
  });
  const { data: itemsData } = useItems({ isActive: true, limit: 200 });
  const { data: partnersData } = useQuery({
    queryKey: ["partners-active-rental-detail"],
    queryFn: () => partnerService.getPartners({ isActive: true, limit: 200 }),
  });
  const partnersList: Partner[] = partnersData?.data ?? [];
  const inventoryItems: Item[] = itemsData?.data ?? EMPTY_ITEMS;
  const selectedInventoryItem = inventoryItems.find(
    (item) => item._id === newItemForm.itemId,
  );
  const filteredInventoryItems = inventoryItems.filter((item) => {
    if (!addItemSearch.trim()) return true;
    return matchesAnyAccentInsensitive(
      [item.name, item.description, item.sku],
      addItemSearch.trim(),
    );
  });

  const { user } = useAuth();
  const isAdminUser = ["admin", "superadmin"].includes(user?.role || "");

  const [showSuccessToast, setShowSuccessToast] = useState(false);
  const [showFutureBillingsModal, setShowFutureBillingsModal] = useState(false);
  const [showCancelRentalModal, setShowCancelRentalModal] = useState(false);
  const [futureUntilDate, setFutureUntilDate] = useState("");
  const dueBillingsSyncedForId = useRef<string | null>(null);

  const processBillingMutation = useMutation({
    mutationFn: () => billingService.processRentalBilling(id!),
  });

  const generateFutureBillingsMutation = useMutation({
    mutationFn: (untilDate: string) =>
      billingService.generateFutureBillings(id!, untilDate),
  });

  const runProcessBillingFeedback = (
    payload: Awaited<ReturnType<typeof billingService.processRentalBilling>>,
  ) => {
    const d = payload?.data;
    if (!d || typeof d !== "object") {
      toast.error(
        "Resposta inválida do servidor ao processar fechamentos. Tente novamente.",
      );
      return;
    }
    if (d.skipReason === "rental_not_active") {
      toast.warning(
        "Só é possível gerar fechamentos quando o aluguel estiver ativo ou em atraso. Se você pediu alteração de status, aguarde a aprovação de um administrador.",
      );
      return;
    }
    const parts: string[] = [];
    if (d.created > 0) {
      parts.push(
        `${d.created} fechamento${d.created === 1 ? "" : "s"} gerado${d.created === 1 ? "" : "s"}`,
      );
    }
    if (d.draftsCreated > 0) {
      parts.push(
        `${d.draftsCreated} fechamento${d.draftsCreated === 1 ? "" : "s"} previsto${d.draftsCreated === 1 ? "" : "s"} em rascunho`,
      );
    }
    if (parts.length > 0) {
      toast.success(parts.join(". ") + ".");
    } else {
      toast.info(
        "Nenhum fechamento novo neste momento. Verifique datas de retirada/devolução e o tipo de cobrança.",
      );
    }
  };

  const handleAtualizarFechamentos = async () => {
    if (!id) return;
    try {
      const payload = await processBillingMutation.mutateAsync();
      queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
      runProcessBillingFeedback(payload);
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response
          ?.data?.message ?? "Não foi possível atualizar os fechamentos.";
      toast.error(message);
    }
  };

  const cancelRentalMutation = useMutation({
    mutationFn: () =>
      rentalService.updateRentalStatus(id!, { status: "cancelled" }),
    onSuccess: (response) => {
      setShowCancelRentalModal(false);
      setServerError(null);
      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      queryClient.invalidateQueries({ queryKey: ["charges"] });
      queryClient.invalidateQueries({ queryKey: ["items"] });
      if ("requiresApproval" in response && response.requiresApproval) {
        toast.success("Solicitação de cancelamento enviada para aprovação");
        return;
      }
      toast.success("Aluguel cancelado. Fechamentos e cobranças em aberto foram cancelados.");
    },
    onError: (err: unknown) => {
      const data = (
        err as {
          response?: { data?: { message?: string; error?: string } };
        }
      )?.response?.data;
      const message =
        (typeof data?.message === "string" && data.message.trim()) ||
        (typeof data?.error === "string" && data.error.trim()) ||
        "Não foi possível cancelar o aluguel.";
      setServerError(message);
      toast.error(message);
    },
  });

  const cancelBillingMutation = useMutation({
    mutationFn: (billingId: string) => billingService.cancelBilling(billingId),
    onSuccess: () => {
      toast.success(
        "Fechamento cancelado. Use “Atualizar fechamentos” se precisar gerar um novo.",
      );
      queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response
          ?.data?.message || "Não foi possível cancelar o fechamento.";
      toast.error(message);
    },
  });

  const toggleBillingDeadDebtMutation = useMutation({
    mutationFn: ({ billingId, isDeadDebt }: { billingId: string; isDeadDebt: boolean }) =>
      billingService.toggleDeadDebt(billingId, isDeadDebt),
    onSuccess: (_data, variables) => {
      toast.success(
        variables.isDeadDebt
          ? "Fechamento marcado como dívida morta. Some do financeiro do dia a dia; use Dívidas mortas para achar."
          : "Fechamento reativado no dia a dia.",
      );
      queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response
          ?.data?.message || "Falha ao atualizar dívida morta.";
      toast.error(message);
    },
  });

  const { data: billingsData, isLoading: billingsLoading } = useQuery<RentalBillingsResult>({
    queryKey: ["rental-billings", id],
    queryFn: () => billingService.getBillings({ rentalId: id!, limit: 200 }),
    enabled: !!id,
  });

  const billings = useMemo<Billing[]>(
    () => billingsData?.data?.billings ?? EMPTY_BILLINGS,
    [billingsData?.data?.billings],
  );

  const rentalDoc = data?.data;

  useEffect(() => {
    if (location.hash !== "#fechamentos" || !rentalDoc) return;
    const el = document.getElementById("fechamentos");
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [location.hash, rentalDoc]);

  useEffect(() => {
    if (!id || !rentalDoc) return;
    if (rentalDoc.status !== "active" && rentalDoc.status !== "overdue") return;
    if (dueBillingsSyncedForId.current === id) return;
    dueBillingsSyncedForId.current = id;
    let cancelled = false;
    void (async () => {
      try {
        const payload = await billingService.processRentalBilling(id);
        if (cancelled) return;
        const created = Number(payload?.data?.created || 0);
        const draftsCreated = Number(payload?.data?.draftsCreated || 0);
        if (created > 0 || draftsCreated > 0) {
          queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
          queryClient.invalidateQueries({ queryKey: ["rental", id] });
        }
        if (created > 0) {
          toast.info(
            created === 1
              ? "1 fechamento vencido foi gerado automaticamente."
              : `${created} fechamentos vencidos foram gerados automaticamente.`,
          );
        }
      } catch {
        dueBillingsSyncedForId.current = null;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, rentalDoc, queryClient]);
  const billingsForClosureTable = useMemo(
    () =>
      sortBillingDocumentsFreteClosureGroupLastStable(billings, (it) =>
        resolveBillingItemDisplayForFreteGrouping(it, rentalDoc),
      ),
    [billings, rentalDoc],
  );

  const sortedBillingsForTable = useMemo(
    () =>
      sortedTableRows(
        billingsForClosureTable,
        rentalBillingSort,
        {
          period: (b) =>
            b.periodStart ? new Date(b.periodStart).getTime() : 0,
          rentalType: (b) => formatRentalTypeLabel(b.rentalType).toLowerCase(),
          status: (b) => String(b.status || ""),
          total: (b) => Number(b.calculation?.total ?? 0),
        },
        { tieBreaker: { key: "period", dir: "asc" } },
      ),
    [billingsForClosureTable, rentalBillingSort],
  );

  const handleRentalBillingSort = (key: RentalDetailBillingSortKey) =>
    setRentalBillingSort((prev) => toggleColumnSort(prev, key));

  const updateChecklistMutation = useMutation({
    mutationFn: (data: ChecklistData) => {
      if (checklistType === "pickup") {
        return rentalService.updatePickupChecklist(id!, data);
      } else {
        return rentalService.updateReturnChecklist(id!, data);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      setServerError(null);
      setShowChecklistModal(false);
    },
    onError: (err: any) => {
      const message =
        err.response?.data?.message || "Erro ao atualizar checklist";
      setServerError(message);
    },
  });

  const addEditService = () => {
    setEditForm((prev) => ({
      ...prev,
      services: [...prev.services, emptyEditServiceRow()],
    }));
  };

  const updateEditService = (
    index: number,
    field: keyof EditServiceFormRow,
    value: string | number,
  ) => {
    setEditForm((prev) => {
      const services = [...prev.services];
      const row = { ...services[index], [field]: value };
      if (field === "price" || field === "quantity") {
        row.subtotal = Number((row.price * row.quantity).toFixed(2));
      }
      services[index] = row;
      return { ...prev, services };
    });
  };

  const handleEditServicePriceBlur = (index: number, rawValue: string) => {
    const parsed = parseMoneyBr(rawValue);
    const price = Number.isFinite(parsed) ? parsed : 0;
    setEditForm((prev) => {
      const services = [...prev.services];
      const row = services[index];
      services[index] = {
        ...row,
        price,
        priceInput: formatMoneyInputBr(price),
        subtotal: Number((price * row.quantity).toFixed(2)),
      };
      return { ...prev, services };
    });
  };

  const removeEditService = (index: number) => {
    setEditForm((prev) => ({
      ...prev,
      services: prev.services.filter((_, i) => i !== index),
    }));
  };

  const mapRentalServicesToEditForm = (
    services: Rental["services"],
  ): EditServiceFormRow[] =>
    (services || []).map((service) => {
      const price = Number(service.price || 0);
      const quantity = Math.max(1, Number(service.quantity) || 1);
      return {
        description: service.description || "",
        price,
        priceInput: formatMoneyInputBr(price),
        quantity,
        subtotal: Number(service.subtotal ?? price * quantity),
        category: service.category || "",
        notes: service.notes || "",
      };
    });

  const updateRentalMutation = useMutation({
    mutationFn: (payload: Parameters<typeof rentalService.updateRental>[1]) =>
      rentalService.updateRental(id!, payload),
    onSuccess: async (response) => {
      setShowEditModal(false);
      setServerError(null);

      if (saveWorkAddress && customer?._id && !selectedWorkAddressId) {
        try {
          await customerService.addAddress(customer._id, {
            addressName: editForm.workAddress.workName || "Obra",
            type: "work",
            workName: editForm.workAddress.workName,
            street: editForm.workAddress.street,
            number: editForm.workAddress.number,
            complement: editForm.workAddress.complement,
            neighborhood: editForm.workAddress.neighborhood,
            city: editForm.workAddress.city,
            state: editForm.workAddress.state,
            zipCode: editForm.workAddress.zipCode,
            country: "Brasil",
            isDefault: false,
          });
        } catch {
          toast.error("Não foi possível salvar o endereço do cliente");
        }
      }

      if ("requiresApproval" in response && response.requiresApproval) {
        toast.success("Solicitação enviada para aprovação");
        return;
      }
      toast.success("Aluguel atualizado com sucesso");
      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
      queryClient.invalidateQueries({ queryKey: ["billings"] });
      queryClient.invalidateQueries({ queryKey: ["items"] });
    },
    onError: (err: unknown) => {
      const data = (
        err as {
          response?: { data?: { message?: string; error?: string } };
        }
      )?.response?.data;
      const serverMsg =
        (typeof data?.message === "string" && data.message.trim()) ||
        (typeof data?.error === "string" && data.error.trim());
      const message = serverMsg || "Erro ao atualizar aluguel";
      setServerError(message);
      toast.error(message);
    },
  });

  const addResponsibleMutation = useMutation({
    mutationFn: async ({
      customerId,
      responsible,
      existingResponsibles,
    }: {
      customerId: string;
      responsible: Omit<CustomerResponsible, "_id">;
      existingResponsibles: CustomerResponsible[];
    }) => {
      const responsibles = [
        ...existingResponsibles.map((resp) => ({
          ...(resp._id ? { _id: resp._id } : {}),
          name: String(resp.name || "").trim(),
          phone: resp.phone?.trim(),
          role: resp.role,
          workName: resp.workName?.trim(),
          notes: resp.notes?.trim(),
        })),
        {
          name: responsible.name.trim(),
          phone: responsible.phone?.trim(),
          role: responsible.role,
          workName: responsible.workName?.trim(),
        },
      ].filter((resp) => resp.name.length > 0);

      const response = await customerService.updateCustomer(customerId, {
        responsibles,
      });
      return {
        customer: customerFromUpdateResponse(response),
        newResponsible: responsible,
      };
    },
    onSuccess: ({ customer, newResponsible }) => {
      queryClient.setQueryData<RentalByIdResult | undefined>(
        ["rental", id],
        (old: RentalByIdResult | undefined) => {
          if (!old?.data) return old;
          return {
            ...old,
            data: {
              ...old.data,
              customerId:
                typeof old.data.customerId === "object"
                  ? { ...old.data.customerId, responsibles: customer.responsibles || [] }
                  : old.data.customerId,
            },
          };
        },
      );
      if (customer._id) {
        queryClient.setQueryData(["customer", customer._id], {
          success: true,
          data: customer,
        });
        void queryClient.invalidateQueries({
          queryKey: ["customer", customer._id],
        });
      }

      const added = findAddedResponsible(customer, newResponsible);
      if (added?._id) {
        const addedId = String(added._id);
        if (
          newResponsible.role === "financial" ||
          newResponsible.role === "other"
        ) {
          setEditForm((prev) => ({
            ...prev,
            financialResponsibleId: addedId,
          }));
        }
        if (
          newResponsible.role === "work" ||
          newResponsible.role === "other"
        ) {
          setEditForm((prev) => ({
            ...prev,
            workResponsibleId: addedId,
          }));
        }
      }

      setShowAddResponsibleModal(false);
      setNewResponsibleForm({
        name: "",
        phone: "",
        role: "financial",
        workName: "",
      });
      toast.success("Responsável cadastrado no cliente.");
    },
    onError: (error: unknown) => {
      const message =
        (error as { response?: { data?: { message?: string } } })?.response
          ?.data?.message ?? "Não foi possível cadastrar o responsável.";
      toast.error(message);
    },
  });

  const approveApprovalMutation = useMutation({
    mutationFn: ({
      approvalId,
      notes,
    }: {
      approvalId: string;
      notes?: string;
    }) => rentalService.approveApproval(id!, approvalId, notes),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
    },
  });

  const rejectApprovalMutation = useMutation({
    mutationFn: ({
      approvalId,
      notes,
    }: {
      approvalId: string;
      notes: string;
    }) => rentalService.rejectApproval(id!, approvalId, notes),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
    },
  });

  const getStatusColor = (status: RentalStatus) => {
    const colors = {
      reserved: "bg-blue-100 text-blue-800",
      active: "bg-green-100 text-green-800",
      overdue: "bg-red-100 text-red-800",
      completed: "bg-gray-100 text-gray-800",
      cancelled: "bg-yellow-100 text-yellow-800",
      ready_to_close: "bg-purple-100 text-purple-800", // 👈 ADICIONA
    };
    return colors[status];
  };

  const getStatusLabel = (status: RentalStatus) => {
    const labels = {
      reserved: "Reservado",
      active: "Ativo",
      overdue: "Atrasado",
      completed: "Finalizado",
      cancelled: "Cancelado",
      ready_to_close: "Pronto para fechar",
    };
    return labels[status];
  };

  const formatBillingPeriodDate = (value?: string) => {
    if (!value) return "-";
    const isoDatePart = String(value).split("T")[0];
    const parts = isoDatePart.split("-");
    if (parts.length === 3) {
      const [year, month, day] = parts;
      return `${day}/${month}/${year}`;
    }
    return formatDateNoTimezoneShift(value) || value;
  };

  const rentalLineHasUnitTracked = (unitId?: string | null) =>
    Boolean(unitId != null && String(unitId).trim() !== "");

  const rentalLineIsUnitTracked = (
    itemInfo?: RentalItem,
    unitId?: string | null,
  ): boolean => {
    const catalog =
      itemInfo && typeof itemInfo.itemId === "object" ? itemInfo.itemId : null;
    return catalog?.trackingType === "unit" || rentalLineHasUnitTracked(unitId);
  };

  const handleDownloadBillingPDF = async (billingId: string) => {
    try {
      const blob = await billingService.generateBillingPDF(billingId);
      const url = window.URL.createObjectURL(
        new Blob([blob], { type: "application/pdf" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `fechamento-${billingId}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error("Erro ao gerar PDF do fechamento");
    }
  };

  const handleDownloadRentalPDF = async () => {
    if (!id) return;
    try {
      const blob = await rentalService.generateRentalPDF(id);
      const url = window.URL.createObjectURL(
        new Blob([blob], { type: "application/pdf" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `locacao-${id}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error("Erro ao gerar PDF da locação");
    }
  };

  const handleAbrirCorrecaoDevolucao = (item: RentalItem) => {
    const itemId =
      typeof item.itemId === "string" ? item.itemId : item.itemId._id;
    const itemName =
      typeof item.itemId === "object" ? item.itemId.name || "Item" : "Item";
    setCloseItemMode("correct");
    setSelectedCloseItem({
      itemId,
      unitId: item.unitId,
      lineId:
        typeof item.lineId === "string" && item.lineId.trim()
          ? item.lineId.trim()
          : undefined,
      name: itemName,
      quantity: Number(item.quantity || 1),
      rentalType:
        (item.rentalType as "daily" | "weekly" | "biweekly" | "monthly") ||
        "daily",
      pickupScheduled: item.pickupScheduled || undefined,
    });
    setCloseItemReturnDate(
      item.returnActual ? toDateInput(item.returnActual) : todayDateInputValue(),
    );
    setCloseItemReturnTime(
      toTimeInput(item.returnActual) ||
        toTimeInput(item.pickupScheduled) ||
        "12:00",
    );
    setCloseItemInformativeDate(
      item.informativeReturnDate
        ? toDateInput(item.informativeReturnDate)
        : todayDateInputValue(),
    );
    setCloseItemReturnedQuantity(Number(item.quantity || 1));
    setCloseItemNewRentalType("");
    setCloseItemBillingRentalType(
      (item.rentalType as "daily" | "weekly" | "biweekly" | "monthly") || "",
    );
    const closureBilling = findClosureBillingForReturnedItem(billings, item);
    const existingAdditional = Number(
      closureBilling?.calculation?.additionalAmount || 0,
    );
    setCloseItemAdditionalAmount(
      existingAdditional > 0.01 ? formatMoneyInputBr(existingAdditional) : "",
    );
    setCloseItemAdditionalReason(
      String(closureBilling?.calculation?.additionalAmountReason || ""),
    );
    setCloseItemPreview(null);
    setCloseItemPreviewError(null);
    setCloseItemLoading(false);
    setCloseItemModal(true);
  };

  const finishReturnCorrection = async (correctedQuantity: number) => {
    if (!id || !selectedCloseItem) return;
    const cancelReturn = correctedQuantity <= 0;
    await rentalService.correctRentalItemReturn(id, {
      itemId: selectedCloseItem.itemId,
      unitId: selectedCloseItem.unitId,
      ...(selectedCloseItem.lineId
        ? { lineId: selectedCloseItem.lineId }
        : {}),
      ...(cancelReturn
        ? { correctedQuantity: 0 }
        : {
            correctedQuantity: rentalLineHasUnitTracked(selectedCloseItem.unitId)
              ? 1
              : correctedQuantity,
          }),
    });
    setCloseItemModal(false);
    setCloseItemMode("close");
    queryClient.invalidateQueries({ queryKey: ["rental", id] });
    queryClient.invalidateQueries({ queryKey: ["rentals"] });
    queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
    queryClient.invalidateQueries({ queryKey: ["billings"] });
    queryClient.invalidateQueries({ queryKey: ["financial-board"] });
    toast.success(
      cancelReturn
        ? "Devolução cancelada. A quantidade voltou para o que ainda está alugado."
        : "Devolução corrigida com sucesso.",
    );
  };

  const loadCloseItemPreview = useCallback(async () => {
    if (!id || !selectedCloseItem || !closeItemModal || closeItemMode !== "close") {
      return;
    }

    setCloseItemLoading(true);
    setCloseItemPreviewError(null);
    try {
      const returnDateIso =
        closeItemReturnDate.trim() !== ""
          ? toLocalDateTimeIso(
              closeItemReturnDate,
              closeItemReturnTime.trim() || "00:00",
            )
          : undefined;
      const preview = await rentalService.getClosePreviewItem(
        id,
        selectedCloseItem.itemId,
        {
          unitId: selectedCloseItem.unitId,
          lineId: selectedCloseItem.lineId,
          returnDate: returnDateIso,
          billingRentalType: closeItemBillingRentalType || undefined,
          returnedQuantity: closeItemReturnedQuantity,
          additionalAmount: parseMoneyBr(closeItemAdditionalAmount) || 0,
        },
      );
      setCloseItemPreview(preview);
    } catch (err: unknown) {
      setCloseItemPreview(null);
      setCloseItemPreviewError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "Não foi possível calcular o valor previsto.",
      );
    } finally {
      setCloseItemLoading(false);
    }
  }, [
    id,
    selectedCloseItem,
    closeItemModal,
    closeItemMode,
    closeItemReturnDate,
    closeItemReturnTime,
    closeItemBillingRentalType,
    closeItemReturnedQuantity,
    closeItemAdditionalAmount,
  ]);

  useEffect(() => {
    if (!closeItemModal || closeItemMode !== "close" || !selectedCloseItem) {
      return;
    }
    const timer = window.setTimeout(() => {
      void loadCloseItemPreview();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    closeItemModal,
    closeItemMode,
    selectedCloseItem,
    loadCloseItemPreview,
  ]);

  const handleAbrirFinalizacaoItem = (item: any) => {
    if (!id) return;
    setCloseItemMode("close");
    setSelectedCloseItem({
      itemId: typeof item.itemId === "string" ? item.itemId : item.itemId._id,
      unitId: item.unitId,
      lineId:
        typeof item.lineId === "string" && item.lineId.trim()
          ? item.lineId.trim()
          : undefined,
      name:
        typeof item.itemId === "object" ? item.itemId.name || "Item" : "Item",
      quantity: Number(item.quantity || 1),
      rentalType:
        (item.rentalType as "daily" | "weekly" | "biweekly" | "monthly") ||
        "daily",
      pickupScheduled: item.pickupScheduled || undefined,
    });
    setCloseItemReturnDate(todayDateInputValue());
    const nowClk = new Date();
    const nowTimeStr = `${String(nowClk.getHours()).padStart(2, "0")}:${String(nowClk.getMinutes()).padStart(2, "0")}`;
    setCloseItemReturnTime(toTimeInput(item.pickupScheduled) || nowTimeStr);
    setCloseItemInformativeDate(todayDateInputValue());
    setCloseItemReturnedQuantity(Number(item.quantity || 1));
    setCloseItemNewRentalType("");
    setCloseItemBillingRentalType("");
    setCloseItemAdditionalAmount("");
    setCloseItemAdditionalReason("");
    setCloseItemPreview(null);
    setCloseItemPreviewError(null);
    setCloseItemLoading(true);
    setCloseItemModal(true);
  };

  const rentalIsFullyReturnedAndOpen = (updated?: Rental | null) => {
    if (!updated?.items?.length) return false;
    if (updated.status === "completed" || updated.status === "cancelled") {
      return false;
    }
    return updated.items.every((item) => Boolean(item.returnActual));
  };

  const offerFinalizeIfAllReturned = (updated?: Rental | null) => {
    if (rentalIsFullyReturnedAndOpen(updated)) {
      setShowConfirmFinalClosure(true);
    }
  };

  const confirmFinalClosure = async () => {
    if (!id) return;

    setLoadingConfirmClosure(true);
    try {
      await rentalService.confirmRentalClosure(id);

      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["items"] });
      queryClient.invalidateQueries({ queryKey: ["inventory"] });

      setShowConfirmFinalClosure(false);
      toast.success("Aluguel finalizado com sucesso!");
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Erro ao finalizar aluguel");
      console.error(err);
    } finally {
      setLoadingConfirmClosure(false);
    }
  };

  const confirmarFinalizacao = async () => {
    if (!id) return;

    try {
      // 🔥 chama o backend que calcula tudo
      await rentalService.closeRental(id);

      // 🔥 atualiza tela
      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["items"] });
      queryClient.invalidateQueries({ queryKey: ["inventory"] });

      // 🔥 fecha modal
      setModalFinalizarAluguel(false);
      setNewStatusAluguel(null);

      alert("Aluguel finalizado com sucesso!");
    } catch (err: any) {
      console.error(err);
      alert("Erro ao finalizar aluguel");
    }
  };

  if (isLoading) {
    return (
      <Layout title="Detalhes do Aluguel" backTo={rentalListBackTo}>
        <div className="flex justify-center items-center h-64">
          <div className="text-gray-600">Carregando...</div>
        </div>
      </Layout>
    );
  }

  if (!data?.data) {
    return (
      <Layout title="Detalhes do Aluguel" backTo={rentalListBackTo}>
        <div className="bg-red-50 border border-red-200 rounded-md p-4">
          <p className="text-red-800">Aluguel não encontrado</p>
        </div>
      </Layout>
    );
  }

  const rental: Rental = data.data;

  const openFutureBillingsModal = () => {
    const today = todayDateInputValue();
    const plus30 = (() => {
      const t = new Date();
      t.setDate(t.getDate() + 30);
      const y = t.getFullYear();
      const m = String(t.getMonth() + 1).padStart(2, "0");
      const d = String(t.getDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    })();
    const scheduled = toDateInput(rental.dates?.returnScheduled);
    const latestDraftEnd = billings
      .filter((billing) => billing.status === "draft" && billing.periodEnd)
      .map((billing) => String(billing.periodEnd).split("T")[0])
      .filter(Boolean)
      .sort()
      .at(-1);
    const candidates = [plus30, latestDraftEnd];
    if (scheduled && scheduled > today) {
      candidates.push(scheduled);
    }
    const initial = candidates
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) || plus30;
    setFutureUntilDate(initial < today ? today : initial);
    setShowFutureBillingsModal(true);
  };

  const handleGenerateFutureBillings = async (untilDate = futureUntilDate) => {
    if (!id || !untilDate) {
      toast.warning("Informe até que data os fechamentos devem ser gerados.");
      return;
    }
    try {
      const payload = await generateFutureBillingsMutation.mutateAsync(
        untilDate,
      );
      queryClient.invalidateQueries({ queryKey: ["rental-billings", id] });
      queryClient.invalidateQueries({ queryKey: ["rental", id] });
      queryClient.invalidateQueries({ queryKey: ["financial"] });
      const d = payload?.data;
      const generated = (d?.created || 0) + (d?.promoted || 0);
      if (generated === 0 && d?.skipReason === "rental_not_active") {
        toast.warning(
          "Só é possível gerar fechamentos futuros com o aluguel ativo ou em atraso.",
        );
        return;
      }
      if (generated > 0) {
        toast.success(
          `${generated} fechamento${generated === 1 ? "" : "s"} futuro${generated === 1 ? "" : "s"} disponível${generated === 1 ? "" : "eis"} para cobrança.`,
        );
      } else if ((d?.skipped || 0) > 0) {
        toast.info(
          "Esses períodos já tinham fechamento. Nada novo foi gerado.",
        );
      } else {
        toast.info(
          "Nenhum período futuro para gerar até a data informada.",
        );
      }
      setShowFutureBillingsModal(false);
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response
          ?.data?.message ?? "Não foi possível gerar os fechamentos futuros.";
      toast.error(message);
    }
  };

  const customer =
    typeof rental.customerId === "object" ? rental.customerId : null;
  const customerResponsibles = customer?.responsibles ?? [];
  const financialResponsibles = customerResponsibles.filter(
    (resp) =>
      resp.role === "financial" ||
      resp.role === "other" ||
      String(resp._id || "") === editForm.financialResponsibleId,
  );
  const workResponsibles = customerResponsibles.filter(
    (resp) =>
      resp.role === "work" ||
      resp.role === "other" ||
      String(resp._id || "") === editForm.workResponsibleId,
  );
  const customerAddresses = customer?.addresses ?? [];

  const resolveRentalResponsiblePayload = (
    responsibleId: string,
  ): RentalResponsibleContact | undefined => {
    if (!responsibleId) return undefined;
    const responsible = customerResponsibles.find(
      (resp) => String(resp._id || "") === responsibleId,
    );
    if (!responsible || !String(responsible.name || "").trim()) {
      return undefined;
    }
    return {
      customerResponsibleId: responsible._id,
      name: responsible.name.trim(),
      phone: responsible.phone?.trim() || undefined,
      role: responsible.role,
      workName: responsible.workName?.trim() || undefined,
    };
  };

  const openAddResponsibleModal = (
    defaultRole: CustomerResponsible["role"] = "financial",
  ) => {
    if (!customer?._id) {
      toast.warning("Cliente não encontrado para cadastrar responsável.");
      return;
    }
    setNewResponsibleForm({
      name: "",
      phone: "",
      role: defaultRole,
      workName: "",
    });
    setShowAddResponsibleModal(true);
  };

  const handleAddResponsible = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer?._id) {
      toast.warning("Cliente não encontrado para cadastrar responsável.");
      return;
    }
    const name = newResponsibleForm.name.trim();
    if (!name) {
      toast.warning("Informe o nome do responsável.");
      return;
    }
    addResponsibleMutation.mutate({
      customerId: customer._id,
      existingResponsibles: customer.responsibles || [],
      responsible: {
        name,
        phone: newResponsibleForm.phone.trim() || undefined,
        role: newResponsibleForm.role,
        workName: newResponsibleForm.workName.trim() || undefined,
      },
    });
  };

  const handlePartnerCreated = (partner: Partner) => {
    if (!partnerModalTarget) return;
    if (partnerModalTarget.kind === "new") {
      setNewItemForm((prev) => ({
        ...prev,
        partnerId: partner._id,
        usePartnerSupply: true,
      }));
      return;
    }
    const { index } = partnerModalTarget;
    setEditForm((prev) => {
      const updated = [...prev.items];
      if (!updated[index]) return prev;
      updated[index] = {
        ...updated[index],
        partnerId: partner._id,
        usePartnerSupply: true,
      };
      return { ...prev, items: updated };
    });
  };

  const fulfillmentMethodLabel =
    rental.fulfillmentMethod === "delivery_service"
      ? "Serviço de entrega"
      : rental.fulfillmentMethod === "store_pickup"
        ? "Retirado na locadora"
        : "Não informado";

  const allReturned = rentalIsFullyReturnedAndOpen(rental);
  const hasItemsPendingReturn =
    rental.status !== "cancelled" &&
    Boolean(rental.items?.some((item) => !item.returnActual));

  const getEntityId = (value: any) =>
    typeof value === "string"
      ? value
      : value?._id?.toString?.() || value?.toString?.() || "";
  const getRentalTypeApiValue = (value?: string) =>
    value && value in rentalTypeUiToApi
      ? rentalTypeUiToApi[value as RentalTypeUI]
      : value || "daily";
  const normalizeBillingDateKey = (value?: string | Date | null) => {
    if (value === undefined || value === null || value === "") return "na";
    if (typeof value === "string") {
      const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    }
    const date =
      value instanceof Date ? value : new Date(typeof value === "string" ? value : String(value));
    if (Number.isNaN(date.getTime())) return "na";
    const y = date.getFullYear();
    const mo = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${mo}-${d}`;
  };
  const getMaxCorrectedReturnQuantity = (returnedItem: RentalItem) => {
    const itemId = getEntityId(returnedItem.itemId);
    const unitId = returnedItem.unitId?.trim() || "";
    const pickupKey = normalizeBillingDateKey(returnedItem.pickupScheduled);
    const openSibling = rental.items.find((i: RentalItem) => {
      if (i.returnActual) return false;
      if (getEntityId(i.itemId) !== itemId) return false;
      if (unitId) {
        if (String(i.unitId || "").trim() !== unitId) return false;
      } else if (i.unitId) return false;
      return normalizeBillingDateKey(i.pickupScheduled) === pickupKey;
    });
    return (
      Number(returnedItem.quantity || 1) +
      (openSibling ? Number(openSibling.quantity || 0) : 0)
    );
  };

  const buildRentalLineKeyForDisplay = (item: any) => {
    const base = [
      getEntityId(item.itemId),
      item.unitId ? String(item.unitId) : "no-unit",
      getRentalTypeApiValue(item.rentalType),
      normalizeBillingDateKey(item.pickupScheduled),
      normalizeBillingDateKey(item.returnScheduled),
    ].join("|");
    if (typeof item.lineId === "string" && item.lineId.trim().length > 0) {
      return `${base}|${item.lineId.trim()}`;
    }
    return base;
  };
  const isSameBillingItemAsRentalItem = (
    billing: Billing,
    billingItem: any,
    rentalItem: any,
  ) => {
    if (billingItem.rentalLineKey) {
      return billingItem.rentalLineKey === buildRentalLineKeyForDisplay(rentalItem);
    }

    const sameItem = getEntityId(billingItem.itemId) === getEntityId(rentalItem.itemId);
    const sameUnit =
      (billingItem.unitId || "") === (rentalItem.unitId || "");
    const sameType =
      billing.rentalType === getRentalTypeApiValue(rentalItem.rentalType);
    return sameItem && sameUnit && sameType;
  };
  /** Data de início do fechamento (= periodStart persistido); não misturar com pickup do item. */
  const billingDisplayedPeriodStartIso = (billing: Billing): string =>
    billing.periodStart != null && billing.periodStart !== ""
      ? String(billing.periodStart).split("T")[0]
      : "";
  const getDisplayedRentalItemSubtotal = (item: any) => {
    if (!item.returnActual) {
      return Number(item.subtotal || 0);
    }

    const billedTotal = billings
      .filter((billing) => billing.status !== "cancelled")
      .reduce((sum, billing) => {
        const itemTotal = (billing.items || [])
          .filter((billingItem) =>
            isSameBillingItemAsRentalItem(billing, billingItem, item),
          )
          .reduce(
            (billingItemSum, billingItem) =>
              billingItemSum + Number(billingItem.subtotal || 0),
            0,
          );
        return sum + itemTotal;
      }, 0);

    return billedTotal > 0 ? billedTotal : Number(item.subtotal || 0);
  };
  const getBillingItemName = (item: any) => resolveBillingItemDisplayForFreteGrouping(item, rental);
  const totalPaid = billings
    .filter((billing) => billing.status === "paid")
    .reduce((sum, billing) => sum + (billing.calculation?.total || 0), 0);
  const totalOpen = billings
    .filter((billing) => !["paid", "cancelled"].includes(billing.status))
    .reduce((sum, billing) => sum + getBillingOutstandingAmount(billing), 0);
  const pendingApprovals =
    rental.pendingApprovals?.filter(
      (approval) => approval.status === "pending",
    ) || [];

  if (showEditModal) {
    return (
      <Layout title="Editar aluguel" backTo={`/rentals/${id}`}>
        <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Editar aluguel
                </h2>
                <button
                  onClick={() => setShowEditModal(false)}
                  className="text-sm text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white"
                >
                  Voltar
                </button>
              </div>
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Data de retirada
                    </label>
                    <input
                      type="date"
                      value={editForm.pickupDate}
                      onChange={(e) => {
                        const pickupDate = e.target.value;
                        setEditForm({
                          ...editForm,
                          pickupDate,
                          items: editForm.items.map((item) => ({
                            ...item,
                            pickupDate,
                            returnDate: computeReturnFromPickupAndType(
                              pickupDate,
                              item.rentalType,
                            ),
                            recalculateOnSave: true,
                          })),
                        });
                      }}
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Horário de retirada/entrega
                    </label>
                    <input
                      type="time"
                      value={editForm.pickupTime}
                      onChange={(e) => {
                        const pickupTime = e.target.value;
                        setEditForm({
                          ...editForm,
                          pickupTime,
                          items: editForm.items.map((item) => ({
                            ...item,
                            pickupTime,
                          })),
                        });
                      }}
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Quem retirou/entregou
                    </label>
                    <input
                      type="text"
                      value={editForm.pickedUpBy}
                      onChange={(e) =>
                        setEditForm({ ...editForm, pickedUpBy: e.target.value })
                      }
                      placeholder="Opcional — pode informar depois"
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                  </div>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Itens do aluguel
                  </h3>
                  <ErrorBoundary>
                  <div
                    key={editForm.items
                      .map(
                        (item, itemIndex) =>
                          `${item.itemId}-${item.lineId || itemIndex}`,
                      )
                      .join("|")}
                    className="space-y-3"
                  >
                    {editForm.items.map((item, index) => {
                      const itemInfo =
                        getRentalLineForEditRow(rental.items, item) ??
                        rental.items[index];
                      const itemData =
                        itemInfo && typeof itemInfo.itemId === "object"
                          ? (itemInfo.itemId as Item)
                          : inventoryItems.find((inv) => inv._id === item.itemId);
                      const catalogItem =
                        inventoryItems.find((inv) => inv._id === item.itemId) ||
                        itemData;
                      const itemName =
                        itemData?.name ||
                        (itemInfo && typeof itemInfo.itemId === "object"
                          ? itemInfo.itemId.name
                          : "Item");
                      const isUnitLine = rentalLineIsUnitTracked(itemInfo, item.unitId);
                      const isReturned = !!itemInfo?.returnActual;
                      const takenUnitIds = new Set(
                        editForm.items
                          .filter(
                            (row, rowIndex) =>
                              rowIndex !== index &&
                              row.itemId === item.itemId &&
                              Boolean(row.unitId?.trim()),
                          )
                          .map((row) => String(row.unitId).trim()),
                      );
                      const unitOptions = unitsSelectableForEditLine(
                        catalogItem,
                        item.unitId,
                        takenUnitIds,
                      );
                      return (
                        <div
                          key={`${item.itemId}-${item.lineId || index}`}
                          className="border border-gray-200 dark:border-gray-700 rounded-lg p-3"
                        >
                          <div className="flex items-center justify-between">
                            <div className="text-sm font-medium text-gray-900 dark:text-white flex items-center gap-2">
                              {itemName}
                              {item.isLoan && (
                                <span className="text-3xs font-semibold px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">
                                  Empréstimo
                                </span>
                              )}
                            </div>
                            {isReturned ? (
                              <span className="text-xs text-gray-500 dark:text-gray-400">
                                Devolvido — sem alteração
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  const updated = editForm.items.filter(
                                    (_, i) => i !== index,
                                  );
                                  setEditForm({ ...editForm, items: updated });
                                }}
                                className="text-xs text-red-600 hover:text-red-700"
                              >
                                Remover
                              </button>
                            )}
                          </div>
                          <label className="mt-2 flex items-start gap-2 text-xs text-gray-600 dark:text-gray-400 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={item.isLoan === true}
                              disabled={isReturned}
                              onChange={(e) => {
                                const updated = [...editForm.items];
                                updated[index] = {
                                  ...updated[index],
                                  isLoan: e.target.checked,
                                };
                                setEditForm({ ...editForm, items: updated });
                              }}
                              className="mt-0.5 rounded border-gray-300"
                            />
                            <span>
                              Empréstimo de material (sem cobrança, com devolução)
                            </span>
                          </label>
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 mt-2">
                            <div>
                              {isUnitLine ? (
                                <>
                                  <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                    Unidade
                                  </label>
                                  <select
                                    value={item.unitId || ""}
                                    disabled={isReturned}
                                    onChange={(e) => {
                                      const updated = [...editForm.items];
                                      updated[index] = {
                                        ...updated[index],
                                        unitId: e.target.value,
                                      };
                                      setEditForm({ ...editForm, items: updated });
                                    }}
                                    className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white disabled:bg-gray-100 dark:disabled:bg-gray-900/60 disabled:text-gray-500"
                                    title={item.unitId || "Equipamento por unidade"}
                                  >
                                    <option value="">Selecione a unidade</option>
                                    {unitOptions.map((unit) => (
                                      <option key={unit.unitId} value={unit.unitId}>
                                        Unidade: {unit.unitId}
                                      </option>
                                    ))}
                                  </select>
                                  <p className="mt-0.5 text-3xs text-gray-500 dark:text-gray-400">
                                    {isReturned
                                      ? "Item devolvido — unidade não pode ser alterada"
                                      : "Troque se a unidade foi informada errada"}
                                  </p>
                                </>
                              ) : (
                                <>
                                  <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                    Quantidades
                                  </label>
                                  <RentalLineQtyFields
                                    compact
                                    disabled={isReturned}
                                    quantity={item.quantity}
                                    ownQuantity={
                                      item.ownQuantity ??
                                      ownQuantityFromLine(
                                        item.quantity,
                                        item.partnerQuantity,
                                      )
                                    }
                                    partnerQuantity={item.partnerQuantity || 0}
                                    availableOwn={maxOwnForDetailLine(
                                      inventoryItems.find(
                                        (inv) => inv._id === item.itemId,
                                      ) || itemData,
                                      getRentalLineForEditRow(rental.items, item),
                                    )}
                                    onChange={(next) => {
                                      const updated = [...editForm.items];
                                      updated[index] = {
                                        ...updated[index],
                                        quantity: next.quantity,
                                        ownQuantity: next.ownQuantity,
                                        partnerQuantity: next.partnerQuantity,
                                        usePartnerSupply: next.partnerQuantity > 0,
                                        partnerId:
                                          next.partnerQuantity > 0
                                            ? updated[index].partnerId
                                            : undefined,
                                      };
                                      setEditForm({
                                        ...editForm,
                                        items: updated,
                                      });
                                    }}
                                  />
                                </>
                              )}
                            </div>
                            <div>
                              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                Tipo
                              </label>
                              <select
                                value={item.rentalType}
                                disabled={isReturned}
                                onChange={(e) => {
                                  const newType = e.target.value as RentalTypeUI;
                                  const updated = [...editForm.items];
                                  updated[index] = {
                                    ...updated[index],
                                    rentalType: newType,
                                    returnDate: computeReturnFromPickupAndType(
                                      updated[index].pickupDate,
                                      newType,
                                    ),
                                    periodRateInput: buildPeriodRateInputForEdit(
                                      {
                                        ...itemInfo,
                                        periodRateOverride: parseMoneyBr(
                                          updated[index].periodRateInput ?? "",
                                        ) || itemInfo?.periodRateOverride,
                                      } as RentalItem,
                                      itemData,
                                      newType,
                                    ),
                                    recalculateOnSave: true,
                                  };
                                  setEditForm({
                                    ...editForm,
                                    items: updated,
                                  });
                                }}
                                className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white disabled:opacity-60"
                              >
                                <option value="diario">Diário</option>
                                <option value="semanal">Semanal</option>
                                <option value="quinzenal">Quinzenal</option>
                                <option value="mensal">Mensal</option>
                              </select>
                            </div>
                            {!item.isLoan && (
                              <div>
                                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                  Valor {rentalTypeUiShortLabels[item.rentalType]} (por período)
                                </label>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={item.periodRateInput ?? ""}
                                  disabled={isReturned}
                                  onFocus={selectInputText}
                                  onClick={selectInputText}
                                  onChange={(e) => {
                                    const updated = [...editForm.items];
                                    updated[index] = {
                                      ...updated[index],
                                      periodRateInput: formatMoneyInputBrLive(
                                        e.target.value,
                                      ),
                                    };
                                    setEditForm({
                                      ...editForm,
                                      items: updated,
                                    });
                                  }}
                                  placeholder="Informe o valor"
                                  className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white disabled:opacity-60"
                                />
                                {(() => {
                                  const catalog = getCatalogPeriodRateForItem(
                                    itemData,
                                    item.rentalType,
                                  );
                                  const typed = parseMoneyBr(item.periodRateInput ?? "");
                                  const differs =
                                    typed > 0 &&
                                    Math.abs(typed - catalog) > 0.009;
                                  const hint = differs
                                    ? "Valor personalizado"
                                    : `Cadastro: ${formatCurrencyBr(catalog)}`;
                                  return (
                                    <p
                                      className={`mt-1 text-2xs ${
                                        catalog <= 0
                                          ? "text-amber-700 dark:text-amber-400"
                                          : "text-gray-500 dark:text-gray-400"
                                      }`}
                                    >
                                      {hint}
                                    </p>
                                  );
                                })()}
                              </div>
                            )}
                            {(itemData?.trackingType !== "unit" &&
                              !isReturned &&
                              (item.partnerQuantity || 0) > 0) && (
                              <div className="md:col-span-2 border border-dashed border-gray-300 dark:border-gray-600 rounded-md p-3 space-y-2">
                                <p className="text-xs text-gray-500">
                                  Equipamento de parceiro (interno — não aparece no contrato)
                                </p>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                    <div>
                                      <div className="flex items-center justify-between mb-1">
                                        <span className="text-2xs text-gray-500">
                                          Parceiro
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setPartnerModalTarget({
                                              kind: "edit",
                                              index,
                                            })
                                          }
                                          className="text-2xs font-medium text-gray-700 dark:text-gray-200 hover:underline"
                                        >
                                          + Novo
                                        </button>
                                      </div>
                                      <select
                                        value={item.partnerId || ""}
                                        onChange={(e) => {
                                          const updated = [...editForm.items];
                                          updated[index] = {
                                            ...updated[index],
                                            partnerId: e.target.value || undefined,
                                          };
                                          setEditForm({
                                            ...editForm,
                                            items: updated,
                                          });
                                        }}
                                        className="w-full px-2 py-2 border rounded-md text-sm dark:bg-gray-700 dark:border-gray-600"
                                      >
                                        <option value="">Selecione</option>
                                        {partnersList.map((p) => (
                                          <option key={p._id} value={p._id}>
                                            {p.name}
                                          </option>
                                        ))}
                                      </select>
                                      {partnersList.length === 0 && (
                                        <div className="mt-1 text-2xs text-gray-500">
                                          Nenhum parceiro.{" "}
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setPartnerModalTarget({
                                                kind: "edit",
                                                index,
                                              })
                                            }
                                            className="font-medium underline"
                                          >
                                            Cadastrar
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      value={item.partnerAgreedCostInput ?? ""}
                                      onChange={(e) => {
                                        const updated = [...editForm.items];
                                        updated[index] = {
                                          ...updated[index],
                                          partnerAgreedCostInput:
                                            formatMoneyInputBrLive(
                                              e.target.value,
                                            ),
                                        };
                                        setEditForm({
                                          ...editForm,
                                          items: updated,
                                        });
                                      }}
                                      placeholder="Custo ao parceiro"
                                      className="px-2 py-2 border rounded-md text-sm dark:bg-gray-700 dark:border-gray-600"
                                    />
                                </div>
                              </div>
                            )}
                            <div>
                              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                Retirada
                              </label>
                              <input
                                type="date"
                                value={item.pickupDate}
                                onChange={(e) => {
                                  const updated = [...editForm.items];
                                  updated[index] = {
                                    ...updated[index],
                                    pickupDate: e.target.value,
                                    returnDate: computeReturnFromPickupAndType(
                                      e.target.value,
                                      updated[index].rentalType,
                                    ),
                                    recalculateOnSave: true,
                                  };
                                  setEditForm({
                                    ...editForm,
                                    items: updated,
                                  });
                                }}
                                className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div>
                              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                Horário
                              </label>
                              <input
                                type="time"
                                value={item.pickupTime}
                                onChange={(e) => {
                                  const updated = [...editForm.items];
                                  updated[index] = {
                                    ...updated[index],
                                    pickupTime: e.target.value,
                                  };
                                  setEditForm({
                                    ...editForm,
                                    items: updated,
                                  });
                                }}
                                className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div>
                              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                Devolução prevista
                              </label>
                              <div className="w-full px-2 py-2 border border-gray-200 dark:border-gray-700 rounded-md text-sm bg-gray-100 dark:bg-gray-900/60 text-gray-700 dark:text-gray-300">
                                {item.returnDate || "Calculada após a retirada"}
                              </div>
                            </div>
                          </div>
                          <div className="mt-2 space-y-2">
                            {item.returnDate &&
                              item.returnDate < todayDateInputValue() &&
                              !item.returnActualDate && (
                                <label className="flex items-start gap-2 text-xs text-gray-700 dark:text-gray-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={item.historicalDelivery === true}
                                    onChange={(e) => {
                                      const updated = [...editForm.items];
                                      updated[index] = {
                                        ...updated[index],
                                        historicalDelivery: e.target.checked
                                          ? true
                                          : undefined,
                                      };
                                      setEditForm({
                                        ...editForm,
                                        items: updated,
                                      });
                                    }}
                                    className="mt-0.5 rounded border-gray-300"
                                  />
                                  <span>
                                    Item já devolvido nesta data (somente
                                    histórico). Se desmarcado, serão gerados
                                    fechamentos até hoje conforme o tipo.
                                  </span>
                                </label>
                              )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-4 border border-dashed border-gray-300 dark:border-gray-700 rounded-lg p-3">
                    <button
                      type="button"
                      onClick={() => {
                        setNewItemForm({
                          itemId: "",
                          unitId: "",
                          quantity: 1,
                          rentalType: "diario",
                          pickupDate: editForm.pickupDate,
                          pickupTime: editForm.pickupTime,
                          returnDate: computeReturnFromPickupAndType(
                            editForm.pickupDate,
                            "diario",
                          ),
                        });
                        setShowAddItemModal(true);
                      }}
                      className="px-3 py-2 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-md text-sm font-medium"
                    >
                      + Adicionar item
                    </button>
                  </div>
                  </ErrorBoundary>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Serviços adicionais
                  </h3>
                  {editForm.services.length > 0 ? (
                    <div className="space-y-3">
                      {editForm.services.map((service, index) => (
                        <div
                          key={`edit-service-${index}`}
                          className="border border-gray-200 dark:border-gray-700 rounded-lg p-3 space-y-3"
                        >
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                            <div className="md:col-span-5">
                              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                                Descrição *
                              </label>
                              <input
                                type="text"
                                value={service.description}
                                onChange={(e) =>
                                  updateEditService(index, "description", e.target.value)
                                }
                                placeholder="Ex: Frete"
                                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div className="md:col-span-3">
                              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                                Categoria
                              </label>
                              <input
                                type="text"
                                value={service.category}
                                onChange={(e) =>
                                  updateEditService(index, "category", e.target.value)
                                }
                                placeholder="frete, limpeza..."
                                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div className="md:col-span-2">
                              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                                Qtd
                              </label>
                              <input
                                type="number"
                                min={1}
                                value={service.quantity}
                                onChange={(e) =>
                                  updateEditService(
                                    index,
                                    "quantity",
                                    Math.max(1, Number(e.target.value) || 1),
                                  )
                                }
                                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div className="md:col-span-2">
                              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                                Subtotal
                              </label>
                              <div className="px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-md text-sm font-medium bg-gray-50 dark:bg-gray-900/40 text-gray-900 dark:text-white">
                                {formatCurrencyBr(service.subtotal)}
                              </div>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                            <div className="md:col-span-4">
                              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                                Preço unitário (R$) *
                              </label>
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="0,00"
                                value={service.priceInput}
                                onFocus={selectInputText}
                                onClick={selectInputText}
                                onChange={(e) =>
                                  updateEditService(
                                    index,
                                    "priceInput",
                                    formatMoneyInputBrLive(e.target.value),
                                  )
                                }
                                onBlur={(e) =>
                                  handleEditServicePriceBlur(index, e.target.value)
                                }
                                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white tabular-nums"
                              />
                            </div>
                            <div className="md:col-span-6">
                              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                                Observações
                              </label>
                              <input
                                type="text"
                                value={service.notes}
                                onChange={(e) =>
                                  updateEditService(index, "notes", e.target.value)
                                }
                                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div className="md:col-span-2 flex md:justify-end">
                              <button
                                type="button"
                                onClick={() => removeEditService(index)}
                                className="w-full md:w-auto px-3 py-2 text-sm text-red-600 hover:text-red-700 border border-red-200 dark:border-red-900/50 rounded-md hover:bg-red-50 dark:hover:bg-red-950/30"
                              >
                                Remover
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <div className="mt-4 border border-dashed border-gray-300 dark:border-gray-700 rounded-lg p-3">
                    <button
                      type="button"
                      onClick={addEditService}
                      className="px-3 py-2 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-md text-sm font-medium"
                    >
                      + Adicionar serviço
                    </button>
                  </div>
                </div>
                <div>
                  {customer && (
                    <div className="mb-4">
                      <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                        Responsáveis no aluguel (opcional)
                      </h3>
                      <div className="flex items-center justify-end mb-2">
                        <button
                          type="button"
                          onClick={() => openAddResponsibleModal()}
                          className="text-xs px-2.5 py-1 rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                        >
                          + Cadastrar responsável
                        </button>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                            Responsável financeiro
                          </label>
                          <select
                            value={editForm.financialResponsibleId}
                            onChange={(e) =>
                              setEditForm({
                                ...editForm,
                                financialResponsibleId: e.target.value,
                              })
                            }
                            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-sm"
                          >
                            <option value="">Não vincular</option>
                            {financialResponsibles.map((resp: CustomerResponsible) => (
                              <option
                                key={String(resp._id || resp.name)}
                                value={String(resp._id || "")}
                              >
                                {resp.name}
                                {resp.phone ? ` - ${resp.phone}` : ""}
                              </option>
                            ))}
                          </select>
                          {financialResponsibles.length === 0 && (
                            <button
                              type="button"
                              onClick={() => openAddResponsibleModal("financial")}
                              className="mt-1 text-xs text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200 underline"
                            >
                              Nenhum cadastrado — adicionar responsável financeiro
                            </button>
                          )}
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                            Responsável da obra
                          </label>
                          <select
                            value={editForm.workResponsibleId}
                            onChange={(e) =>
                              setEditForm({
                                ...editForm,
                                workResponsibleId: e.target.value,
                              })
                            }
                            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-sm"
                          >
                            <option value="">Não vincular</option>
                            {workResponsibles.map((resp: CustomerResponsible) => (
                              <option
                                key={String(resp._id || resp.name)}
                                value={String(resp._id || "")}
                              >
                                {resp.name}
                                {resp.workName ? ` - ${resp.workName}` : ""}
                                {resp.phone ? ` (${resp.phone})` : ""}
                              </option>
                            ))}
                          </select>
                          {workResponsibles.length === 0 && (
                            <button
                              type="button"
                              onClick={() => openAddResponsibleModal("work")}
                              className="mt-1 text-xs text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200 underline"
                            >
                              Nenhum cadastrado — adicionar responsável da obra
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                <div>
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Endereço da obra
                  </h3>
                  {customerAddresses.length > 0 && (
                    <div className="flex items-center gap-2 mb-3">
                      <label className="text-sm text-gray-700 dark:text-gray-300">
                        Usar endereço salvo:
                      </label>
                      <select
                        className="px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                        value={selectedWorkAddressId}
                        onChange={(e) => {
                          const addressId = e.target.value;
                          setSelectedWorkAddressId(addressId);
                          const addr = customerAddresses.find(
                            (a) => a._id === addressId,
                          );
                          if (!addr) return;
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              street: addr.street || "",
                              number: addr.number,
                              complement: addr.complement,
                              neighborhood: addr.neighborhood,
                              city: addr.city || "",
                              state: addr.state || "",
                              zipCode: addr.zipCode || "",
                              workName:
                                addr.workName ||
                                addr.addressName ||
                                (addr.type === "main"
                                  ? "Endereço Principal"
                                  : addr.type === "billing"
                                    ? "Endereço de Cobrança"
                                    : "Outro Endereço"),
                              workId: addr._id,
                            },
                          });
                          setSaveWorkAddress(false);
                        }}
                      >
                        <option value="">Selecione um endereço</option>
                        {customerAddresses.map((address) => (
                          <option key={address._id} value={address._id}>
                            {address.workName ||
                              address.addressName ||
                              address.street ||
                              "Endereço"}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <input
                        type="text"
                        placeholder="Nome da obra"
                        value={editForm.workAddress.workName}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              workName: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Rua"
                        value={editForm.workAddress.street}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              street: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Número"
                        value={editForm.workAddress.number || ""}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              number: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div className="col-span-2">
                      <input
                        type="text"
                        placeholder="Complemento"
                        value={editForm.workAddress.complement || ""}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              complement: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Bairro"
                        value={editForm.workAddress.neighborhood || ""}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              neighborhood: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Cidade"
                        value={editForm.workAddress.city}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              city: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Estado"
                        value={editForm.workAddress.state}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              state: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="CEP"
                        value={editForm.workAddress.zipCode}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              zipCode: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                  </div>
                  <label className="mt-3 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                    <input
                      type="checkbox"
                      checked={saveWorkAddress}
                      onChange={(e) => setSaveWorkAddress(e.target.checked)}
                      className="h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-500"
                    />
                    Salvar este endereço para próximos aluguéis
                  </label>
                </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Observações
                  </label>
                  <textarea
                    rows={3}
                    value={editForm.notes}
                    onChange={(e) =>
                      setEditForm({ ...editForm, notes: e.target.value })
                    }
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                  />
                </div>
                {!isAdminUser && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Como funcionário, a edição será enviada para aprovação.
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2 mt-5">
                <button
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  Cancelar
                </button>
                <button
                  onClick={() => {
                    const work = editForm.workAddress;
                    const workValues = [
                      work.workName,
                      work.street,
                      work.city,
                      work.state,
                      work.zipCode,
                      work.number,
                      work.complement,
                      work.neighborhood,
                      work.workId,
                    ];
                    const hasWorkAddress = workValues.some(
                      (v) => (v || "").trim() !== "",
                    );

                    if (hasWorkAddress) {
                      const missing = [];
                      if (!work.workName.trim()) missing.push("nome da obra");
                      if (!work.street.trim()) missing.push("rua");
                      if (!work.neighborhood?.trim()) missing.push("bairro");
                      if (!work.city.trim()) missing.push("cidade");
                      if (!work.state.trim()) missing.push("estado");
                      if (!work.zipCode.trim()) missing.push("CEP");
                      if (missing.length > 0) {
                        toast.error(
                          `Preencha o endereço da obra: ${missing.join(", ")}.`,
                        );
                        return;
                      }
                    }

                    const payload: {
                      notes?: string;
                      pickedUpBy?: string;
                      dates?: {
                        pickupScheduled?: string;
                        returnScheduled?: string;
                      };
                      workAddress?: RentalWorkAddress;
                      financialResponsibleContact?: RentalResponsibleContact;
                      workResponsibleContact?: RentalResponsibleContact;
                      items?: Array<{
                        itemId: string;
                        unitId?: string;
                        quantity?: number;
                        rentalType?:
                          | "daily"
                          | "weekly"
                          | "biweekly"
                          | "monthly";
                        pickupScheduled?: string;
                        returnScheduled?: string;
                        historicalDelivery?: boolean;
                        recalculateScheduledReturn?: boolean;
                        periodRateOverride?: number;
                        saveRateToItem?: boolean;
                      }>;
                      services?: Array<{
                        description: string;
                        price: number;
                        quantity?: number;
                        category?: string;
                        notes?: string;
                      }>;
                    } = {
                      notes: editForm.notes,
                      pickedUpBy: editForm.pickedUpBy.trim() || undefined,
                    };

                    if (editForm.pickupDate) {
                      payload.dates = {
                        pickupScheduled: toLocalDateTimeIso(
                          editForm.pickupDate,
                          editForm.pickupTime,
                        ),
                      };
                    }

                    if (hasWorkAddress) {
                      payload.workAddress = {
                        workName: work.workName.trim(),
                        street: work.street.trim(),
                        city: work.city.trim(),
                        state: work.state.trim(),
                        zipCode: work.zipCode.trim(),
                        number: work.number?.trim(),
                        complement: work.complement?.trim(),
                        neighborhood: work.neighborhood?.trim(),
                        workId: work.workId?.trim(),
                      };
                    }

                    payload.financialResponsibleContact =
                      resolveRentalResponsiblePayload(
                        editForm.financialResponsibleId,
                      );
                    payload.workResponsibleContact = resolveRentalResponsiblePayload(
                      editForm.workResponsibleId,
                    );

                    if (editForm.items.length > 0) {
                      const invalidQty = editForm.items.find(
                        (item) => !Number.isFinite(item.quantity) || item.quantity < 1,
                      );
                      if (invalidQty) {
                        toast.error("Informe quantidade válida (mínimo 1) em todos os itens.");
                        return;
                      }
                      const invalidItem = editForm.items.find(
                        (item) =>
                          item.returnDate &&
                          item.pickupDate &&
                          item.returnDate < item.pickupDate,
                      );
                      if (invalidItem) {
                        toast.error(
                          "Há item com devolução anterior à retirada.",
                        );
                        return;
                      }
                      const todayStr = todayDateInputValue();
                      const itemsPayload: NonNullable<typeof payload.items> = [];

                      for (let index = 0; index < editForm.items.length; index++) {
                        const item = editForm.items[index];
                        const rentalLine =
                          getRentalLineForEditRow(rental.items, item) ??
                          rental.items[index];
                        const itemData =
                          rentalLine && typeof rentalLine.itemId === "object"
                            ? (rentalLine.itemId as Item)
                            : inventoryItems.find((inv) => inv._id === item.itemId);

                        if (
                          rentalLineIsUnitTracked(rentalLine, item.unitId) &&
                          !item.unitId?.trim()
                        ) {
                          toast.error(
                            `Selecione a unidade no item ${index + 1}.`,
                          );
                          return;
                        }

                        if (itemData?.trackingType !== "unit") {
                          const partnerQty = Math.max(
                            0,
                            Math.floor(Number(item.partnerQuantity || 0)),
                          );
                          const ownQty =
                            item.ownQuantity ??
                            ownQuantityFromLine(item.quantity, partnerQty);
                          if (item.quantity < 1) {
                            toast.error(
                              `Informe o total a alugar no item ${index + 1}.`,
                            );
                            return;
                          }
                          if (ownQty + partnerQty !== item.quantity) {
                            toast.error(
                              `No item ${index + 1}, próprio + terceiros deve ser igual ao total.`,
                            );
                            return;
                          }
                          if (partnerQty > 0 && !item.partnerId) {
                            toast.error(
                              `Selecione o parceiro no item ${index + 1}.`,
                            );
                            return;
                          }
                          const savedLine = getRentalLineForEditRow(
                            rental.items,
                            item,
                          );
                          const inventoryItem =
                            inventoryItems.find((inv) => inv._id === item.itemId) ||
                            itemData;
                          const maxOwn = maxOwnForDetailLine(
                            inventoryItem,
                            savedLine,
                          );
                          const shortfall = rentalLineDeliveryShortfall(
                            ownQty,
                            maxOwn,
                          );
                          if (shortfall > 0) {
                            toast.error(
                              `Faltam ${shortfall} para entrega no item ${index + 1} (estoque próprio: ${maxOwn}, necessário: ${ownQty}).`,
                            );
                            return;
                          }
                        }

                        const row: {
                          itemId: string;
                          unitId?: string;
                          lineId?: string;
                          quantity: number;
                          rentalType:
                            | "daily"
                            | "weekly"
                            | "biweekly"
                            | "monthly";
                          pickupScheduled?: string;
                          returnScheduled?: string;
                          historicalDelivery?: boolean;
                          recalculateScheduledReturn?: boolean;
                          isLoan?: boolean;
                          periodRateOverride?: number;
                          saveRateToItem?: boolean;
                        } = {
                          itemId: item.itemId,
                          unitId: item.unitId || undefined,
                          ...(item.lineId?.trim()
                            ? { lineId: item.lineId.trim() }
                            : {}),
                          quantity: rentalLineIsUnitTracked(rentalLine, item.unitId)
                            ? 1
                            : item.quantity,
                          rentalType: rentalTypeUiToApi[item.rentalType] as
                            | "daily"
                            | "weekly"
                            | "biweekly"
                            | "monthly",
                          pickupScheduled: item.pickupDate
                            ? toLocalDateTimeIso(item.pickupDate, item.pickupTime)
                            : undefined,
                          returnScheduled: item.returnDate
                            ? toLocalDateTimeIso(item.returnDate, item.pickupTime)
                            : undefined,
                        };

                        if (item.recalculateOnSave && item.pickupDate) {
                          row.recalculateScheduledReturn = true;
                        }
                        if (
                          item.returnDate &&
                          item.returnDate < todayStr &&
                          !item.returnActualDate &&
                          item.historicalDelivery === true
                        ) {
                          row.historicalDelivery = true;
                        }
                        row.isLoan = item.isLoan === true;

                        if (!item.isLoan) {
                          const catalog = getCatalogPeriodRateForItem(
                            itemData,
                            item.rentalType,
                          );
                          const typed = parseMoneyBr(item.periodRateInput ?? "");
                          const effective =
                            Number.isFinite(typed) && typed > 0 ? typed : catalog;
                          if (effective <= 0) {
                            toast.error(
                              `Informe o valor ${rentalTypeUiShortLabels[item.rentalType]} do item.`,
                            );
                            return;
                          }

                          const previousOverride = Number(
                            rentalLine?.periodRateOverride ?? 0,
                          );
                          const previousEffective =
                            previousOverride > 0 ? previousOverride : catalog;
                          const needsContractOverride =
                            Math.abs(effective - catalog) > 0.009 || catalog <= 0;
                          const rateChanged =
                            Math.abs(effective - previousEffective) > 0.009;

                          if (needsContractOverride) {
                            const onlyThisRental = window.confirm(
                              catalog <= 0
                                ? `O item não tem valor ${rentalTypeUiShortLabels[item.rentalType]} cadastrado.\n\nUsar ${formatCurrencyBr(effective)} neste aluguel?\n\n• OK = usar só neste aluguel\n• Cancelar = salvar também no cadastro do item`
                                : `Valor informado (${formatCurrencyBr(effective)}) difere do cadastro (${formatCurrencyBr(catalog)}).\n\n• OK = cobrar só neste aluguel\n• Cancelar = atualizar cadastro do item para todos`,
                            );
                            row.periodRateOverride = effective;
                            if (!onlyThisRental) {
                              if (!canManageFinancial(user?.role)) {
                                toast.info(
                                  "Somente administradores podem atualizar o cadastro do item. O valor será usado só neste aluguel.",
                                );
                              } else {
                                row.saveRateToItem = true;
                              }
                            }
                          } else if (previousOverride > 0 && rateChanged) {
                            row.periodRateOverride = 0;
                          }
                        }

                        if ((item.partnerQuantity || 0) > 0 && item.partnerId) {
                          const partnerQty = Math.max(
                            1,
                            Math.min(
                              item.quantity,
                              Math.floor(Number(item.partnerQuantity || 0)),
                            ),
                          );
                          const agreed = parseMoneyBr(
                            item.partnerAgreedCostInput ?? "",
                          );
                          (row as any).partnerSupply = {
                            partnerId: item.partnerId,
                            quantity: partnerQty,
                            ...(Number.isFinite(agreed) && agreed >= 0
                              ? { agreedCost: agreed }
                              : {}),
                          };
                        } else {
                          (row as any).partnerSupply = null;
                        }

                        itemsPayload.push(row);
                      }

                      payload.items = itemsPayload;
                    }

                    for (let i = 0; i < editForm.services.length; i += 1) {
                      const service = editForm.services[i];
                      if (!service.description.trim()) {
                        toast.error(`Informe a descrição do serviço ${i + 1}.`);
                        return;
                      }
                      if (!Number.isFinite(service.price) || service.price < 0) {
                        toast.error(`Informe o preço do serviço ${i + 1}.`);
                        return;
                      }
                    }

                    payload.services = editForm.services.map((service) => ({
                      description: service.description.trim(),
                      price: service.price,
                      quantity: service.quantity,
                      category: service.category.trim() || undefined,
                      notes: service.notes.trim() || undefined,
                    }));

                    updateRentalMutation.mutate(payload);
                  }}
                  className="px-4 py-2.5 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  Salvar
                </button>
              </div>
            </div>
          </div>
        </div>
        {showAddResponsibleModal && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-gray-500/75 dark:bg-gray-900/75 p-4">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl w-full max-w-md">
              <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Novo responsável
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAddResponsibleModal(false)}
                  className="text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  ✕
                </button>
              </div>
              <form onSubmit={handleAddResponsible} className="p-6 space-y-4">
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  Cadastre o responsável no cliente{" "}
                  <span className="font-medium text-gray-900 dark:text-white">
                    {customer?.name}
                  </span>{" "}
                  sem sair da edição do aluguel.
                </p>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Nome *
                  </label>
                  <input
                    type="text"
                    value={newResponsibleForm.name}
                    onChange={(e) =>
                      setNewResponsibleForm({
                        ...newResponsibleForm,
                        name: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    autoFocus
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Telefone
                  </label>
                  <input
                    type="text"
                    value={newResponsibleForm.phone}
                    onChange={(e) =>
                      setNewResponsibleForm({
                        ...newResponsibleForm,
                        phone: formatPhoneInputBr(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Tipo
                  </label>
                  <select
                    value={newResponsibleForm.role}
                    onChange={(e) =>
                      setNewResponsibleForm({
                        ...newResponsibleForm,
                        role: e.target.value as CustomerResponsible["role"],
                      })
                    }
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  >
                    <option value="financial">Financeiro</option>
                    <option value="work">Obra</option>
                    <option value="other">Outro</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Obra vinculada
                  </label>
                  <input
                    type="text"
                    value={newResponsibleForm.workName}
                    onChange={(e) =>
                      setNewResponsibleForm({
                        ...newResponsibleForm,
                        workName: e.target.value,
                      })
                    }
                    placeholder="Opcional"
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddResponsibleModal(false)}
                    className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-700 dark:text-gray-300"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={addResponsibleMutation.isPending}
                    className="px-4 py-2 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium disabled:opacity-60"
                  >
                    {addResponsibleMutation.isPending
                      ? "Salvando..."
                      : "Cadastrar e usar"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
        {showAddItemModal &&
          createPortal(
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-gray-500/75 dark:bg-gray-900/75 p-4">
              <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl w-full max-w-2xl">
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Adicionar item ao aluguel
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddItemModal(false)}
                    className="text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                  >
                    ✕
                  </button>
                </div>
                <div className="p-6 space-y-3">
                  <input
                    type="text"
                    placeholder="Buscar item por nome, descrição ou SKU..."
                    value={addItemSearch}
                    onChange={(e) => setAddItemSearch(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  />
                  <select
                    value={newItemForm.itemId}
                    onChange={(e) => {
                      const nextItem = filteredInventoryItems.find(
                        (inv: Item) => inv._id === e.target.value,
                      );
                      setNewItemForm({
                        ...newItemForm,
                        itemId: e.target.value,
                        unitId: "",
                        quantity: nextItem?.trackingType === "unit" ? 1 : newItemForm.quantity,
                      });
                    }}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  >
                    <option value="">Selecione o item</option>
                    {filteredInventoryItems.map((item: Item) => (
                      <option key={item._id} value={item._id}>
                        {item.name}
                        {item.trackingType === "unit" ? " (por unidade)" : ""}
                      </option>
                    ))}
                  </select>
                  {selectedInventoryItem?.trackingType === "unit" && (
                    <select
                      value={newItemForm.unitId || ""}
                      onChange={(e) =>
                        setNewItemForm({
                          ...newItemForm,
                          unitId: e.target.value,
                          quantity: 1,
                        })
                      }
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    >
                      <option value="">Selecione a unidade</option>
                      {selectedInventoryItem?.units
                        ?.filter((u: ItemUnit) => u.status === "available")
                        .map((unit: ItemUnit) => (
                          <option key={unit.unitId} value={unit.unitId}>
                            Unidade: {unit.unitId}
                          </option>
                        ))}
                    </select>
                  )}
                  {selectedInventoryItem?.trackingType !== "unit" ? (
                    <RentalLineQtyFields
                      compact
                      quantity={newItemForm.quantity}
                      ownQuantity={
                        newItemForm.ownQuantity ??
                        ownQuantityFromLine(
                          newItemForm.quantity,
                          newItemForm.partnerQuantity,
                        )
                      }
                      partnerQuantity={newItemForm.partnerQuantity || 0}
                      availableOwn={maxOwnForDetailLine(selectedInventoryItem)}
                      onChange={(next) =>
                        setNewItemForm({
                          ...newItemForm,
                          quantity: next.quantity,
                          ownQuantity: next.ownQuantity,
                          partnerQuantity: next.partnerQuantity,
                          usePartnerSupply: next.partnerQuantity > 0,
                          partnerId:
                            next.partnerQuantity > 0
                              ? newItemForm.partnerId
                              : undefined,
                        })
                      }
                    />
                  ) : null}
                  <div className="grid grid-cols-1 gap-2">
                    <select
                      value={newItemForm.rentalType}
                      onChange={(e) =>
                        setNewItemForm({
                          ...newItemForm,
                          rentalType: e.target.value as RentalTypeUI,
                          returnDate: computeReturnFromPickupAndType(
                            newItemForm.pickupDate,
                            e.target.value as RentalTypeUI,
                          ),
                        })
                      }
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    >
                      <option value="diario">Diário</option>
                      <option value="semanal">Semanal</option>
                      <option value="quinzenal">Quinzenal</option>
                      <option value="mensal">Mensal</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="date"
                      value={newItemForm.pickupDate}
                      onChange={(e) =>
                        setNewItemForm({
                          ...newItemForm,
                          pickupDate: e.target.value,
                          returnDate: computeReturnFromPickupAndType(
                            e.target.value,
                            newItemForm.rentalType,
                          ),
                        })
                      }
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    />
                    <input
                      type="time"
                      value={newItemForm.pickupTime}
                      onChange={(e) =>
                        setNewItemForm({
                          ...newItemForm,
                          pickupTime: e.target.value,
                        })
                      }
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    <div className="px-3 py-2 border border-gray-200 dark:border-gray-700 rounded-md text-sm bg-gray-100 dark:bg-gray-900/60 text-gray-700 dark:text-gray-300">
                      Devolução prevista:{" "}
                      {newItemForm.returnDate || "calculada após a retirada"}
                    </div>
                  </div>
                  <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newItemForm.isLoan === true}
                      onChange={(e) =>
                        setNewItemForm({
                          ...newItemForm,
                          isLoan: e.target.checked ? true : undefined,
                        })
                      }
                      className="mt-0.5 rounded border-gray-300"
                    />
                    <span>
                      Empréstimo de material (sem cobrança, com devolução)
                    </span>
                  </label>
                  {selectedInventoryItem?.trackingType !== "unit" &&
                  (newItemForm.partnerQuantity || 0) > 0 ? (
                    <div className="border border-dashed border-gray-300 dark:border-gray-600 rounded-md p-3 space-y-2">
                      <p className="text-xs text-gray-500">
                        Equipamento de parceiro (interno)
                      </p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          <div>
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-2xs text-gray-500">
                                Parceiro
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setPartnerModalTarget({ kind: "new" })
                                }
                                className="text-2xs font-medium text-gray-700 dark:text-gray-200 hover:underline"
                              >
                                + Novo
                              </button>
                            </div>
                            <select
                              value={newItemForm.partnerId || ""}
                              onChange={(e) =>
                                setNewItemForm({
                                  ...newItemForm,
                                  partnerId: e.target.value || undefined,
                                })
                              }
                              className="w-full px-2 py-2 border rounded-md text-sm dark:bg-gray-700 dark:border-gray-600"
                            >
                              <option value="">Selecione</option>
                              {partnersList.map((p: Partner) => (
                                <option key={p._id} value={p._id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={newItemForm.partnerAgreedCostInput ?? ""}
                            onChange={(e) =>
                              setNewItemForm({
                                ...newItemForm,
                                partnerAgreedCostInput: formatMoneyInputBrLive(
                                  e.target.value,
                                ),
                              })
                            }
                            placeholder="Custo ao parceiro"
                            className="px-2 py-2 border rounded-md text-sm dark:bg-gray-700 dark:border-gray-600"
                          />
                      </div>
                    </div>
                  ) : null}
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowAddItemModal(false)}
                      className="px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!newItemForm.itemId) {
                          toast.error("Selecione um item.");
                          return;
                        }
                        if (selectedInventoryItem?.trackingType === "unit" && !newItemForm.unitId) {
                          toast.error("Selecione a unidade.");
                          return;
                        }
                        if (!newItemForm.pickupDate) {
                          toast.error("Informe a retirada do item.");
                          return;
                        }
                        if (!newItemForm.pickupTime) {
                          toast.error("Informe o horário de retirada/entrega do item.");
                          return;
                        }
                        if (
                          selectedInventoryItem?.trackingType !== "unit"
                        ) {
                          const partnerQty = Math.max(
                            0,
                            Number(newItemForm.partnerQuantity || 0),
                          );
                          const ownQty =
                            newItemForm.ownQuantity ??
                            ownQuantityFromLine(newItemForm.quantity, partnerQty);
                          const maxOwn = maxOwnForDetailLine(selectedInventoryItem);
                          const shortfall = rentalLineDeliveryShortfall(
                            ownQty,
                            maxOwn,
                          );
                          if (newItemForm.quantity < 1) {
                            toast.error("Informe o total a alugar.");
                            return;
                          }
                          if (partnerQty > 0 && !newItemForm.partnerId) {
                            toast.error("Selecione o parceiro.");
                            return;
                          }
                          if (shortfall > 0) {
                            toast.error(
                              `Faltam ${shortfall} para entrega (estoque próprio: ${maxOwn}, necessário: ${ownQty}).`,
                            );
                            return;
                          }
                        }
                        const qty =
                          selectedInventoryItem?.trackingType === "unit"
                            ? 1
                            : Math.max(1, newItemForm.quantity);
                        const partnerQty = Math.max(
                          0,
                          Number(newItemForm.partnerQuantity || 0),
                        );
                        const usePartner =
                          partnerQty > 0 &&
                          selectedInventoryItem?.trackingType !== "unit";
                        const nextRow = {
                              itemId: newItemForm.itemId,
                              unitId: newItemForm.unitId,
                              quantity: qty,
                              ownQuantity: usePartner
                                ? ownQuantityFromLine(qty, partnerQty)
                                : qty,
                              rentalType: newItemForm.rentalType,
                              pickupDate: newItemForm.pickupDate,
                              pickupTime: newItemForm.pickupTime,
                              returnDate: newItemForm.returnDate,
                              isLoan: newItemForm.isLoan ? true : undefined,
                              usePartnerSupply: usePartner ? true : undefined,
                              partnerId: usePartner
                                ? newItemForm.partnerId
                                : undefined,
                              partnerQuantity: usePartner ? partnerQty : 0,
                              partnerAgreedCostInput: usePartner
                                ? newItemForm.partnerAgreedCostInput
                                : undefined,
                            };
                        setShowAddItemModal(false);
                        window.setTimeout(() => {
                          setEditForm((prev) => ({
                            ...prev,
                            items: [...prev.items, nextRow],
                          }));
                          setNewItemForm({
                          itemId: "",
                          unitId: "",
                          quantity: 1,
                          ownQuantity: 1,
                          partnerQuantity: 0,
                          rentalType: "diario",
                          pickupDate: "",
                          pickupTime: "",
                          returnDate: "",
                          isLoan: false,
                          usePartnerSupply: false,
                          partnerId: undefined,
                          partnerAgreedCostInput: undefined,
                        });
                        }, 0);
                      }}
                      className="px-3 py-2 bg-gray-900 dark:bg-gray-700 text-white rounded-md text-sm font-medium"
                    >
                      + Adicionar item
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )}
      </Layout>
    );
  }

  return (
    <Layout title="Detalhes do Aluguel" backTo={rentalDetailBackTo} backLabel={backLinkLabel}>
      {showSuccessToast && (
        <SuccessToast
          onClose={() => setShowSuccessToast(false)}
          message="Sua Solicitação Foi Enviada Com Sucesso!"
          description="Os administradores vão cuidar disso."
        />
      )}
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8">
        <div className="app-container">
          {/* Cabeçalho */}
          <div className="mb-6">
            <Link
              to={rentalListBackTo}
              className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 inline-flex items-center"
            >
              <svg
                className="h-4 w-4 mr-2"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"
                />
              </svg>
              {backLinkLabel}
            </Link>
          </div>

          {/* Card Principal */}
          <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-6 mb-6">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 mb-6">
              <div>
                <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
                  {rental.rentalNumber}
                </h1>
                <span
                  className={`mt-2 inline-block px-3 py-1 rounded-full text-sm font-medium border ${getStatusColor(
                    rental.status,
                  )}`}
                >
                  {getStatusLabel(rental.status)}
                </span>
                {pendingApprovals.length > 0 && !isAdminUser && (
                  <div
                    className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-600 dark:bg-amber-950/40 dark:text-amber-100"
                    role="status"
                  >
                    Existe solicitação de alteração pendente de aprovação. O
                    status exibido só muda depois que um administrador aprovar.
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={handleDownloadRentalPDF}
                  className="inline-flex items-center justify-center px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  <svg
                    className="w-4 h-4 mr-2"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M12 16.5v-9m0 9 3-3m-3 3-3-3M6 19.5h12"
                    />
                  </svg>
                  Baixar PDF
                </button>
                <button
                  onClick={() => {
                    const workAddress =
                      rental.workAddress || ({} as RentalWorkAddress);
                    const defaultPickupTime = toTimeInput(rental.dates.pickupScheduled);
                    setEditForm({
                      notes: rental.notes || "",
                      pickupDate: toDateInput(rental.dates.pickupScheduled),
                      pickupTime: defaultPickupTime,
                      pickedUpBy: rental.pickedUpBy || "",
                      returnDate: rental.dates.returnScheduled
                        ? toDateInput(rental.dates.returnScheduled)
                        : "",
                      items: rental.items.map((item: RentalItem) => {
                        const itemData =
                          typeof item.itemId === "object"
                            ? (item.itemId as Item)
                            : inventoryItems.find(
                                (inv) => inv._id === item.itemId,
                              );
                        const ra = item.returnActual
                          ? toDateInput(item.returnActual)
                          : "";
                        const rs = item.returnScheduled
                          ? toDateInput(item.returnScheduled)
                          : "";
                        const itemRentalType =
                          (item.rentalType
                            ? rentalTypeApiToUi[item.rentalType]
                            : undefined) || "diario";
                        return {
                          itemId:
                            typeof item.itemId === "string"
                              ? item.itemId
                              : item.itemId._id,
                          unitId: item.unitId,
                          lineId:
                            typeof item.lineId === "string" && item.lineId.trim()
                              ? item.lineId.trim()
                              : undefined,
                          quantity: item.quantity,
                          rentalType: itemRentalType,
                          pickupDate: item.pickupScheduled
                            ? toDateInput(item.pickupScheduled)
                            : "",
                          pickupTime: toTimeInput(item.pickupScheduled) || defaultPickupTime,
                          returnDate: item.returnScheduled
                            ? toDateInput(item.returnScheduled)
                            : "",
                          returnActualDate: ra || undefined,
                          historicalDelivery: !!(ra && rs && ra === rs),
                          recalculateOnSave: false,
                          isLoan: !!item.isLoan,
                          periodRateInput: buildPeriodRateInputForEdit(
                            item,
                            itemData,
                            itemRentalType,
                          ),
                          usePartnerSupply: !!(
                            item.partnerSupply &&
                            Number(item.partnerSupply.quantity) > 0
                          ),
                          partnerId:
                            typeof item.partnerSupply?.partnerId === "object"
                              ? String(
                                  (item.partnerSupply.partnerId as any)._id ||
                                    "",
                                )
                              : item.partnerSupply?.partnerId
                                ? String(item.partnerSupply.partnerId)
                                : undefined,
                          partnerQuantity: Number(item.partnerSupply?.quantity || 0),
                          ownQuantity: Math.max(
                            0,
                            Number(item.quantity || 0) -
                              Number(item.partnerSupply?.quantity || 0),
                          ),
                          partnerAgreedCostInput:
                            item.partnerSupply?.agreedCost != null
                              ? formatMoneyInputBr(item.partnerSupply.agreedCost)
                              : "",
                        };
                      }),
                      workAddress: {
                        street: workAddress.street || "",
                        number: workAddress.number || "",
                        complement: workAddress.complement || "",
                        neighborhood: workAddress.neighborhood || "",
                        city: workAddress.city || "",
                        state: workAddress.state || "",
                        zipCode: workAddress.zipCode || "",
                        workName: workAddress.workName || "",
                        workId: workAddress.workId || "",
                      },
                      services: mapRentalServicesToEditForm(rental.services),
                      financialResponsibleId: String(
                        rental.financialResponsibleContact?.customerResponsibleId || "",
                      ),
                      workResponsibleId: String(
                        rental.workResponsibleContact?.customerResponsibleId || "",
                      ),
                    });
                    setSelectedWorkAddressId(workAddress.workId || "");
                    setSaveWorkAddress(false);
                    setShowEditModal(true);
                  }}
                  className="inline-flex items-center justify-center px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  <svg
                    className="w-4 h-4 mr-2"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Z"
                    />
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M19.5 7.125 16.862 4.487"
                    />
                  </svg>
                  Editar informações
                </button>
                {allReturned && (
                  <button
                    type="button"
                    onClick={() => setShowConfirmFinalClosure(true)}
                    className="inline-flex items-center justify-center px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-emerald-500"
                  >
                    Finalizar aluguel
                  </button>
                )}
                {(rental.status === "reserved" ||
                  rental.status === "active" ||
                  rental.status === "overdue" ||
                  rental.status === "ready_to_close") && (
                  <button
                    type="button"
                    onClick={() => {
                      setServerError(null);
                      setShowCancelRentalModal(true);
                    }}
                    className="inline-flex items-center justify-center px-4 py-2.5 border border-red-300 dark:border-red-700 rounded-lg text-sm font-medium text-red-700 dark:text-red-300 bg-white dark:bg-gray-800 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500"
                  >
                    Cancelar aluguel
                  </button>
                )}
                {/* TODO: Reativar modal de alteração de status quando voltar fluxo de ativação manual */}
                {/* <button
                  onClick={() => {
                    setNewStatus(rental.status as RentalStatus);
                    setShowStatusModal(true);
                  }}
                  className="inline-flex items-center justify-center px-4 py-2.5 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  <svg
                    className="w-4 h-4 mr-2"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
                    />
                  </svg>
                  Alterar Status
                </button>
                */}

                {serverError && (
                  <span className="text-red-600 dark:text-red-400 text-xs mt-1 font-medium block">
                    {serverError}
                  </span>
                )}
              </div>
            </div>

            {allReturned && (
              <div
                className="mb-6 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 dark:border-emerald-800 dark:bg-emerald-950/40"
                role="status"
              >
                <p className="text-sm font-medium text-emerald-900 dark:text-emerald-100">
                  Todos os itens estão devolvidos. Deseja finalizar o aluguel?
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowConfirmFinalClosure(true)}
                    className="inline-flex items-center justify-center px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    Sim, finalizar
                  </button>
                </div>
              </div>
            )}
            {rental.status === "completed" && hasItemsPendingReturn ? (
              <div
                className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 dark:border-amber-700 dark:bg-amber-950/40"
                role="status"
              >
                <p className="text-sm font-medium text-amber-950 dark:text-amber-100">
                  Este aluguel está finalizado, mas ainda há itens para
                  devolver. Use “Finalizar devolução deste item” em cada
                  equipamento em campo.
                </p>
              </div>
            ) : null}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Cliente */}
              <div>
                <div className="flex items-center mb-4">
                  <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                    <svg
                      className="w-5 h-5 text-gray-700 dark:text-gray-300"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M15 9h3.75M15 12h3.75M15 15h3.75M4.5 19.5h15a2.25 2.25 0 0 0 2.25-2.25V6.75A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25v10.5A2.25 2.25 0 0 0 4.5 19.5Zm6-10.125a1.875 1.875 0 1 1-3.75 0 1.875 1.875 0 0 1 3.75 0Zm1.294 6.336a6.721 6.721 0 0 1-3.17.789 6.721 6.721 0 0 1-3.168-.789 3.376 3.376 0 0 1 6.338 0Z"
                      />
                    </svg>
                  </div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Cliente
                  </h2>
                </div>
                {customer && (
                  <div className="space-y-3">
                    <div>
                      <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                        Nome
                      </div>
                      <div className="text-sm font-medium text-gray-900 dark:text-white">
                        {customer.name}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                        CPF/CNPJ
                      </div>
                      <div className="text-sm font-medium text-gray-900 dark:text-white">
                        {formatDocumentForDisplay(customer.cpfCnpj)}
                      </div>
                    </div>
                    {(rental.financialResponsibleContact ||
                      rental.workResponsibleContact) && (
                      <div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                          Responsáveis
                        </div>
                        <div className="space-y-1 text-sm text-gray-900 dark:text-white">
                          {rental.financialResponsibleContact && (
                            <div>
                              <span className="font-medium">Financeiro:</span>{" "}
                              {rental.financialResponsibleContact.name}
                              {rental.financialResponsibleContact.phone
                                ? ` (${formatPhoneForDisplay(rental.financialResponsibleContact.phone)})`
                                : ""}
                            </div>
                          )}
                          {rental.workResponsibleContact && (
                            <div>
                              <span className="font-medium">Obra:</span>{" "}
                              {rental.workResponsibleContact.name}
                              {rental.workResponsibleContact.workName
                                ? ` - ${rental.workResponsibleContact.workName}`
                                : ""}
                              {rental.workResponsibleContact.phone
                                ? ` (${formatPhoneForDisplay(rental.workResponsibleContact.phone)})`
                                : ""}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    {customer.email && (
                      <div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                          Email
                        </div>
                        <div className="text-sm font-medium text-gray-900 dark:text-white">
                          {customer.email}
                        </div>
                      </div>
                    )}
                    {customer.phone && (
                      <div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                          Telefone
                        </div>
                        <div className="text-sm font-medium text-gray-900 dark:text-white">
                          {formatPhoneForDisplay(customer.phone)}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Datas */}
              <div>
                <div className="flex items-center mb-4">
                  <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                    <svg
                      className="w-5 h-5 text-gray-700 dark:text-gray-300"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5"
                      />
                    </svg>
                  </div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Datas
                  </h2>
                </div>
                <div className="space-y-3">
                  <div>
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                      Criado em
                    </div>
                    <div className="text-sm font-medium text-gray-900 dark:text-white">
                      {formatDateTimeForDisplay(rental.dates.reservedAt)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                      Retirada
                    </div>
                    <div className="text-sm font-medium text-gray-900 dark:text-white">
                      {formatPickupDateForDisplay(rental.dates.pickupScheduled)}
                      {formatTimeForDisplay(rental.dates.pickupScheduled)
                        ? ` às ${formatTimeForDisplay(rental.dates.pickupScheduled)}`
                        : ""}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                      Entrega dos itens
                    </div>
                    <div className="text-sm font-medium text-gray-900 dark:text-white">
                      {fulfillmentMethodLabel}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                      Quem retirou/entregou
                    </div>
                    <div className="text-sm font-medium text-gray-900 dark:text-white">
                      {rental.pickedUpBy?.trim() || "Não informado"}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                      Fechamento
                    </div>
                    <div className="text-sm font-medium text-gray-900 dark:text-white">
                      {formatDateNoTimezoneShift(rental.dates.returnScheduled)}
                    </div>
                  </div>
                  {rental.dates.returnActual && (
                    <div>
                      <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                        Devolução real
                      </div>
                      <div className="text-sm font-medium text-gray-900 dark:text-white">
                        {formatDateNoTimezoneShift(rental.dates.returnActual)}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Itens */}
            <div className="lg:col-span-2 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-6">
              <div className="flex items-center mb-4">
                <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                  <svg
                    className="w-5 h-5 text-gray-700 dark:text-gray-300"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M20.25 7.5l-.8 2.8a2.25 2.25 0 0 1-2.15 1.6H6.7a2.25 2.25 0 0 1-2.15-1.6l-.8-2.8m16 0v.58a2.25 2.25 0 0 1-1.28 2.03l-3.7 1.62c-.55.24-.92.77-.92 1.37v1.14c0 .87-.47 1.64-1.16 2.03a6.752 6.752 0 0 1-3.02.68 6.75 6.75 0 0 1-3.02-.68 2.35 2.35 0 0 1-1.16-2.03v-1.14c0-.6-.37-1.13-.92-1.37l-3.7-1.62A2.25 2.25 0 0 1 3 8.08v-.58m16 0H5"
                    />
                  </svg>
                </div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Itens
                </h2>
              </div>
              <div className="space-y-4">
                {rental.items.map((item, index) => {
                  const itemData =
                    typeof item.itemId === "object" ? item.itemId : null;
                  const rtApi = (item.rentalType || "daily") as RentalTypePricing;
                  const cadastroTariff =
                    itemData?.pricing != null
                      ? periodRateFromInventory(itemData.pricing, rtApi).rate
                      : 0;
                  const displayUnitPrice =
                    cadastroTariff > 0
                      ? cadastroTariff
                      : Number(item.unitPrice ?? 0);
                  const displayedSubtotal = item.isLoan
                    ? 0
                    : getDisplayedRentalItemSubtotal(item);
                  return (
                    <div
                      key={index}
                      className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
                    >
                      <div className="flex justify-between items-start">
                        <div>
                          <div className="font-medium text-gray-900 dark:text-white flex items-center gap-2 flex-wrap">
                            {itemData ? itemData.name : "Item"}
                            {item.isLoan && (
                              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">
                                Empréstimo
                              </span>
                            )}
                            {item.partnerSupply &&
                              Number(item.partnerSupply.quantity) > 0 && (
                              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                                {item.partnerSupply.quantity} de parceiro
                                {typeof item.partnerSupply.partnerId ===
                                  "object" &&
                                item.partnerSupply.partnerId &&
                                "name" in item.partnerSupply.partnerId
                                  ? ` (${(item.partnerSupply.partnerId as { name?: string }).name})`
                                  : ""}
                              </span>
                            )}
                          </div>
                          <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                            Quantidade: {item.quantity} •{" "}
                            {item.isLoan
                              ? "Sem cobrança (empréstimo)"
                              : `Preço unitário: ${formatCurrencyBr(displayUnitPrice)}`}
                            {item.partnerSupply &&
                            Number(item.partnerSupply.quantity) > 0
                              ? ` • Próprio: ${Math.max(0, item.quantity - Number(item.partnerSupply.quantity))}`
                              : ""}
                          </div>
                          <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                            Tipo: {formatRentalTypeLabel(item.rentalType)} • Retirada:{" "}
                            {item.pickupScheduled
                              ? formatPickupDateForDisplay(item.pickupScheduled)
                              : "-"}{" "}
                            {formatTimeForDisplay(item.pickupScheduled)
                              ? `às ${formatTimeForDisplay(item.pickupScheduled)} `
                              : ""}
                            • Devolução prevista (contrato):{" "}
                            {item.returnScheduled
                              ? formatDateNoTimezoneShift(item.returnScheduled)
                              : "-"}
                          </div>
                          {item.returnActual && (
                            <div className="text-sm text-gray-600 dark:text-gray-400 mt-1 space-y-0.5">
                              {item.informativeReturnDate ? (
                                <div>
                                  <span className="font-medium text-gray-700 dark:text-gray-300">
                                    Devolução real (informada):{" "}
                                  </span>
                                  {formatDateNoTimezoneShift(
                                    item.informativeReturnDate,
                                  )}
                                </div>
                              ) : null}
                              <div>
                                <span className="font-medium text-gray-700 dark:text-gray-300">
                                  Data para cálculo da cobrança:{" "}
                                </span>
                                {formatDateTimeForDisplay(item.returnActual)}
                              </div>
                              {isAdminUser &&
                                rental.status !== "completed" &&
                                rental.status !== "cancelled" && (
                                  <div className="mt-2 flex flex-wrap gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleAbrirCorrecaoDevolucao(item)
                                      }
                                      className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-semibold border border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 dark:bg-amber-900/30 dark:hover:bg-amber-900/50"
                                    >
                                      Corrigir devolução
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (
                                          !window.confirm(
                                            "Cancelar esta devolução? A quantidade volta para o que ainda está alugado. Fechamentos quitados impedem o cancelamento.",
                                          )
                                        ) {
                                          return;
                                        }
                                        try {
                                          const itemId =
                                            typeof item.itemId === "string"
                                              ? item.itemId
                                              : item.itemId._id;
                                          await rentalService.correctRentalItemReturn(
                                            id!,
                                            {
                                              itemId,
                                              unitId: item.unitId,
                                              ...(typeof item.lineId ===
                                                "string" && item.lineId.trim()
                                                ? { lineId: item.lineId.trim() }
                                                : {}),
                                              correctedQuantity: 0,
                                            },
                                          );
                                          queryClient.invalidateQueries({
                                            queryKey: ["rental", id],
                                          });
                                          queryClient.invalidateQueries({
                                            queryKey: ["rentals"],
                                          });
                                          queryClient.invalidateQueries({
                                            queryKey: ["rental-billings", id],
                                          });
                                          queryClient.invalidateQueries({
                                            queryKey: ["billings"],
                                          });
                                          queryClient.invalidateQueries({
                                            queryKey: ["financial-board"],
                                          });
                                          toast.success(
                                            "Devolução cancelada. A quantidade voltou para o que ainda está alugado.",
                                          );
                                        } catch (err: unknown) {
                                          const message =
                                            (
                                              err as {
                                                response?: {
                                                  data?: { message?: string };
                                                };
                                              }
                                            )?.response?.data?.message ??
                                            "Não foi possível cancelar a devolução.";
                                          toast.error(message);
                                        }
                                      }}
                                      className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-semibold border border-red-300 text-red-800 bg-red-50 hover:bg-red-100 dark:border-red-700 dark:text-red-200 dark:bg-red-900/30 dark:hover:bg-red-900/50"
                                    >
                                      Cancelar devolução
                                    </button>
                                  </div>
                                )}
                            </div>
                          )}
                          {!item.returnActual && rental.status !== "cancelled" ? (
                            <button
                              type="button"
                              onClick={() => handleAbrirFinalizacaoItem(item)}
                              className="mt-2 inline-flex items-center px-3 py-1.5 rounded-md text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm"
                            >
                              Finalizar devolução deste item
                            </button>
                          ) : null}
                        </div>
                        <div className="text-right">
                          <div className="font-semibold text-gray-900 dark:text-white">
                            {formatCurrencyBr(displayedSubtotal)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {rental.services && rental.services.length > 0 && (
                  <div className="mt-6">
                    <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">
                      Serviços Adicionais
                    </h3>
                    {rental.services.map((service, index) => (
                      <div
                        key={index}
                        className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 bg-gray-50 dark:bg-gray-900/50"
                      >
                        <div className="flex justify-between items-start">
                          <div>
                            <div className="font-medium text-gray-900 dark:text-white">
                              {service.description}
                            </div>
                            <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                              Quantidade: {service.quantity} • Preço unitário:
                              {formatCurrencyBr(service.price)} • Categoria:{" "}
                              {service.category}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-semibold text-gray-900 dark:text-white">
                              {formatCurrencyBr(service.subtotal)}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {rental.workAddress && rental.workAddress.street && (
                  <div className="mt-6">
                    <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">
                      Endereço de devolução
                    </h3>
                    <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 bg-gray-50 dark:bg-gray-900/50">
                      <div className="font-medium text-gray-900 dark:text-white">
                        {rental.workAddress.workName}
                      </div>
                      <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                        {rental.workAddress.street}, {rental.workAddress.number}{" "}
                        <br />
                        {rental.workAddress.neighborhood} •{" "}
                        {rental.workAddress.city} - {rental.workAddress.state}{" "}
                        <br />
                        CEP: {rental.workAddress.zipCode}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Sidebar */}
            <div className="space-y-6">
              {pendingApprovals.length > 0 &&
                (user?.role === "admin" || user?.role === "superadmin") && (
                  <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-6">
                    <div className="flex items-center mb-4">
                      <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                        <svg
                          className="w-5 h-5 text-gray-700 dark:text-gray-300"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth="1.5"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M12 6v6l4 2"
                          />
                        </svg>
                      </div>
                      <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                        Aprovações pendentes
                      </h2>
                    </div>
                    <div className="space-y-3">
                      {pendingApprovals.map((approval) => (
                        <div
                          key={approval._id}
                          className="border border-gray-200 dark:border-gray-700 rounded-lg p-3 bg-gray-50 dark:bg-gray-900/50"
                        >
                          <div className="text-sm font-medium text-gray-900 dark:text-white">
                            {approval.requestType}
                          </div>
                          <div className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                            {formatDateTimeForDisplay(approval.requestDate)}
                          </div>
                          <div className="mt-2 flex gap-2">
                            <button
                              onClick={() => {
                                const notes =
                                  window.prompt(
                                    "Observações para aprovação (opcional):",
                                  ) || undefined;
                                approveApprovalMutation.mutate({
                                  approvalId: approval._id,
                                  notes,
                                });
                              }}
                              className="px-3 py-2 text-xs bg-green-600 hover:bg-green-700 text-white rounded-md"
                            >
                              Aprovar
                            </button>
                            <button
                              onClick={() => {
                                const notes = window.prompt(
                                  "Informe o motivo da rejeição:",
                                );
                                if (!notes) return;
                                rejectApprovalMutation.mutate({
                                  approvalId: approval._id,
                                  notes,
                                });
                              }}
                              className="px-3 py-2 text-xs bg-red-600 hover:bg-red-700 text-white rounded-md"
                            >
                              Rejeitar
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              {/* Valores */}
              <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-6">
                <div className="flex items-center mb-4">
                  <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                    <svg
                      className="w-5 h-5 text-gray-700 dark:text-gray-300"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 6v12m-3-2.818.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"
                      />
                    </svg>
                  </div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Valores
                  </h2>
                </div>
                <div className="space-y-3">
                  <div className="flex justify-between">
                    <span className="text-sm text-gray-600 dark:text-gray-400">
                      Subtotal:
                    </span>
                    <span className="text-sm font-medium text-gray-900 dark:text-white">
                      {formatCurrencyBr(rental.pricing.subtotal)}
                    </span>
                  </div>
                  {rental.pricing.lateFee > 0 && (
                    <div className="flex justify-between">
                      <span className="text-sm text-gray-600 dark:text-gray-400">
                        Multa por atraso:
                      </span>
                      <span className="text-sm font-medium text-red-600 dark:text-red-400">
                        {formatCurrencyBr(rental.pricing.lateFee)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-lg font-semibold border-t border-gray-200 dark:border-gray-700 pt-3 mt-3">
                    <span className="text-gray-900 dark:text-white">
                      Total:
                    </span>
                    <span className="text-gray-900 dark:text-white">
                      {formatCurrencyBr(rental.pricing.total)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Checklists */}
              <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-6">
                <div className="flex items-center mb-4">
                  <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                    <svg
                      className="w-5 h-5 text-gray-700 dark:text-gray-300"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M10.125 2.25h-4.5c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125v-9M10.125 2.25h.375a9 9 0 0 1 9 9v.375M10.125 2.25A3.375 3.375 0 0 1 13.5 5.625v1.5c0 .621.504 1.125 1.125 1.125h1.5a3.375 3.375 0 0 1 3.375 3.375M9 15l2.25 2.25L15 12"
                      />
                    </svg>
                  </div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Checklists
                  </h2>
                </div>
                <div className="space-y-3">
                  <button
                    onClick={() => {
                      setChecklistType("pickup");
                      setChecklistData(
                        rental.checklistPickup || {
                          photos: [],
                          conditions: {},
                          notes: "",
                        },
                      );
                      setShowChecklistModal(true);
                    }}
                    className="w-full inline-flex items-center justify-center px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                  >
                    <svg
                      className="w-4 h-4 mr-2"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75 2.25 2.25 0 0 0-.1-.664m-5.8 0A2.251 2.251 0 0 1 13.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25ZM6.75 12h.008v.008H6.75V12Zm0 3h.008v.008H6.75V15Zm0 3h.008v.008H6.75V18Z"
                      />
                    </svg>
                    {rental.checklistPickup ? "Editar" : "Adicionar"} Checklist
                    Retirada
                  </button>
                  <button
                    onClick={() => {
                      setChecklistType("return");
                      setChecklistData(
                        rental.checklistReturn || {
                          photos: [],
                          conditions: {},
                          notes: "",
                        },
                      );
                      setShowChecklistModal(true);
                    }}
                    className="w-full inline-flex items-center justify-center px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                  >
                    <svg
                      className="w-4 h-4 mr-2"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75 2.25 2.25 0 0 0-.1-.664m-5.8 0A2.251 2.251 0 0 1 13.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25ZM6.75 12h.008v.008H6.75V12Zm0 3h.008v.008H6.75V15Zm0 3h.008v.008H6.75V18Z"
                      />
                    </svg>
                    {rental.checklistReturn ? "Editar" : "Adicionar"} Checklist
                    Devolução
                  </button>
                </div>
              </div>

              {/* Observações */}
              {rental.notes && (
                <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-6">
                  <div className="flex items-center mb-4">
                    <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                      <svg
                        className="w-5 h-5 text-gray-700 dark:text-gray-300"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M8.625 12a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H8.25m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H12m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 0 1-2.555-.337A5.972 5.972 0 0 1 5.41 20.97a5.969 5.969 0 0 1-.474-.065 4.48 4.48 0 0 0 .978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25Z"
                        />
                      </svg>
                    </div>
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                      Observações
                    </h2>
                  </div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">
                    {rental.notes}
                  </p>
                </div>
              )}
            </div>

            <div
              id="fechamentos"
              className="lg:col-span-3 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm p-6 scroll-mt-20"
            >
              <div className="flex items-center mb-4">
                <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                  <svg
                    className="w-5 h-5 text-gray-700 dark:text-gray-300"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M12 6v6l4 2M6 6h.01M6 12h.01M6 18h.01M18 6h.01M18 12h.01M18 18h.01"
                    />
                  </svg>
                </div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Fechamentos e cobranças
                </h2>
                <div className="ml-auto flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={processBillingMutation.isPending}
                    onClick={() => void handleAtualizarFechamentos()}
                    className="text-xs px-3 py-1.5 bg-gray-900 dark:bg-gray-700 text-white rounded-lg hover:bg-gray-800 dark:hover:bg-gray-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {processBillingMutation.isPending
                      ? "Atualizando…"
                      : "Atualizar fechamentos"}
                  </button>
                  <button
                    type="button"
                    disabled={
                      generateFutureBillingsMutation.isPending ||
                      rental.status === "cancelled" ||
                      (rental.status === "completed" && !hasItemsPendingReturn)
                    }
                    onClick={openFutureBillingsModal}
                    className="text-xs px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Gerar fechamentos futuros
                  </button>
                  {features.financialUnifiedModule && (
                    <button
                      type="button"
                      onClick={() => {
                        const customerId = getRentalEntityId(rental.customerId);
                        navigate(
                          customerId
                            ? `/finance?customer=${encodeURIComponent(customerId)}`
                            : "/finance",
                        );
                      }}
                      className="text-xs px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                    >
                      Gerenciar no financeiro
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-gray-600 dark:text-gray-400 mb-4">
                <span>
                  Períodos cobrados:{" "}
                  <strong className="text-gray-900 dark:text-white">
                    {billings.length}
                  </strong>
                </span>
                <span>
                  Pago:{" "}
                  <strong className="text-gray-900 dark:text-white">
                    {formatCurrencyBr(totalPaid)}
                  </strong>
                </span>
                <span>
                  Em aberto:{" "}
                  <strong className="text-gray-900 dark:text-white">
                    {formatCurrencyBr(totalOpen)}
                  </strong>
                </span>
              </div>
              {billingsLoading ? (
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  Carregando fechamentos...
                </div>
              ) : billings.length === 0 ? (
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  Nenhum fechamento registrado.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-gray-700">
                  <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 text-sm">
                    <thead className="bg-gray-50 dark:bg-gray-900/50">
                      <tr>
                        <SortableTh<RentalDetailBillingSortKey>
                          columnKey="period"
                          label="Período"
                          sort={rentalBillingSort}
                          onSort={handleRentalBillingSort}
                          thClassName="px-3 py-2 text-xs font-semibold text-gray-700 dark:text-gray-300 whitespace-nowrap"
                        />
                        <SortableTh<RentalDetailBillingSortKey>
                          columnKey="rentalType"
                          label="Tipo"
                          sort={rentalBillingSort}
                          onSort={handleRentalBillingSort}
                          thClassName="px-3 py-2 text-xs font-semibold text-gray-700 dark:text-gray-300 whitespace-nowrap"
                        />
                        <SortableTh<RentalDetailBillingSortKey>
                          columnKey="status"
                          label="Situação"
                          sort={rentalBillingSort}
                          onSort={handleRentalBillingSort}
                          thClassName="px-3 py-2 text-xs font-semibold text-gray-700 dark:text-gray-300 whitespace-nowrap"
                        />
                        <SortableTh<RentalDetailBillingSortKey>
                          columnKey="total"
                          label="Total"
                          sort={rentalBillingSort}
                          onSort={handleRentalBillingSort}
                          thClassName="px-3 py-2 text-xs font-semibold text-gray-700 dark:text-gray-300 whitespace-nowrap"
                        />
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-700 dark:text-gray-300 min-w-[220px]">
                          Itens
                        </th>
                        <th className="px-3 py-2 text-right text-xs font-semibold text-gray-700 dark:text-gray-300 whitespace-nowrap">
                          Ações
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700 bg-white dark:bg-gray-900/40">
                      {sortedBillingsForTable.map((billing) => (
                        <tr
                          key={billing._id}
                          className="align-top hover:bg-gray-50 dark:hover:bg-gray-800/50"
                        >
                          <td className="px-3 py-2 text-gray-800 dark:text-gray-200 whitespace-nowrap">
                            {formatBillingPeriodDate(
                              billingDisplayedPeriodStartIso(billing),
                            )}{" "}
                            →{" "}
                            {formatBillingPeriodDate(billing.periodEnd)}
                          </td>
                          <td className="px-3 py-2 text-gray-700 dark:text-gray-300 whitespace-nowrap">
                            {formatRentalTypeLabel(billing.rentalType)}
                          </td>
                          <td className="px-3 py-2 text-gray-700 dark:text-gray-300 whitespace-nowrap">
                            {billing.status === "paid"
                              ? "Pago"
                              : billing.status === "approved"
                                ? "A receber"
                                : billing.status === "pending_approval"
                                  ? "Pendente"
                                  : billing.status === "cancelled"
                                    ? "Cancelado"
                                    : "Fechamento previsto"}
                          </td>
                          <td className="px-3 py-2 font-medium text-gray-900 dark:text-white whitespace-nowrap">
                            {formatCurrencyBr(billing.calculation?.total)}
                          </td>
                          <td className="px-3 py-2 text-xs text-gray-600 dark:text-gray-400">
                            {(billing.items && billing.items.length > 0) ||
                            (billing.services && billing.services.length > 0) ? (
                              <div className="space-y-0.5 max-h-24 overflow-y-auto pr-1">
                                {getBillingCompositionRowsOrdered(billing, getBillingItemName).map((row, idx) => (
                                  <div key={`${billing._id}-row-${idx}`}>
                                    • {formatBillingCompositionRowLabel(row, getBillingItemName)}
                                    {row.kind === "item" ? (
                                      <>
                                        {" "}
                                        — Períodos: {row.item.periodsCharged} — Subtotal:{" "}
                                        {formatCurrencyBr(row.item.subtotal)}
                                      </>
                                    ) : (
                                      <>
                                        {" "}
                                        — Serviço — Subtotal:{" "}
                                        {formatCurrencyBr(row.service.subtotal)}
                                      </>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-gray-400">Sem itens</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <div className="flex flex-col items-end gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  handleDownloadBillingPDF(billing._id)
                                }
                                className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
                              >
                                Baixar PDF
                              </button>
                              {canManageFinancial(user?.role) &&
                              billing.status === "draft" ? (
                                <button
                                  type="button"
                                  disabled={generateFutureBillingsMutation.isPending}
                                  onClick={() => {
                                    const until = String(billing.periodEnd || "")
                                      .split("T")[0];
                                    if (!until) return;
                                    const ok = window.confirm(
                                      "Gerar este fechamento previsto e deixá-lo disponível para cobrança?",
                                    );
                                    if (!ok) return;
                                    void handleGenerateFutureBillings(until);
                                  }}
                                  className="text-xs text-emerald-700 dark:text-emerald-300 hover:underline disabled:opacity-50"
                                >
                                  Gerar fechamento
                                </button>
                              ) : null}
                              {canManageFinancial(user?.role) &&
                              billing.status !== "paid" &&
                              billing.status !== "cancelled" ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={toggleBillingDeadDebtMutation.isPending}
                                    onClick={() => {
                                      const next = !Boolean(billing.isDeadDebt);
                                      const ok = billing.isDeadDebt
                                        ? window.confirm("Reativar este fechamento no dia a dia?")
                                        : window.confirm(
                                            "Marcar este fechamento como dívida morta?\n\nEle some das listas do financeiro do dia a dia. Para baixar ou tentar cobrar de novo, use Dívidas mortas.",
                                          );
                                      if (!ok) return;
                                      toggleBillingDeadDebtMutation.mutate({
                                        billingId: billing._id,
                                        isDeadDebt: next,
                                      });
                                    }}
                                    className="text-xs text-amber-800 dark:text-amber-200 hover:underline disabled:opacity-50"
                                  >
                                    {billing.isDeadDebt ? "Reativar dívida" : "Dívida morta"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={cancelBillingMutation.isPending}
                                    onClick={() => {
                                      const ok = window.confirm(
                                        "Cancelar este fechamento? Ele sai da cobrança em aberto. Depois você pode gerar um novo em “Atualizar fechamentos”.",
                                      );
                                      if (!ok) return;
                                      cancelBillingMutation.mutate(billing._id);
                                    }}
                                    className="text-xs text-red-600 dark:text-red-400 hover:underline disabled:opacity-50"
                                  >
                                    Cancelar fechamento
                                  </button>
                                </>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {canManageFinancial(user?.role) ? (
                <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                  Fechamento pago não pode ser cancelado. Se um em aberto estiver
                  errado, cancele e use “Atualizar fechamentos” para criar outro.
                </p>
              ) : null}
            </div>
          </div>
        </div>

        {/* Modals */}
        {/* TODO: Reativar modal de alteração de status quando voltar fluxo de ativação manual */}
        {/* {showStatusModal && (
          <div className="fixed inset-0 bg-gray-500/75 dark:bg-gray-900/75 flex items-center justify-center z-50">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl p-6 max-w-3xl w-full max-h-[90vh] overflow-y-auto">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                Alterar Status
              </h2>
              <select
                value={newStatus}
                onChange={(e) => setNewStatus(e.target.value as RentalStatus)}
                className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm mb-4"
              >
                <option value="reserved">Reservado</option>
                <option value="active">Ativo</option>
                <option value="overdue">Atrasado</option>
                <option value="ready_to_close">Pronto para fechar</option>
                <option 
                  value="completed" 
                  disabled={rental?.status !== "ready_to_close"}
                  className={rental?.status !== "ready_to_close" ? "opacity-50" : ""}
                >
                  Finalizado {rental?.status !== "ready_to_close" ? "(Bloqueado)" : ""}
                </option>
                <option value="cancelled">Cancelado</option>
              </select>
              {serverError && (
                <span className="text-red-600 dark:text-red-400 text-xs mt-1 mb-3 font-medium block">
                  {serverError}
                </span>
              )}
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setShowStatusModal(false)}
                  className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleSalvarStatus}
                  className="px-4 py-2.5 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  Salvar
                </button>
              </div>
            </div>
          </div>
        )} */}

        {showExtendModal && null}

        {showChecklistModal && (
          <div className="fixed inset-0 bg-gray-500/75 dark:bg-gray-900/75 flex items-center justify-center z-50">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl p-6 max-w-3xl w-full max-h-[90vh] overflow-y-auto">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                Checklist{" "}
                {checklistType === "pickup" ? "Retirada" : "Devolução"}
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Observações
                  </label>
                  <textarea
                    value={checklistData.notes || ""}
                    onChange={(e) =>
                      setChecklistData({
                        ...checklistData,
                        notes: e.target.value,
                      })
                    }
                    rows={3}
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setShowChecklistModal(false)}
                    className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={() =>
                      updateChecklistMutation.mutate(checklistData)
                    }
                    className="px-4 py-2.5 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                  >
                    Salvar
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {false && (
          <div className="fixed inset-0 bg-gray-500/75 dark:bg-gray-900/75 flex items-center justify-center z-50">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl p-6 max-w-md w-full">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                Editar aluguel
              </h2>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Data de retirada
                    </label>
                    <input
                      type="date"
                      value={editForm.pickupDate}
                      onChange={(e) =>
                        setEditForm({ ...editForm, pickupDate: e.target.value })
                      }
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Devolução prevista
                    </label>
                    <input
                      type="date"
                      value={editForm.returnDate}
                      onChange={(e) =>
                        setEditForm({ ...editForm, returnDate: e.target.value })
                      }
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                  </div>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Itens do aluguel
                  </h3>
                  <div
                    key={editForm.items
                      .map(
                        (item) =>
                          `${item.itemId}-${item.lineId || ""}-${item.unitId || ""}`,
                      )
                      .join("|")}
                    className="space-y-3"
                  >
                    {editForm.items.map((item, index) => {
                      const itemInfo = rental.items[index];
                      const itemName =
                        itemInfo && typeof itemInfo.itemId === "object"
                          ? itemInfo.itemId.name
                          : "Item";
                      return (
                        <div
                          key={`${item.itemId}-${item.lineId || ""}-${item.unitId || index}`}
                          className="border border-gray-200 dark:border-gray-700 rounded-lg p-3"
                        >
                          <div className="flex items-center justify-between">
                            <div className="text-sm font-medium text-gray-900 dark:text-white flex items-center gap-2">
                              {itemName} • Qtd: {item.quantity}
                              {item.isLoan && (
                                <span className="text-3xs font-semibold px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">
                                  Empréstimo
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const updated = editForm.items.filter(
                                  (_, i) => i !== index,
                                );
                                setEditForm({ ...editForm, items: updated });
                              }}
                              className="text-xs text-red-600 hover:text-red-700"
                            >
                              Remover
                            </button>
                          </div>
                          <label className="mt-2 flex items-start gap-2 text-xs text-gray-600 dark:text-gray-400 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={item.isLoan === true}
                              onChange={(e) => {
                                const updated = [...editForm.items];
                                updated[index] = {
                                  ...updated[index],
                                  isLoan: e.target.checked,
                                };
                                setEditForm({ ...editForm, items: updated });
                              }}
                              className="mt-0.5 rounded border-gray-300"
                            />
                            <span>
                              Empréstimo de material (sem cobrança, com devolução)
                            </span>
                          </label>
                          <div className="grid grid-cols-2 gap-2 mt-2">
                            <div>
                              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                Tipo
                              </label>
                              <select
                                value={item.rentalType}
                                onChange={(e) => {
                                  const updated = [...editForm.items];
                                  updated[index] = {
                                    ...updated[index],
                                    rentalType: e.target.value as RentalTypeUI,
                                  };
                                  setEditForm({
                                    ...editForm,
                                    items: updated,
                                  });
                                }}
                                className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              >
                                <option value="diario">Diário</option>
                                <option value="semanal">Semanal</option>
                                <option value="quinzenal">Quinzenal</option>
                                <option value="mensal">Mensal</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                Retirada
                              </label>
                              <input
                                type="date"
                                value={item.pickupDate}
                                onChange={(e) => {
                                  const updated = [...editForm.items];
                                  updated[index] = {
                                    ...updated[index],
                                    pickupDate: e.target.value,
                                  };
                                  setEditForm({
                                    ...editForm,
                                    items: updated,
                                  });
                                }}
                                className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div>
                              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                                Devolução
                              </label>
                              <input
                                type="date"
                                value={item.returnDate}
                                onChange={(e) => {
                                  const updated = [...editForm.items];
                                  updated[index] = {
                                    ...updated[index],
                                    returnDate: e.target.value,
                                  };
                                  setEditForm({
                                    ...editForm,
                                    items: updated,
                                  });
                                }}
                                className="w-full px-2 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-4 border border-dashed border-gray-300 dark:border-gray-700 rounded-lg p-3">
                    <button
                      type="button"
                      onClick={() => setShowAddItemModal(true)}
                      className="px-3 py-2 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-md text-sm font-medium"
                    >
                      + Adicionar item
                    </button>
                  </div>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Endereço da obra
                  </h3>
                  {customerAddresses.length > 0 && (
                    <div className="flex items-center gap-2 mb-3">
                      <label className="text-sm text-gray-700 dark:text-gray-300">
                        Usar endereço salvo:
                      </label>
                      <select
                        className="px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                        value={selectedWorkAddressId}
                        onChange={(e) => {
                          const addressId = e.target.value;
                          setSelectedWorkAddressId(addressId);
                          const addr = customerAddresses.find(
                            (a) => a._id === addressId,
                          );
                          if (!addr) return;
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              street: addr.street || "",
                              number: addr.number,
                              complement: addr.complement,
                              neighborhood: addr.neighborhood,
                              city: addr.city || "",
                              state: addr.state || "",
                              zipCode: addr.zipCode || "",
                              workName:
                                addr.workName ||
                                addr.addressName ||
                                (addr.type === "main"
                                  ? "Endereço Principal"
                                  : addr.type === "billing"
                                    ? "Endereço de Cobrança"
                                    : "Outro Endereço"),
                              workId: addr._id,
                            },
                          });
                          setSaveWorkAddress(false);
                        }}
                      >
                        <option value="">Selecione um endereço</option>
                        {customerAddresses.map((address) => (
                          <option key={address._id} value={address._id}>
                            {address.workName ||
                              address.addressName ||
                              address.street ||
                              "Endereço"}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <input
                        type="text"
                        placeholder="Nome da obra"
                        value={editForm.workAddress.workName}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              workName: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div className="col-span-2">
                      <input
                        type="text"
                        placeholder="Rua"
                        value={editForm.workAddress.street}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              street: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Número"
                        value={editForm.workAddress.number || ""}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              number: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Complemento"
                        value={editForm.workAddress.complement || ""}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              complement: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Bairro"
                        value={editForm.workAddress.neighborhood || ""}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              neighborhood: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Cidade"
                        value={editForm.workAddress.city}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              city: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="Estado"
                        maxLength={2}
                        value={editForm.workAddress.state}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              state: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm uppercase"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="CEP"
                        value={editForm.workAddress.zipCode}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              zipCode: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        placeholder="ID da obra"
                        value={editForm.workAddress.workId || ""}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            workAddress: {
                              ...editForm.workAddress,
                              workId: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                  </div>
                  <label className="mt-3 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                    <input
                      type="checkbox"
                      checked={saveWorkAddress}
                      onChange={(e) => setSaveWorkAddress(e.target.checked)}
                      className="h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-500"
                    />
                    Salvar este endereço para próximos aluguéis
                  </label>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Observações
                  </label>
                  <textarea
                    rows={3}
                    value={editForm.notes}
                    onChange={(e) =>
                      setEditForm({ ...editForm, notes: e.target.value })
                    }
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                  />
                </div>
                {!isAdminUser && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Como funcionário, a edição será enviada para aprovação.
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2 mt-5">
                <button
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  Cancelar
                </button>
                <button
                  onClick={() => {
                    const work = editForm.workAddress;
                    const workValues = [
                      work.workName,
                      work.street,
                      work.city,
                      work.state,
                      work.zipCode,
                      work.number,
                      work.complement,
                      work.neighborhood,
                      work.workId,
                    ];
                    const hasWorkAddress = workValues.some(
                      (v) => (v || "").trim() !== "",
                    );

                    if (hasWorkAddress) {
                      const missing = [];
                      if (!work.workName.trim()) missing.push("nome da obra");
                      if (!work.street.trim()) missing.push("rua");
                      if (!work.neighborhood?.trim()) missing.push("bairro");
                      if (!work.city.trim()) missing.push("cidade");
                      if (!work.state.trim()) missing.push("estado");
                      if (!work.zipCode.trim()) missing.push("CEP");
                      if (missing.length > 0) {
                        toast.error(
                          `Preencha o endereço da obra: ${missing.join(", ")}.`,
                        );
                        return;
                      }
                    }

                    const payload: {
                      notes?: string;
                      dates?: {
                        pickupScheduled?: string;
                        returnScheduled?: string;
                      };
                      workAddress?: RentalWorkAddress;
                      items?: Array<{
                        itemId: string;
                        unitId?: string;
                        quantity?: number;
                        rentalType?:
                          | "daily"
                          | "weekly"
                          | "biweekly"
                          | "monthly";
                        pickupScheduled?: string;
                        returnScheduled?: string;
                        historicalDelivery?: boolean;
                        recalculateScheduledReturn?: boolean;
                      }>;
                    } = {
                      notes: editForm.notes,
                    };

                    if (editForm.pickupDate) {
                      payload.dates = {
                        pickupScheduled: editForm.pickupDate || undefined,
                      };
                    }

                    if (hasWorkAddress) {
                      payload.workAddress = {
                        workName: work.workName.trim(),
                        street: work.street.trim(),
                        city: work.city.trim(),
                        state: work.state.trim(),
                        zipCode: work.zipCode.trim(),
                        number: work.number?.trim(),
                        complement: work.complement?.trim(),
                        neighborhood: work.neighborhood?.trim(),
                        workId: work.workId?.trim(),
                      };
                    }

                    if (editForm.items.length > 0) {
                      const invalidQty = editForm.items.find(
                        (item) => !Number.isFinite(item.quantity) || item.quantity < 1,
                      );
                      if (invalidQty) {
                        toast.error("Informe quantidade válida (mínimo 1) em todos os itens.");
                        return;
                      }
                      const invalidItem = editForm.items.find(
                        (item) =>
                          item.returnDate &&
                          item.pickupDate &&
                          item.returnDate < item.pickupDate,
                      );
                      if (invalidItem) {
                        toast.error(
                          "Há item com devolução anterior à retirada.",
                        );
                        return;
                      }
                      const todayStr = todayDateInputValue();
                      payload.items = editForm.items.map((item, index) => {
                        const row: {
                          itemId: string;
                          unitId?: string;
                          lineId?: string;
                          quantity: number;
                          rentalType:
                            | "daily"
                            | "weekly"
                            | "biweekly"
                            | "monthly";
                          pickupScheduled?: string;
                          returnScheduled?: string;
                          historicalDelivery?: boolean;
                          recalculateScheduledReturn?: boolean;
                          isLoan?: boolean;
                        } = {
                          itemId: item.itemId,
                          unitId: item.unitId || undefined,
                          ...(item.lineId?.trim()
                            ? { lineId: item.lineId.trim() }
                            : {}),
                          quantity: rentalLineIsUnitTracked(
                            rental.items[index],
                            item.unitId,
                          )
                            ? 1
                            : item.quantity,
                          rentalType: rentalTypeUiToApi[item.rentalType] as
                            | "daily"
                            | "weekly"
                            | "biweekly"
                            | "monthly",
                          pickupScheduled: item.pickupDate || undefined,
                          returnScheduled: item.returnDate || undefined,
                        };
                        if (item.recalculateOnSave && item.pickupDate) {
                          row.recalculateScheduledReturn = true;
                        }
                        if (
                          item.returnDate &&
                          item.returnDate < todayStr &&
                          !item.returnActualDate &&
                          item.historicalDelivery === true
                        ) {
                          row.historicalDelivery = true;
                        }
                        row.isLoan = item.isLoan === true;
                        return row;
                      });
                    }

                    updateRentalMutation.mutate(payload);
                  }}
                  className="px-4 py-2.5 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  Salvar
                </button>
              </div>
            </div>
          </div>
        )}

        {modalFinalizarAluguel && newStatusAluguel === "completed" && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-500/75 dark:bg-gray-900/75">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl p-6 w-full max-w-md">
              <div className="flex items-center mb-4">
                <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3">
                  <svg
                    className="w-5 h-5 text-gray-700 dark:text-gray-300"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M9 12.75 11.25 15 15 9.75M21 12c0 1.268-.63 2.39-1.593 3.068a3.745 3.745 0 0 1-1.043 3.296 3.745 3.745 0 0 1-3.296 1.043A3.745 3.745 0 0 1 12 21c-1.268 0-2.39-.63-3.068-1.593a3.746 3.746 0 0 1-3.296-1.043 3.745 3.745 0 0 1-1.043-3.296A3.745 3.745 0 0 1 3 12c0-1.268.63-2.39 1.593-3.068a3.745 3.745 0 0 1 1.043-3.296 3.746 3.746 0 0 1 3.296-1.043A3.746 3.746 0 0 1 12 3c1.268 0 2.39.63 3.068 1.593a3.746 3.746 0 0 1 3.296 1.043 3.746 3.746 0 0 1 1.043 3.296A3.745 3.745 0 0 1 21 12Z"
                    />
                  </svg>
                </div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Finalizar aluguel
                </h2>
              </div>

              {loadingPreview ? (
                <div className="flex items-center justify-center py-8">
                  <svg
                    className="animate-spin h-6 w-6 text-gray-900 dark:text-white"
                    fill="none"
                    viewBox="0 0 24 24"
                  >
                    <circle
                      className="opacity-25"
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                    />
                    <path
                      className="opacity-75"
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                    />
                  </svg>
                </div>
              ) : (
                <>
                  <div className="space-y-3 text-sm">
                    <div className="flex justify-between py-2 border-b border-gray-200 dark:border-gray-700">
                      <span className="text-gray-600 dark:text-gray-400">
                        Contrato original:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {closePreview?.contractedDays ?? 1} dias (
                        {(() => {
                          const type = closePreview?.rentalType ?? "daily";
                          if (type === "weekly") return "Semanal";
                          if (type === "biweekly") return "Quinzenal";
                          if (type === "monthly") return "Mensal";
                          return "Diária";
                        })()}
                        )
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-600 dark:text-gray-400">
                        Dias utilizados:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {closePreview?.usedDays ?? "-"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-600 dark:text-gray-400">
                        Valor original:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {closePreview?.originalTotal != null
                          ? formatCurrencyBr(closePreview.originalTotal)
                          : "-"}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed bg-gray-50 dark:bg-gray-900/50 p-3 rounded-lg">
                      O valor original considera o período total contratado.
                      Como o aluguel foi finalizado antes do prazo, o valor foi
                      recalculado proporcionalmente aos dias utilizados.
                    </p>
                    <div className="flex justify-between pt-2 border-t border-gray-200 dark:border-gray-700">
                      <span className="text-gray-900 dark:text-white font-medium">
                        Valor final:
                      </span>
                      <span className="text-green-600 dark:text-green-400 font-semibold">
                        {closePreview?.recalculatedTotal != null
                          ? formatCurrencyBr(closePreview.recalculatedTotal)
                          : "-"}
                      </span>
                    </div>
                  </div>

                  <div className="mt-5 space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Data real da devolução
                      </label>
                      <input
                        type="date"
                        value={closeForm.returnDate}
                        onChange={(e) =>
                          setCloseForm({
                            ...closeForm,
                            returnDate: e.target.value,
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Tipo de aluguel
                      </label>
                      <select
                        value={closeForm.rentalType}
                        onChange={(e) =>
                          setCloseForm({
                            ...closeForm,
                            rentalType: e.target.value,
                          })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      >
                        <option value="daily">Diária</option>
                        <option value="weekly">Semanal</option>
                        <option value="biweekly">Quinzenal</option>
                        <option value="monthly">Mensal</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          Subtotal equipamentos
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="0,00"
                          value={closeForm.equipmentSubtotal}
                          onFocus={selectInputText}
                          onClick={selectInputText}
                          onChange={(e) =>
                            setCloseForm({
                              ...closeForm,
                              equipmentSubtotal: formatMoneyInputBrLive(e.target.value),
                            })
                          }
                          onBlur={(e) =>
                            setCloseForm((prev) => ({
                              ...prev,
                              equipmentSubtotal: formatMoneyInputBr(e.target.value),
                            }))
                          }
                          className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          Subtotal serviços
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="0,00"
                          value={closeForm.servicesSubtotal}
                          onFocus={selectInputText}
                          onClick={selectInputText}
                          onChange={(e) =>
                            setCloseForm({
                              ...closeForm,
                              servicesSubtotal: formatMoneyInputBrLive(e.target.value),
                            })
                          }
                          onBlur={(e) =>
                            setCloseForm((prev) => ({
                              ...prev,
                              servicesSubtotal: formatMoneyInputBr(e.target.value),
                            }))
                          }
                          className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          Desconto
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="0,00"
                          value={closeForm.discount}
                          onFocus={selectInputText}
                          onClick={selectInputText}
                          onChange={(e) =>
                            setCloseForm({
                              ...closeForm,
                              discount: formatMoneyInputBrLive(e.target.value),
                            })
                          }
                          onBlur={(e) =>
                            setCloseForm((prev) => ({
                              ...prev,
                              discount: formatMoneyInputBr(e.target.value),
                            }))
                          }
                          className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          Multa
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="0,00"
                          value={closeForm.lateFee}
                          onFocus={selectInputText}
                          onClick={selectInputText}
                          onChange={(e) =>
                            setCloseForm({
                              ...closeForm,
                              lateFee: formatMoneyInputBrLive(e.target.value),
                            })
                          }
                          onBlur={(e) =>
                            setCloseForm((prev) => ({
                              ...prev,
                              lateFee: formatMoneyInputBr(e.target.value),
                            }))
                          }
                          className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm tabular-nums"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Total
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0,00"
                        value={closeForm.total}
                        onFocus={selectInputText}
                        onClick={selectInputText}
                        onChange={(e) =>
                          setCloseForm({
                            ...closeForm,
                            total: formatMoneyInputBrLive(e.target.value),
                          })
                        }
                        onBlur={(e) =>
                          setCloseForm((prev) => ({
                            ...prev,
                            total: formatMoneyInputBr(e.target.value),
                          }))
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm tabular-nums"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Observações
                      </label>
                      <textarea
                        rows={3}
                        value={closeForm.notes}
                        onChange={(e) =>
                          setCloseForm({ ...closeForm, notes: e.target.value })
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>

                    {!isAdminUser && (
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Como funcionário, esta finalização com ajustes será
                        enviada para aprovação do administrador.
                      </p>
                    )}
                  </div>

                  <div className="mt-6 flex justify-end gap-2">
                    <button
                      onClick={() => setModalFinalizarAluguel(false)}
                      className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                    >
                      Cancelar
                    </button>
                    <button
                      onClick={confirmarFinalizacao}
                      className="px-4 py-2.5 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                    >
                      Confirmar fechamento
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {closeItemModal && selectedCloseItem && (() => {
          const correctedReturnLine =
            closeItemMode === "correct"
              ? rental.items.find((ri: RentalItem) => {
                  if (!ri.returnActual) return false;
                  if (getEntityId(ri.itemId) !== selectedCloseItem.itemId) {
                    return false;
                  }
                  if (selectedCloseItem.lineId) {
                    return (
                      String(ri.lineId || "").trim() ===
                      selectedCloseItem.lineId.trim()
                    );
                  }
                  return (
                    String(ri.unitId || "").trim() ===
                    String(selectedCloseItem.unitId || "").trim()
                  );
                })
              : undefined;
          const maxCorrectedQty = correctedReturnLine
            ? getMaxCorrectedReturnQuantity(correctedReturnLine)
            : selectedCloseItem.quantity;

          return (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-gray-500/75 dark:bg-gray-900/75 p-0 sm:p-4">
            <div className="bg-white dark:bg-gray-800 rounded-t-2xl sm:rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl w-full max-w-4xl max-h-[95vh] sm:max-h-[92vh] flex flex-col">
              <div className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3 shrink-0 border-b border-gray-100 dark:border-gray-700/80">
                <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-gray-300 dark:bg-gray-600 sm:hidden" />
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start min-w-0">
                    <div className="p-2 bg-gray-100 dark:bg-gray-700 rounded-lg mr-3 shrink-0">
                      <svg
                        className="w-5 h-5 text-gray-700 dark:text-gray-300"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M9 12.75 11.25 15 15 9.75M21 12c0 1.268-.63 2.39-1.593 3.068a3.745 3.745 0 0 1-1.043 3.296 3.745 3.745 0 0 1-3.296 1.043A3.745 3.745 0 0 1 12 21c-1.268 0-2.39-.63-3.068-1.593a3.746 3.746 0 0 1-3.296-1.043 3.745 3.745 0 0 1-1.043-3.296A3.745 3.745 0 0 1 3 12c0-1.268.63-2.39 1.593-3.068a3.746 3.746 0 0 1 1.043-3.296 3.746 3.746 0 0 1 3.296-1.043A3.746 3.746 0 0 1 12 3c1.268 0 2.39.63 3.068 1.593a3.746 3.746 0 0 1 3.296 1.043 3.746 3.746 0 0 1 1.043 3.296A3.745 3.745 0 0 1 21 12Z"
                        />
                      </svg>
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-white">
                        {closeItemMode === "correct"
                          ? "Corrigir devolução do item"
                          : "Finalizar devolução do item"}
                      </h2>
                      <p className="mt-0.5 text-sm text-gray-700 dark:text-gray-300 truncate">
                        {selectedCloseItem.name}
                        {" · "}
                        {formatRentalTypeLabel(selectedCloseItem.rentalType || "daily")}
                      </p>
                      {selectedCloseItem.pickupScheduled ? (
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          Retirada:{" "}
                          {formatPickupDateForDisplay(selectedCloseItem.pickupScheduled)}
                          {formatTimeForDisplay(selectedCloseItem.pickupScheduled)
                            ? ` às ${formatTimeForDisplay(selectedCloseItem.pickupScheduled)}`
                            : ""}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCloseItemModal(false);
                      setCloseItemMode("close");
                    }}
                    className="shrink-0 p-2 rounded-lg text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                    aria-label="Fechar"
                  >
                    ✕
                  </button>
                </div>
                {closeItemMode === "correct" ? (
                  <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                    Ajuste a data de cobrança, a quantidade devolvida ou o tipo de
                    período. Fechamentos quitados bloqueiam a correção.
                  </p>
                ) : (
                  rentalLineHasUnitTracked(selectedCloseItem.unitId) && (
                    <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                      Equipamento por unidade — devolução integral nesta linha.
                    </p>
                  )
                )}
              </div>

              <div className="px-4 sm:px-6 py-4 overflow-y-auto flex-1 min-h-0 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Data real da devolução
                    </label>
                    <input
                      type="date"
                      value={closeItemInformativeDate}
                      onChange={(e) =>
                        setCloseItemInformativeDate(e.target.value)
                      }
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      Informativa — quando a entrega física foi em outro dia.
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Data e hora do cálculo
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="date"
                        value={closeItemReturnDate}
                        onChange={(e) =>
                          setCloseItemReturnDate(e.target.value)
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                      <input
                        type="time"
                        value={closeItemReturnTime}
                        onChange={(e) =>
                          setCloseItemReturnTime(e.target.value)
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      />
                    </div>
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      Usada nos fechamentos e períodos cobrados.
                    </p>
                  </div>
                </div>

                {selectedCloseItem &&
                  !rentalLineHasUnitTracked(selectedCloseItem.unitId) &&
                  (closeItemMode === "correct" ||
                    selectedCloseItem.quantity > 1) && (
                  <div className="max-w-xs">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      {closeItemMode === "correct"
                        ? "Quantidade devolvida"
                        : "Quantidade a devolver"}
                    </label>
                    <input
                      type="number"
                      min={closeItemMode === "correct" ? 0 : 1}
                      max={
                        closeItemMode === "correct"
                          ? maxCorrectedQty
                          : selectedCloseItem.quantity
                      }
                      value={closeItemReturnedQuantity}
                      onFocus={selectInputText}
                      onClick={selectInputText}
                      onChange={(e) => {
                        const minQty = closeItemMode === "correct" ? 0 : 1;
                        const maxQty =
                          closeItemMode === "correct"
                            ? maxCorrectedQty
                            : selectedCloseItem.quantity;
                        const raw = Number(e.target.value);
                        const next = Number.isFinite(raw) ? raw : minQty;
                        setCloseItemReturnedQuantity(
                          Math.max(minQty, Math.min(maxQty, next)),
                        );
                      }}
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                    {closeItemMode === "correct" ? (
                      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        Use 0 para cancelar esta devolução e devolver a
                        quantidade ao que ainda está alugado.
                      </p>
                    ) : null}
                  </div>
                )}

                {selectedCloseItem && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Tipo de cobrança desta devolução
                      </label>
                      <select
                        value={closeItemBillingRentalType}
                        onChange={(e) =>
                          setCloseItemBillingRentalType(
                            e.target.value as
                              | "daily"
                              | "weekly"
                              | "biweekly"
                              | "monthly"
                              | "",
                          )
                        }
                        className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                      >
                        <option value="">Igual ao contrato atual</option>
                        <option value="daily">Diário</option>
                        <option value="weekly">Semanal</option>
                        <option value="biweekly">Quinzenal</option>
                        <option value="monthly">Mensal</option>
                      </select>
                    </div>
                    {closeItemMode === "close" &&
                    !rentalLineHasUnitTracked(selectedCloseItem.unitId) ? (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          Tipo da quantidade que permanece
                        </label>
                        <select
                          value={closeItemNewRentalType}
                          onChange={(e) =>
                            setCloseItemNewRentalType(
                              e.target.value as
                                | "daily"
                                | "weekly"
                                | "biweekly"
                                | "monthly"
                                | "",
                            )
                          }
                          className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                        >
                          <option value="">Manter tipo atual</option>
                          <option value="daily">Diário</option>
                          <option value="weekly">Semanal</option>
                          <option value="biweekly">Quinzenal</option>
                          <option value="monthly">Mensal</option>
                        </select>
                      </div>
                    ) : (
                      <div className="hidden md:block" aria-hidden />
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Valor adicional (R$)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="0,00"
                      value={closeItemAdditionalAmount}
                      onFocus={selectInputText}
                      onClick={selectInputText}
                      onChange={(e) =>
                        setCloseItemAdditionalAmount(
                          formatMoneyInputBrLive(e.target.value),
                        )
                      }
                      onBlur={(e) =>
                        setCloseItemAdditionalAmount(
                          formatMoneyInputBr(e.target.value),
                        )
                      }
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm tabular-nums"
                    />
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      Opcional — danos, defeitos etc.
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Motivo do adicional
                    </label>
                    <input
                      type="text"
                      value={closeItemAdditionalReason}
                      onChange={(e) => setCloseItemAdditionalReason(e.target.value)}
                      placeholder="Ex: equipamento danificado"
                      className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    />
                  </div>
                </div>
                {closeItemMode === "close" && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="rounded-lg border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/60 dark:bg-indigo-950/25 p-3 sm:p-4 space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
                        Valor previsto do fechamento
                      </h4>
                      {closeItemLoading ? (
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          Calculando…
                        </span>
                      ) : null}
                    </div>
                    {closeItemPreviewError ? (
                      <p className="text-sm text-amber-700 dark:text-amber-300">
                        {closeItemPreviewError}
                      </p>
                    ) : closeItemPreview ? (
                      <>
                        <p className="text-2xl font-bold text-indigo-700 dark:text-indigo-300 tabular-nums">
                          {closeItemPreview.isLoan
                            ? formatCurrencyBr(0)
                            : formatCurrencyBr(
                                closeItemPreview.expectedBillingAmount ??
                                  closeItemPreview.recalculatedTotal,
                              )}
                        </p>
                        {closeItemPreview.isLoan ? (
                          <p className="text-sm text-gray-600 dark:text-gray-300">
                            Empréstimo de material — sem cobrança nesta devolução.
                          </p>
                        ) : (
                          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-2">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
                              <p>
                                Tipo:{" "}
                                <span className="font-medium text-gray-900 dark:text-white">
                                  {formatRentalTypeLabel(
                                    closeItemPreview.billingRentalTypeUsed ||
                                      closeItemPreview.rentalType,
                                  )}
                                </span>
                                {closeItemPreview.billingRentalTypeUsed &&
                                closeItemPreview.billingRentalTypeUsed !==
                                  closeItemPreview.rentalType ? (
                                  <span className="text-gray-500 dark:text-gray-400">
                                    {" "}
                                    (contrato:{" "}
                                    {formatRentalTypeLabel(closeItemPreview.rentalType)})
                                  </span>
                                ) : null}
                              </p>
                              <p>
                                Dias:{" "}
                                <span className="font-medium tabular-nums">
                                  {closeItemPreview.usedDays}
                                </span>
                                {closeItemPreview.periodsCharged != null ? (
                                  <>
                                    {" · "}
                                    Períodos:{" "}
                                    <span className="font-medium tabular-nums">
                                      {closeItemPreview.periodsCharged}
                                    </span>
                                  </>
                                ) : null}
                              </p>
                              {Number(closeItemPreview.additionalAmount || 0) > 0.01 ? (
                                <p className="sm:col-span-2">
                                  Período:{" "}
                                  <span className="font-medium tabular-nums">
                                    {formatCurrencyBr(
                                      closeItemPreview.baseBillingAmount ??
                                        closeItemPreview.recalculatedTotal -
                                          Number(closeItemPreview.additionalAmount || 0),
                                    )}
                                  </span>
                                  {" · "}
                                  Adicional:{" "}
                                  <span className="font-medium tabular-nums">
                                    {formatCurrencyBr(closeItemPreview.additionalAmount || 0)}
                                  </span>
                                </p>
                              ) : null}
                            </div>
                            {closeItemPreview.periodStart &&
                            closeItemPreview.periodEnd ? (
                              <p className="text-xs text-gray-500 dark:text-gray-400">
                                Período:{" "}
                                {formatDateTimeForDisplay(closeItemPreview.periodStart)}{" "}
                                →{" "}
                                {formatDateTimeForDisplay(closeItemPreview.periodEnd)}
                              </p>
                            ) : null}
                            <p className="text-xs text-gray-500 dark:text-gray-400 pt-1 border-t border-indigo-100 dark:border-indigo-900/40">
                              Original no contrato:{" "}
                              {formatCurrencyBr(closeItemPreview.originalTotal)}
                              {" · "}
                              Aluguel após devolução:{" "}
                              {formatCurrencyBr(closeItemPreview.rentalTotalAfterClose)}
                            </p>
                          </div>
                        )}
                      </>
                    ) : !closeItemLoading ? (
                      <p className="text-sm text-gray-500 dark:text-gray-400">
                        Informe a data e hora de cálculo para ver o valor previsto.
                      </p>
                    ) : null}
                    </div>

                    {!closeItemPreview?.isLoan ? (
                      <div className="rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/25 p-3 sm:p-4 space-y-2">
                        <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
                          Sugestão de menor custo
                        </h4>
                        {closeItemLoading ? (
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            Analisando opções…
                          </p>
                        ) : closeItemPreview?.cheapestSuggestion ? (
                          <>
                            <p className="text-xs font-medium uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                              {closeItemPreview.cheapestSuggestion.title}
                            </p>
                            <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                              {formatCurrencyBr(
                                closeItemPreview.cheapestSuggestion
                                  .expectedBillingAmount,
                              )}
                            </p>
                            <p className="text-sm text-emerald-800/90 dark:text-emerald-200/90">
                              Economia de{" "}
                              <span className="font-semibold tabular-nums">
                                {formatCurrencyBr(
                                  closeItemPreview.cheapestSuggestion.savings,
                                )}
                              </span>
                            </p>
                            <p className="text-sm text-gray-600 dark:text-gray-300">
                              {closeItemPreview.cheapestSuggestion.explanation}
                            </p>
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                              Tipo:{" "}
                              {formatRentalTypeLabel(
                                closeItemPreview.cheapestSuggestion
                                  .billingRentalType,
                              )}
                              {" · "}
                              Dias:{" "}
                              <span className="tabular-nums">
                                {closeItemPreview.cheapestSuggestion.usedDays}
                              </span>
                              {" · "}
                              Períodos:{" "}
                              <span className="tabular-nums">
                                {
                                  closeItemPreview.cheapestSuggestion
                                    .periodsCharged
                                }
                              </span>
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                const s = closeItemPreview.cheapestSuggestion;
                                if (!s) return;
                                setCloseItemBillingRentalType(
                                  s.actions.billingRentalType,
                                );
                                if (s.actions.returnDate) {
                                  setCloseItemReturnDate(s.actions.returnDate);
                                }
                                if (s.actions.returnTime) {
                                  setCloseItemReturnTime(s.actions.returnTime);
                                }
                              }}
                              className="mt-1 w-full sm:w-auto px-3 py-2 rounded-lg text-sm font-medium bg-emerald-700 hover:bg-emerald-800 text-white transition-colors"
                            >
                              Aplicar sugestão
                            </button>
                          </>
                        ) : closeItemPreview ? (
                          <p className="text-sm text-gray-600 dark:text-gray-300">
                            Com as tarifas disponíveis, a opção atual já é a mais
                            econômica para este fechamento.
                          </p>
                        ) : (
                          <p className="text-sm text-gray-500 dark:text-gray-400">
                            A sugestão aparece junto com o valor previsto.
                          </p>
                        )}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              <div className="px-4 sm:px-6 py-3 sm:py-4 shrink-0 border-t border-gray-200 dark:border-gray-700 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 bg-white dark:bg-gray-800 rounded-b-none sm:rounded-b-lg pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4">
                <button
                  onClick={() => {
                    setCloseItemModal(false);
                    setCloseItemMode("close");
                  }}
                  className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  Fechar
                </button>
                {closeItemMode === "correct" ? (
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        !window.confirm(
                          "Cancelar esta devolução? A quantidade volta para o que ainda está alugado. Fechamentos quitados impedem o cancelamento.",
                        )
                      ) {
                        return;
                      }
                      try {
                        await finishReturnCorrection(0);
                      } catch (err: unknown) {
                        const message =
                          (err as { response?: { data?: { message?: string } } })
                            ?.response?.data?.message ??
                          "Não foi possível cancelar a devolução.";
                        toast.error(message);
                      }
                    }}
                    className="px-4 py-2.5 border border-red-300 dark:border-red-700 rounded-lg text-sm font-medium text-red-700 dark:text-red-300 bg-white dark:bg-gray-800 hover:bg-red-50 dark:hover:bg-red-950/40"
                  >
                    Cancelar devolução
                  </button>
                ) : null}
                <button
                  onClick={async () => {
                    if (!selectedCloseItem || !id) return;
                    try {
                      const returnDateIso =
                        closeItemReturnDate.trim() !== ""
                          ? toLocalDateTimeIso(
                              closeItemReturnDate,
                              closeItemReturnTime.trim() || "00:00",
                            )
                          : undefined;
                      const informativeReturnDatePayload =
                        closeItemInformativeDate.trim() !== ""
                          ? closeItemInformativeDate.trim()
                          : undefined;
                      const additionalAmount = parseMoneyBr(closeItemAdditionalAmount);
                      const additionalPayload: {
                        additionalAmount?: number;
                        additionalAmountReason?: string;
                      } =
                        Number.isFinite(additionalAmount) && additionalAmount > 0
                          ? {
                              additionalAmount,
                              ...(closeItemAdditionalReason.trim()
                                ? {
                                    additionalAmountReason:
                                      closeItemAdditionalReason.trim(),
                                  }
                                : {}),
                            }
                          : {};

                      if (closeItemMode === "correct") {
                        if (closeItemReturnedQuantity <= 0) {
                          await finishReturnCorrection(0);
                          return;
                        }
                        await rentalService.correctRentalItemReturn(id, {
                          itemId: selectedCloseItem.itemId,
                          unitId: selectedCloseItem.unitId,
                          ...(selectedCloseItem.lineId
                            ? { lineId: selectedCloseItem.lineId }
                            : {}),
                          returnDate: returnDateIso,
                          ...(informativeReturnDatePayload
                            ? {
                                informativeReturnDate:
                                  informativeReturnDatePayload,
                              }
                            : {}),
                          correctedQuantity: rentalLineHasUnitTracked(
                            selectedCloseItem.unitId,
                          )
                            ? 1
                            : closeItemReturnedQuantity,
                          ...(closeItemBillingRentalType
                            ? {
                                billingRentalType: closeItemBillingRentalType,
                              }
                            : {}),
                          ...additionalPayload,
                        });
                        setCloseItemModal(false);
                        setCloseItemMode("close");
                        queryClient.invalidateQueries({
                          queryKey: ["rental", id],
                        });
                        queryClient.invalidateQueries({ queryKey: ["rentals"] });
                        queryClient.invalidateQueries({
                          queryKey: ["rental-billings", id],
                        });
                        toast.success("Devolução corrigida com sucesso.");
                        return;
                      }

                      const isUnitLine = rentalLineHasUnitTracked(
                        selectedCloseItem.unitId,
                      );
                      const partialFlowAllowed = !isUnitLine;
                      const useReturnsEndpoint =
                        isUnitLine ||
                        selectedCloseItem.quantity > 1 ||
                        Boolean(closeItemBillingRentalType) ||
                        Boolean(additionalPayload.additionalAmount);

                      const returnResult = useReturnsEndpoint
                        ? await rentalService.returnRentalItems(id, {
                            returnDate: returnDateIso,
                            ...(informativeReturnDatePayload
                              ? {
                                  informativeReturnDate:
                                    informativeReturnDatePayload,
                                }
                              : {}),
                            items: [
                              {
                                itemId: selectedCloseItem.itemId,
                                unitId: selectedCloseItem.unitId,
                                ...(selectedCloseItem.lineId
                                  ? { lineId: selectedCloseItem.lineId }
                                  : {}),
                                returnedQuantity: isUnitLine
                                  ? 1
                                  : Math.min(
                                      closeItemReturnedQuantity,
                                      selectedCloseItem.quantity,
                                    ),
                                ...(closeItemBillingRentalType
                                  ? {
                                      billingRentalType:
                                        closeItemBillingRentalType,
                                    }
                                  : {}),
                                ...(partialFlowAllowed &&
                                closeItemReturnedQuantity <
                                  selectedCloseItem.quantity &&
                                closeItemNewRentalType
                                  ? {
                                      remainderRentalType:
                                        closeItemNewRentalType,
                                    }
                                  : {}),
                                ...additionalPayload,
                              },
                            ],
                          })
                        : await rentalService.closeRentalItem(
                            id,
                            selectedCloseItem.itemId,
                            {
                              returnDate: returnDateIso,
                              ...(informativeReturnDatePayload
                                ? {
                                    informativeReturnDate:
                                      informativeReturnDatePayload,
                                  }
                                : {}),
                              unitId: selectedCloseItem.unitId,
                              ...(selectedCloseItem.lineId
                                ? { lineId: selectedCloseItem.lineId }
                                : {}),
                              ...additionalPayload,
                            },
                          );

                      /** Remainder type passa junto na devolução parcial (/returns); evita segunda chamada com lineId antigo. */
                      setCloseItemModal(false);
                      setCloseItemMode("close");
                      queryClient.invalidateQueries({
                        queryKey: ["rental", id],
                      });
                      queryClient.invalidateQueries({ queryKey: ["rentals"] });
                      queryClient.invalidateQueries({
                        queryKey: ["rental-billings", id],
                      });
                      queryClient.invalidateQueries({ queryKey: ["billings"] });
                      queryClient.invalidateQueries({
                        queryKey: ["financial-board"],
                      });
                      queryClient.invalidateQueries({ queryKey: ["items"] });
                      queryClient.invalidateQueries({ queryKey: ["item"] });
                      toast.success(
                        "Devolução processada. O fechamento foi gerado e já pode ser vinculado a uma cobrança no Financeiro.",
                      );
                      offerFinalizeIfAllReturned(returnResult.data);
                    } catch (err: unknown) {
                      const message =
                        (err as { response?: { data?: { message?: string } } })
                          ?.response?.data?.message ??
                        "Erro ao processar devolução do item.";
                      toast.error(message);
                    }
                  }}
                  className="px-4 py-2.5 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
                >
                  {closeItemMode === "correct" ? "Salvar correção" : "Confirmar"}
                </button>
              </div>
            </div>
          </div>
          );
        })()}

        {showCancelRentalModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-500/75 dark:bg-gray-900/75">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl p-6 w-full max-w-md">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
                Cancelar aluguel
              </h2>
              <p className="text-sm text-gray-600 dark:text-gray-300 mb-3">
                Fechamentos e cobranças em aberto serão cancelados. Itens que
                ainda estão em campo voltam ao estoque.
              </p>
              <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
                Se já existir algum pagamento, o cancelamento não será
                permitido.
              </p>
              {serverError && (
                <p className="text-sm text-red-600 dark:text-red-400 mb-4">
                  {serverError}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCancelRentalModal(false)}
                  disabled={cancelRentalMutation.isPending}
                  className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  onClick={() => cancelRentalMutation.mutate()}
                  disabled={cancelRentalMutation.isPending}
                  className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium disabled:opacity-50"
                >
                  {cancelRentalMutation.isPending
                    ? "Cancelando…"
                    : "Confirmar cancelamento"}
                </button>
              </div>
            </div>
          </div>
        )}

        {showConfirmFinalClosure && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-500/75 dark:bg-gray-900/75">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl p-6 w-full max-w-md">
              <div className="flex items-center mb-4">
                <div className="p-2 bg-green-100 dark:bg-green-900/30 rounded-lg mr-3">
                  <svg
                    className="w-5 h-5 text-green-600 dark:text-green-400"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                </div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Finalizar aluguel?
                </h2>
              </div>

              <p className="text-sm text-gray-600 dark:text-gray-300 mb-6">
                Todos os itens estão devolvidos. Deseja finalizar o aluguel?
              </p>

              <div className="mt-6 flex justify-end gap-2">
                <button
                  onClick={() => setShowConfirmFinalClosure(false)}
                  disabled={loadingConfirmClosure}
                  className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500 disabled:opacity-50"
                >
                  Agora não
                </button>
                <button
                  onClick={confirmFinalClosure}
                  disabled={loadingConfirmClosure}
                  className="px-4 py-2.5 bg-green-600 dark:bg-green-700 hover:bg-green-700 dark:hover:bg-green-600 text-white rounded-lg text-sm font-medium shadow-sm hover:shadow transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-green-500 disabled:opacity-50 flex items-center gap-2"
                >
                  {loadingConfirmClosure && (
                    <svg
                      className="animate-spin h-4 w-4"
                      fill="none"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                      />
                    </svg>
                  )}
                  {loadingConfirmClosure ? "Finalizando..." : "Sim, finalizar"}
                </button>
              </div>
            </div>
          </div>
        )}
        {showFutureBillingsModal &&
          createPortal(
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-gray-500/75 dark:bg-gray-900/75 p-4">
              <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl w-full max-w-md">
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Gerar fechamentos futuros
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowFutureBillingsModal(false)}
                    className="text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                  >
                    ✕
                  </button>
                </div>
                <div className="p-6 space-y-4">
                  <p className="text-sm text-gray-600 dark:text-gray-400">
                    Gera os ciclos completos (diário, semanal, quinzenal ou mensal)
                    até a data informada, já aprovados para cobrança e pagamento.
                    Fechamentos previstos cujo período começa até essa data também
                    passam a ficar cobráveis, mesmo se a devolução prevista no
                    contrato já tiver passado e o equipamento ainda estiver em campo.
                    Períodos já cobrados não são duplicados.
                  </p>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Gerar até
                    </label>
                    <input
                      type="date"
                      min={todayDateInputValue()}
                      value={futureUntilDate}
                      onChange={(e) => setFutureUntilDate(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowFutureBillingsModal(false)}
                      className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-700 dark:text-gray-300"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={
                        generateFutureBillingsMutation.isPending ||
                        !futureUntilDate
                      }
                      onClick={() => void handleGenerateFutureBillings()}
                      className="px-4 py-2 bg-gray-900 dark:bg-gray-700 hover:bg-gray-800 dark:hover:bg-gray-600 text-white rounded-lg text-sm font-medium disabled:opacity-50"
                    >
                      {generateFutureBillingsMutation.isPending
                        ? "Gerando…"
                        : "Gerar fechamentos"}
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )}
        {showAddItemModal &&
          createPortal(
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-gray-500/75 dark:bg-gray-900/75 p-4">
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-xl w-full max-w-2xl">
              <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Adicionar item ao aluguel
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAddItemModal(false)}
                  className="text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  ✕
                </button>
              </div>
              <div className="p-6 space-y-3">
                <input
                  type="text"
                  placeholder="Buscar item por nome, descrição ou SKU..."
                  value={addItemSearch}
                  onChange={(e) => setAddItemSearch(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                />
                <select
                  value={newItemForm.itemId}
                  onChange={(e) => {
                    const nextItem = filteredInventoryItems.find(
                      (inv: Item) => inv._id === e.target.value,
                    );
                    setNewItemForm({
                      ...newItemForm,
                      itemId: e.target.value,
                      unitId: "",
                      quantity: nextItem?.trackingType === "unit" ? 1 : newItemForm.quantity,
                    });
                  }}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                >
                  <option value="">Selecione o item</option>
                  {filteredInventoryItems.map((item: Item) => (
                    <option key={item._id} value={item._id}>
                      {item.name}
                      {item.trackingType === "unit" ? " (por unidade)" : ""}
                    </option>
                  ))}
                </select>
                {selectedInventoryItem?.trackingType === "unit" && (
                  <select
                    value={newItemForm.unitId || ""}
                    onChange={(e) =>
                      setNewItemForm({
                        ...newItemForm,
                        unitId: e.target.value,
                        quantity: 1,
                      })
                    }
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  >
                    <option value="">Selecione a unidade</option>
                    {selectedInventoryItem?.units
                      ?.filter((u: ItemUnit) => u.status === "available")
                      .map((unit: ItemUnit) => (
                        <option key={unit.unitId} value={unit.unitId}>
                          Unidade: {unit.unitId}
                        </option>
                      ))}
                  </select>
                )}
                {selectedInventoryItem?.trackingType !== "unit" ? (
                  <RentalLineQtyFields
                    compact
                    quantity={newItemForm.quantity}
                    ownQuantity={
                      newItemForm.ownQuantity ??
                      ownQuantityFromLine(
                        newItemForm.quantity,
                        newItemForm.partnerQuantity,
                      )
                    }
                    partnerQuantity={newItemForm.partnerQuantity || 0}
                    availableOwn={maxOwnForDetailLine(selectedInventoryItem)}
                    onChange={(next) =>
                      setNewItemForm({
                        ...newItemForm,
                        quantity: next.quantity,
                        ownQuantity: next.ownQuantity,
                        partnerQuantity: next.partnerQuantity,
                        usePartnerSupply: next.partnerQuantity > 0,
                      })
                    }
                  />
                ) : null}
                <div className="grid grid-cols-1 gap-2">
                  <select
                    value={newItemForm.rentalType}
                    onChange={(e) =>
                      setNewItemForm({
                        ...newItemForm,
                        rentalType: e.target.value as RentalTypeUI,
                        returnDate: computeReturnFromPickupAndType(
                          newItemForm.pickupDate,
                          e.target.value as RentalTypeUI,
                        ),
                      })
                    }
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  >
                    <option value="diario">Diário</option>
                    <option value="semanal">Semanal</option>
                    <option value="quinzenal">Quinzenal</option>
                    <option value="mensal">Mensal</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="date"
                    value={newItemForm.pickupDate}
                    onChange={(e) =>
                      setNewItemForm({
                        ...newItemForm,
                        pickupDate: e.target.value,
                        returnDate: computeReturnFromPickupAndType(
                          e.target.value,
                          newItemForm.rentalType,
                        ),
                      })
                    }
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  />
                  <div className="px-3 py-2 border border-gray-200 dark:border-gray-700 rounded-md text-sm bg-gray-100 dark:bg-gray-900/60 text-gray-700 dark:text-gray-300">
                    Devolução prevista:{" "}
                    {newItemForm.returnDate || "calculada após a retirada"}
                  </div>
                </div>
                <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newItemForm.isLoan === true}
                    onChange={(e) =>
                      setNewItemForm({
                        ...newItemForm,
                        isLoan: e.target.checked ? true : undefined,
                      })
                    }
                    className="mt-0.5 rounded border-gray-300"
                  />
                  <span>
                    Empréstimo de material (sem cobrança, com devolução)
                  </span>
                </label>
                {selectedInventoryItem?.trackingType !== "unit" &&
                (newItemForm.partnerQuantity || 0) > 0 ? (
                  <div className="border border-dashed border-gray-300 dark:border-gray-600 rounded-md p-3 space-y-2">
                    <p className="text-xs text-gray-500">
                      Equipamento de parceiro (interno)
                    </p>
                    <select
                      value={newItemForm.partnerId || ""}
                      onChange={(e) =>
                        setNewItemForm({
                          ...newItemForm,
                          partnerId: e.target.value || undefined,
                        })
                      }
                      className="w-full px-2 py-2 border rounded-md text-sm dark:bg-gray-700 dark:border-gray-600"
                    >
                      <option value="">Selecione o parceiro</option>
                      {partnersList.map((p: Partner) => (
                        <option key={p._id} value={p._id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddItemModal(false)}
                    className="px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!newItemForm.itemId) {
                        toast.error("Selecione um item.");
                        return;
                      }
                      if (selectedInventoryItem?.trackingType === "unit" && !newItemForm.unitId) {
                        toast.error("Selecione a unidade.");
                        return;
                      }
                      if (!newItemForm.pickupDate) {
                        toast.error("Informe a retirada do item.");
                        return;
                      }
                      if (selectedInventoryItem?.trackingType !== "unit") {
                        const partnerQty = Math.max(
                          0,
                          Number(newItemForm.partnerQuantity || 0),
                        );
                        const ownQty =
                          newItemForm.ownQuantity ??
                          ownQuantityFromLine(newItemForm.quantity, partnerQty);
                        const maxOwn = maxOwnForDetailLine(selectedInventoryItem);
                        const shortfall = rentalLineDeliveryShortfall(
                          ownQty,
                          maxOwn,
                        );
                        if (newItemForm.quantity < 1) {
                          toast.error("Informe o total a alugar.");
                          return;
                        }
                        if (partnerQty > 0 && !newItemForm.partnerId) {
                          toast.error("Selecione o parceiro.");
                          return;
                        }
                        if (shortfall > 0) {
                          toast.error(
                            `Faltam ${shortfall} para entrega (estoque próprio: ${maxOwn}, necessário: ${ownQty}).`,
                          );
                          return;
                        }
                      }
                      const partnerQty = Math.max(
                        0,
                        Number(newItemForm.partnerQuantity || 0),
                      );
                      const nextRow = {
                            itemId: newItemForm.itemId,
                            unitId: newItemForm.unitId,
                            quantity:
                              selectedInventoryItem?.trackingType === "unit"
                                ? 1
                                : newItemForm.quantity,
                            ownQuantity:
                              selectedInventoryItem?.trackingType === "unit"
                                ? 1
                                : newItemForm.ownQuantity ??
                                  ownQuantityFromLine(
                                    newItemForm.quantity,
                                    partnerQty,
                                  ),
                            partnerQuantity: partnerQty,
                            usePartnerSupply: partnerQty > 0,
                            partnerId:
                              partnerQty > 0 ? newItemForm.partnerId : undefined,
                            rentalType: newItemForm.rentalType,
                            pickupDate: newItemForm.pickupDate,
                            pickupTime: newItemForm.pickupTime,
                            returnDate: newItemForm.returnDate,
                            isLoan: newItemForm.isLoan ? true : undefined,
                          };
                      setShowAddItemModal(false);
                      window.setTimeout(() => {
                        setEditForm((prev) => ({
                          ...prev,
                          items: [...prev.items, nextRow],
                        }));
                        setNewItemForm({
                        itemId: "",
                        unitId: "",
                        quantity: 1,
                        ownQuantity: 1,
                        partnerQuantity: 0,
                        rentalType: "diario",
                        pickupDate: "",
                        pickupTime: "",
                        returnDate: "",
                        isLoan: false,
                      });
                      }, 0);
                    }}
                    className="px-3 py-2 bg-gray-900 dark:bg-gray-700 text-white rounded-md text-sm font-medium"
                  >
                    + Adicionar item
                  </button>
                </div>
              </div>
            </div>
            </div>,
            document.body,
          )}
      <CreatePartnerModal
        open={!!partnerModalTarget}
        onClose={() => setPartnerModalTarget(null)}
        onCreated={handlePartnerCreated}
      />
      </div>
    </Layout>
  );
};

export default RentalDetailPage;
