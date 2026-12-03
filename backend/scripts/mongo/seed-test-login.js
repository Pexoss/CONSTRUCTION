/**
 * Seed direto no MongoDB (mongosh / Compass) para o primeiro login.
 *
 * Cria:
 *   - empresa TESTE (assinatura ativa)
 *   - usuário admin  admin@teste.local / teste123
 *   - cliente de teste
 *   - categoria Equipamentos
 *
 * Compass: cole este arquivo no mongosh e execute.
 * Terminal:
 *   mongosh "MONGODB_URI" --file scripts/mongo/seed-test-login.js
 *
 * Hash bcrypt da senha teste123 (10 rounds).
 */
const PASSWORD_HASH =
  "$2a$10$9gx.1wooBjBPxXg3HV3B/eH4As72YjE9QM4TsN478o4qZj/7yFfhS";

const now = new Date();

let company = db.companies.findOne({ code: "TESTE" });
if (!company) {
  const inserted = db.companies.insertOne({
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
    subscription: {
      plan: "basic",
      status: "active",
    },
    invoiceIssuers: [],
    initialContractNumber: 1,
    createdAt: now,
    updatedAt: now,
  });
  company = db.companies.findOne({ _id: inserted.insertedId });
  print("Empresa criada: " + company._id);
} else {
  db.companies.updateOne(
    { _id: company._id },
    { $set: { "subscription.status": "active", updatedAt: now } }
  );
  print("Empresa já existia: " + company._id);
}

let user = db.users.findOne({
  companyId: company._id,
  email: "admin@teste.local",
});
if (!user) {
  const inserted = db.users.insertOne({
    companyId: company._id,
    name: "Admin Teste",
    email: "admin@teste.local",
    password: PASSWORD_HASH,
    role: "admin",
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  user = db.users.findOne({ _id: inserted.insertedId });
  print("Usuário criado: " + user._id);
} else {
  db.users.updateOne(
    { _id: user._id },
    {
      $set: {
        name: "Admin Teste",
        password: PASSWORD_HASH,
        role: "admin",
        isActive: true,
        updatedAt: now,
      },
    }
  );
  print("Usuário já existia e foi atualizado: " + user._id);
}

let customer = db.customers.findOne({
  companyId: company._id,
  email: "cliente@teste.local",
});
if (!customer) {
  const inserted = db.customers.insertOne({
    companyId: company._id,
    name: "Cliente Teste",
    email: "cliente@teste.local",
    phone: "11988887777",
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
    createdAt: now,
    updatedAt: now,
  });
  print("Cliente criado: " + inserted.insertedId);
} else {
  print("Cliente já existia: " + customer._id);
}

let category = db.categories.findOne({
  companyId: company._id,
  name: "Equipamentos",
});
if (!category) {
  const inserted = db.categories.insertOne({
    companyId: company._id,
    name: "Equipamentos",
    description: "Categoria inicial para testes",
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  print("Categoria criada: " + inserted.insertedId);
} else {
  print("Categoria já existia: " + category._id);
}

print("");
print("Pronto para login:");
print("  Código da empresa: TESTE");
print("  E-mail:            admin@teste.local");
print("  Senha:             teste123");
