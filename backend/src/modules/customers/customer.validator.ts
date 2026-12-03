import { z } from "zod";

const customerBaseSchema = z.object({
  name: z.string().min(1, "Name is required").optional(),
  cpfCnpj: z.string().optional().nullable().or(z.literal("")),
  validateDocument: z.boolean().optional(),
  email: z.string().email("Invalid email").optional().or(z.literal("")),
  phone: z.string().optional(),
  responsibles: z
    .array(
      z.object({
        _id: z.preprocess((value) => {
          if (value == null || value === "") return undefined;
          if (typeof value === "string") return value;
          if (typeof value === "object" && value && "$oid" in value) {
            return String((value as { $oid: unknown }).$oid);
          }
          return String(value);
        }, z.string().optional()),
        name: z.string().min(1, "Nome do responsável é obrigatório"),
        phone: z.string().optional(),
        role: z
          .enum(["financial", "work", "other"])
          .or(z.string())
          .optional()
          .transform((value) => {
            if (value === "financial" || value === "work" || value === "other") {
              return value;
            }
            const normalized = String(value || "").trim().toLowerCase();
            if (normalized === "obra") return "work" as const;
            if (normalized === "financeiro") return "financial" as const;
            return "other" as const;
          }),
        workName: z.string().optional(),
        notes: z.string().optional(),
      }),
    )
    .optional(),
  addresses: z
    .array(
      z.object({
        addressName: z.string().optional(),
        type: z.enum(["main", "billing", "work", "other"]).optional().default("main"),
        street: z.string().optional(),
        number: z.string().optional(),
        complement: z.string().optional(),
        neighborhood: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        zipCode: z.string().optional(),
        country: z.string().optional(),
        isDefault: z.boolean().optional(),
        notes: z.string().optional(),
        _id: z.string().optional(),
      }),
    )
    .optional(),
  notes: z.string().optional(),
  isBlocked: z.boolean().optional(),
  isDeadDebt: z.boolean().optional(),
});

export const createCustomerSchema = customerBaseSchema.superRefine(
  (data, ctx) => {
    if (
      !data.validateDocument &&
      (!data.name || data.name.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["name"],
        message: "Name is required",
      });
    }
  },
);

/** Update aceita payload da tela sem derrubar o PUT por validação rígida. */
export const updateCustomerSchema = z
  .object({
    name: z.string().optional(),
    cpfCnpj: z.union([z.string(), z.null()]).optional(),
    email: z.union([z.string(), z.null()]).optional(),
    phone: z.union([z.string(), z.null()]).optional(),
    notes: z.union([z.string(), z.null()]).optional(),
    isBlocked: z.boolean().optional(),
    isDeadDebt: z.boolean().optional(),
    validateDocument: z.boolean().optional(),
    responsibles: z.array(z.record(z.any())).optional(),
    addresses: z.array(z.record(z.any())).optional(),
  })
  .partial();

export const validateCustomerDocumentSchema = z.object({
  cpfCnpj: z.string().optional().nullable().or(z.literal('')),
});
