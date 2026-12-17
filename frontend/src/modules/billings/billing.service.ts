import api from "../../config/api";
import { Billing, BillingFilters } from "../../types/billing.types";

export const billingService = {
  getBillings: async (filters: BillingFilters = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        params.append(key, String(value));
      }
    });

    const response = await api.get<{
      success: boolean;
      data: { billings: Billing[]; total: number; page: number; limit: number };
    }>(`/billings?${params.toString()}`);

    return response.data;
  },

  /** Contagem de fechamentos a cobrar: periodEnd vencido ou nos próximos `horizonDays` dias. */
  getAttentionSummary: async (horizonDays = 7) => {
    const params = new URLSearchParams({
      horizonDays: String(horizonDays),
    });
    const response = await api.get<{
      success: boolean;
      data: { total: number; overdue: number; dueWithinHorizon: number };
    }>(`/billings/attention-summary?${params.toString()}`);
    return response.data;
  },

  processRentalBilling: async (rentalId: string) => {
    const response = await api.post<{
      success: boolean;
      data: {
        created: number;
        draftsCreated: number;
        skipReason?: "rental_not_active";
      };
    }>(`/rentals/${rentalId}/process-billing`);
    return response.data;
  },

  generateFutureBillings: async (rentalId: string, untilDate: string) => {
    const response = await api.post<{
      success: boolean;
      data: {
        created: number;
        promoted: number;
        skipped: number;
        draftsCreated: number;
        skipReason?: "rental_not_active";
      };
    }>(`/rentals/${rentalId}/generate-future-billings`, { untilDate });
    return response.data;
  },

  generateBillingPDF: async (id: string) => {
    const response = await api.get(`/billings/${id}/pdf`, {
      responseType: "blob",
    });
    return response.data;
  },
  markAsPaid: async (
    id: string,
    data: {
      paymentMethod: string;
      paymentDate?: string;
      amount?: number;
      discount?: number;
      discountReason?: string;
    }
  ) => {
    const response = await api.post<{ success: boolean; data: Billing }>(
      `/billings/${id}/mark-as-paid`,
      data
    );
    return response.data;
  },
  updateBilling: async (
    id: string,
    data: {
      periodStart?: string;
      periodEnd?: string;
      notes?: string;
      discount?: number;
      discountReason?: string;
      additionalAmount?: number;
      additionalAmountReason?: string;
    }
  ) => {
    const response = await api.put<{ success: boolean; data: Billing }>(`/billings/${id}`, data);
    return response.data;
  },
  cancelBilling: async (id: string) => {
    const response = await api.post<{ success: boolean; data: Billing }>(`/billings/${id}/cancel`);
    return response.data;
  },
  toggleDeadDebt: async (id: string, isDeadDebt: boolean) => {
    const response = await api.post<{ success: boolean; data: Billing; message?: string }>(
      `/billings/${id}/dead-debt`,
      { isDeadDebt },
    );
    return response.data;
  },
  refreshBilling: async (id: string) => {
    const response = await api.post<{ success: boolean; data: Billing }>(`/billings/${id}/refresh`);
    return response.data;
  },
  previewRefreshBilling: async (id: string) => {
    const response = await api.get<{
      success: boolean;
      data: {
        billingId: string;
        billingNumber: string;
        customerName: string;
        current: { total: number; outstandingAmount: number };
        next: { total: number; outstandingAmount: number };
        diff: { total: number; outstandingAmount: number };
      };
    }>(`/billings/${id}/refresh-preview`);
    return response.data;
  },

  syncMissingRentals: async () => {
    const response = await api.post<{
      success: boolean;
      data: {
        rentalsProcessed: number;
        created: number;
        draftsCreated: number;
        refreshed: number;
      };
    }>("/billings/sync-missing-rentals");
    return response.data;
  },

  createStandaloneService: async (data: {
    customerId: string;
    services: Array<{ description: string; quantity: number; price: number }>;
    notes?: string;
    serviceDate?: string;
    dueDate?: string;
  }) => {
    const response = await api.post<{
      success: boolean;
      data: { billing: Billing; charge: unknown };
    }>("/billings/standalone-service", data);
    return response.data;
  },

  runDailySync: async () => {
    const response = await api.post<{
      success: boolean;
      data: {
        skipped: boolean;
        reason?: "already_ran_today";
        rentalsProcessed: number;
        created: number;
        draftsCreated: number;
      };
    }>("/billings/daily-sync");
    return response.data;
  },
};
