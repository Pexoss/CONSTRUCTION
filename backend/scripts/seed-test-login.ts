/**
 * Cria empresa + usuário admin para o primeiro login local.
 *
 * Uso:
 *   npm run seed:test-login
 *
 * Login na tela:
 *   Código da empresa: TESTE
 *   E-mail:            admin@teste.local
 *   Senha:             teste123
 *
 * Idempotente: se já existir a empresa TESTE, só garante o usuário e os extras.
 */
import dotenv from "dotenv";
import path from "path";
import mongoose from "mongoose";
import { Company } from "../src/modules/companies/company.model";
import { User } from "../src/modules/users/user.model";
import { Customer } from "../src/modules/customers/customer.model";
import { Category } from "../src/modules/inventory/category.model";
import { UserRole } from "../src/shared/constants/roles";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const SEED = {
  company: {
    name: "Empresa Teste",
    email: "empresa@teste.local",
    phone: "11999999999",
    code: "TESTE",
    address: {
      street: "Rua de Teste",
      city: "São Paulo",
      state: "SP",
      zipCode: "01001000",
      country: "Brasil",
    },
  },
  user: {
    name: "Admin Teste",
    email: "admin@teste.local",
    password: "teste123",
  },
  customer: {
    name: "Cliente Teste",
    phone: "11988887777",
    email: "cliente@teste.local",
  },
  category: {
    name: "Equipamentos",
    description: "Categoria inicial para testes",
  },
};

const run = async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is required no .env do backend");
  }

  await mongoose.connect(uri);
  console.log("MongoDB conectado.");

  let company = await Company.findOne({ code: SEED.company.code });
  if (!company) {
    company = await Company.create({
      name: SEED.company.name,
      email: SEED.company.email,
      phone: SEED.company.phone,
      code: SEED.company.code,
      address: SEED.company.address,
      subscription: {
        plan: "basic",
        status: "active",
      },
      initialContractNumber: 1,
    });
    console.log(`Empresa criada: ${company.name} (${company._id})`);
  } else {
    company.subscription = {
      ...(company.subscription || {}),
      plan: company.subscription?.plan || "basic",
      status: "active",
    };
    await company.save();
    console.log(`Empresa já existia: ${company.name} (${company._id})`);
  }

  let user = await User.findOne({
    companyId: company._id,
    email: SEED.user.email,
  });
  if (!user) {
    user = await User.create({
      companyId: company._id,
      name: SEED.user.name,
      email: SEED.user.email,
      password: SEED.user.password,
      role: UserRole.ADMIN,
      isActive: true,
    });
    console.log(`Usuário criado: ${user.email} (${user._id})`);
  } else {
    user.name = SEED.user.name;
    user.role = UserRole.ADMIN;
    user.isActive = true;
    user.password = SEED.user.password;
    await user.save();
    console.log(`Usuário já existia e foi atualizado: ${user.email} (${user._id})`);
  }

  let customer = await Customer.findOne({
    companyId: company._id,
    email: SEED.customer.email,
  });
  if (!customer) {
    customer = await Customer.create({
      companyId: company._id,
      name: SEED.customer.name,
      email: SEED.customer.email,
      phone: SEED.customer.phone,
      isBlocked: false,
      addresses: [
        {
          addressName: "Obra teste",
          type: "work",
          street: "Rua da Obra",
          number: "100",
          neighborhood: "Centro",
          city: "São Paulo",
          state: "SP",
          zipCode: "01001000",
          isDefault: true,
        },
      ],
    });
    console.log(`Cliente de teste criado: ${customer.name} (${customer._id})`);
  } else {
    console.log(`Cliente de teste já existia: ${customer.name} (${customer._id})`);
  }

  let category = await Category.findOne({
    companyId: company._id,
    name: SEED.category.name,
  });
  if (!category) {
    category = await Category.create({
      companyId: company._id,
      name: SEED.category.name,
      description: SEED.category.description,
      isActive: true,
    });
    console.log(`Categoria criada: ${category.name} (${category._id})`);
  } else {
    console.log(`Categoria já existia: ${category.name} (${category._id})`);
  }

  console.log("\nPronto para login:");
  console.log(`  Código da empresa: ${SEED.company.code}`);
  console.log(`  E-mail:            ${SEED.user.email}`);
  console.log(`  Senha:             ${SEED.user.password}`);
};

run()
  .catch((error) => {
    console.error("Falha no seed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
