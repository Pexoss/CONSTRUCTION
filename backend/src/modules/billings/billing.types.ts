import { Document } from 'mongoose';
import mongoose from 'mongoose';
import { FinancialGovernance, FinancialPaymentEntry, FinancialStage } from '../financial/financial.types';

export type BillingStatus = 'draft' | 'pending_approval' | 'approved' | 'paid' | 'cancelled';
export type RentalType = 'daily' | 'weekly' | 'biweekly' | 'monthly';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

// Interface para itens do fechamento
export interface IBillingItem {
  itemId: mongoose.Types.ObjectId;
  unitId?: string; // Para itens unitários
  rentalLineKey?: string; // Identifica a linha original do contrato (evita colisão com itemId repetido)
  quantity: number;
  unitPrice: number;
  periodsCharged: number; // Quantos períodos foram cobrados
  subtotal: number;
}

// Interface para serviços do fechamento
export interface IBillingService {
  description: string;
  /** Ex.: "frete" — opcional em documentos antigos. */
  category?: string;
  price: number;
  quantity: number;
  subtotal: number;
}

// Interface para cálculo do período
export interface IBillingCalculation {
  baseRate: number;
  periodsCompleted: number; // Quantos períodos completos
  extraDays: number; // Dias excedentes
  chargeExtraPeriod: boolean; // Se cobra período completo por excedente
  baseAmount: number;
  servicesAmount: number;
  subtotal: number;
  discount: number;
  discountReason?: string;
  /** Acréscimo manual (ex.: danos na devolução) — somado ao total após desconto. */
  additionalAmount?: number;
  additionalAmountReason?: string;
  total: number;
}

// Interface para desconto de entrega antecipada
export interface IBillingEarlyReturn {
  isEarly: boolean;
  daysSaved: number;
  discountApplied: number;
  approvedBy?: mongoose.Types.ObjectId;
}

export interface IBilling extends Document {
  companyId: mongoose.Types.ObjectId;
  /** Ausente em fechamento de serviço avulso (sem aluguel). */
  rentalId?: mongoose.Types.ObjectId;
  customerId: mongoose.Types.ObjectId;
  
  billingNumber: string; // Ex: "FCH-2025-0001"
  billingDate: Date;
  periodStart: Date;
  periodEnd: Date;
  
  rentalType: RentalType;

  /**
   * proporcional = tarifa período proporcional aos dias corridos no intervalo
   * (evita diária isolada em trechos incompletos; usado em fechamentos por devolução).
   */
  intervalChargeMode?: 'floored' | 'proportional';
  
  // Cálculo do período
  calculation: IBillingCalculation;
  
  // Desconto para entrega antecipada
  earlyReturn?: IBillingEarlyReturn;
  
  items: IBillingItem[];
  services: IBillingService[];
  
  status: BillingStatus;
  financialStage?: FinancialStage;
  governance?: FinancialGovernance;
  chargeId?: mongoose.Types.ObjectId;
  invoiceId?: mongoose.Types.ObjectId;
  outstandingAmount?: number;
  paymentHistory?: FinancialPaymentEntry[];
  
  // Aprovações
  approvalRequired: boolean;
  requestedBy: mongoose.Types.ObjectId;
  approvedBy?: mongoose.Types.ObjectId;
  approvalDate?: Date;
  approvalNotes?: string;
  
  paymentDate?: Date;
  paymentMethod?: string;
  
  notes?: string;
  isDeadDebt?: boolean;
  deadDebtAt?: Date;
  deadDebtNote?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
