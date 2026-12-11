"use strict";

const {
  SERVICE_CAPABILITIES,
  SERVICE_LABELS,
} = require("./vtuProviderManager");
const {
  applyAgentDiscount,
  normalizeServiceType,
} = require("../markup");

const DATA_BANDS = Object.freeze([
  { key: "0_500", label: "₦0 – ₦500", minAmount: 0, maxAmount: 500 },
  { key: "501_1000", label: "₦501 – ₦1,000", minAmount: 501, maxAmount: 1000 },
  { key: "1001_5000", label: "₦1,001 – ₦5,000", minAmount: 1001, maxAmount: 5000 },
  { key: "5001_20000", label: "₦5,001 – ₦20,000", minAmount: 5001, maxAmount: 20000 },
  { key: "20001_50000", label: "₦20,001 – ₦50,000", minAmount: 20001, maxAmount: 50000 },
  { key: "50001_150000", label: "₦50,001 – ₦150,000", minAmount: 50001, maxAmount: 150000 },
  { key: "150001_300000", label: "₦150,001 – ₦300,000", minAmount: 150001, maxAmount: 300000 },
  { key: "300001_ABOVE", label: "₦300,001 and above", minAmount: 300001, maxAmount: null },
]);

// maxAmountExclusive means a boundary such as ₦10,000 belongs to the next band.
const CABLE_BANDS = Object.freeze([
  { key: "1000_10000", label: "₦1,000 – below ₦10,000", minAmount: 1000, maxAmount: 10000, maxAmountExclusive: true },
  { key: "10000_20000", label: "₦10,000 – below ₦20,000", minAmount: 10000, maxAmount: 20000, maxAmountExclusive: true },
  { key: "20000_50000", label: "₦20,000 – below ₦50,000", minAmount: 20000, maxAmount: 50000, maxAmountExclusive: true },
  { key: "50000_100000", label: "₦50,000 – below ₦100,000", minAmount: 50000, maxAmount: 100000, maxAmountExclusive: true },
  { key: "100000_200000", label: "₦100,000 – below ₦200,000", minAmount: 100000, maxAmount: 200000, maxAmountExclusive: true },
  { key: "200000_500000", label: "₦200,000 – ₦500,000", minAmount: 200000, maxAmount: 500000 },
]);

const NETWORK_PROVIDERS = Object.freeze([
  { key: "mtn", label: "MTN" },
  { key: "glo", label: "Glo" },
  { key: "airtel", label: "Airtel" },
  { key: "9mobile", label: "9mobile / Etisalat" },
]);

const SERVICE_DEFINITIONS = Object.freeze({
  airtime: {
    label: "Airtime",
    mode: "flat",
    description: "One percentage per mobile network; the amount purchased does not change the percentage.",
    productProviders: NETWORK_PROVIDERS,
    bands: [{ key: "flat", label: "All amounts" }],
  },
  data: {
    label: "Data",
    mode: "tiered",
    description: "Independent price bands for each mobile network.",
    productProviders: NETWORK_PROVIDERS,
    bands: DATA_BANDS,
  },
  cable_tv: {
    label: "Cable TV",
    mode: "tiered",
    description: "Six price bands for DStv, GOtv, StarTimes and Showmax.",
    productProviders: [
      { key: "dstv", label: "DStv" },
      { key: "gotv", label: "GOtv" },
      { key: "startimes", label: "StarTimes" },
      { key: "showmax", label: "Showmax" },
    ],
    bands: CABLE_BANDS,
  },
  betting: {
    label: "Betting",
    mode: "flat",
    description: "One percentage for betting funding, regardless of the funding amount.",
    productProviders: [{ key: "*", label: "All betting platforms" }],
    bands: [{ key: "flat", label: "All amounts" }],
  },
  electricity: {
    label: "Electricity",
    mode: "flat",
    description: "One percentage for electricity purchases, regardless of the amount.",
    productProviders: [{ key: "*", label: "All electricity providers" }],
    bands: [{ key: "flat", label: "All amounts" }],
  },
  recharge_pin: {
    label: "Recharge PIN",
    mode: "flat",
    description: "One percentage per mobile network; no price bands.",
    productProviders: NETWORK_PROVIDERS,
    bands: [{ key: "flat", label: "All amounts" }],
  },
  data_pin: {
    label: "Data PIN",
    mode: "flat",
    description: "One percentage for Data PIN purchases.",
    productProviders: [{ key: "*", label: "All Data PIN services" }],
    bands: [{ key: "flat", label: "All amounts" }],
  },
  exam_pin: {
    label: "Exam PIN",
    mode: "flat",
    description: "One percentage for examination PIN purchases.",
    productProviders: [{ key: "*", label: "All Exam PIN services" }],
    bands: [{ key: "flat", label: "All amounts" }],
  },
  bulk_sms: {
    label: "Bulk SMS",
    mode: "flat",
    description: "One percentage for Bulk SMS purchases.",
    productProviders: [{ key: "*", label: "All Bulk SMS services" }],
    bands: [{ key: "flat", label: "All amounts" }],
  },
  airtime_to_cash: {
    label: "Airtime to Cash",
    mode: "flat",
    description: "One percentage for Airtime to Cash transactions.",
    productProviders: [{ key: "*", label: "All Airtime to Cash services" }],
    bands: [{ key: "flat", label: "All amounts" }],
  },
});

const CHECKOUT_ENABLED_SERVICES = new Set([
  "airtime",
  "data",
  "cable_tv",
  "betting",
  "electricity",
  "recharge_pin",
]);

const SERVICE_ENV_DEFAULTS = Object.freeze({
  airtime: { keys: ["AIRTIME_MARKUP_PERCENT"], fallback: 1 },
  data: { keys: ["DATA_MARKUP_PERCENT"], fallback: 1.5 },
  cable_tv: { keys: ["CABLE_TV_MARKUP_PERCENT"], fallback: null },
  electricity: { keys: ["ELECTRICITY_MARKUP_PERCENT"], fallback: null },
  betting: { keys: ["BETTING_MARKUP_PERCENT"], fallback: null },
  recharge_pin: { keys: ["RECHARGE_PIN_MARKUP_PERCENT"], fallback: null },
  data_pin: { keys: ["DATA_PIN_MARKUP_PERCENT"], fallback: null },
  exam_pin: { keys: ["EXAM_PIN_MARKUP_PERCENT"], fallback: null },
  bulk_sms: { keys: ["BULK_SMS_MARKUP_PERCENT"], fallback: null },
  airtime_to_cash: { keys: ["AIRTIME_TO_CASH_MARKUP_PERCENT"], fallback: null },
});

const LEGACY_DATA_BANDS = [
  { key: "0_500", min: 0, max: 500 },
  { key: "501_1000", min: 501, max: 1000 },
  { key: "1001_5000", min: 1001, max: 5000 },
  { key: "5001_20000", min: 5001, max: 20000 },
  { key: "20001_50000", min: 20001, max: 50000 },
  { key: "50001_150000", min: 50001, max: 150000 },
  { key: "150001_300000", min: 150001, max: 300000 },
  { key: "300001_ABOVE", min: 300001, max: Infinity },
];

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function firstEnvironmentNumber(keys, fallback) {
  for (const key of keys) {
    const raw = process.env[key];
    if (raw === undefined || raw === null || String(raw).trim() === "") continue;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) return Number(parsed.toFixed(2));
  }
  return Number(toNumber(fallback, toNumber(process.env.DEFAULT_MARKUP_PERCENT, 1)).toFixed(2));
}

function normalizeWalletProvider(value) {
  const normalized = String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (["mysubwallet", "mysub", "mywallet"].includes(normalized)) return "mysubwallet";
  if (["iacafe", "aicaf", "aicafe"].includes(normalized)) return "iacafe";
  return normalized;
}

function normalizeProductProvider(serviceType, value) {
  const service = normalizeServiceType(serviceType);
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "*";
  if (["etisalat", "ninemobile", "9mobile", "mobile"].includes(raw)) return "9mobile";
  if (service === "cable_tv") {
    if (raw.includes("dstv")) return "dstv";
    if (raw.includes("gotv")) return "gotv";
    if (raw.includes("startimes")) return "startimes";
    if (raw.includes("showmax")) return "showmax";
  }
  return raw.replace(/[\s-]+/g, "_");
}

function getProductProvidersForWallet(serviceType, walletProvider) {
  const service = normalizeServiceType(serviceType);
  const wallet = normalizeWalletProvider(walletProvider);
  const definition = SERVICE_DEFINITIONS[service];
  if (!definition) return [];
  if (service === "cable_tv" && wallet === "mysubwallet") {
    return definition.productProviders.filter((provider) => provider.key !== "showmax");
  }
  return definition.productProviders;
}

function getBandsForService(serviceType) {
  const definition = SERVICE_DEFINITIONS[normalizeServiceType(serviceType)];
  return definition ? definition.bands : [{ key: "flat", label: "All amounts" }];
}

function getBandForAmount(serviceType, amount) {
  const service = normalizeServiceType(serviceType);
  const bands = getBandsForService(service);
  if (!bands.length || bands[0].key === "flat") return bands[0] || { key: "flat" };

  const value = Math.max(0, toNumber(amount, 0));
  const match = bands.find((band) => {
    if (value < band.minAmount) return false;
    if (band.maxAmount === null || band.maxAmount === undefined) return true;
    return band.maxAmountExclusive ? value < band.maxAmount : value <= band.maxAmount;
  });

  // If a cable package is below the configured ₦1,000 starting point,
  // apply the first band. Above the ₦500,000 ceiling, retain the top band.
  if (!match && value < bands[0].minAmount) return bands[0];
  return match || bands[bands.length - 1];
}

function getRuleKey(serviceType, walletProvider, productProvider, bandKey) {
  return [
    normalizeServiceType(serviceType),
    normalizeWalletProvider(walletProvider),
    normalizeProductProvider(serviceType, productProvider),
    String(bandKey || "flat").trim().toLowerCase(),
  ].join("::");
}

function getServiceMarkupUiConfig() {
  return Object.entries(SERVICE_DEFINITIONS).map(([serviceType, definition]) => ({
    serviceType,
    label: definition.label || SERVICE_LABELS[serviceType] || serviceType,
    mode: definition.mode,
    description: definition.description,
    checkoutEnabled: CHECKOUT_ENABLED_SERVICES.has(serviceType),
    checkoutNote: CHECKOUT_ENABLED_SERVICES.has(serviceType)
      ? "Markup is applied by the active purchase route."
      : "This service is registered for configuration, but this project does not currently have an active purchase/debit route for it. The saved percentage will not affect customer charges until that checkout is implemented.",
    bands: definition.bands.map((band) => ({ ...band })),
    productProviders: definition.productProviders.map((provider) => ({ ...provider })),
    productProvidersByWallet: Object.fromEntries(
      (SERVICE_CAPABILITIES[serviceType] || []).map((walletProvider) => [
        walletProvider,
        getProductProvidersForWallet(serviceType, walletProvider).map((provider) => ({ ...provider })),
      ])
    ),
    walletProviders: [...(SERVICE_CAPABILITIES[serviceType] || [])],
  }));
}

function getDefaultServicePercent(serviceType) {
  const normalized = normalizeServiceType(serviceType);
  const config = SERVICE_ENV_DEFAULTS[normalized] || { keys: [], fallback: null };
  const defaultPercent = config.fallback === null
    ? toNumber(process.env.DEFAULT_MARKUP_PERCENT, 1)
    : config.fallback;
  return firstEnvironmentNumber(config.keys, defaultPercent);
}

function getLegacyBandKey(amount) {
  const value = Math.max(0, toNumber(amount, 0));
  return LEGACY_DATA_BANDS.find((band) => value >= band.min && value <= band.max)?.key || "300001_ABOVE";
}

function getSeedPercent(serviceType, productProvider, band) {
  const service = normalizeServiceType(serviceType);
  const product = normalizeProductProvider(service, productProvider);
  const providerPrefix = product === "9mobile" ? "9MOBILE" : product.toUpperCase();

  if (service === "data") {
    const legacyBandKey = band.key;
    const prefixes = product === "9mobile" ? ["9MOBILE", "MOBILE", "ETISALAT"] : [providerPrefix];
    const keys = [];
    for (const prefix of prefixes) keys.push(`${prefix}_DATA_MARKUP_${legacyBandKey}`);
    keys.push(`DATA_MARKUP_${legacyBandKey}`, "DATA_MARKUP_PERCENT");
    return firstEnvironmentNumber(keys, getDefaultServicePercent("data"));
  }

  if (service === "cable_tv") {
    // Map each new cable band's lower boundary to the old live band's
    // percentage. This preserves the value that applied at that boundary.
    const legacyBandKey = getLegacyBandKey(band.minAmount);
    return firstEnvironmentNumber([
      `${providerPrefix}_CABLE_MARKUP_${legacyBandKey}`,
      `CABLE_TV_MARKUP_${legacyBandKey}`,
      "CABLE_TV_MARKUP_PERCENT",
    ], getDefaultServicePercent("cable_tv"));
  }

  if (service === "airtime") {
    const networkKeys = product === "9mobile"
      ? ["9MOBILE_AIRTIME_MARKUP_PERCENT", "MOBILE_AIRTIME_MARKUP_PERCENT", "ETISALAT_AIRTIME_MARKUP_PERCENT"]
      : [`${providerPrefix}_AIRTIME_MARKUP_PERCENT`];
    return firstEnvironmentNumber([...networkKeys, "AIRTIME_MARKUP_PERCENT"], getDefaultServicePercent("airtime"));
  }

  if (service === "recharge_pin") {
    const networkKeys = product === "9mobile"
      ? ["9MOBILE_RECHARGE_PIN_MARKUP_PERCENT", "MOBILE_RECHARGE_PIN_MARKUP_PERCENT", "ETISALAT_RECHARGE_PIN_MARKUP_PERCENT"]
      : [`${providerPrefix}_RECHARGE_PIN_MARKUP_PERCENT`];
    return firstEnvironmentNumber([...networkKeys, "RECHARGE_PIN_MARKUP_PERCENT"], getDefaultServicePercent("recharge_pin"));
  }

  return getDefaultServicePercent(service);
}

async function ensureMarkupSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_markup_rules (
      rule_key TEXT PRIMARY KEY,
      service_type TEXT NOT NULL,
      wallet_provider TEXT NOT NULL CHECK (wallet_provider IN ('iacafe', 'mysubwallet')),
      product_provider TEXT NOT NULL DEFAULT '*',
      band_key TEXT NOT NULL DEFAULT 'flat',
      min_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      max_amount NUMERIC(14,2),
      max_amount_exclusive BOOLEAN NOT NULL DEFAULT FALSE,
      markup_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (service_type, wallet_provider, product_provider, band_key)
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_service_markup_rules_lookup
    ON service_markup_rules(service_type, wallet_provider, product_provider, band_key, is_active)
  `);
}

async function seedMarkupRules(pool) {
  const client = await pool.connect();
  let count = 0;
  try {
    await client.query("BEGIN");
    for (const [serviceType, definition] of Object.entries(SERVICE_DEFINITIONS)) {
      const walletProviders = SERVICE_CAPABILITIES[serviceType] || [];
      for (const walletProvider of walletProviders) {
        for (const product of getProductProvidersForWallet(serviceType, walletProvider)) {
          for (const band of definition.bands) {
            const ruleKey = getRuleKey(serviceType, walletProvider, product.key, band.key);
            const markupPercent = getSeedPercent(serviceType, product.key, band);
            const result = await client.query(
              `INSERT INTO service_markup_rules
                (rule_key, service_type, wallet_provider, product_provider, band_key,
                 min_amount, max_amount, max_amount_exclusive, markup_percent,
                 is_active, created_at, updated_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,NOW(),NOW())
               ON CONFLICT (rule_key) DO NOTHING
               RETURNING rule_key`,
              [
                ruleKey,
                serviceType,
                walletProvider,
                product.key,
                band.key,
                Number(band.minAmount || 0),
                band.maxAmount === null || band.maxAmount === undefined ? null : Number(band.maxAmount),
                Boolean(band.maxAmountExclusive),
                markupPercent,
              ]
            );
            count += result.rowCount || 0;
          }
        }
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    throw error;
  } finally {
    client.release();
  }
  return count;
}

async function getMarkupPercentFromDatabase(pool, serviceType, baseAmount, options = {}) {
  const service = normalizeServiceType(serviceType);
  const walletProvider = normalizeWalletProvider(options.walletProvider || options.providerSource || options.sourceProvider);
  const productProvider = normalizeProductProvider(
    service,
    options.productProvider || options.network || options.service_id || options.serviceId || options.provider
  );
  const band = getBandForAmount(service, baseAmount);
  const walletProviders = SERVICE_CAPABILITIES[service] || [];

  if (!walletProviders.includes(walletProvider)) {
    throw new Error(`Markup configuration is unavailable for ${service} through ${walletProvider || "the selected wallet"}.`);
  }

  let result = await pool.query(
    `SELECT markup_percent, is_active
     FROM service_markup_rules
     WHERE service_type = $1
       AND wallet_provider = $2
       AND product_provider = $3
       AND band_key = $4
     LIMIT 1`,
    [service, walletProvider, productProvider, band.key]
  );

  const allowedProductProviders = getProductProvidersForWallet(service, walletProvider);
  if (!allowedProductProviders.some((provider) => provider.key === productProvider)) {
    throw new Error(`${productProvider} is not available for ${service} through ${walletProvider}.`);
  }

  if (!result.rows[0] && productProvider !== "*") {
    result = await pool.query(
      `SELECT markup_percent, is_active
       FROM service_markup_rules
       WHERE service_type = $1
         AND wallet_provider = $2
         AND product_provider = '*'
         AND band_key = $3
       LIMIT 1`,
      [service, walletProvider, band.key]
    );
  }

  if (!result.rows[0]) {
    throw new Error(`No markup rule is configured for ${service} (${walletProvider}, ${productProvider}, ${band.key}).`);
  }

  return result.rows[0].is_active === false
    ? 0
    : Number(toNumber(result.rows[0].markup_percent, 0).toFixed(2));
}

async function buildRolePricingFromDatabase(pool, serviceType, baseAmount, role, options = {}) {
  const service = normalizeServiceType(serviceType);
  const basePrice = toNumber(baseAmount, 0);
  const markupPercent = await getMarkupPercentFromDatabase(pool, service, basePrice, options);
  const markupFee = (basePrice * markupPercent) / 100;
  const finalPriceBeforeAgentDiscount = basePrice + markupFee;
  const basePricing = {
    basePrice,
    markupFee,
    finalPrice: finalPriceBeforeAgentDiscount,
  };
  const roleDiscount = applyAgentDiscount(basePricing, service, role);

  return {
    serviceType: service,
    basePrice: Number(basePrice.toFixed(2)),
    markupPercent: Number(markupPercent.toFixed(2)),
    markupFee: Number(markupFee.toFixed(2)),
    finalPriceBeforeAgentDiscount: Number(finalPriceBeforeAgentDiscount.toFixed(2)),
    agentDiscountPercent: Number(roleDiscount.discountPercent.toFixed(2)),
    agentDiscountAmount: Number(roleDiscount.discountAmount.toFixed(2)),
    finalPrice: Number(roleDiscount.finalPrice.toFixed(2)),
  };
}

function validateMarkupRule(input) {
  const serviceType = normalizeServiceType(input?.serviceType || input?.service_type);
  const definition = SERVICE_DEFINITIONS[serviceType];
  if (!definition) throw new Error("Unsupported markup service.");

  const walletProvider = normalizeWalletProvider(input?.walletProvider || input?.wallet_provider);
  if (!(SERVICE_CAPABILITIES[serviceType] || []).includes(walletProvider)) {
    throw new Error(`${walletProvider || "Selected wallet"} is not available for ${definition.label}.`);
  }

  const productProvider = normalizeProductProvider(
    serviceType,
    input?.productProvider || input?.product_provider || "*"
  );
  if (!getProductProvidersForWallet(serviceType, walletProvider).some((provider) => provider.key === productProvider)) {
    throw new Error(`Unsupported ${definition.label} provider: ${productProvider} for ${walletProvider}.`);
  }

  const requestedBandKey = String(input?.bandKey || input?.band_key || "flat").trim();
  // Keys such as 300001_ABOVE are intentionally uppercase in the existing
  // data-band configuration. Normalize for comparison, but preserve the
  // canonical configured key for database lookups and stored band_key values.
  const band = definition.bands.find(
    (item) => String(item.key).trim().toLowerCase() === requestedBandKey.toLowerCase()
  );
  if (!band) throw new Error(`Unsupported price band for ${definition.label}: ${requestedBandKey || "(empty)"}.`);
  const bandKey = band.key;

  const markupPercent = Number(input?.markupPercent ?? input?.markup_percent);
  if (!Number.isFinite(markupPercent) || markupPercent < 0 || markupPercent > 100) {
    throw new Error("Markup percentage must be between 0 and 100.");
  }

  return {
    ruleKey: getRuleKey(serviceType, walletProvider, productProvider, bandKey),
    serviceType,
    walletProvider,
    productProvider,
    bandKey,
    minAmount: Number(band.minAmount || 0),
    maxAmount: band.maxAmount === null || band.maxAmount === undefined ? null : Number(band.maxAmount),
    maxAmountExclusive: Boolean(band.maxAmountExclusive),
    markupPercent: Number(markupPercent.toFixed(2)),
    isActive: input?.isActive !== false && input?.is_active !== false,
  };
}

module.exports = {
  DATA_BANDS,
  CABLE_BANDS,
  NETWORK_PROVIDERS,
  SERVICE_DEFINITIONS,
  CHECKOUT_ENABLED_SERVICES,
  getServiceMarkupUiConfig,
  getProductProvidersForWallet,
  getBandForAmount,
  getRuleKey,
  ensureMarkupSchema,
  seedMarkupRules,
  getMarkupPercentFromDatabase,
  buildRolePricingFromDatabase,
  validateMarkupRule,
};
