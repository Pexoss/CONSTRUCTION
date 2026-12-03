import api from '../../config/api';
import {
  Customer,
  CreateCustomerData,
  CustomerFilters,
  CustomerAddress,
  CustomerResponsible,
} from '../../types/customer.types';

/** Resumo para alertas na tela de novo aluguel */
export type CustomerRentalFinancialAlerts = {
  isDeadDebt?: boolean;
  overdueCharges: { count: number; totalOutstanding: number };
  overdueBillingsWithoutCharge: { count: number; totalOutstanding: number };
};

export const customerService = {
  getCustomers: async (filters: CustomerFilters = {}) => {
    const params = new URLSearchParams();
    if (filters.search) params.append('search', filters.search);
    if (filters.isBlocked !== undefined) params.append('isBlocked', String(filters.isBlocked));
    if (filters.isDeadDebt !== undefined) params.append('isDeadDebt', String(filters.isDeadDebt));
    if (filters.page) params.append('page', String(filters.page));
    if (filters.limit) params.append('limit', String(filters.limit));

    const response = await api.get<{
      success: boolean;
      data: Customer[];
      pagination: { total: number; page: number; limit: number; totalPages: number };
    }>(`/customers?${params.toString()}`);
    return response.data;
  },

  getCustomerById: async (id: string) => {
    const response = await api.get<{ success: boolean; data: Customer }>(`/customers/${id}`);
    return response.data;
  },

  getRentalFinancialAlerts: async (customerId: string): Promise<CustomerRentalFinancialAlerts> => {
    const response = await api.get<{ success: boolean; data: CustomerRentalFinancialAlerts }>(
      `/customers/${customerId}/rental-financial-alerts`,
    );
    return response.data.data;
  },

  async createCustomer(data: CreateCustomerData): Promise<Customer> {
    const response = await api.post('/customers', data);
    return response.data.data;
  },

  getCpfCnpjBalance: async (cpfCnpj: string) => {
    const response = await api.get<{
      success: boolean;
      data: { documentType: 'cpf' | 'cnpj'; packageId: string; balance: number };
    }>(`/customers/validate-document/balance?cpfCnpj=${encodeURIComponent(cpfCnpj)}`);
    return response.data.data;
  },

  getCpfCnpjConfig: async () => {
    const response = await api.get<{
      success: boolean;
      data: { enabled: boolean; cpfPackageId?: string; cnpjPackageId?: string };
    }>('/customers/validate-document/config');
    return response.data.data;
  },

  updateCustomer: async (id: string, data: Partial<CreateCustomerData>) => {
    const response = await api.put<{
      success: boolean;
      message: string;
      data: Customer;
      warnings?: string[];
    }>(`/customers/${id}`, data);
    return response.data;
  },

  deleteCustomer: async (id: string) => {
    const response = await api.delete<{ success: boolean; message: string }>(`/customers/${id}`);
    return response.data;
  },

  toggleBlockCustomer: async (id: string, isBlocked: boolean) => {
    const response = await api.patch<{ success: boolean; message: string; data: Customer }>(
      `/customers/${id}/block`,
      { isBlocked }
    );
    return response.data;
  },

  toggleDeadDebtCustomer: async (id: string, isDeadDebt: boolean) => {
    const response = await api.patch<{ success: boolean; message: string; data: Customer }>(
      `/customers/${id}/dead-debt`,
      { isDeadDebt }
    );
    return response.data;
  },

  /** Endereços */
  addAddress: async (customerId: string, addressData: CustomerAddress) => {
    const response = await api.post<{ success: boolean; message: string; data: Customer }>(
      `/customers/${customerId}/addresses`,
      addressData
    );
    return response.data.data; // cliente atualizado
  },

  updateAddress: async (customerId: string, addressId: string, addressData: CustomerAddress) => {
    const response = await api.put<{ success: boolean; message: string; data: Customer }>(
      `/customers/${customerId}/addresses/${addressId}`,
      addressData
    );
    return response.data.data; // cliente atualizado
  },

  deleteAddress: async (customerId: string, addressId: string) => {
    const response = await api.delete<{ success: boolean; customer: Customer }>(
      `/customers/${customerId}/addresses/${addressId}`
    );
    return response.data.customer;
  },
};

export function customerFromUpdateResponse(
  payload: { data?: Customer } | Customer,
): Customer {
  if (
    payload &&
    typeof payload === "object" &&
    "data" in payload &&
    payload.data &&
    typeof payload.data === "object" &&
    "_id" in payload.data
  ) {
    return payload.data;
  }
  return payload as Customer;
}

export function findAddedResponsible(
  customer: Customer,
  added: Pick<CustomerResponsible, "name" | "role" | "phone">,
): CustomerResponsible | undefined {
  const name = added.name.trim();
  const phone = added.phone?.trim() || "";
  const list = customer.responsibles || [];
  return (
    [...list]
      .reverse()
      .find(
        (resp) =>
          resp.name === name &&
          resp.role === added.role &&
          (resp.phone || "") === phone,
      ) ?? list[list.length - 1]
  );
}
