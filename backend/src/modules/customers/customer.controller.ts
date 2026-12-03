import { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { customerService } from "./customer.service";
import {
  createCustomerSchema,
  updateCustomerSchema,
  validateCustomerDocumentSchema,
} from "./customer.validator";
import { cpfCnpjService } from "../../shared/services/cpfcnpj.service";
import { Company } from "../companies/company.model";

export class CustomerController {
  private async getCompanyCpfCnpjConfig(companyId: string): Promise<{
    token: string | null;
    cpfPackageId?: string;
    cnpjPackageId?: string;
  }> {
    const company = await Company.findById(companyId).select(
      "cpfCnpjToken cpfCnpjCpfPackageId cpfCnpjCnpjPackageId",
    );
    return {
      token: company?.cpfCnpjToken?.trim() || null,
      cpfPackageId: company?.cpfCnpjCpfPackageId?.trim(),
      cnpjPackageId: company?.cpfCnpjCnpjPackageId?.trim(),
    };
  }
  /**
   * Create a new customer
   * POST /api/customers
   */
  async createCustomer(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const validatedData = createCustomerSchema.parse(req.body);
      const customer = await customerService.createCustomer(
        companyId,
        validatedData,
      );

      res.status(201).json({
        success: true,
        message: "Customer created successfully",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Get all customers with filters
   * GET /api/customers
   */
  async getCustomers(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const filters = {
        search: req.query.search as string,
        isBlocked:
          req.query.isBlocked === "true"
            ? true
            : req.query.isBlocked === "false"
              ? false
              : undefined,
        isDeadDebt:
          req.query.isDeadDebt === "true"
            ? true
            : req.query.isDeadDebt === "false"
              ? false
              : undefined,
        page: req.query.page ? parseInt(req.query.page as string) : 1,
        limit: req.query.limit ? parseInt(req.query.limit as string) : 20,
      };

      const result = await customerService.getCustomers(companyId, filters);

      res.json({
        success: true,
        data: result.customers,
        pagination: {
          total: result.total,
          page: result.page,
          limit: result.limit,
          totalPages: Math.ceil(result.total / result.limit),
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Get customer by ID
   * GET /api/customers/:id
   */
  async getCustomerById(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const customer = await customerService.getCustomerById(
        companyId,
        customerId,
      );

      if (!customer) {
        res.status(404).json({
          success: false,
          message: "Customer not found",
        });
        return;
      }

      res.json({
        success: true,
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/customers/:id/rental-financial-alerts
   * Pendências financeiras (cobranças vencidas; fechamentos vencidos sem cobrança/fatura) para decisão ao novo aluguel.
   */
  async getRentalFinancialAlerts(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      if (!mongoose.isValidObjectId(customerId)) {
        res.status(400).json({ success: false, message: "ID de cliente inválido" });
        return;
      }
      const data = await customerService.getFinancialAlertsForNewRental(
        companyId,
        customerId,
      );
      res.json({ success: true, data });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "";
      if (msg === "Customer not found") {
        res.status(404).json({ success: false, message: "Cliente não encontrado" });
        return;
      }
      next(error);
    }
  }

  /**
   * Update customer
   * PUT /api/customers/:id
   */
  async updateCustomer(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const parsed = updateCustomerSchema.safeParse(req.body);
      if (!parsed.success) {
        const first = parsed.error.errors[0];
        res.status(400).json({
          success: false,
          message:
            first?.message || "Dados inválidos para atualizar o cliente.",
          errors: parsed.error.errors.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        });
        return;
      }
      const { customer, warnings } = await customerService.updateCustomer(
        companyId,
        customerId,
        parsed.data,
      );

      if (!customer) {
        res.status(404).json({
          success: false,
          message: "Customer not found",
        });
        return;
      }

      res.json({
        success: true,
        message: "Customer updated successfully",
        data: customer,
        warnings,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Delete customer (soft delete by blocking)
   * DELETE /api/customers/:id
   */
  async deleteCustomer(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;

      await customerService.deleteCustomer(companyId, customerId);

      res.json({
        success: true,
        message: "Customer deleted successfully",
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Block/Unblock customer
   * PATCH /api/customers/:id/block
   */
  async toggleBlockCustomer(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const { isBlocked } = req.body;

      if (typeof isBlocked !== "boolean") {
        res.status(400).json({
          success: false,
          message: "isBlocked must be a boolean",
        });
        return;
      }

      const customer = await customerService.toggleBlockCustomer(
        companyId,
        customerId,
        isBlocked,
      );

      if (!customer) {
        res.status(404).json({
          success: false,
          message: "Customer not found",
        });
        return;
      }

      res.json({
        success: true,
        message: `Customer ${isBlocked ? "blocked" : "unblocked"} successfully`,
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Marcar / desmarcar dívida morta
   * PATCH /api/customers/:id/dead-debt
   */
  async toggleDeadDebtCustomer(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const { isDeadDebt } = req.body;

      if (typeof isDeadDebt !== "boolean") {
        res.status(400).json({
          success: false,
          message: "isDeadDebt must be a boolean",
        });
        return;
      }

      const customer = await customerService.toggleDeadDebtCustomer(
        companyId,
        customerId,
        isDeadDebt,
      );

      if (!customer) {
        res.status(404).json({
          success: false,
          message: "Customer not found",
        });
        return;
      }

      res.json({
        success: true,
        message: isDeadDebt
          ? "Cliente marcado como dívida morta"
          : "Marca de dívida morta removida",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Adicionar endereço ao cliente
   * POST /api/customers/:id/addresses
   */
  async addAddress(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const customer = await customerService.addAddress(
        companyId,
        customerId,
        req.body,
      );

      res.status(201).json({
        success: true,
        message: "Address added successfully",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Atualizar endereço do cliente
   * PUT /api/customers/:id/addresses/:index
   */
  async updateAddress(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const addressId = req.params.addressId; // antes era req.params.index
      const customer = await customerService.updateAddressById(
        companyId,
        customerId,
        addressId,
        req.body,
      );

      res.json({
        success: true,
        message: "Address updated successfully",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Remover endereço do cliente
   */
  async removeAddressById(req: Request, res: Response) {
    try {
      const { id: customerId, addressId } = req.params;
      const companyId = req.companyId!; // ou como você pega o tenant

      const customer = await customerService.removeAddressById(
        companyId,
        customerId,
        addressId,
      );

      res.json({ success: true, customer });
    } catch (error: any) {
      res.status(400).json({ success: false, message: error.message });
    }
  }

  /**
   * NOVO: Adicionar obra ao cliente
   * POST /api/customers/:id/works
   */
  async addWork(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const customer = await customerService.addWork(
        companyId,
        customerId,
        req.body,
      );

      res.status(201).json({
        success: true,
        message: "Work added successfully",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Atualizar obra do cliente
   * PUT /api/customers/:id/works/:workId
   */
  async updateWork(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const workId = req.params.workId;
      const customer = await customerService.updateWork(
        companyId,
        customerId,
        workId,
        req.body,
      );

      res.json({
        success: true,
        message: "Work updated successfully",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Remover obra do cliente
   * DELETE /api/customers/:id/works/:workId
   */
  async removeWork(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const workId = req.params.workId;
      const customer = await customerService.removeWork(
        companyId,
        customerId,
        workId,
      );

      res.json({
        success: true,
        message: "Work removed successfully",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Atualizar dados validados pela Receita
   * POST /api/customers/:id/validate
   */
  async updateValidatedData(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const customerId = req.params.id;
      const customer = await customerService.updateValidatedData(
        companyId,
        customerId,
        req.body,
      );

      res.json({
        success: true,
        message: "Validated data updated successfully",
        data: customer,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Validar CPF/CNPJ e retornar nome
   * POST /api/customers/validate-document
   */
  async validateDocument(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const config = await this.getCompanyCpfCnpjConfig(companyId);
      if (!config.token) {
        res.status(403).json({
          success: false,
          message: "CPF/CNPJ token is not configured for this company",
        });
        return;
      }

      // 1. O Zod faz o parse (ele aceita vir vazio porque está .optional())
      const { cpfCnpj } = validateCustomerDocumentSchema.parse(req.body);

      // 2. Criamos uma variável para o resultado
      let result = null;

      // 3. SÓ chama o lookup se o cpfCnpj existir e não for vazio
      if (cpfCnpj && cpfCnpj.trim().length > 0) {
        result = await cpfCnpjService.lookupName(cpfCnpj, config.token, {
          cpfPackageId: config.cpfPackageId,
          cnpjPackageId: config.cnpjPackageId,
        });
      }

      // 4. Se chegou aqui e o result for null, segue a vida (o CPF é nulo/vazio)
      res.json({
        success: true,
        data: {
          cpfCnpj: result?.cpfCnpj,
          documentType: result?.documentType,
          name: result?.name,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Consultar saldo do pacote CPF/CNPJ
   * GET /api/customers/validate-document/balance?cpfCnpj=...
   */
  async getDocumentBalance(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const config = await this.getCompanyCpfCnpjConfig(companyId);
      if (!config.token) {
        res.status(403).json({
          success: false,
          message: "CPF/CNPJ token is not configured for this company",
        });
        return;
      }

      const cpfCnpj = String(req.query.cpfCnpj || "");
      if (!cpfCnpj) {
        res.status(400).json({
          success: false,
          message: "cpfCnpj is required",
        });
        return;
      }

      const result = await cpfCnpjService.getBalanceByDocument(
        cpfCnpj,
        config.token,
        {
          cpfPackageId: config.cpfPackageId,
          cnpjPackageId: config.cnpjPackageId,
        },
      );

      res.json({
        success: true,
        data: {
          documentType: result.documentType,
          packageId: result.packageId,
          balance: result.balance,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * NOVO: Verifica se token CPF/CNPJ está configurado
   * GET /api/customers/validate-document/config
   */
  async getDocumentConfig(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const companyId = req.companyId!;
      const config = await this.getCompanyCpfCnpjConfig(companyId);

      res.json({
        success: true,
        data: {
          enabled: !!config.token,
          cpfPackageId: config.cpfPackageId,
          cnpjPackageId: config.cnpjPackageId,
        },
      });
    } catch (error) {
      next(error);
    }
  }
}

export const customerController = new CustomerController();
