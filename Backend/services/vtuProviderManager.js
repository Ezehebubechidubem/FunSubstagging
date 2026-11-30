"use strict";

const SERVICE_CAPABILITIES = Object.freeze({
  airtime: ["iacafe", "mysubwallet"],
  data: ["iacafe", "mysubwallet"],
  cable_tv: ["iacafe", "mysubwallet"],
  electricity: ["iacafe", "mysubwallet"],
  betting: ["iacafe", "mysubwallet"],
  // MySubWallet-only services are registered now so their provider assignment
  // is ready when the customer-facing pages and purchase routes are added.
  bulk_sms: ["mysubwallet"],
  airtime_to_cash: ["mysubwallet"],
  // MySubWallet's exam PIN API is not the same as FUNSUB's network recharge/ePIN product.
  recharge_pin: ["iacafe"],
  data_pin: ["iacafe"],
  exam_pin: ["iacafe"],
});

const SERVICE_LABELS = Object.freeze({
  airtime: "Airtime",
  data: "Data",
  cable_tv: "Cable TV",
  electricity: "Electricity",
  betting: "Betting",
  bulk_sms: "Bulk SMS",
  airtime_to_cash: "Airtime to Cash",
  recharge_pin: "Recharge PINs",
  data_pin: "Data PINs",
  exam_pin: "Exam / ePIN services",
});

function normalizeService(service) {
  const value = String(service || "").trim().toLowerCase().replace(/[ -]+/g, "_");
  if (["cable", "cabletv", "cable_tv"].includes(value)) return "cable_tv";
  if (["epin", "epins", "rechargepin"].includes(value)) return "recharge_pin";
  return value;
}

function createVtuProviderManager({ pool, iacafe, mysubwallet, debugLogger = null }) {
  if (!pool) throw new Error("VTU provider manager requires a database pool.");
  if (!iacafe) throw new Error("VTU provider manager requires the existing AICAF gateway.");
  if (!mysubwallet) throw new Error("VTU provider manager requires the MySubWallet gateway.");

  const gateways = { iacafe, mysubwallet };

  async function ensureSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS vtu_provider_settings (
        service_key TEXT PRIMARY KEY,
        provider_name TEXT NOT NULL DEFAULT 'iacafe',
        updated_by TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT vtu_provider_settings_provider_check
          CHECK (provider_name IN ('iacafe', 'mysubwallet'))
      )
    `);

    for (const serviceKey of Object.keys(SERVICE_CAPABILITIES)) {
      // Use the first actually supported provider as the initial provider.
      // This matters for MySubWallet-only services: they must not be seeded
      // with AICAF, which does not provide those products.
      const defaultProvider = SERVICE_CAPABILITIES[serviceKey][0] || "iacafe";
      await pool.query(
        `INSERT INTO vtu_provider_settings (service_key, provider_name)
         VALUES ($1, $2)
         ON CONFLICT (service_key) DO NOTHING`,
        [serviceKey, defaultProvider]
      );
    }
  }

  async function getProviderName(service) {
    const serviceKey = normalizeService(service);
    if (!SERVICE_CAPABILITIES[serviceKey]) {
      throw new Error(`Unsupported VTU service key: ${serviceKey}`);
    }

    const startedAt = Date.now();
    try {
      const result = await pool.query(
        `SELECT provider_name FROM vtu_provider_settings WHERE service_key = $1 LIMIT 1`,
        [serviceKey]
      );
      const providerName = result.rows[0]?.provider_name || SERVICE_CAPABILITIES[serviceKey][0] || "iacafe";
      if (!SERVICE_CAPABILITIES[serviceKey].includes(providerName)) {
        throw new Error(`Provider '${providerName}' is not supported for ${SERVICE_LABELS[serviceKey]}.`);
      }
      debugLogger?.log("provider.selection.read", {
        service: serviceKey,
        provider: providerName,
        source: result.rows[0] ? "database" : "service_default",
        durationMs: Date.now() - startedAt,
      });
      return providerName;
    } catch (error) {
      debugLogger?.logError("provider.selection.read_failed", error, {
        service: serviceKey,
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  function getGatewayByName(providerName) {
    const name = String(providerName || "iacafe").trim().toLowerCase();
    const gateway = gateways[name];
    if (!gateway) throw new Error(`Unknown VTU provider: ${name}`);
    if (typeof gateway.isConfigured === "function" && !gateway.isConfigured()) {
      const label = name === "mysubwallet" ? "MySubWallet" : "AICAFE";
      const required = name === "mysubwallet"
        ? "MYSUBWALLET_API_KEY"
        : "IACAFE_BASE_URL and IACAFE_API_KEY";
      const error = new Error(`${label} is not configured. Set ${required} on the backend host.`);
      error.code = `${name.toUpperCase()}_NOT_CONFIGURED`;
      throw error;
    }
    return gateway;
  }

  async function invoke(service, method, args = {}, providerName) {
    const serviceKey = normalizeService(service);
    const selectedProvider = providerName || await getProviderName(serviceKey);
    const startedAt = Date.now();
    debugLogger?.log("provider.operation.started", {
      service: serviceKey,
      provider: selectedProvider,
      operation: method,
    });

    try {
      if (!SERVICE_CAPABILITIES[serviceKey]?.includes(selectedProvider)) {
        throw new Error(`Provider '${selectedProvider}' is not allowed for ${SERVICE_LABELS[serviceKey] || serviceKey}.`);
      }
      const gateway = getGatewayByName(selectedProvider);
      if (typeof gateway[method] !== "function") {
        throw new Error(`${selectedProvider} does not implement ${method} for ${serviceKey}.`);
      }
      const result = await gateway[method](args);
      debugLogger?.log("provider.operation.succeeded", {
        service: serviceKey,
        provider: selectedProvider,
        operation: method,
        durationMs: Date.now() - startedAt,
        resultSummary: debugLogger.summarizePayload(result),
      });
      return result;
    } catch (error) {
      debugLogger?.logError("provider.operation.failed", error, {
        service: serviceKey,
        provider: selectedProvider,
        operation: method,
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  async function getProviderSettings() {
    const result = await pool.query(
      `SELECT service_key, provider_name, updated_at
       FROM vtu_provider_settings
       ORDER BY service_key`
    );
    const saved = new Map(result.rows.map((row) => [row.service_key, row]));
    return Object.keys(SERVICE_CAPABILITIES).map((serviceKey) => ({
      service: serviceKey,
      label: SERVICE_LABELS[serviceKey],
      providers: SERVICE_CAPABILITIES[serviceKey],
      provider: saved.get(serviceKey)?.provider_name || SERVICE_CAPABILITIES[serviceKey][0] || "iacafe",
      updatedAt: saved.get(serviceKey)?.updated_at || null,
    }));
  }

  async function setProvider(service, providerName, adminId) {
    const serviceKey = normalizeService(service);
    const normalizedProvider = String(providerName || "").trim().toLowerCase();
    const startedAt = Date.now();
    debugLogger?.log("provider.selection.change_requested", {
      service: serviceKey,
      provider: normalizedProvider,
    });

    try {
      const allowed = SERVICE_CAPABILITIES[serviceKey];
      if (!allowed) throw new Error(`Unsupported service: ${serviceKey}`);
      if (!allowed.includes(normalizedProvider)) {
        throw new Error(`${normalizedProvider} is not available for ${SERVICE_LABELS[serviceKey]}.`);
      }
      const previousProvider = await getProviderName(serviceKey);
      // Validate credentials before making a provider active in the service router.
      getGatewayByName(normalizedProvider);

      await pool.query(
        `INSERT INTO vtu_provider_settings (service_key, provider_name, updated_by, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (service_key) DO UPDATE
         SET provider_name = EXCLUDED.provider_name,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`,
        [serviceKey, normalizedProvider, adminId || null]
      );

      debugLogger?.log("provider.selection.changed", {
        service: serviceKey,
        previousProvider,
        provider: normalizedProvider,
        durationMs: Date.now() - startedAt,
      });
      return { service: serviceKey, provider: normalizedProvider };
    } catch (error) {
      debugLogger?.logError("provider.selection.change_failed", error, {
        service: serviceKey,
        provider: normalizedProvider,
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  function getProviderCapabilities() {
    return Object.keys(SERVICE_CAPABILITIES).map((serviceKey) => ({
      service: serviceKey,
      label: SERVICE_LABELS[serviceKey],
      providers: [...SERVICE_CAPABILITIES[serviceKey]],
    }));
  }

  return {
    ensureSchema,
    getProviderName,
    getGatewayByName,
    invoke,
    getProviderSettings,
    getProviderCapabilities,
    setProvider,
    capabilities: SERVICE_CAPABILITIES,
    labels: SERVICE_LABELS,
  };
}

module.exports = {
  createVtuProviderManager,
  SERVICE_CAPABILITIES,
  SERVICE_LABELS,
  normalizeService,
};
