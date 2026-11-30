"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createVtuProviderManager } = require("../services/vtuProviderManager");

function createFakePool() {
  const settings = new Map();
  return {
    settings,
    async query(sql, values = []) {
      const statement = String(sql).replace(/\s+/g, " ").trim().toUpperCase();
      if (statement.startsWith("CREATE TABLE")) return { rows: [] };
      if (statement.startsWith("INSERT INTO VTU_PROVIDER_SETTINGS")) {
        const [service, provider, adminId] = values;
        if (statement.includes("ON CONFLICT")) {
          settings.set(service, { service_key: service, provider_name: provider, updated_by: adminId || null });
        } else if (!settings.has(service)) {
          settings.set(service, { service_key: service, provider_name: provider, updated_by: null });
        }
        return { rows: [] };
      }
      if (statement.startsWith("SELECT PROVIDER_NAME FROM VTU_PROVIDER_SETTINGS")) {
        const row = settings.get(values[0]);
        return { rows: row ? [{ provider_name: row.provider_name }] : [] };
      }
      if (statement.startsWith("SELECT SERVICE_KEY, PROVIDER_NAME, UPDATED_AT FROM VTU_PROVIDER_SETTINGS")) {
        return { rows: [...settings.values()] };
      }
      throw new Error(`Unexpected SQL in test: ${statement}`);
    },
  };
}

function createGateway(name, configured = true) {
  return {
    name,
    isConfigured: () => configured,
    calls: [],
    async buyData(payload) { this.calls.push(["buyData", payload]); return { provider: name }; },
    async getVariations(payload) { this.calls.push(["getVariations", payload]); return { provider: name, plans: [{ id: `${name}-plan` }] }; },
    async getBudgetPlans(payload) { this.calls.push(["getBudgetPlans", payload]); return { provider: name, plans: [{ id: `${name}-budget-plan` }] }; },
    async getCablePlans(payload) { this.calls.push(["getCablePlans", payload]); return { provider: name, plans: [] }; },
    async verifyElectricityCustomer(payload) { this.calls.push(["verifyElectricityCustomer", payload]); return { provider: name, verified: true }; },
    async getProviders(payload) { this.calls.push(["getProviders", payload]); return { provider: name, data: {} }; },
    async buyAirtime(payload) { this.calls.push(["buyAirtime", payload]); return { provider: name }; },
  };
}

test("existing dual-provider services default to AICAF and provider-only services use their sole provider", async () => {
  const pool = createFakePool();
  const manager = createVtuProviderManager({
    pool,
    iacafe: createGateway("iacafe"),
    mysubwallet: createGateway("mysubwallet"),
  });
  await manager.ensureSchema();
  assert.equal(await manager.getProviderName("airtime"), "iacafe");
  assert.equal(await manager.getProviderName("data"), "iacafe");
  assert.equal(await manager.getProviderName("betting"), "iacafe");
  assert.equal(await manager.getProviderName("bulk_sms"), "mysubwallet");
  assert.equal(await manager.getProviderName("airtime_to_cash"), "mysubwallet");
});

test("changing one service does not change other services", async () => {
  const pool = createFakePool();
  const iacafe = createGateway("iacafe");
  const mysubwallet = createGateway("mysubwallet");
  const manager = createVtuProviderManager({ pool, iacafe, mysubwallet });
  await manager.ensureSchema();

  await manager.setProvider("data", "mysubwallet", "admin-test");
  assert.equal(await manager.getProviderName("data"), "mysubwallet");
  assert.equal(await manager.getProviderName("airtime"), "iacafe");

  const result = await manager.invoke("data", "buyData", { test: true });
  assert.equal(result.provider, "mysubwallet");
  assert.equal(mysubwallet.calls.length, 1);
  assert.equal(iacafe.calls.length, 0);
});

test("unsupported services cannot be switched to MySubWallet", async () => {
  const manager = createVtuProviderManager({
    pool: createFakePool(),
    iacafe: createGateway("iacafe"),
    mysubwallet: createGateway("mysubwallet"),
  });
  await manager.ensureSchema();
  await assert.rejects(
    manager.setProvider("recharge_pin", "mysubwallet", "admin-test"),
    /not available/
  );
});

test("MySubWallet-only services cannot be assigned to AICAF", async () => {
  const manager = createVtuProviderManager({
    pool: createFakePool(),
    iacafe: createGateway("iacafe"),
    mysubwallet: createGateway("mysubwallet"),
  });
  await manager.ensureSchema();
  await assert.rejects(
    manager.setProvider("bulk_sms", "iacafe", "admin-test"),
    /not available/
  );
  await assert.rejects(
    manager.setProvider("airtime_to_cash", "iacafe", "admin-test"),
    /not available/
  );
});

test("MySubWallet cannot be activated when its API key is missing", async () => {
  const manager = createVtuProviderManager({
    pool: createFakePool(),
    iacafe: createGateway("iacafe"),
    mysubwallet: createGateway("mysubwallet", false),
  });
  await manager.ensureSchema();
  await assert.rejects(
    manager.setProvider("airtime", "mysubwallet", "admin-test"),
    /not configured/
  );
});


test("AICAF data catalogues route to Budget Data and MySubWallet uses its own data catalogue", async () => {
  const pool = createFakePool();
  const iacafe = createGateway("iacafe");
  const mysubwallet = createGateway("mysubwallet");
  const manager = createVtuProviderManager({ pool, iacafe, mysubwallet });
  await manager.ensureSchema();

  let result = await manager.invoke("data", "getBudgetPlans", { network_id: 1 });
  assert.equal(result.provider, "iacafe");
  assert.equal(iacafe.calls.at(-1)[0], "getBudgetPlans");
  assert.deepEqual(iacafe.calls.at(-1)[1], { network_id: 1 });

  await manager.setProvider("data", "mysubwallet", "admin-test");
  result = await manager.invoke("data", "getVariations", { product: "data", service_id: "mtn" });
  assert.equal(result.provider, "mysubwallet");
  assert.equal(mysubwallet.calls.at(-1)[0], "getVariations");

  await manager.setProvider("data", "iacafe", "admin-test");
  result = await manager.invoke("data", "getBudgetPlans", { network_id: 4 });
  assert.equal(result.provider, "iacafe");
  assert.deepEqual(iacafe.calls.at(-1)[1], { network_id: 4 });
});

test("all shared VTU service routes can switch both ways without changing the other services", async () => {
  const pool = createFakePool();
  const iacafe = createGateway("iacafe");
  const mysubwallet = createGateway("mysubwallet");
  const manager = createVtuProviderManager({ pool, iacafe, mysubwallet });
  await manager.ensureSchema();

  const routes = [
    { service: "airtime", method: "buyAirtime" },
    { service: "data", method: "buyData" },
    { service: "cable_tv", method: "getCablePlans" },
    { service: "electricity", method: "verifyElectricityCustomer" },
    { service: "betting", method: "getProviders" },
  ];

  for (const route of routes) {
    await manager.setProvider(route.service, "mysubwallet", "admin-test");
    const myResult = await manager.invoke(route.service, route.method, { service_id: "mtn" });
    assert.equal(myResult.provider, "mysubwallet", `${route.service} should use MySubWallet`);

    await manager.setProvider(route.service, "iacafe", "admin-test");
    const aiResult = await manager.invoke(route.service, route.method, { service_id: "mtn" });
    assert.equal(aiResult.provider, "iacafe", `${route.service} should use AICAF`);
  }
});
