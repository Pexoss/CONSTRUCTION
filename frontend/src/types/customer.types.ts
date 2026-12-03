export interface CustomerAddress {
  _id?: string;
  addressName?: string;
  type?: 'main' | 'billing' | 'work' | 'other';
  workName?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  country?: 'Brasil';
  zipCode?: string;
  isDefault?: boolean;
  notes?: string;
  _isSaved?: boolean;
}


export interface CustomerWork {
  workId: string;
  workName: string;
  addressIndex: number;
  startDate: string;
  expectedEndDate?: string;
  status: 'active' | 'paused' | 'completed';
  activeRentals: string[];
  notes?: string;
}

export type CustomerResponsibleRole = "financial" | "work" | "other";

export interface CustomerResponsible {
  _id?: string;
  name: string;
  phone?: string;
  role: CustomerResponsibleRole;
  workName?: string;
  notes?: string;
}

export interface Customer {
  _id: string;
  companyId: string;
  name: string;
  cpfCnpj?: string;
  validated?: {
    isValidated: boolean;
    validatedAt?: string;
    cpfName?: string;
    birthDate?: string;
    additionalInfo?: Record<string, any>;
  };
  email?: string;
  phone?: string;
  addresses?: CustomerAddress[];
  works?: CustomerWork[];
  responsibles?: CustomerResponsible[];
  notes?: string;
  isBlocked: boolean;
  blockReason?: string;
  isDeadDebt?: boolean;
  deadDebtAt?: string;
  deadDebtNote?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateCustomerData {
  name?: string;
  cpfCnpj?: string;
  validateDocument?: boolean;
  email?: string;
  phone?: string;
  responsibles?: CustomerResponsible[];
  notes?: string;
  isBlocked?: boolean;
}

export interface CustomerFilters {
  search?: string;
  isBlocked?: boolean;
  isDeadDebt?: boolean;
  page?: number;
  limit?: number;
}

export const EMPTY_CUSTOMERS: Customer[] = [];
