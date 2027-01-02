require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { createAgentRouter } = require("./agent");
const createEpinRoutes = require("./routes/epinRoutes");
const { createAdminRouter } = require("./admin");
const { createIacafeGateway } = require("./services/vtuGateway");
const { createMySubWalletGateway } = require("./services/mySubWalletGateway");
const { createVtuProviderManager } = require("./services/vtuProviderManager");
const { createProviderDebugLogger, redactText } = require("./services/providerDebugLogger");
const { extractProviderArray } = require("./services/providerResponseParser");
const { loadDataPlansForProvider } = require("./services/dataPlanProviderRouter");
const {
  ensureMarkupSchema,
  seedMarkupRules,
  buildRolePricingFromDatabase,
} = require("./services/markupConfig");
const createReferralModule =
  require("./fera");
const { normalizeBettingServiceId } = require('./markup');

const app = express();
const providerDebugLogger = createProviderDebugLogger();
app.disable("x-powered-by");
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;

const envNumber = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

function safeProviderOrigin(value) {
  try {
    return new URL(String(value || "")).origin;
  } catch (_) {
    return null;
  }
}

function safeProviderErrorSummary(err) {
  const body = err?.response?.data || {};
  return {
    message: redactText(err?.message || "Provider request failed", 240),
    status: Number(err?.response?.status || 0) || null,
    code: redactText(err?.code || "", 80) || null,
    providerCode: redactText(body?.error?.code || body?.code || "", 100) || null,
    providerMessage: redactText(body?.error?.message || body?.message || "", 240) || null,
  };
}

const iacafe = createIacafeGateway({
  baseURL: process.env.IACAFE_BASE_URL,
  apiKey: process.env.IACAFE_API_KEY,
  authType: process.env.IACAFE_AUTH_TYPE || "bearer",
  debugLogger: providerDebugLogger,
});

const cloudinary =
  require("cloudinary").v2;

cloudinary.config({
  cloud_name:
    process.env.CLOUDINARY_CLOUD_NAME,

  api_key:
    process.env.CLOUDINARY_API_KEY,

  api_secret:
    process.env.CLOUDINARY_API_SECRET
});
const JWT_SECRET = process.env.JWT_SECRET || 'change_this_secret';
const FRONTEND_URL = process.env.FRONTEND_URL || '*';
const FLW_SECRET_KEY = process.env.FLW_SECRET_KEY;
const FLW_BASE_URL = String(process.env.FLW_BASE_URL || 'https://api.flutterwave.com/v3').replace(/\/$/, '');
const FLW_WEBHOOK_HASH = process.env.FLW_WEBHOOK_HASH;
const FLW_ACCOUNT_TYPE = String(process.env.FLW_ACCOUNT_TYPE || 'dynamic').toLowerCase();
const FLW_VA_EXPIRY = Number(process.env.FLW_VA_EXPIRY || 3600);

const pendingRequeryTimers = new Map();
const flutterwaveFundingRequeryAt = new Map();
const FLW_FUNDING_REQUERY_INTERVAL_MS = Math.max(
  10000,
  Number(process.env.FLW_FUNDING_REQUERY_INTERVAL_MS || 15000)
);
const ICAFE_REQUERY_DELAY_MS = Number(process.env.ICAFE_REQUERY_DELAY_MS || 15000);
const ICAFE_REQUERY_MAX_ATTEMPTS = Number(process.env.ICAFE_REQUERY_MAX_ATTEMPTS || 6);
const USER_JWT_EXPIRES_IN =
  process.env.USER_JWT_EXPIRES_IN || "15m";

const FLW_CUSTOMER_URL = String(
  process.env.FLW_CUSTOMER_URL || `${FLW_BASE_URL}/customers`
).trim();

const SUCCESS_STATUSES = new Set([
  'successful',
  'succeeded',
  'success',
  'completed',
  'complete',
  'paid',
  'ok'
]);

const FLW_VA_URL = String(
  process.env.FLW_VA_URL || `${FLW_BASE_URL}/virtual-account-numbers`
).trim();


const ADMIN_API_KEY = process.env.ADMIN_API_KEY || '';
const FLW_WALLET_FEE_PERCENT = envNumber(process.env.FLW_WALLET_FEE_PERCENT, 0);

const UPLOAD_ROOT = path.join(__dirname, 'uploads');
const AVATAR_DIR = path.join(UPLOAD_ROOT, 'avatars');
const KYC_DIR = path.join(UPLOAD_ROOT, 'kyc');

for (const dir of [UPLOAD_ROOT, AVATAR_DIR, KYC_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      connectSrc: ["'self'", "https:"],
      fontSrc: ["'self'", "data:", "https:"],
      mediaSrc: ["'self'", "data:", "blob:", "https:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'self'"],
    }
  }
}));
app.use(cors({
  origin: FRONTEND_URL === "*" ? true : FRONTEND_URL,
  credentials: true,
  exposedHeaders: ["X-FUNSUB-Request-ID"],
}));
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(UPLOAD_ROOT));



app.use(express.json({
  limit: '15mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  }
}));

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: envNumber(process.env.RATE_LIMIT_MAX, 300),
    skip: (req) => !String(req.path || "").startsWith("/api/"),
    standardHeaders: true,
    legacyHeaders: false
  })
);

// Trace provider switching, service catalogue requests and VTU purchases.
// Only metadata is logged; credentials, tokens, PINs and customer input are excluded.
app.use(providerDebugLogger.requestMiddleware);

// Use the same DATABASE_URL environment variable as the original live FUNSUB backend.
// Keep all provider credentials in the backend host environment; never place them in frontend files.
const DATABASE_CONNECTION_STRING = process.env.DATABASE_URL;
if (!DATABASE_CONNECTION_STRING) {
  throw new Error("DATABASE_URL is required. Configure the PostgreSQL connection on your backend host.");
}

const pool = new Pool({
  connectionString: DATABASE_CONNECTION_STRING,
  ssl: { rejectUnauthorized: false }
});

const mySubWallet = createMySubWalletGateway({
  apiKey: process.env.MYSUBWALLET_API_KEY,
  baseURL: process.env.MYSUBWALLET_BASE_URL || "https://api.mysubwallet.ng/api",
  timeout: envNumber(process.env.MYSUBWALLET_TIMEOUT_MS, 30000),
  debugLogger: providerDebugLogger,
});

const vtuProviderManager = createVtuProviderManager({
  pool,
  iacafe,
  mysubwallet: mySubWallet,
  debugLogger: providerDebugLogger,
});
const referralModule =
  createReferralModule({
    pool,
    requireAuth,
    respondOk,
    respondError
  });

const referralRouter =
  referralModule.router;
const uid = (prefix = '') => `${prefix}${crypto.randomUUID().replace(/-/g, '')}`;
const normalizeEmail = (v) => String(v || '').trim().toLowerCase();
const normalizePhone = (v) => String(v || '').replace(/\D/g, '');
const toNumber = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const kycSelfieUpload =
  multer({
    storage:
      multer.memoryStorage(),

    limits: {
      fileSize:
        5 * 1024 * 1024
    },

    fileFilter:
      (req, file, cb) => {

        const allowed =
          [
            "image/jpeg",
            "image/jpg",
            "image/png",
            "image/webp"
          ];

        if (
          allowed.includes(
            file.mimetype
          )
        ) {

          return cb(
            null,
            true
          );

        }

        return cb(
          new Error(
            "Only JPG, PNG or WEBP selfie images are allowed."
          )
        );
      }
  });

app.use(
  "/api/agent",
  createAgentRouter({
    pool,
    requireAuth,
    respondOk,
    respondError,
    uid,
    addNotification,
    verifyFundPin
  })
);
app.use(
  "/api/pins",
  createEpinRoutes({
    pool,
    requireAuth,
    respondOk,
    respondError,
  })
);

app.use(
  referralRouter
);

function signToken(payload) {
  return jwt.sign(
    payload,
    JWT_SECRET,
    {
      expiresIn: USER_JWT_EXPIRES_IN
    }
  );
}

function authHeader(req) {
  const h = req.headers.authorization || '';
  if (!h) return null;
  if (h.startsWith('Bearer ')) return h.slice(7);
  return h;
}

function respondOk(res, data = {}, message = 'OK') {
  return res.json({ success: true, message, ...data });
}

function respondError(res, status, message) {
  return res.status(status).json({ success: false, message });
}
function normalizeStatusValue(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeMeta(meta) {
  if (!meta) return {};

  if (typeof meta === "object" && !Array.isArray(meta)) {
    return meta;
  }

  if (typeof meta === "string") {
    try {
      const parsed = JSON.parse(meta);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return { rawMeta: meta };
    }
  }

  return {};
}



function clearPendingRequery(requestId) {
  if (!requestId) return;

  const timer = pendingRequeryTimers.get(requestId);
  if (timer) clearTimeout(timer);
  pendingRequeryTimers.delete(requestId);
}
async function reverseAndRefund(txRow, userId, amount, reason, extraMeta = {}) {
  if (!txRow?.id) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const txCheck = await client.query(
      `SELECT status, meta
       FROM transactions
       WHERE id = $1
       FOR UPDATE`,
      [txRow.id]
    );

    if (!txCheck.rows.length) {
      await client.query("ROLLBACK");
      return;
    }

    const currentStatus = String(txCheck.rows[0].status || "").toLowerCase();
    if (currentStatus !== "pending") {
      await client.query("ROLLBACK");
      return;
    }

    const currentMeta = normalizeMeta(txCheck.rows[0].meta);
    const mergedMeta = mergeMeta(currentMeta, {
      reverseReason: reason,
      ...extraMeta,
      updatedAt: new Date().toISOString(),
    });

    await client.query(
      `UPDATE wallets
       SET balance = balance + $2,
           updated_at = NOW()
       WHERE user_id = $1`,
      [userId, amount]
    );

    await client.query(
      `UPDATE transactions
       SET status = 'reversed',
           description = $2,
           meta = $3
       WHERE id = $1`,
      [txRow.id, reason, JSON.stringify(mergedMeta)]
    );

    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}
async function verifyFundPin(userId, fundPin) {
  if (!fundPin) return false;

  const result = await query(
    `SELECT fund_pin_hash
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [userId]
  );

  const user = result.rows[0];
  if (!user?.fund_pin_hash) return false;

  return bcrypt.compare(String(fundPin), user.fund_pin_hash);
}
const {
  router: adminRouter,
  ensureAdminSchema
} = createAdminRouter({
  pool,
  jwt,
  bcrypt,
  JWT_SECRET,
  ADMIN_API_KEY,
  uid,
  normalizeEmail,
  respondOk,
  respondError,
  addNotification,
  vtuProviderManager,
  providerDebugLogger,
  providerStatus: {
    iacafe: Boolean(process.env.IACAFE_API_KEY && process.env.IACAFE_BASE_URL),
    mysubwallet: mySubWallet.isConfigured(),
    staging: false,
  },
});

app.use("/api/admin", adminRouter);

function extractProviderText(response) {
  const payload =
    response?.data &&
    typeof response.data === "object" &&
    !Array.isArray(response.data)
      ? response.data
      : response;

  const parts = [
    response?.message,
    response?.response_description,
    response?.description,
    response?.status,
    response?.state,
    response?.response_status,
    response?.responseState,
    payload?.message,
    payload?.response_description,
    payload?.description,
    payload?.status,
    payload?.state,
    payload?.response_status,
    payload?.responseState,
    response?.error?.message,
    payload?.error?.message,
  ];

  return parts
    .filter((v) => v !== undefined && v !== null && String(v).trim() !== "")
    .map((v) => String(v).trim())
    .join(" ")
    .trim()
    .toLowerCase();
}
async function uploadKycSelfie(
  file,
  userId
) {
  if (
    !file ||
    !file.buffer
  ) {
    throw new Error(
      "Selfie file is missing."
    );
  }

  const folder =
    "funsub/kyc/selfies";

  const publicId =
    `kyc_${String(userId)}_${crypto.randomUUID()}`;

  return await new Promise(
    (
      resolve,
      reject
    ) => {

      const stream =
        cloudinary.uploader.upload_stream(
          {
            folder,
            public_id:
              publicId,

            resource_type:
              "image",

            overwrite:
              false,

            transformation: [
              {
                width: 1600,
                height: 1600,
                crop: "limit"
              }
            ]
          },

          (
            error,
            result
          ) => {

            if (error) {
              return reject(
                error
              );
            }

            if (
              !result ||
              !result.secure_url
            ) {
              return reject(
                new Error(
                  "Cloudinary did not return a selfie URL."
                )
              );
            }

            resolve({
              url:
                result.secure_url,

              publicId:
                result.public_id,

              bytes:
                result.bytes ||
                file.size ||
                0
            });

          }
        );

      stream.end(
        file.buffer
      );

    }
  );
}
async function timeoutStaleFundingIntents() {
  const expirySeconds = flutterwaveFundingExpirySeconds();
  try {
    const result = await pool.query(
      `
      SELECT id, user_id, tx_ref, amount, status, meta, created_at
      FROM payment_intents
      WHERE status IN ('initiated', 'pending', 'processing')
        AND created_at <= NOW() - make_interval(secs => $1::double precision)
      ORDER BY created_at ASC
      `,
      [expirySeconds]
    );

    if (!result.rows.length) return;

    for (const intent of result.rows) {
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const locked = await client.query(
          `
          SELECT id, user_id, tx_ref, amount, status, meta, created_at
          FROM payment_intents
          WHERE id = $1
          FOR UPDATE
          `,
          [intent.id]
        );

        if (!locked.rows.length) {
          await client.query('ROLLBACK');
          continue;
        }

        const current = locked.rows[0];
        const currentStatus = String(current.status || '').toLowerCase();

        if (!['initiated', 'pending', 'processing'].includes(currentStatus)) {
          await client.query('ROLLBACK');
          continue;
        }

        await client.query(
          `
          UPDATE payment_intents
          SET status = 'funding timeout',
              updated_at = NOW(),
              meta = jsonb_set(
                COALESCE(meta, '{}'::jsonb),
                '{timeout_reason}',
                to_jsonb($2::text),
                true
              )
          WHERE id = $1
          `,
          [current.id, `Funding timeout after ${expirySeconds} seconds`]
        );

        await client.query(
          `
          UPDATE transactions
          SET status = 'funding timeout',
              description = $2,
              updated_at = NOW()
          WHERE reference = $1
            AND user_id = $3
            AND status IN ('initiated', 'pending', 'processing')
          `,
          [
            current.tx_ref,
            'Funding timeout',
            current.user_id
          ]
        );

        await client.query('COMMIT');
        console.log(`Funding intent timed out: ${current.tx_ref}`);
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (_) {}
        console.error('FUNDING TIMEOUT ERROR:', err?.message || err);
      } finally {
        client.release();
      }
    }
  } catch (err) {
    console.error('FUNDING TIMEOUT JOB ERROR:', err?.message || err);
  }
}

timeoutStaleFundingIntents().catch((err) => {
  console.error('INITIAL FUNDING TIMEOUT ERROR:', err?.message || err);
});

setInterval(() => {
  timeoutStaleFundingIntents().catch((err) => {
    console.error('INTERVAL FUNDING TIMEOUT ERROR:', err?.message || err);
  });
}, 30 * 1000);

function buildCloudinarySignature(
  params,
  apiSecret
) {
  const crypto =
    require("crypto");

  const filtered =
    Object.entries(params)
      .filter(
        ([key, value]) =>
          value !== undefined &&
          value !== null &&
          value !== ""
      )
      .sort(
        ([a], [b]) =>
          a.localeCompare(b)
      );

  const query =
    filtered
      .map(
        ([key, value]) =>
          `${key}=${value}`
      )
      .join("&");

  return crypto
    .createHash("sha1")
    .update(
      query +
      apiSecret
    )
    .digest("hex");
}

async function buyServiceThroughGateway({ serviceType, body, selectedPlan, requestId, providerName }) {
  const normalizedServiceType = normalizeServiceType(serviceType);
  const service_id = String(body.service_id || body.serviceId || "").trim().toLowerCase();

  switch (normalizedServiceType) {
    case "airtime":
      return vtuProviderManager.invoke("airtime", "buyAirtime", {
        request_id: requestId,
        phone: body.phone,
        service_id,
        amount: toNumber(body.amount, 0),
      }, providerName);

    case "data":
      return vtuProviderManager.invoke("data", "buyData", {
        request_id: requestId,
        phone: body.phone,
        plan: selectedPlan,
        service_id,
        network_id: body.network_id || body.networkId || selectedPlan?.meta?.network_id,
      }, providerName);

    case "cable_tv":
      return vtuProviderManager.invoke("cable_tv", "buyCable", {
        request_id: requestId,
        customer_id:
          body.smartcard_number ||
          body.customer_id ||
          body.accountNumber ||
          body.billersCode,
        service_id,
        plan: selectedPlan,
        variation_id: selectedPlan?.purchase_key ?? selectedPlan?.id,
      }, providerName);

    case "electricity":
      return vtuProviderManager.invoke("electricity", "buyElectricity", {
        request_id: requestId,
        customer_id:
          body.meter_number ||
          body.meterNumber ||
          body.customer_id ||
          body.billersCode,
        service_id,
        meter_number: body.meter_number || body.meterNumber,
        account_number: body.accountNumber,
        variation_id: body.variation_id || body.meter_type || body.meterType || "prepaid",
        amount: toNumber(body.amount, 0),
      }, providerName);

    case "betting":
      if (!body.customer_id || !service_id) {
        throw new Error("customer_id and service_id are required");
      }

      return vtuProviderManager.invoke("betting", "buyBetting", {
        request_id: requestId,
        customer_id: String(body.customer_id).trim(),
        service_id,
        amount: toNumber(body.plan_amount || body.amount, 0),
        skip_verify: true,
      }, providerName);

    default:
      throw new Error(`${normalizedServiceType} is not supported yet`);
  }
}

function classifyProviderResponse(response) {
  const status = normalizeStatusValue(
    response?.status ||
      response?.state ||
      response?.response_status ||
      response?.responseState ||
      response?.data?.status ||
      response?.data?.state ||
      response?.data?.response_status ||
      response?.data?.responseState ||
      ""
  );

  const text = extractProviderText(response);

  const hasAny = (...tokens) =>
    tokens.some((token) => status.includes(token) || text.includes(token));

  if (hasAny("processing-api", "processing", "pending", "queued", "in-progress", "inprogress")) {
    return "pending";
  }

  if (hasAny("completed-api", "completed", "complete", "success", "successful", "paid", "delivered", "fulfilled", "ok")) {
    return "success";
  }

  if (hasAny("refunded-api", "refunded", "failed", "error", "reversed", "cancelled", "canceled", "declined")) {
    return "failed";
  }

  return "unknown";
}
function normalizeElectricityText(value) {
  return String(value || "").trim().toLowerCase();
}

function isElectricityVerificationSuccessful(resp) {
  const data = resp?.data || resp || {};

  const status = normalizeElectricityText(data.status || data.state || data.response_status || data.code);
  const hasCustomer =
    !!(data.customer_name || data.data?.customer_name || data.name || data.data?.name);

  return (
    data.success === true ||
    status === "success" ||
    status === "successful" ||
    status === "completed" ||
    status === "completed-api" ||
    hasCustomer
  );
}

function providerRequestLooksSuccessful(response) {
  if (response?.success === true) return true;
  if ([response?.code, response?.statusCode].some((v) => Number(v) === 200)) return true;

  const candidates = [
    response?.status,
    response?.message,
    response?.response_description,
    response?.data?.status,
    response?.data?.message,
    response?.data?.response_description,
  ]
    .map((v) => normalizeStatusValue(v))
    .filter(Boolean);

  if (
    candidates.some(
      (v) =>
        v === "success" ||
        v === "successful" ||
        v === "completed" ||
        v === "completed-api" ||
        v === "completed api" ||
        v === "complete" ||
        v === "transaction completed" ||
        v === "order completed" ||
        v === "payment completed" ||
        v === "transaction successful" ||
        v === "purchase successful" ||
        v === "processed successfully" ||
        v === "submitted successfully" ||
        v === "ok" ||
        v === "paid"
    )
  ) {
    return true;
  }

  const responseCode = String(response?.response_code ?? response?.data?.response_code ?? "").trim();
  if (["00", "0", "200"].includes(responseCode)) return true;

  return false;
}

function isSensitiveProviderError(err) {
  const text = String(
    err?.response?.data?.message ||
      err?.response?.data?.error?.message ||
      err?.message ||
      ""
  )
    .trim()
    .toLowerCase();

  return (
    text.includes("insufficient") ||
    text.includes("wallet") ||
    text.includes("balance") ||
    text.includes("fund exhausted") ||
    text.includes("low balance") ||
    text.includes("provider wallet")
  );
}

function withTimeout(promise, timeoutMs, timeoutMessage = "Provider timeout") {
  let timeoutId;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });

  return Promise.race([
    promise.finally(() => clearTimeout(timeoutId)),
    timeoutPromise,
  ]);
}

function buildTxnRef(prefix = "TX") {
  return uid(`${prefix}_`);
}

function mergeMeta(oldMeta, extraMeta) {
  const base = oldMeta && typeof oldMeta === "object" ? oldMeta : {};
  return { ...base, ...extraMeta };
}

function verifyIacafeWebhookSignature(req, secret) {
  if (!secret) return true;

  const signature = String(
    req.headers["x-vtu-signature"] ||
      req.headers["x-iacafe-signature"] ||
      req.headers["x-webhook-signature"] ||
      req.headers["x-signature"] ||
      ""
  ).trim();

  const timestamp = String(
    req.headers["x-vtu-timestamp"] ||
      req.headers["x-iacafe-timestamp"] ||
      req.headers["x-webhook-timestamp"] ||
      ""
  ).trim();

  if (!signature || !timestamp) return false;

  const rawBody =
    typeof req.rawBody === "string"
      ? req.rawBody
      : Buffer.isBuffer(req.body)
        ? req.body.toString("utf8")
        : JSON.stringify(req.body || {});

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const normalizedSignature = signature.replace(/^sha256=/i, "");

  return expected === normalizedSignature || expected === signature;
}

async function query(text, params = []) {
  return pool.query(text, params);
}

function flutterwaveFundingExpirySeconds() {
  const configured = Number(FLW_VA_EXPIRY);
  return Number.isFinite(configured) && configured > 0
    ? Math.floor(configured)
    : 3600;
}

function roundFundingMoney(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function calculateFlutterwaveFundingAmounts(requestedAmount) {
  const requested = roundFundingMoney(requestedAmount);
  const feePercent = Math.max(0, Number(FLW_WALLET_FEE_PERCENT) || 0);
  const feeAmount = roundFundingMoney((requested * feePercent) / 100);
  const payableAmount = roundFundingMoney(requested + feeAmount);

  return {
    requestedAmount: requested,
    feePercent: roundFundingMoney(feePercent),
    feeAmount,
    payableAmount
  };
}

function getFundingIntentMeta(intent) {
  return normalizeMeta(intent?.meta);
}

function buildFundingSessionPayload(intent, existing = false) {
  const meta = getFundingIntentMeta(intent);
  const virtualAccount = meta.virtualAccount || meta.virtual_account || {};
  const account = virtualAccount.data || virtualAccount;
  const expirySeconds = flutterwaveFundingExpirySeconds();
  const createdAtMs = new Date(intent.created_at).getTime();
  const expiresAt = meta.expires_at || new Date(
    (Number.isFinite(createdAtMs) ? createdAtMs : Date.now()) + expirySeconds * 1000
  ).toISOString();

  return {
    reference: intent.tx_ref,
    amount: roundFundingMoney(meta.requested_amount),
    requested_amount: roundFundingMoney(meta.requested_amount),
    fee_percent: roundFundingMoney(meta.fee_percent),
    fee_amount: roundFundingMoney(meta.fee_amount),
    payable_amount: roundFundingMoney(meta.payable_amount || intent.amount),
    account_number: account.account_number || account.accountNumber || null,
    bank_name: account.bank_name || account.bankName || null,
    account_name: account.account_name || account.accountName || meta.account_name || null,
    expiry_date: account.expiry_date || meta.expiry_date || expiresAt,
    expires_at: expiresAt,
    account_type: meta.accountType || 'dynamic',
    status: intent.status,
    existing
  };
}

async function expireUserFundingIntents(client, userId, expirySeconds) {
  const expired = await client.query(
    `UPDATE payment_intents
     SET status = 'funding timeout',
         updated_at = NOW(),
         meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object(
           'timeout_reason', 'Funding timeout after ' || $2::text || ' seconds',
           'expired_at', NOW()
         )
     WHERE user_id = $1
       AND provider = 'flutterwave'
       AND status IN ('initiated', 'pending', 'processing')
       AND created_at <= NOW() - make_interval(secs => $2::double precision)
     RETURNING tx_ref`,
    [userId, expirySeconds]
  );

  const references = expired.rows.map((row) => row.tx_ref).filter(Boolean);
  if (references.length) {
    await client.query(
      `UPDATE transactions
       SET status = 'funding timeout',
           description = 'Funding timeout',
           updated_at = NOW()
       WHERE user_id = $1
         AND reference = ANY($2::text[])
         AND status IN ('initiated', 'pending', 'processing')`,
      [userId, references]
    );
  }

  return references;
}

function applyWalletFundingFee(grossAmount) {
  const gross = toNumber(grossAmount, 0);
  const feePercent = FLW_WALLET_FEE_PERCENT;
  const feeAmount = (gross * feePercent) / 100;
  const netAmount = gross - feeAmount;

  return {
    grossAmount: Number(gross.toFixed(2)),
    feePercent: Number(feePercent.toFixed(2)),
    feeAmount: Number(feeAmount.toFixed(2)),
    netAmount: Number(netAmount.toFixed(2))
  };
}
function ensureHttpUrl(value, name) {
  if (!/^https?:\/\//i.test(value)) {
    throw new Error(`${name} is invalid: ${value}`);
  }
  return value;
}

async function ensureWallet(userId) {
  const found = await query('SELECT * FROM wallets WHERE user_id = $1 LIMIT 1', [userId]);
  if (found.rows[0]) return found.rows[0];

  const created = await query(
    `INSERT INTO wallets (id, user_id, balance, currency)
     VALUES ($1, $2, 0, 'NGN')
     RETURNING *`,
    [uid('wal_'), userId]
  );
  return created.rows[0];
}

async function addNotification(userId, title, message, meta = {}, isSystem = true) {
  await query(
    `INSERT INTO notifications
     (id, user_id, title, message, meta, is_read, is_system, created_at)
     VALUES ($1, $2, $3, $4, $5, false, $6, NOW())`,
    [uid('not_'), userId, title, message, JSON.stringify(meta), isSystem]
  );
}

async function addTransaction({
  userId,
  type,
  category,
  amount,
  currency = 'NGN',
  status = 'success',
  reference,
  description,
  meta = {}
}) {
  const txRef = reference || uid('ref_');

  const inserted = await query(
    `INSERT INTO transactions
     (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
     RETURNING *`,
    [
      uid('tx_'),
      userId,
      type,
      category,
      amount,
      currency,
      status,
      txRef,
      description,
      JSON.stringify(meta)
    ]
  );

  return inserted.rows[0];
}

async function requireAuth(req, res, next) {
  try {
    const authHeaderValue = req.headers.authorization;

    if (!authHeaderValue) {
      return res.status(401).json({
        success: false,
        message: 'Authorization header missing'
      });
    }

    if (!authHeaderValue.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Invalid authorization format'
      });
    }

    const token = authHeaderValue.split(' ')[1];

    const decoded = jwt.verify(token, JWT_SECRET);

    const userResult = await query(
      `SELECT
         id,
         role,
         full_name,
         email,
         phone,
         state,
         avatar_url,
         kyc_status,
         profile_complete,
         online,
         account_status,
         restriction_reason,
         suspended_until,
         last_login_at,
         created_at,
         updated_at,
         fund_pin_hash,
         fund_pin_set,
         fund_pin_failed_attempts,
         fund_pin_locked_until
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [decoded.id]
    );

    const dbUser = userResult.rows[0];

    if (!dbUser) {
      return res.status(401).json({
        success: false,
        message: 'User not found'
      });
    }

    // User APIs are strictly for customer/agent accounts. Admin accounts
    // must authenticate through the separate admin portal and admin token.
    const authenticatedRole = String(dbUser.role || '').trim().toLowerCase();
    if (authenticatedRole === 'admin') {
      return res.status(403).json({
        success: false,
        code: 'ADMIN_PORTAL_REQUIRED',
        message: 'Administrator accounts must use the admin login portal.'
      });
    }
    if (!['user', 'agent'].includes(authenticatedRole)) {
      return res.status(403).json({
        success: false,
        code: 'USER_ACCOUNT_REQUIRED',
        message: 'A valid user account is required for this service.'
      });
    }

    const accountStatus = String(
      dbUser.account_status || 'active'
    ).toLowerCase();

    // Blocked users cannot authenticate or use protected routes.
    if (accountStatus === 'blocked') {
      return res.status(403).json({
        success: false,
        message: 'Your account is blocked.'
      });
    }

    // Suspended users may log in, but cannot use protected routes.
    if (accountStatus === 'suspended') {
      return res.status(403).json({
        success: false,
        message: 'Your account is suspended.',
        account_status: 'suspended',
        restriction_reason: dbUser.restriction_reason || null,
        suspended_until: dbUser.suspended_until || null
      });
    }

    req.user = {
      ...decoded,
      ...dbUser
    };

    next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: err.message || 'Unauthorized'
    });
  }
}


async function ensureKycLivenessSchema() {
  await pool.query(`
    ALTER TABLE kyc_requests

      ADD COLUMN IF NOT EXISTS
        created_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

      ADD COLUMN IF NOT EXISTS
        updated_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

      ADD COLUMN IF NOT EXISTS
        full_name TEXT,

      ADD COLUMN IF NOT EXISTS
        email TEXT,

      ADD COLUMN IF NOT EXISTS
        phone TEXT,

      ADD COLUMN IF NOT EXISTS
        date_of_birth DATE,

      ADD COLUMN IF NOT EXISTS
        id_type TEXT
        NOT NULL DEFAULT 'other',

      ADD COLUMN IF NOT EXISTS
        id_number TEXT,

      ADD COLUMN IF NOT EXISTS
        state TEXT,

      ADD COLUMN IF NOT EXISTS
        address TEXT,

      ADD COLUMN IF NOT EXISTS
        liveness_status TEXT
        NOT NULL DEFAULT 'not_started',

      ADD COLUMN IF NOT EXISTS
        liveness_attempt_id TEXT,

      ADD COLUMN IF NOT EXISTS
        liveness_challenge JSONB,

      ADD COLUMN IF NOT EXISTS
        liveness_started_at TIMESTAMPTZ,

      ADD COLUMN IF NOT EXISTS
        liveness_completed_at TIMESTAMPTZ,

      ADD COLUMN IF NOT EXISTS
        liveness_expires_at TIMESTAMPTZ,

      ADD COLUMN IF NOT EXISTS
        liveness_video_url TEXT,

      ADD COLUMN IF NOT EXISTS
        liveness_video_size BIGINT,

      ADD COLUMN IF NOT EXISTS
        liveness_video_type TEXT,

      ADD COLUMN IF NOT EXISTS
        liveness_video_duration_ms INTEGER,

      ADD COLUMN IF NOT EXISTS
        liveness_challenge_result JSONB,

      ADD COLUMN IF NOT EXISTS
        selfie_url TEXT,

      ADD COLUMN IF NOT EXISTS
        selfie_public_id TEXT,

      ADD COLUMN IF NOT EXISTS
        selfie_storage_provider TEXT,

      ADD COLUMN IF NOT EXISTS
        selfie_mime_type TEXT,

      ADD COLUMN IF NOT EXISTS
        selfie_size BIGINT,

      ADD COLUMN IF NOT EXISTS
        selfie_uploaded_at TIMESTAMPTZ;
  `);

  /*
   * ============================================================
   * KYC EXISTING COLUMN REPAIR
   * ============================================================
   *
   * ADD COLUMN IF NOT EXISTS does not modify an existing
   * column definition.
   *
   * Therefore, explicitly repair id_type here so an existing
   * database gets the correct default.
   */

  await pool.query(`
    ALTER TABLE kyc_requests
    ALTER COLUMN id_type
    SET DEFAULT 'other';
  `);

  /*
   * Repair any existing NULL id_type values.
   */
  await pool.query(`
    UPDATE kyc_requests
    SET id_type = 'other'
    WHERE id_type IS NULL;
  `);

  /*
   * Keep id_type required.
   */
  await pool.query(`
    ALTER TABLE kyc_requests
    ALTER COLUMN id_type
    SET NOT NULL;
  `);

  /*
   * The selfie can be uploaded before the user provides
   * the ID number in the full KYC form.
   *
   * The /api/kyc route still requires id_number before
   * final KYC submission.
   */
  await pool.query(`
    ALTER TABLE kyc_requests
    ALTER COLUMN id_number
    DROP NOT NULL;
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      idx_kyc_requests_user_id
    ON kyc_requests(user_id);
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      idx_kyc_requests_status
    ON kyc_requests(status);
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      idx_kyc_requests_created_at
    ON kyc_requests(created_at);
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      idx_kyc_requests_submitted_at
    ON kyc_requests(submitted_at);
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      idx_kyc_liveness_status
    ON kyc_requests(liveness_status);
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS
      idx_kyc_liveness_attempt_id
    ON kyc_requests(liveness_attempt_id)
    WHERE liveness_attempt_id IS NOT NULL;
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      idx_kyc_selfie_uploaded_at
    ON kyc_requests(selfie_uploaded_at);
  `);
}


async function initDb() {
  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'user',
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      state TEXT,
      avatar_url TEXT,
      kyc_status TEXT NOT NULL DEFAULT 'unverified',
      profile_complete BOOLEAN NOT NULL DEFAULT FALSE,
      online BOOLEAN NOT NULL DEFAULT FALSE,
      last_login_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fund_pin_hash TEXT,
      fund_pin_set BOOLEAN NOT NULL DEFAULT FALSE,
      fund_pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
      fund_pin_locked_until TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS wallets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      balance NUMERIC(14,2) NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'NGN',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      category TEXT NOT NULL,
      amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'NGN',
      status TEXT NOT NULL DEFAULT 'success',
      reference TEXT NOT NULL UNIQUE,
      description TEXT,
      meta JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      meta JSONB DEFAULT '{}'::jsonb,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      is_system BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS kyc_requests (
      id TEXT PRIMARY KEY,

      user_id TEXT NOT NULL
        REFERENCES users(id)
        ON DELETE CASCADE,

      /*
       * Selfie is uploaded before the complete KYC form.
       * Therefore id_type gets a temporary default value.
       */
      id_type TEXT NOT NULL DEFAULT 'other',

      /*
       * ID number is supplied later when the user submits
       * the complete KYC form.
       */
      id_number TEXT,

      selfie_url TEXT,

      id_front_url TEXT,

      id_back_url TEXT,

      utility_bill_url TEXT,

      address TEXT,

      status TEXT NOT NULL DEFAULT 'pending',

      admin_note TEXT,

      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      reviewed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS payment_intents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tx_ref TEXT NOT NULL UNIQUE,
      amount NUMERIC(14,2) NOT NULL,
      currency TEXT NOT NULL DEFAULT 'NGN',
      provider TEXT NOT NULL DEFAULT 'flutterwave',
      status TEXT NOT NULL DEFAULT 'initiated',
      meta JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      verified_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS admin_logs (
      id TEXT PRIMARY KEY,
      admin_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      meta JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS pricing_rules (
      id TEXT PRIMARY KEY,
      service_type TEXT NOT NULL UNIQUE,
      markup_percent NUMERIC(5,2) NOT NULL DEFAULT 2,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS avatar_url TEXT,
      ADD COLUMN IF NOT EXISTS fund_pin_hash TEXT,
      ADD COLUMN IF NOT EXISTS fund_pin_set BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS fund_pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS fund_pin_locked_until TIMESTAMPTZ;
  `);

  await query(`
    ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  `);

  await query(`
    ALTER TABLE payment_intents
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  `);

  /*
   * ============================================================
   * KYC EXISTING DATABASE COMPATIBILITY
   * ============================================================
   *
   * CREATE TABLE IF NOT EXISTS does NOT change a table that
   * already exists.
   *
   * Because this database may already contain the older
   * kyc_requests structure, repair the existing columns here.
   */

  await query(`
    ALTER TABLE kyc_requests
    ALTER COLUMN id_type
    SET DEFAULT 'other';
  `);

  await query(`
    UPDATE kyc_requests
    SET id_type = 'other'
    WHERE id_type IS NULL;
  `);

  await query(`
    ALTER TABLE kyc_requests
    ALTER COLUMN id_type
    SET NOT NULL;
  `);

  /*
   * The selfie route creates the KYC record before the user
   * supplies id_number.
   */
  await query(`
    ALTER TABLE kyc_requests
    ALTER COLUMN id_number
    DROP NOT NULL;
  `);
}
function flutterwaveHeaders() {
  if (!FLW_SECRET_KEY) {
    throw new Error('FLW_SECRET_KEY is missing');
  }

  return {
    Authorization: `Bearer ${FLW_SECRET_KEY}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
}

function flutterwaveTxRef(prefix = 'PS') {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

function splitFullName(fullName = '') {
  const parts = String(fullName).trim().split(/\s+/).filter(Boolean);
  const first = parts.shift() || 'User';
  const last = parts.join(' ') || first;
  return { first, last };
}

function safeFlutterwaveSignatureEquals(actual, expected) {
  const actualBuffer = Buffer.from(String(actual || ''), 'utf8');
  const expectedBuffer = Buffer.from(String(expected || ''), 'utf8');

  return (
    actualBuffer.length > 0 &&
    actualBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function isValidFlutterwaveWebhook(req) {
  const secretHash = String(FLW_WEBHOOK_HASH || '').trim();
  if (!secretHash) return false;

  // Flutterwave V4 uses HMAC-SHA256 over the exact raw JSON body,
  // then sends the Base64 digest in `flutterwave-signature`.
  const v4Signature = String(
    req.headers['flutterwave-signature'] || ''
  ).trim();

  if (v4Signature) {
    if (typeof req.rawBody !== 'string' || !req.rawBody.length) {
      return false;
    }

    const expectedV4Signature = crypto
      .createHmac('sha256', secretHash)
      .update(req.rawBody, 'utf8')
      .digest('base64');

    return safeFlutterwaveSignatureEquals(v4Signature, expectedV4Signature);
  }

  // Keep compatibility with the older V3 `verif-hash` webhook header.
  const v3Hash = String(
    req.headers['verif-hash'] ||
    req.headers['x-flw-secret-hash'] ||
    ''
  ).trim();

  return safeFlutterwaveSignatureEquals(v3Hash, secretHash);
}

function createLivenessChallenge() {

  const actions = [
    {
      id: "turn_left",
      instruction:
        "Slowly turn your head to the left."
    },

    {
      id: "turn_right",
      instruction:
        "Slowly turn your head to the right."
    },

    {
      id: "look_up",
      instruction:
        "Lift your chin slightly upward."
    }
  ];


  /*
   * Randomize the order of all three
   * available actions.
   */
  for (
    let i = actions.length - 1;
    i > 0;
    i--
  ) {

    const j =
      crypto.randomInt(
        0,
        i + 1
      );

    [
      actions[i],
      actions[j]
    ] = [
      actions[j],
      actions[i]
    ];
  }


  return {

    version: 1,

    challengeId:
      crypto.randomUUID(),

    /*
     * Exactly three actions.
     * The order is random.
     */
    actions,

    createdAt:
      new Date().toISOString()
  };

}
async function flutterwaveCreateCustomer(user) {
  if (!user?.email) {
    throw new Error('User email is required to create Flutterwave customer');
  }

  const { first, last } = splitFullName(
    user.full_name || user.fullName || user.name || 'User'
  );

  const customerPayload = {
    email: user.email,
    name: {
      first,
      last
    },
    phone: user.phone
      ? { number: String(user.phone) }
      : undefined,
    meta: {
      user_id: user.id,
      purpose: 'wallet_funding'
    }
  };

  const cleanedPayload = Object.fromEntries(
    Object.entries(customerPayload).filter(([, value]) =>
      value !== undefined && value !== null && value !== ''
    )
  );

  const customerRes = await axios.post(FLW_CUSTOMER_URL, cleanedPayload, {
    headers: flutterwaveHeaders(),
    timeout: 30000
  });

  return customerRes.data?.data || customerRes.data;
}
async function pollFundingStatus(reference, amount) {
  stopPolling();
  fundingPollTimer = setInterval(async () => {
    const res = await fetch(
      `${API_ROOT}/api/wallet/fund/status/${encodeURIComponent(reference)}`,
      {
        headers: { Authorization: `Bearer ${localStorage.getItem('funsub_token') || ''}` }
      }
    );

    const data = await res.json().catch(() => ({}));
    const intentStatus = String(data?.intent?.status || '').toLowerCase();
    const txStatus = String(data?.transaction?.status || '').toLowerCase();

    if (intentStatus === 'successful' || txStatus === 'success') {
      stopPolling();
      showToast('Success', `₦${Number(amount).toLocaleString('en-NG')} funded successfully`);
      setStatus(`₦${Number(amount).toLocaleString('en-NG')} funded successfully`, 'success');
      setTimeout(() => window.location.href = 'dashboard.html', 1800);
    }
  }, 3000);
}

function providerAuthPayload() {
  return {};
}

function normalizeStatus(value) {
  return normalizeStatusValue(value);
}

function normalizeServiceType(v) {
  const s = String(v || '').toLowerCase().trim();

  const map = {
    cable: 'cable_tv',
    'cable-tv': 'cable_tv',
    cabletv: 'cable_tv',
    'cable_tv': 'cable_tv',

    'recharge-pin': 'recharge_pin',
    rechargepin: 'recharge_pin',
    recharge_pin: 'recharge_pin',

    'data-pin': 'data_pin',
    datapin: 'data_pin',
    data_pin: 'data_pin',

    'exam-pin': 'exam_pin',
    exampin: 'exam_pin',
    exam_pin: 'exam_pin'
  };

  return map[s] || s;
}

function getProviderConfig(serviceType) {
  const normalized = normalizeServiceType(serviceType);
  return {
    serviceType: normalized,
    ...PROVIDER_ENDPOINTS[normalized]
  };
}

function compactObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
}

function extractArrayFromProviderResponse(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.content?.variations)) return data.content.variations;
  if (Array.isArray(data?.data?.content?.variations)) return data.data.content.variations;
  if (Array.isArray(data?.data?.variations)) return data.data.variations;
  if (Array.isArray(data?.variations)) return data.variations;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.plans)) return data.plans;
  if (Array.isArray(data?.result)) return data.result;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.response)) return data.response;
  return [];
}

function normalizeProviderPlan(plan) {
  const rawPrice = plan.variation_amount ?? plan.price ?? plan.amount ?? plan.cost ?? plan.value ?? 0;

  return {
    id: plan.variation_code || plan.id || plan.plan_id || plan.code || plan.slug || plan.bundle_id || uid('plan_'),
    name: plan.name || plan.variation_name || plan.title || plan.network || plan.bundle || plan.description || 'Plan',
    rawPrice: Number(rawPrice),
    meta: plan
  };
}
async function processServicePayment(req, res, serviceType, serviceName) {
  const normalizedServiceType = normalizeServiceType(serviceType);
  let providerName = "iacafe";
  const PROVIDER_TIMEOUT_MS = 60_000;
  const PIN_MAX_ATTEMPTS = 4;
  const PIN_LOCK_MS = 60 * 60 * 1000; // 1 hour

  async function reverseAndRefund(txRow, userId, purchaseAmount, reason, extraMeta = {}) {
    if (!txRow?.id) return;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const txCheck = await client.query(
        `SELECT status, meta
         FROM transactions
         WHERE id = $1
         FOR UPDATE`,
        [txRow.id]
      );

      if (!txCheck.rows.length) {
        await client.query("ROLLBACK");
        return;
      }

      const currentStatus = String(txCheck.rows[0].status || "").toLowerCase();
      if (currentStatus !== "pending") {
        await client.query("ROLLBACK");
        return;
      }

      const currentMeta = normalizeMeta(txCheck.rows[0].meta);
      const mergedMeta = mergeMeta(currentMeta, {
        reverseReason: reason,
        ...extraMeta,
        updatedAt: new Date().toISOString(),
      });

      await client.query(
        `UPDATE wallets
         SET balance = balance + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, purchaseAmount]
      );

      await client.query(
        `UPDATE transactions
         SET status = 'reversed',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [txRow.id, reason, JSON.stringify(mergedMeta)]
      );

      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }
  }

  async function verifyAndTrackPin(userId, fundPin) {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const stateResult = await client.query(
        `SELECT
           COALESCE(fund_pin_failed_attempts, 0) AS failed_attempts,
           fund_pin_locked_until
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [userId]
      );

      const row = stateResult.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, message: "User not found" };
      }

      let failedAttempts = Number(row.failed_attempts || 0);
      const lockedUntil = row.fund_pin_locked_until ? new Date(row.fund_pin_locked_until) : null;
      const now = Date.now();

      if (lockedUntil && lockedUntil.getTime() <= now) {
        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = 0,
               fund_pin_locked_until = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [userId]
        );
        failedAttempts = 0;
      }

      if (lockedUntil && lockedUntil.getTime() > now) {
        const minutesLeft = Math.max(1, Math.ceil((lockedUntil.getTime() - now) / 60000));
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 423,
          message: `Too many invalid PIN attempts. Try again in ${minutesLeft} minute(s).`,
          locked: true,
          minutesLeft,
        };
      }

      const pinOk = await verifyFundPin(userId, fundPin);

      if (!pinOk) {
        const nextAttempts = failedAttempts + 1;
        const shouldLock = nextAttempts >= PIN_MAX_ATTEMPTS;
        const lockUntil = shouldLock ? new Date(Date.now() + PIN_LOCK_MS) : null;

        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = $2,
               fund_pin_locked_until = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [userId, shouldLock ? PIN_MAX_ATTEMPTS : nextAttempts, lockUntil]
        );

        await client.query("COMMIT");

        return {
          ok: false,
          status: shouldLock ? 423 : 401,
          message: shouldLock
            ? "Invalid PIN. Your account has been locked for 1 hour after 4 failed attempts."
            : `Invalid fund PIN. ${PIN_MAX_ATTEMPTS - nextAttempts} attempt(s) left before lock.`,
          attemptsLeft: Math.max(0, PIN_MAX_ATTEMPTS - nextAttempts),
          locked: shouldLock,
          minutesLeft: shouldLock ? 60 : 0,
        };
      }

      await client.query(
        `UPDATE users
         SET fund_pin_failed_attempts = 0,
             fund_pin_locked_until = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [userId]
      );

      await client.query("COMMIT");
      return { ok: true };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }
  }

  try {
    providerName = await vtuProviderManager.getProviderName(normalizedServiceType);
    const body = req.body || {};
    const userId = req.user?.id || req.user?.userId;

    if (!userId) {
      return respondError(res, 401, "Unauthorized");
    }

    const fundPin = String(body.fundPin || body.fund_pin || "").trim();
    if (!fundPin) {
      return respondError(res, 400, "Transaction PIN is required");
    }

    const pinCheck = await verifyAndTrackPin(userId, fundPin);
    if (!pinCheck.ok) {
      return respondError(res, pinCheck.status || 401, pinCheck.message || "Invalid fund PIN");
    }

    let pricing = null;
    let selectedPlan = null;
    let description = `${serviceName} purchase`;

    const rawDestination =
      body.phone ||
      body.smartcard_number ||
      body.meter_number ||
      body.customer_id ||
      body.accountNumber ||
      body.billersCode ||
      "";

    const normalizedDestinationDigits = normalizePhone(rawDestination);
    const destination = normalizedDestinationDigits || String(rawDestination).trim();
    const isMobileVtuPurchase = ["airtime", "data"].includes(normalizedServiceType);

    // Keep one canonical Nigerian local format inside FUNSUB: 080XXXXXXXX.
    // MySubWallet converts this to 234XXXXXXXXXX in its own provider adapter.
    const mobileDestination =
      normalizedDestinationDigits.startsWith("234") && normalizedDestinationDigits.length === 13
        ? `0${normalizedDestinationDigits.slice(3)}`
        : normalizedDestinationDigits;

    if (isMobileVtuPurchase && !/^0\d{10}$/.test(mobileDestination)) {
      return respondError(
        res,
        400,
        "Phone number must start with 0 and contain exactly 11 digits"
      );
    }

    let providerAmount = 0;
    let purchaseAmount = 0;
    let selectedNetwork = null;
    const role = req.user?.role;
    const requestId = String(
      body.request_id || body.requestId || body.reference || buildTxnRef(normalizedServiceType.toUpperCase())
    ).trim();

    if (normalizedServiceType === "airtime") {
      providerAmount = toNumber(body.amount, 0);

      if (providerAmount <= 0 || !destination) {
        return respondError(res, 400, "amount and phone are required");
      }

      const airtimeNetwork = body.service_id || body.serviceId || body.network || body.network_id || body.networkId;
      selectedNetwork = airtimeNetwork ? String(airtimeNetwork).trim().toLowerCase() : null;
      if (!airtimeNetwork) {
        return respondError(res, 400, "service_id is required to identify the airtime network");
      }

      pricing = await buildRolePricingFromDatabase(
        pool,
        "airtime",
        providerAmount,
        role,
        { walletProvider: providerName, productProvider: airtimeNetwork }
      );
      purchaseAmount = pricing.finalPrice;

      if (purchaseAmount <= 0) {
        purchaseAmount = providerAmount;
      }
    } else {
      const variationCode = String(
        body.variation_code ||
        body.planId ||
        body.plan_id ||
        body.planCode ||
        body.data_plan ||
        body.dataPlan ||
        body.code ||
        ""
      ).trim();

      providerAmount = toNumber(
        body.base_price ||
        body.rawPrice ||
        body.raw_price ||
        body.amount,
        0
      );

      if (!variationCode) {
        return respondError(res, 400, "variation_code is required");
      }

      if (providerAmount <= 0) {
        return respondError(res, 400, "base_price is required");
      }

      const pricingOptions = {
        network: body.network || body.service_id || body.serviceId,
        provider: body.provider,
        service_id: body.service_id || body.serviceId,
        walletProvider: providerName,
        productProvider: body.network || body.service_id || body.serviceId,
      };

      pricing = await buildRolePricingFromDatabase(
        pool, normalizedServiceType, providerAmount, role, pricingOptions
      );
      purchaseAmount = pricing.finalPrice;

      selectedPlan = {
        id: variationCode,
        name: body.plan_name || `${serviceName} Plan`,
        rawPrice: providerAmount,
        purchase_amount: purchaseAmount,
        // The selected provider determines the purchase contract. Never trust
        // a stale or client-supplied route to choose AICAF's data endpoint.
        purchase_route: providerName === "iacafe" ? "/budget-data" : "/data",
        purchase_key: variationCode,
        source: providerName === "iacafe" ? "budget-data" : "regular",
        meta: {
          service_id: body.service_id || body.serviceId,
          provider: providerName,
          network: body.network,
          network_id: body.network_id || body.networkId,
        },
      };

      // Keep the provider's original plan name/price in internal metadata for
      // provider processing, but do not expose MySubWallet's base price in the
      // customer-facing transaction description. The transaction amount above
      // remains the server-calculated final price after markup.
      const customerPlanName = providerName === "mysubwallet"
        ? removeEmbeddedProviderPrice(selectedPlan.name)
        : selectedPlan.name;
      description = `${serviceName} - ${customerPlanName}`;
    }

    if (!pricing) {
      return respondError(res, 400, "Unable to prepare purchase");
    }

    const client = await pool.connect();
    let txRow = null;

    try {
      await client.query("BEGIN");

      const walletResult = await client.query(
        "SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE",
        [userId]
      );

      const wallet = walletResult.rows[0];
      if (!wallet) {
        await client.query("ROLLBACK");
        return respondError(res, 404, "Wallet not found");
      }

      const currentBalance = Number(wallet.balance || 0);
      if (currentBalance < purchaseAmount) {
        await client.query("ROLLBACK");
        return respondError(res, 400, "Insufficient wallet balance");
      }

      await client.query(
        `UPDATE wallets
         SET balance = balance - $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, purchaseAmount]
      );

      const inserted = await client.query(
        `INSERT INTO transactions
         (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
         VALUES
         ($1, $2, $3, $4, $5, 'NGN', 'pending', $6, $7, $8, NOW())
         RETURNING *`,
        [
          uid("tx_"),
          userId,
          "purchase",
          normalizedServiceType,
          purchaseAmount,
          requestId,
          description,
          JSON.stringify({
            requestId,
            serviceType: normalizedServiceType,
            serviceName,
            service_id: body.service_id || body.serviceId || null,
            network: body.network || body.service_id || body.serviceId || null,
            network_id: body.network_id || body.networkId || null,
            selectedPlan,
            pricing,
            providerAmount,
            purchaseAmount,
            provider: providerName,
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      txRow = inserted.rows[0];

      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }

    const providerBody = {
      ...body,
      ...(isMobileVtuPurchase ? { phone: mobileDestination } : {}),
      request_id: requestId,
      amount: providerAmount,
      plan_amount: providerAmount,
      base_price: providerAmount,
      final_amount: purchaseAmount,
    };

    let providerResponse;

    try {
      providerResponse = await withTimeout(
        buyServiceThroughGateway({
          serviceType: normalizedServiceType,
          body: providerBody,
          selectedPlan,
          requestId,
          providerName,
        }),
        PROVIDER_TIMEOUT_MS,
        "Provider timeout"
      );
    } catch (err) {
      console.error("PROVIDER CALL CONTEXT:", {
        serviceType: normalizedServiceType,
        provider: providerName,
        recipientDigits: isMobileVtuPurchase ? mobileDestination.length : undefined,
      });
      console.error("PROVIDER CALL ERROR:", safeProviderErrorSummary(err));

      const status = Number(err?.response?.status || 0);
      const providerMessage =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        err?.message ||
        "Provider error";

      if (status && status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
        await reverseAndRefund(
          txRow,
          userId,
          purchaseAmount,
          `${description} failed`,
          {
            requestId,
            serviceType: normalizedServiceType,
            serviceName,
            service_id: body.service_id || body.serviceId || null,
            network: body.network || body.service_id || body.serviceId || null,
            network_id: body.network_id || body.networkId || null,
            selectedPlan,
            pricing,
            providerAmount,
            purchaseAmount,
            providerError: err?.response?.data || err?.message || "Provider rejected request",
          }
        );

        return respondError(res, status, providerMessage);
      }

      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          `${description} pending`,
          JSON.stringify({
            requestId,
            serviceType: normalizedServiceType,
            serviceName,
            service_id: body.service_id || body.serviceId || null,
            network: body.network || body.service_id || body.serviceId || null,
            network_id: body.network_id || body.networkId || null,
            selectedPlan,
            pricing,
            providerAmount,
            purchaseAmount,
            providerError: err?.response?.data || err?.message || "Provider timeout",
            provider: providerName,
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      scheduleIacafeRequery(requestId, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerMessage,
        transaction: {
          ...txRow,
          status: "pending",
        },
        pricing,
        requestId,
      });
    }

    providerDebugLogger.log('provider.purchase.response_received', {
      service: normalizedServiceType,
      provider: providerName,
      providerResponse: providerDebugLogger.summarizePayload(providerResponse),
      normalizedState: classifyProviderResponse(providerResponse),
    });

    const providerState = classifyProviderResponse(providerResponse);
    const providerText = extractProviderText(providerResponse);

    if (providerState === "pending" || providerState === "unknown") {
      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          `${description} pending`,
          JSON.stringify({
            requestId,
            serviceType: normalizedServiceType,
            serviceName,
            service_id: body.service_id || body.serviceId || null,
            network: body.network || body.service_id || body.serviceId || null,
            network_id: body.network_id || body.networkId || null,
            selectedPlan,
            pricing,
            providerAmount,
            purchaseAmount,
            providerResponse,
            provider: providerName,
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      scheduleIacafeRequery(requestId, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerText || "Purchase pending",
        transaction: {
          ...txRow,
          status: "pending",
        },
        pricing,
        requestId,
        providerResponse,
      });
    }

    if (providerState === "failed") {
      await reverseAndRefund(
        txRow,
        userId,
        purchaseAmount,
        `${description} failed`,
        {
          requestId,
          serviceType: normalizedServiceType,
          serviceName,
          service_id: body.service_id || body.serviceId || selectedNetwork || null,
          network: body.network || selectedNetwork || body.service_id || body.serviceId || null,
          network_id: body.network_id || body.networkId || null,
          selectedPlan,
          pricing,
          providerAmount,
          purchaseAmount,
          providerResponse,
        }
      );

      return respondError(
        res,
        400,
        providerText || providerResponse?.response_description || providerResponse?.message || "Purchase failed"
      );
    }

    await pool.query(
      `UPDATE transactions
       SET status = 'success',
           description = $2,
           meta = $3
       WHERE id = $1`,
      [
        txRow.id,
        description,
        JSON.stringify({
          requestId,
          serviceType: normalizedServiceType,
          serviceName,
          service_id: body.service_id || body.serviceId || selectedNetwork || null,
          network: body.network || selectedNetwork || body.service_id || body.serviceId || null,
          network_id: body.network_id || body.networkId || null,
          selectedPlan,
          pricing,
          providerAmount,
          purchaseAmount,
          providerResponse,
          provider: providerName,
          status: "success",
        }),
      ]
    );

    clearPendingRequery(requestId);

    await addNotification(
      userId,
      `${serviceName} purchased`,
      `${description} was successful`,
      {
        transactionId: txRow.id,
        requestId,
        serviceType: normalizedServiceType,
        pricing,
        providerAmount,
        purchaseAmount,
        providerResponse,
      },
      true
    );

    return respondOk(
      res,
      {
        transaction: {
          ...txRow,
          status: "success",
          amount: purchaseAmount,
        },
        pricing,
        requestId,
        providerResponse,
      },
      `${serviceName} purchased successfully`
    );
  } catch (err) {
    console.error("PROCESS SERVICE PAYMENT ERROR:", {
      serviceType: normalizedServiceType,
      status: err?.response?.status || null,
      code: err?.code || null,
      message: err?.message || "Unknown provider error",
      providerResponse: { code: err?.response?.data?.error?.code || err?.response?.data?.code || null, message: err?.response?.data?.error?.message || err?.response?.data?.message || null }
    });

    return respondError(
      res,
      500,
      err?.message || `Unable to process ${serviceName.toLowerCase()} purchase`
    );
  }
}
async function requeryTransactionByRequestId(requestId, { source = 'requery' } = {}) {
  if (!requestId) return { found: false, state: 'unknown' };

  const transactionResult = await pool.query(
    `SELECT meta FROM transactions WHERE reference = $1 ORDER BY created_at DESC LIMIT 1`,
    [requestId]
  );
  const transactionMeta = normalizeMeta(transactionResult.rows[0]?.meta);
  const providerName = String(transactionMeta.provider || "iacafe").toLowerCase();
  const providerGateway = vtuProviderManager.getGatewayByName(providerName);
  const providerResponse = await providerGateway.requery(requestId);
  return applyProviderOutcomeByReference({
    requestId,
    providerResponse,
    source,
  });
}

function scheduleIacafeRequery(
  requestId,
  {
    delayMs = ICAFE_REQUERY_DELAY_MS,
    attempt = 1,
    maxAttempts = ICAFE_REQUERY_MAX_ATTEMPTS,
  } = {}
) {
  if (!requestId) return;

  const existing = pendingRequeryTimers.get(requestId);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(async () => {
    pendingRequeryTimers.delete(requestId);

    try {
      const result = await requeryTransactionByRequestId(requestId, {
        source: `timer_${attempt}`,
      });

      if (
        (result?.state === 'pending' || result?.state === 'unknown') &&
        attempt < maxAttempts
      ) {
        scheduleIacafeRequery(requestId, {
          delayMs: delayMs * 2,
          attempt: attempt + 1,
          maxAttempts,
        });
      }
    } catch (err) {
      console.error('Scheduled requery failed:', requestId, err?.message);

      if (attempt < maxAttempts) {
        scheduleIacafeRequery(requestId, {
          delayMs: delayMs * 2,
          attempt: attempt + 1,
          maxAttempts,
        });
      }
    }
  }, delayMs);

  pendingRequeryTimers.set(requestId, timer);
}

async function requeryPendingServiceTransactions() {
  const client = await pool.connect();

  function safeMeta(meta) {
    if (!meta) return {};

    if (typeof meta === "object" && !Array.isArray(meta)) {
      return meta;
    }

    if (typeof meta === "string") {
      try {
        const parsed = JSON.parse(meta);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch (_) {
        return { rawMeta: meta };
      }
    }

    return {};
  }

  try {
    const result = await client.query(
      `SELECT id, user_id, reference, amount, category, meta, status
       FROM transactions
       WHERE status = 'pending'
         AND category IN (
           'airtime',
           'data',
           'cable_tv',
           'electricity',
           'betting',
           'recharge_pin',
           'data_pin',
           'exam_pin'
         )
         AND COALESCE(meta->>'provider', 'iacafe') IN ('iacafe', 'mysubwallet')
         AND created_at <= NOW() - INTERVAL '20 seconds'
       ORDER BY created_at ASC
       LIMIT 50`
    );

    for (const tx of result.rows) {
      const requestId = String(tx.reference || "").trim();
      if (!requestId) continue;

      const meta = safeMeta(tx.meta);

      const providerName = String(meta.provider || "iacafe").toLowerCase();
      let providerResponse;
      try {
        providerResponse = await vtuProviderManager.getGatewayByName(providerName).requery(requestId);
      } catch (err) {
        console.error("Requery failed for:", requestId, err?.message);
        continue;
      }

      const state = classifyProviderResponse(providerResponse);

      if (state === "pending" || state === "unknown") {
        await client.query(
          `UPDATE transactions
           SET meta = $2,
               updated_at = NOW()
           WHERE id = $1`,
          [
            tx.id,
            JSON.stringify({
              ...meta,
              providerResponse,
              providerState: state,
              requeryResult: "pending",
              updatedAt: new Date().toISOString(),
            }),
          ]
        );
        continue;
      }

      if (state === "success") {
        await client.query(
          `UPDATE transactions
           SET status = 'success',
               meta = $2,
               updated_at = NOW()
           WHERE id = $1`,
          [
            tx.id,
            JSON.stringify({
              ...meta,
              providerResponse,
              providerState: state,
              requeryResult: "success",
              updatedAt: new Date().toISOString(),
            }),
          ]
        );

        clearPendingRequery(requestId);
        continue;
      }

      if (state === "failed") {
        await client.query("BEGIN");
        try {
          const locked = await client.query(
            `SELECT id, user_id, amount, status, meta
             FROM transactions
             WHERE id = $1
             FOR UPDATE`,
            [tx.id]
          );

          if (!locked.rows.length) {
            await client.query("ROLLBACK");
            continue;
          }

          const currentStatus = String(locked.rows[0].status || "").toLowerCase();
          if (currentStatus !== "pending") {
            await client.query("ROLLBACK");
            continue;
          }

          await client.query(
            `UPDATE wallets
             SET balance = balance + $2,
                 updated_at = NOW()
             WHERE user_id = $1`,
            [tx.user_id, tx.amount]
          );

          await client.query(
            `UPDATE transactions
             SET status = 'reversed',
                 meta = $2,
                 updated_at = NOW()
             WHERE id = $1`,
            [
              tx.id,
              JSON.stringify({
                ...meta,
                providerResponse,
                providerState: state,
                requeryResult: "failed",
                updatedAt: new Date().toISOString(),
              }),
            ]
          );

          await client.query("COMMIT");
          clearPendingRequery(requestId);
        } catch (err) {
          try {
            await client.query("ROLLBACK");
          } catch (_) {}
          console.error("Requery reverse failed:", tx.id, err?.message);
        }
      }
    }
  } finally {
    client.release();
  }
}
setInterval(() => {
  requeryPendingServiceTransactions().catch((err) => {
    console.error('Pending requery worker error:', err?.message);
  });
}, 60_000);
async function processBettingPayment(req, res) {
  const PROVIDER_TIMEOUT_MS = 60_000;
  const PIN_MAX_ATTEMPTS = 4;
  const PIN_LOCK_MS = 60 * 60 * 1000; // 1 hour

  async function verifyAndTrackPin(userId, fundPin) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const stateResult = await client.query(
        `SELECT COALESCE(fund_pin_failed_attempts, 0) AS failed_attempts, fund_pin_locked_until
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [userId]
      );

      const row = stateResult.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, message: "User not found" };
      }

      let failedAttempts = Number(row.failed_attempts || 0);
      const lockedUntil = row.fund_pin_locked_until ? new Date(row.fund_pin_locked_until) : null;
      const now = Date.now();

      if (lockedUntil && lockedUntil.getTime() <= now) {
        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = 0,
               fund_pin_locked_until = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [userId]
        );
        failedAttempts = 0;
      }

      if (lockedUntil && lockedUntil.getTime() > now) {
        const minutesLeft = Math.max(1, Math.ceil((lockedUntil.getTime() - now) / 60000));
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 423,
          message: `Too many invalid PIN attempts. Try again in ${minutesLeft} minute(s).`,
          locked: true,
        };
      }

      const pinOk = await verifyFundPin(userId, fundPin);

      if (!pinOk) {
        const nextAttempts = failedAttempts + 1;
        const shouldLock = nextAttempts >= PIN_MAX_ATTEMPTS;
        const lockUntil = shouldLock ? new Date(Date.now() + PIN_LOCK_MS) : null;

        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = $2,
               fund_pin_locked_until = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [userId, shouldLock ? PIN_MAX_ATTEMPTS : nextAttempts, lockUntil]
        );

        await client.query("COMMIT");

        return {
          ok: false,
          status: shouldLock ? 423 : 401,
          message: shouldLock
            ? "Invalid PIN. Locked for 1 hour."
            : `Invalid fund PIN. ${PIN_MAX_ATTEMPTS - nextAttempts} attempt(s) left`,
          locked: shouldLock,
        };
      }

      await client.query(
        `UPDATE users
         SET fund_pin_failed_attempts = 0,
             fund_pin_locked_until = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [userId]
      );

      await client.query("COMMIT");
      return { ok: true };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }
  }

  try {
    const body = req.body || {};
    const userId = req.user?.id || req.user?.userId;

    if (!userId) return respondError(res, 401, "Unauthorized");

    const fundPin = String(body.fundPin || "").trim();
    if (!fundPin) return respondError(res, 400, "Transaction PIN is required");

    const pinCheck = await verifyAndTrackPin(userId, fundPin);
    if (!pinCheck.ok) return respondError(res, pinCheck.status || 401, pinCheck.message || "Invalid fund PIN");

    const customer_id = String(body.customer_id || "").trim();
    const service_id = String(body.service_id || "").trim();
    const providerAmount = toNumber(body.amount, 0);
    const request_id = String(body.request_id || body.requestId || body.reference || buildTxnRef("BET")).trim();

    if (!customer_id || !service_id) return respondError(res, 400, "customer_id and service_id are required");
    if (providerAmount < 100) return respondError(res, 400, "Minimum betting amount is ₦100");

    const description = `Betting Funding - ${service_id}`;
    const providerName = await vtuProviderManager.getProviderName("betting");
    const pricing = await buildRolePricingFromDatabase(
      pool, "betting", providerAmount, req.user?.role,
      { walletProvider: providerName, productProvider: "*" }
    );
    const amount = pricing.finalPrice;

    const client = await pool.connect();
    let txRow = null;

    try {
      await client.query("BEGIN");

      const walletResult = await client.query(
        "SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE",
        [userId]
      );

      const wallet = walletResult.rows[0];
      if (!wallet) {
        await client.query("ROLLBACK");
        return respondError(res, 404, "Wallet not found");
      }

      const currentBalance = Number(wallet.balance || 0);
      if (currentBalance < amount) {
        await client.query("ROLLBACK");
        return respondError(res, 400, "Insufficient wallet balance");
      }

      await client.query(
        `UPDATE wallets
         SET balance = balance - $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, amount]
      );

      const inserted = await client.query(
        `INSERT INTO transactions
         (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
         VALUES ($1, $2, 'purchase', 'betting', $3, 'NGN', 'pending', $4, $5, $6, NOW())
         RETURNING *`,
        [
          uid("tx_"),
          userId,
          amount,
          request_id,
          description,
          JSON.stringify({
            customer_id,
            service_id,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            provider: providerName,
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      txRow = inserted.rows[0];
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }

    let providerResponse;

    try {
      providerResponse = await withTimeout(
        vtuProviderManager.invoke("betting", "buyBetting", {
          request_id,
          customer_id,
          service_id,
          amount: providerAmount,
          skip_verify: true,
        }, providerName),
        PROVIDER_TIMEOUT_MS,
        "Provider timeout"
      );
    } catch (err) {
      console.error("BETTING PROVIDER CALL ERROR:", safeProviderErrorSummary(err));

      const status = Number(err?.response?.status || 0);
      const providerMessage =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        err?.message ||
        "Provider error";

      if (status && status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
        await reverseAndRefund(
          txRow,
          userId,
          amount,
          `${description} failed`,
          {
            request_id,
            customer_id,
            service_id,
            providerResponse: err?.response?.data || err?.message,
          }
        );

        return respondError(res, status, providerMessage);
      }

      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          `${description} pending`,
          JSON.stringify({
            customer_id,
            service_id,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            providerError: err?.response?.data || err?.message || "Provider timeout",
            provider: providerName,
            status: "pending",
          }),
        ]
      );

      scheduleIacafeRequery(request_id, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerMessage,
        transaction: {
          ...txRow,
          status: "pending",
        },
        request_id,
      });
    }

    const providerState = classifyProviderResponse(providerResponse);
    const providerText = extractProviderText(providerResponse);

    if (providerState === "pending" || providerState === "unknown") {
      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          description,
          JSON.stringify({
            customer_id,
            service_id,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            providerResponse,
            provider: providerName,
            status: "pending",
          }),
        ]
      );

      scheduleIacafeRequery(request_id, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerText || "Betting funding pending",
        transaction: {
          ...txRow,
          status: "pending",
        },
        providerResponse,
        pricing,
        request_id,
      });
    }

    if (providerState === "failed") {
      await reverseAndRefund(
        txRow,
        userId,
        amount,
        `${description} failed`,
        {
          customer_id,
          service_id,
          request_id,
          providerResponse,
        }
      );

      return respondError(res, 400, providerText || providerResponse?.message || "Betting funding failed");
    }

    await pool.query(
      `UPDATE transactions
       SET status = 'success',
           description = $2,
           meta = $3
       WHERE id = $1`,
      [
        txRow.id,
        description,
        JSON.stringify({
          customer_id,
          service_id,
          amount,
          baseAmount: providerAmount,
          pricing,
          request_id,
          providerResponse,
          provider: providerName,
          status: "success",
        }),
      ]
    );

    clearPendingRequery(request_id);

    await addNotification(
      userId,
      "Betting Funded",
      `${description} of ₦${amount.toLocaleString("en-NG")} was successful`,
      { transactionId: txRow.id, request_id, providerResponse },
      true
    );

    return respondOk(
      res,
      {
        transaction: {
          ...txRow,
          status: "success",
        },
        providerResponse,
        pricing,
        request_id,
      },
      "Betting funded successfully"
    );
  } catch (err) {
    console.error("PROCESS BETTING PAYMENT ERROR:", safeProviderErrorSummary(err));
    return respondError(res, 500, err?.message || "Unable to process betting purchase");
  }
}


async function processCablePayment(req, res) {
  const PROVIDER_TIMEOUT_MS = 60_000;
  const PIN_MAX_ATTEMPTS = 4;
  const PIN_LOCK_MS = 60 * 60 * 1000;

  function normalizeMeta(meta) {
    if (!meta) return {};

    if (typeof meta === "object" && !Array.isArray(meta)) {
      return meta;
    }

    if (typeof meta === "string") {
      try {
        const parsed = JSON.parse(meta);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed
          : {};
      } catch (_) {
        return { rawMeta: meta };
      }
    }

    return {};
  }

  function mergeMeta(oldMeta, extraMeta) {
    return {
      ...normalizeMeta(oldMeta),
      ...(extraMeta && typeof extraMeta === "object" ? extraMeta : {})
    };
  }

  async function verifyAndTrackPin(userId, fundPin) {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const stateResult = await client.query(
        `SELECT
           COALESCE(fund_pin_failed_attempts, 0) AS failed_attempts,
           fund_pin_locked_until
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [userId]
      );

      const row = stateResult.rows[0];

      if (!row) {
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 404,
          message: "User not found"
        };
      }

      let failedAttempts = Number(row.failed_attempts || 0);

      const lockedUntil = row.fund_pin_locked_until
        ? new Date(row.fund_pin_locked_until)
        : null;

      const now = Date.now();

      if (lockedUntil && lockedUntil.getTime() <= now) {
        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = 0,
               fund_pin_locked_until = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [userId]
        );

        failedAttempts = 0;
      }

      if (lockedUntil && lockedUntil.getTime() > now) {
        const minutesLeft = Math.max(
          1,
          Math.ceil((lockedUntil.getTime() - now) / 60000)
        );

        await client.query("ROLLBACK");

        return {
          ok: false,
          status: 423,
          message: `Too many invalid PIN attempts. Try again in ${minutesLeft} minute(s).`,
          locked: true
        };
      }

      const pinOk = await verifyFundPin(userId, fundPin);

      if (!pinOk) {
        const nextAttempts = failedAttempts + 1;
        const shouldLock = nextAttempts >= PIN_MAX_ATTEMPTS;

        const lockUntil = shouldLock
          ? new Date(Date.now() + PIN_LOCK_MS)
          : null;

        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = $2,
               fund_pin_locked_until = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [
            userId,
            shouldLock ? PIN_MAX_ATTEMPTS : nextAttempts,
            lockUntil
          ]
        );

        await client.query("COMMIT");

        return {
          ok: false,
          status: shouldLock ? 423 : 401,
          message: shouldLock
            ? "Invalid PIN. Locked for 1 hour."
            : `Invalid fund PIN. ${PIN_MAX_ATTEMPTS - nextAttempts} attempt(s) left`,
          locked: shouldLock
        };
      }

      await client.query(
        `UPDATE users
         SET fund_pin_failed_attempts = 0,
             fund_pin_locked_until = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [userId]
      );

      await client.query("COMMIT");

      return {
        ok: true
      };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}

      throw err;
    } finally {
      client.release();
    }
  }

  async function reverseAndRefund(
    txRow,
    userId,
    amount,
    reason,
    extraMeta = {}
  ) {
    if (!txRow?.id) return;

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const txCheck = await client.query(
        `SELECT status, meta
         FROM transactions
         WHERE id = $1
         FOR UPDATE`,
        [txRow.id]
      );

      if (!txCheck.rows.length) {
        await client.query("ROLLBACK");
        return;
      }

      const currentStatus = String(
        txCheck.rows[0].status || ""
      ).toLowerCase();

      if (currentStatus !== "pending") {
        await client.query("ROLLBACK");
        return;
      }

      const currentMeta = normalizeMeta(txCheck.rows[0].meta);

      const mergedMeta = mergeMeta(currentMeta, {
        reverseReason: reason,
        ...extraMeta,
        updatedAt: new Date().toISOString()
      });

      await client.query(
        `UPDATE wallets
         SET balance = balance + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, amount]
      );

      await client.query(
        `UPDATE transactions
         SET status = 'reversed',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          reason,
          JSON.stringify(mergedMeta)
        ]
      );

      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}

      throw err;
    } finally {
      client.release();
    }
  }

  try {
    const body = req.body || {};
    const userId = req.user?.id || req.user?.userId;

    if (!userId) {
      return respondError(res, 401, "Unauthorized");
    }

    const fundPin = String(
      body.fundPin ??
      body.fund_pin ??
      body.transaction_pin ??
      body.transactionPin ??
      body.pin ??
      ""
    ).trim();

    if (!fundPin) {
      return respondError(
        res,
        400,
        "Transaction PIN is required"
      );
    }

    const pinCheck = await verifyAndTrackPin(
      userId,
      fundPin
    );

    if (!pinCheck.ok) {
      return respondError(
        res,
        pinCheck.status || 401,
        pinCheck.message || "Invalid fund PIN"
      );
    }

    const customer_id = String(
      body.customer_id || ""
    ).trim();

    const service_id = String(
      body.service_id || ""
    ).trim();

    const variation_id = String(
      body.variation_id ||
      body.plan_id ||
      body.planId ||
      ""
    ).trim();

    const packageName = String(
      body.packageName ||
      body.plan_name ||
      body.planName ||
      "Cable TV"
    ).trim();

    const packageDisplay = String(
      body.package_display ||
      body.packageDisplay ||
      ""
    ).trim();

    const packageDuration = String(
      body.package_duration ||
      body.packageDuration ||
      ""
    ).trim();

    const requestedAmount = toNumber(
      body.amount || body.plan_amount || body.finalPrice || body.final_price,
      0
    );

    const request_id = String(
      body.request_id ||
      body.requestId ||
      body.reference ||
      buildTxnRef("CABLE")
    ).trim();

    const subscription_type = String(
      body.subscription_type || "renew"
    ).trim().toLowerCase();

    if (!customer_id || !service_id) {
      return respondError(
        res,
        400,
        "customer_id and service_id are required"
      );
    }

    if (!variation_id) {
      return respondError(
        res,
        400,
        "variation_id is required"
      );
    }

    if (requestedAmount <= 0) {
      return respondError(res, 400, "amount is required");
    }

    const description = `Cable TV - ${packageName}`;
    const providerName = await vtuProviderManager.getProviderName("cable_tv");
    const cableCatalogue = await vtuProviderManager.invoke(
      "cable_tv", "getCablePlans", { service_id }, providerName
    );
    const cablePlans = Array.isArray(cableCatalogue?.plans) ? cableCatalogue.plans : [];
    const selectedProviderPlan = cablePlans.find((plan) =>
      String(plan.id ?? plan.variation_id ?? plan.plan_id ?? plan.code ?? "") === variation_id
    );
    if (!selectedProviderPlan) {
      return respondError(res, 400, "The selected cable package is no longer available. Reload the package list and try again.");
    }
    const providerAmount = toNumber(
      selectedProviderPlan.rawPrice ?? selectedProviderPlan.price ?? selectedProviderPlan.amount,
      0
    );
    if (providerAmount <= 0) {
      return respondError(res, 400, "Unable to verify the provider's cable package price.");
    }
    const pricing = await buildRolePricingFromDatabase(
      pool, "cable_tv", providerAmount, req.user?.role,
      { walletProvider: providerName, productProvider: service_id }
    );
    const amount = pricing.finalPrice;

    const client = await pool.connect();
    let txRow = null;

    try {
      await client.query("BEGIN");

      const walletResult = await client.query(
        "SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE",
        [userId]
      );

      const wallet = walletResult.rows[0];

      if (!wallet) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          404,
          "Wallet not found"
        );
      }

      const currentBalance = Number(
        wallet.balance || 0
      );

      if (currentBalance < amount) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          400,
          "Insufficient wallet balance"
        );
      }

      await client.query(
        `UPDATE wallets
         SET balance = balance - $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, amount]
      );

      const inserted = await client.query(
        `INSERT INTO transactions
         (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
         VALUES
         ($1, $2, 'purchase', 'cable_tv', $3, 'NGN', 'pending', $4, $5, $6, NOW())
         RETURNING *`,
        [
          uid("tx_"),
          userId,
          amount,
          request_id,
          description,
          JSON.stringify({
            customer_id,
            service_id,
            variation_id,
            packageName,
            packageDisplay,
            packageDuration,
            subscription_type,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            provider: providerName,
            status: "pending",
            expiresAt: new Date(
              Date.now() + PROVIDER_TIMEOUT_MS
            ).toISOString()
          })
        ]
      );

      txRow = inserted.rows[0];

      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}

      throw err;
    } finally {
      client.release();
    }

    let providerResponse;

    try {
      providerResponse = await withTimeout(
        vtuProviderManager.invoke("cable_tv", "buyCable", {
          request_id,
          customer_id,
          service_id,
          variation_id,
          subscription_type,
          plan: {
            id: variation_id,
            purchase_key: variation_id,
            name: packageName,
            price: providerAmount,
            rawPrice: providerAmount,
            meta: { ...(selectedProviderPlan.meta || {}), subscription_type }
          }
        }, providerName),
        PROVIDER_TIMEOUT_MS,
        "Provider timeout"
      );
    } catch (err) {
      const status = Number(
        err?.response?.status || 0
      );

      const providerMessage =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        err?.message ||
        "Provider error";

      if (
        status &&
        status >= 400 &&
        status < 500 &&
        ![408, 425, 429].includes(status)
      ) {
        await reverseAndRefund(
          txRow,
          userId,
          amount,
          `${description} failed`,
          {
            customer_id,
            service_id,
            variation_id,
            request_id,
            providerResponse:
              err?.response?.data ||
              err?.message
          }
        );

        return respondError(
          res,
          status,
          providerMessage
        );
      }

      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          `${description} pending`,
          JSON.stringify({
            customer_id,
            service_id,
            variation_id,
            packageName,
            packageDisplay,
            packageDuration,
            subscription_type,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            providerError:
              err?.response?.data ||
              err?.message ||
              "Provider timeout",
            provider: providerName,
            status: "pending",
            expiresAt: new Date(
              Date.now() + PROVIDER_TIMEOUT_MS
            ).toISOString()
          })
        ]
      );

      scheduleIacafeRequery(
        request_id,
        {
          delayMs: ICAFE_REQUERY_DELAY_MS,
          attempt: 1
        }
      );

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerMessage,
        transaction: {
          ...txRow,
          status: "pending"
        },
        pricing,
        request_id
      });
    }

    const providerState =
      classifyProviderResponse(providerResponse);

    const providerText =
      extractProviderText(providerResponse);

    if (
      providerState === "pending" ||
      providerState === "unknown"
    ) {
      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          description,
          JSON.stringify({
            customer_id,
            service_id,
            variation_id,
            packageName,
            packageDisplay,
            packageDuration,
            subscription_type,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            providerResponse,
            provider: providerName,
            status: "pending"
          })
        ]
      );

      scheduleIacafeRequery(
        request_id,
        {
          delayMs: ICAFE_REQUERY_DELAY_MS,
          attempt: 1
        }
      );

      return res.status(202).json({
        success: true,
        pending: true,
        message:
          providerText ||
          "Cable subscription pending",
        transaction: {
          ...txRow,
          status: "pending"
        },
        providerResponse,
        pricing,
        request_id
      });
    }

    if (providerState === "failed") {
      await reverseAndRefund(
        txRow,
        userId,
        amount,
        `${description} failed`,
        {
          customer_id,
          service_id,
          variation_id,
          request_id,
          providerResponse
        }
      );

      return respondError(
        res,
        400,
        providerText ||
        providerResponse?.message ||
        "Cable subscription failed"
      );
    }

    await pool.query(
      `UPDATE transactions
       SET status = 'success',
           description = $2,
           meta = $3
       WHERE id = $1`,
      [
        txRow.id,
        description,
        JSON.stringify({
          customer_id,
          service_id,
          variation_id,
          packageName,
          packageDisplay,
          packageDuration,
          subscription_type,
          amount,
          baseAmount: providerAmount,
          pricing,
          request_id,
          providerResponse,
          provider: providerName,
          status: "success"
        })
      ]
    );

    clearPendingRequery(request_id);

    await addNotification(
      userId,
      "Cable TV Subscribed",
      `${description} of ₦${amount.toLocaleString("en-NG")} was successful`,
      {
        transactionId: txRow.id,
        request_id,
        providerResponse
      },
      true
    );

    return respondOk(
      res,
      {
        transaction: {
          ...txRow,
          status: "success"
        },
        providerResponse,
        pricing,
        request_id
      },
      "Cable subscription successful"
    );
  } catch (err) {
    return respondError(
      res,
      500,
      err?.message ||
      "Unable to process cable subscription"
    );
  }
}

function requireDebugAccess(req, res, next) {
  const got = req.headers['x-debug-key'] || req.query.debug_key;
  const expected = process.env.DEBUG_KEY;

  if (!expected || got !== expected) {
    return respondError(res, 403, 'Debug access denied');
  }

  next();
}

async function applyWalletCreditWithFee(userId, grossAmount) {
  const fee = applyWalletFundingFee(grossAmount);

  await query(
    `UPDATE wallets
     SET balance = balance + $2, updated_at = NOW()
     WHERE user_id = $1`,
    [userId, Number(fee.netAmount).toFixed(2)]
  );

  return fee;
}

async function processFundingSuccess({ reference, amount, flutterwaveData = {}, rawWebhook = null }) {
  const client = await pool.connect();
  let notification = null;

  try {
    await client.query('BEGIN');

    const intentResult = await client.query(
      `SELECT * FROM payment_intents
       WHERE tx_ref = $1
       FOR UPDATE`,
      [reference]
    );

    const intent = intentResult.rows[0];
    if (!intent) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Payment intent not found' };
    }

    const currentStatus = String(intent.status || '').toLowerCase();
    if (currentStatus === 'successful') {
      await client.query('COMMIT');
      return { ok: true, alreadyProcessed: true };
    }

    if (['failed', 'cancelled', 'canceled'].includes(currentStatus)) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Funding intent is not payable' };
    }

    const intentMeta = getFundingIntentMeta(intent);
    const requestedAmount = roundFundingMoney(intentMeta.requested_amount);
    const payableAmount = roundFundingMoney(intentMeta.payable_amount || intent.amount);
    const providerAmount = roundFundingMoney(flutterwaveData.amount);
    const chargedAmount = roundFundingMoney(
      flutterwaveData.charged_amount !== undefined && flutterwaveData.charged_amount !== null
        ? flutterwaveData.charged_amount
        : (amount !== undefined && amount !== null ? amount : flutterwaveData.amount)
    );
    const currency = String(flutterwaveData.currency || intent.currency || 'NGN').toUpperCase();
    const providerStatus = normalizeStatusValue(flutterwaveData.status || '');

    if (!requestedAmount || requestedAmount <= 0 || !payableAmount || payableAmount <= 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Funding intent amounts are invalid' };
    }

    const expectedBaseKobo = Math.round(requestedAmount * 100);
    const expectedChargeKobo = Math.round(payableAmount * 100);
    const actualBaseKobo = Math.round(providerAmount * 100);
    const actualChargeKobo = Math.round(chargedAmount * 100);

    // Flutterwave's verified NGN virtual-account response can report `amount`
    // as the full account transfer (for example, 102.00) rather than the
    // wallet's requested amount (100.00). The authoritative full-transfer
    // field is `charged_amount`; that MUST exactly match the intent's payable
    // amount. Accept `amount` when it is either the requested wallet amount or
    // the full payable amount, while crediting requestedAmount only.
    const amountMatches =
      actualBaseKobo === expectedBaseKobo ||
      actualBaseKobo === expectedChargeKobo;
    const chargeMatches = actualChargeKobo === expectedChargeKobo;
    const currencyMatches = currency === 'NGN';
    const statusMatches = SUCCESS_STATUSES.has(providerStatus) ||
      providerStatus === 'successful' || providerStatus === 'completed';

    const expiryAt = new Date(intent.created_at).getTime() + flutterwaveFundingExpirySeconds() * 1000;
    const paymentAt = Date.parse(flutterwaveData.created_at || '');
    const paymentWasBeforeExpiry = Number.isFinite(paymentAt) && paymentAt <= expiryAt;
    const expiredBeforePayment = Date.now() > expiryAt && !paymentWasBeforeExpiry;
    const paidAfterTimeout = currentStatus === 'funding timeout' && !paymentWasBeforeExpiry;

    if (!statusMatches || !currencyMatches || !amountMatches || !chargeMatches || expiredBeforePayment || paidAfterTimeout) {
      const reason = !statusMatches
        ? 'provider_status_not_successful'
        : !currencyMatches
          ? 'currency_mismatch'
          : (!amountMatches || !chargeMatches)
            ? 'amount_mismatch'
            : 'funding_account_expired';
      const failureMeta = {
        ...intentMeta,
        verification: {
          reason,
          expectedAmount: requestedAmount,
          actualAmount: providerAmount,
          expectedChargedAmount: payableAmount,
          actualChargedAmount: chargedAmount,
          currency,
          providerStatus,
          flutterwaveTransactionId: flutterwaveData.id || null,
          providerCreatedAt: flutterwaveData.created_at || null
        },
        flutterwaveData,
        rawWebhook
      };

      if (reason === 'funding_account_expired') {
        await client.query(
          `UPDATE payment_intents
           SET status = 'funding timeout', updated_at = NOW(), meta = $2
           WHERE tx_ref = $1`,
          [reference, JSON.stringify(failureMeta)]
        );
        await client.query(
          `UPDATE transactions
           SET status = 'funding timeout', description = 'Funding timeout', meta = $3, updated_at = NOW()
           WHERE reference = $1 AND user_id = $2`,
          [reference, intent.user_id, JSON.stringify(failureMeta)]
        );
      } else if (reason === 'amount_mismatch' || reason === 'currency_mismatch') {
        // A rejected/underpaid attempt does not release the virtual account.
        // The account remains reserved until a valid matching payment or its expiry.
        await client.query(
          `UPDATE payment_intents
           SET updated_at = NOW(),
               meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('last_payment_validation', $2::jsonb)
           WHERE tx_ref = $1`,
          [reference, JSON.stringify(failureMeta.verification)]
        );
        await client.query(
          `UPDATE transactions
           SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('last_payment_validation', $3::jsonb),
               updated_at = NOW()
           WHERE reference = $1 AND user_id = $2`,
          [reference, intent.user_id, JSON.stringify(failureMeta.verification)]
        );
      }

      await client.query('COMMIT');
      return { ok: false, reason: reason.replaceAll('_', ' ') };
    }

    // Ensure the wallet exists and update it in the same transaction as the payment intent.
    await client.query(
      `INSERT INTO wallets (id, user_id, balance, currency)
       VALUES ($1, $2, 0, 'NGN')
       ON CONFLICT (user_id) DO NOTHING`,
      [uid('wal_'), intent.user_id]
    );

    const creditedAmount = requestedAmount;
    const walletUpdate = await client.query(
      `UPDATE wallets
       SET balance = balance + $2,
           updated_at = NOW()
       WHERE user_id = $1`,
      [intent.user_id, creditedAmount.toFixed(2)]
    );
    if (walletUpdate.rowCount !== 1) {
      throw new Error('Wallet balance could not be updated');
    }

    const successfulMeta = {
      ...intentMeta,
      flutterwaveData,
      rawWebhook,
      paidAmount: providerAmount,
      chargedAmount,
      creditedAmount,
      feeAmount: roundFundingMoney(intentMeta.fee_amount),
      payableAmount,
      verifiedAt: new Date().toISOString()
    };

    await client.query(
      `UPDATE payment_intents
       SET status = 'successful',
           verified_at = NOW(),
           updated_at = NOW(),
           meta = $2
       WHERE tx_ref = $1`,
      [reference, JSON.stringify(successfulMeta)]
    );

    const transactionUpdate = await client.query(
      `UPDATE transactions
       SET status = 'success',
           amount = $2,
           description = 'Wallet funded',
           meta = $3,
           updated_at = NOW()
       WHERE reference = $1
         AND user_id = $4`,
      [reference, creditedAmount.toFixed(2), JSON.stringify(successfulMeta), intent.user_id]
    );

    if (transactionUpdate.rowCount === 0) {
      await client.query(
        `INSERT INTO transactions
         (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
         VALUES ($1, $2, 'funding', 'wallet', $3, 'NGN', 'success', $4, 'Wallet funded', $5, NOW())`,
        [uid('tx_'), intent.user_id, creditedAmount.toFixed(2), reference, JSON.stringify(successfulMeta)]
      );
    }

    await client.query('COMMIT');
    notification = {
      userId: intent.user_id,
      creditedAmount,
      reference,
      providerAmount,
      chargedAmount,
      feeAmount: roundFundingMoney(intentMeta.fee_amount),
      payableAmount
    };

    return { ok: true, creditedAmount, payableAmount, chargedAmount };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw err;
  } finally {
    client.release();
    if (notification) {
      addNotification(
        notification.userId,
        'Wallet funded',
        `₦${notification.creditedAmount.toFixed(2)} has been added to your wallet`,
        {
          reference: notification.reference,
          creditedAmount: notification.creditedAmount,
          paidAmount: notification.providerAmount,
          chargedAmount: notification.chargedAmount,
          feeAmount: notification.feeAmount,
          payableAmount: notification.payableAmount
        },
        true
      ).catch((err) => console.error('FLUTTERWAVE FUNDING NOTIFICATION ERROR:', err?.message || err));
    }
  }
}

async function flutterwaveCreateVirtualAccount({ amount, user, reference }) {
  const { first, last } = splitFullName(
    user.full_name || user.fullName || user.name || 'User'
  );

  const isStatic = String(FLW_ACCOUNT_TYPE || 'dynamic').toLowerCase() === 'static';

  const vaPayload = {
    email: user.email,
    amount: isStatic ? 0 : Number(amount),
    tx_ref: reference,
    firstname: first,
    lastname: last,
    phonenumber: user.phone ? String(user.phone) : undefined,
    narration: user.full_name || user.fullName || user.name || 'Wallet funding',
    expiry: isStatic ? undefined : Number(FLW_VA_EXPIRY || 3600),
    is_permanent: isStatic,
    meta: {
      user_id: user.id,
      purpose: 'wallet_funding',
      reference
    }
  };

  const cleanedPayload = Object.fromEntries(
    Object.entries(vaPayload).filter(([, value]) => value !== undefined && value !== null && value !== '')
  );

  
  const vaRes = await axios.post(FLW_VA_URL, cleanedPayload, {
    headers: flutterwaveHeaders(),
    timeout: 30000
  });

  return vaRes.data?.data || vaRes.data;
}

async function flutterwaveInitialize({ amount, user, description = 'Wallet funding' }) {
  if (!FLW_SECRET_KEY) {
    throw new Error('Flutterwave secret key not set');
  }
  if (!FLW_BASE_URL) {
    throw new Error('FLW_BASE_URL is missing');
  }

  const tx_ref = flutterwaveTxRef();

  const payload = {
    tx_ref,
    amount: Number(amount).toFixed(2),
    currency: 'NGN',
    redirect_url: process.env.FLW_REDIRECT_URL || '',
    customer: {
      email: user.email,
      phonenumber: user.phone,
      name: user.full_name
    },
    customizations: {
      title: 'PhoneStop',
      description
    },
    meta: {
      user_id: user.id,
      purpose: 'wallet_funding'
    }
  };

  const response = await axios.post(`${FLW_BASE_URL}/payments`, payload, {
    headers: flutterwaveHeaders(),
    timeout: 30000
  });

  return {
    tx_ref,
    payment_link: response.data?.data?.link || null,
    raw: response.data
  };
}

async function flutterwaveVerify(transactionId) {
  if (!FLW_SECRET_KEY) {
    throw new Error('Flutterwave secret key not set');
  }
  if (!FLW_BASE_URL) {
    throw new Error('FLW_BASE_URL is missing');
  }

  const response = await axios.get(`${FLW_BASE_URL}/transactions/${encodeURIComponent(transactionId)}/verify`, {
    headers: flutterwaveHeaders(),
    timeout: 30000
  });

  return response.data?.data || null;
}

async function flutterwaveVerifyByReference(reference) {
  if (!FLW_SECRET_KEY) {
    throw new Error('Flutterwave secret key not set');
  }
  if (!FLW_BASE_URL) {
    throw new Error('FLW_BASE_URL is missing');
  }

  const response = await axios.get(
    `${FLW_BASE_URL}/transactions/verify_by_reference`,
    {
      headers: flutterwaveHeaders(),
      params: { tx_ref: String(reference || '').trim() },
      timeout: 30000
    }
  );

  return response.data?.data || null;
}

async function reconcilePendingFlutterwaveFunding(reference, source = 'status_poll') {
  const normalizedReference = String(reference || '').trim();
  if (!normalizedReference) return;

  const now = Date.now();
  const lastCheck = Number(flutterwaveFundingRequeryAt.get(normalizedReference) || 0);
  if (now - lastCheck < FLW_FUNDING_REQUERY_INTERVAL_MS) return;

  flutterwaveFundingRequeryAt.set(normalizedReference, now);

  // Bound the in-memory throttle map so it cannot grow forever.
  if (flutterwaveFundingRequeryAt.size > 2000) {
    const oldestAllowed = now - (FLW_FUNDING_REQUERY_INTERVAL_MS * 20);
    for (const [key, timestamp] of flutterwaveFundingRequeryAt.entries()) {
      if (timestamp < oldestAllowed) flutterwaveFundingRequeryAt.delete(key);
    }
  }

  try {
    const intentResult = await query(
      `SELECT * FROM payment_intents
       WHERE tx_ref = $1 AND provider = 'flutterwave'
       LIMIT 1`,
      [normalizedReference]
    );
    const intent = intentResult.rows[0];
    if (!intent || String(intent.status || '').toLowerCase() === 'successful') {
      flutterwaveFundingRequeryAt.delete(normalizedReference);
      return;
    }

    if (['failed', 'cancelled', 'canceled'].includes(String(intent.status || '').toLowerCase())) {
      return;
    }

    const verified = await flutterwaveVerifyByReference(normalizedReference);
    if (!verified) return;

    const verifiedReference = String(verified.tx_ref || verified.reference || '').trim();
    const verifiedStatus = normalizeStatusValue(verified.status || verified.tx_status || '');
    const currency = String(verified.currency || '').toUpperCase();

    if (
      verifiedReference !== normalizedReference ||
      !SUCCESS_STATUSES.has(verifiedStatus) ||
      currency !== 'NGN'
    ) {
      return;
    }

    const result = await processFundingSuccess({
      reference: normalizedReference,
      amount: verified.charged_amount ?? verified.amount,
      flutterwaveData: verified,
      rawWebhook: { source: `automatic_${source}_reconciliation` }
    });

    if (result.ok) {
      clearPendingRequery(normalizedReference);
      flutterwaveFundingRequeryAt.delete(normalizedReference);
      console.log('[FUNSUB_FLUTTERWAVE_FUNDING]', JSON.stringify({
        event: 'funding.reconciled_automatically',
        source,
        reference: normalizedReference,
        alreadyProcessed: Boolean(result.alreadyProcessed),
        creditedAmount: result.creditedAmount || null,
        chargedAmount: result.chargedAmount || null
      }));
    } else {
      console.warn('[FUNSUB_FLUTTERWAVE_FUNDING]', JSON.stringify({
        event: 'funding.automatic_reconciliation_not_credited',
        source,
        reference: normalizedReference,
        reason: result.reason || 'unknown'
      }));
    }
  } catch (err) {
    console.error('[FUNSUB_FLUTTERWAVE_FUNDING]', JSON.stringify({
      event: 'funding.automatic_reconciliation_error',
      source,
      reference: normalizedReference,
      errorName: err?.name || 'Error',
      errorCode: err?.code || err?.response?.status || null,
      errorMessage: err?.response?.data?.message || err?.message || 'Flutterwave verification failed'
    }));
  }
}

function applyWalletFundingFee(grossAmount) {
  const gross = toNumber(grossAmount, 0);
  const feePercent = FLW_WALLET_FEE_PERCENT;
  const feeAmount = (gross * feePercent) / 100;
  const netAmount = gross - feeAmount;

  return {
    grossAmount: Number(gross.toFixed(2)),
    feePercent: Number(feePercent.toFixed(2)),
    feeAmount: Number(feeAmount.toFixed(2)),
    netAmount: Number(netAmount.toFixed(2))
  };
}
function ensureHttpUrl(value, name) {
  if (!/^https?:\/\//i.test(value)) {
    throw new Error(`${name} is invalid: ${value}`);
  }
  return value;
}

async function ensureWallet(userId) {
  const found = await query('SELECT * FROM wallets WHERE user_id = $1 LIMIT 1', [userId]);
  if (found.rows[0]) return found.rows[0];

  const created = await query(
    `INSERT INTO wallets (id, user_id, balance, currency)
     VALUES ($1, $2, 0, 'NGN')
     RETURNING *`,
    [uid('wal_'), userId]
  );
  return created.rows[0];
}

async function addNotification(userId, title, message, meta = {}, isSystem = true) {
  await query(
    `INSERT INTO notifications
     (id, user_id, title, message, meta, is_read, is_system, created_at)
     VALUES ($1, $2, $3, $4, $5, false, $6, NOW())`,
    [uid('not_'), userId, title, message, JSON.stringify(meta), isSystem]
  );
}

async function addTransaction({
  userId,
  type,
  category,
  amount,
  currency = 'NGN',
  status = 'success',
  reference,
  description,
  meta = {}
}) {
  const txRef = reference || uid('ref_');

  const inserted = await query(
    `INSERT INTO transactions
     (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
     RETURNING *`,
    [
      uid('tx_'),
      userId,
      type,
      category,
      amount,
      currency,
      status,
      txRef,
      description,
      JSON.stringify(meta)
    ]
  );

  return inserted.rows[0];
}


async function processElectricityPayment(req, res) {
  const PROVIDER_TIMEOUT_MS = 60_000;
  const PIN_MAX_ATTEMPTS = 4;
  const PIN_LOCK_MS = 60 * 60 * 1000;

  function normalizeMeta(meta) {
    if (!meta) return {};
    if (typeof meta === "object" && !Array.isArray(meta)) return meta;

    if (typeof meta === "string") {
      try {
        const parsed = JSON.parse(meta);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch (_) {
        return { rawMeta: meta };
      }
    }

    return {};
  }

  function mergeMeta(oldMeta, extraMeta) {
    return {
      ...normalizeMeta(oldMeta),
      ...(extraMeta && typeof extraMeta === "object" ? extraMeta : {})
    };
  }

  function normalizeText(value) {
    return String(value || "").trim().toLowerCase();
  }

  function classifyElectricityResponse(providerResponse) {
    const data = providerResponse?.data || providerResponse || {};
    const status = normalizeText(data.status || data.state || data.response_status);
    const code = normalizeText(data.code || data.response_code);
    const message = normalizeText(data.message || data.response_description || data.description);

    if (
      data.success === true ||
      status === "success" ||
      status === "successful" ||
      status === "completed" ||
      status === "completed-api" ||
      code === "000" ||
      code === "00" ||
      code === "0" ||
      message.includes("success")
    ) {
      return "success";
    }

    if (
      status === "pending" ||
      status === "processing" ||
      status === "unknown"
    ) {
      return "pending";
    }

    return "failed";
  }

  function extractElectricityMessage(providerResponse, fallback = "Request failed") {
    const data = providerResponse?.data || providerResponse || {};
    return String(
      data.error?.message ||
      data.message ||
      data.response_description ||
      data.description ||
      fallback
    ).trim();
  }

  async function verifyAndTrackPin(userId, fundPin) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const stateResult = await client.query(
        `SELECT
           COALESCE(fund_pin_failed_attempts, 0) AS failed_attempts,
           fund_pin_locked_until
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [userId]
      );

      const row = stateResult.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, message: "User not found" };
      }

      let failedAttempts = Number(row.failed_attempts || 0);
      const lockedUntil = row.fund_pin_locked_until ? new Date(row.fund_pin_locked_until) : null;
      const now = Date.now();

      if (lockedUntil && lockedUntil.getTime() <= now) {
        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = 0,
               fund_pin_locked_until = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [userId]
        );
        failedAttempts = 0;
      }

      if (lockedUntil && lockedUntil.getTime() > now) {
        const minutesLeft = Math.max(1, Math.ceil((lockedUntil.getTime() - now) / 60000));
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 423,
          message: `Too many invalid PIN attempts. Try again in ${minutesLeft} minute(s).`,
          locked: true,
        };
      }

      const pinOk = await verifyFundPin(userId, fundPin);

      if (!pinOk) {
        const nextAttempts = failedAttempts + 1;
        const shouldLock = nextAttempts >= PIN_MAX_ATTEMPTS;
        const lockUntil = shouldLock ? new Date(Date.now() + PIN_LOCK_MS) : null;

        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = $2,
               fund_pin_locked_until = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [userId, shouldLock ? PIN_MAX_ATTEMPTS : nextAttempts, lockUntil]
        );

        await client.query("COMMIT");

        return {
          ok: false,
          status: shouldLock ? 423 : 401,
          message: shouldLock
            ? "Invalid PIN. Locked for 1 hour."
            : `Invalid fund PIN. ${PIN_MAX_ATTEMPTS - nextAttempts} attempt(s) left`,
          locked: shouldLock,
        };
      }

      await client.query(
        `UPDATE users
         SET fund_pin_failed_attempts = 0,
             fund_pin_locked_until = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [userId]
      );

      await client.query("COMMIT");
      return { ok: true };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }
  }

  async function reverseAndRefund(txRow, userId, amount, reason, extraMeta = {}) {
    if (!txRow?.id) return;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const txCheck = await client.query(
        `SELECT status, meta
         FROM transactions
         WHERE id = $1
         FOR UPDATE`,
        [txRow.id]
      );

      if (!txCheck.rows.length) {
        await client.query("ROLLBACK");
        return;
      }

      const currentStatus = String(txCheck.rows[0].status || "").toLowerCase();
      if (currentStatus !== "pending") {
        await client.query("ROLLBACK");
        return;
      }

      const currentMeta = normalizeMeta(txCheck.rows[0].meta);
      const mergedMeta = mergeMeta(currentMeta, {
        reverseReason: reason,
        ...extraMeta,
        updatedAt: new Date().toISOString(),
      });

      await client.query(
        `UPDATE wallets
         SET balance = balance + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, amount]
      );

      await client.query(
        `UPDATE transactions
         SET status = 'reversed',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [txRow.id, reason, JSON.stringify(mergedMeta)]
      );

      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }
  }
  try {
    const body = req.body || {};
    const userId = req.user?.id || req.user?.userId;

    if (!userId) return respondError(res, 401, "Unauthorized");

    const fundPin = String(
      body.fundPin ??
      body.fund_pin ??
      body.transaction_pin ??
      body.transactionPin ??
      body.pin ??
      ""
    ).trim();

    if (!fundPin) return respondError(res, 400, "Transaction PIN is required");

    const pinCheck = await verifyAndTrackPin(userId, fundPin);
    if (!pinCheck.ok) {
      return respondError(res, pinCheck.status || 401, pinCheck.message || "Invalid fund PIN");
    }

    const customer_id = String(body.customer_id || "").trim();
    const service_id = String(body.service_id || "").trim();
    const variation_id = String(body.variation_id || body.meter_type || body.meterType || "").trim();
    const providerAmount = toNumber(body.amount || body.baseAmount || body.base_amount, 0);
    const request_id = String(body.request_id || body.requestId || body.reference || buildTxnRef("ELECTRICITY")).trim();

    if (!customer_id || !service_id) {
      return respondError(res, 400, "customer_id and service_id are required");
    }

    if (!variation_id) {
      return respondError(res, 400, "variation_id is required");
    }

    if (!providerAmount || providerAmount < 100) {
      return respondError(res, 400, "amount is required and must be at least ₦100");
    }

    const description = `Electricity - ${service_id}`;
    const providerName = await vtuProviderManager.getProviderName("electricity");
    const pricing = await buildRolePricingFromDatabase(
      pool, "electricity", providerAmount, req.user?.role,
      { walletProvider: providerName, productProvider: "*" }
    );
    const amount = pricing.finalPrice;

    let meterVerification;
    try {
      meterVerification = await withTimeout(
        vtuProviderManager.invoke("electricity", "verifyElectricityCustomer", {
          request_id,
          customer_id,
          service_id,
          variation_id,
        }, providerName),
        PROVIDER_TIMEOUT_MS,
        "Provider timeout"
      );
    } catch (err) {
      const providerMessage =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        err?.message ||
        "Meter verification failed";

      return respondError(res, 400, providerMessage);
    }

    const verificationState = isElectricityVerificationSuccessful(meterVerification);
if (!verificationState) {
  const providerMessage = extractElectricityMessage(meterVerification, "Meter verification failed");
  return respondError(res, 400, providerMessage);
}

    const client = await pool.connect();
    let txRow = null;

    try {
      await client.query("BEGIN");

      const walletResult = await client.query(
        "SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE",
        [userId]
      );

      const wallet = walletResult.rows[0];
      if (!wallet) {
        await client.query("ROLLBACK");
        return respondError(res, 404, "Wallet not found");
      }

      const currentBalance = Number(wallet.balance || 0);
      if (currentBalance < amount) {
        await client.query("ROLLBACK");
        return respondError(res, 400, "Insufficient wallet balance");
      }

      await client.query(
        `UPDATE wallets
         SET balance = balance - $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, amount]
      );

      const inserted = await client.query(
        `INSERT INTO transactions
         (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
         VALUES ($1, $2, 'purchase', 'electricity', $3, 'NGN', 'pending', $4, $5, $6, NOW())
         RETURNING *`,
        [
          uid("tx_"),
          userId,
          amount,
          request_id,
          description,
          JSON.stringify({
            customer_id,
            service_id,
            variation_id,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            meterVerification,
            provider: providerName,
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      txRow = inserted.rows[0];
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }

    let providerResponse;

    try {
      providerResponse = await withTimeout(
        vtuProviderManager.invoke("electricity", "buyElectricity", {
          request_id,
          customer_id,
          service_id,
          variation_id,
          amount: providerAmount,
        }, providerName),
        PROVIDER_TIMEOUT_MS,
        "Provider timeout"
      );
    } catch (err) {
      const status = Number(err?.response?.status || 0);
      const providerMessage =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        err?.message ||
        "Provider error";

      if (status && status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
        await reverseAndRefund(
          txRow,
          userId,
          amount,
          `${description} failed`,
          {
            customer_id,
            service_id,
            variation_id,
            request_id,
            providerResponse: err?.response?.data || err?.message,
          }
        );

        return respondError(res, status, providerMessage);
      }

      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          `${description} pending`,
          JSON.stringify({
            customer_id,
            service_id,
            variation_id,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            meterVerification,
            providerError: err?.response?.data || err?.message || "Provider timeout",
            provider: providerName,
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      scheduleIacafeRequery(request_id, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerMessage,
        transaction: {
          ...txRow,
          status: "pending",
        },
        pricing,
        request_id,
      });
    }

    const providerState = classifyElectricityResponse(providerResponse);
    const providerText = extractElectricityMessage(providerResponse, "Electricity purchase failed");

    if (providerState === "pending") {
      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          description,
          JSON.stringify({
            customer_id,
            service_id,
            variation_id,
            amount,
            baseAmount: providerAmount,
            pricing,
            request_id,
            meterVerification,
            providerResponse,
            provider: providerName,
            status: "pending",
          }),
        ]
      );

      scheduleIacafeRequery(request_id, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerText || "Electricity purchase pending",
        transaction: {
          ...txRow,
          status: "pending",
        },
        providerResponse,
        pricing,
        request_id,
      });
    }

    if (providerState === "failed") {
      await reverseAndRefund(
        txRow,
        userId,
        amount,
        `${description} failed`,
        {
          customer_id,
          service_id,
          variation_id,
          request_id,
          providerResponse,
        }
      );

      return respondError(res, 400, providerText || "Electricity purchase failed");
    }

    const providerData = providerResponse?.data || providerResponse || {};
    const token = providerData.token || providerData.voucher || providerData.pin || null;
    const units = providerData.units || null;
    const band = providerData.band || null;
    const customer_name = providerData.customer_name || meterVerification?.data?.customer_name || null;
    const customer_address = providerData.customer_address || meterVerification?.data?.customer_address || null;
    const order_id = providerData.order_id || providerData.id || null;

    await pool.query(
      `UPDATE transactions
       SET status = 'success',
           description = $2,
           meta = $3
       WHERE id = $1`,
      [
        txRow.id,
        description,
        JSON.stringify({
          customer_id,
          service_id,
          variation_id,
          amount,
          baseAmount: providerAmount,
          pricing,
          request_id,
          meterVerification,
          providerResponse,
          token,
          units,
          band,
          customer_name,
          customer_address,
          order_id,
          provider: providerName,
          status: "success",
        }),
      ]
    );

    clearPendingRequery(request_id);

    await addNotification(
      userId,
      "Electricity Purchased",
      `${description} of ₦${amount.toLocaleString("en-NG")} was successful`,
      { transactionId: txRow.id, request_id, providerResponse, token, units, band, pricing },
      true
    );

    return respondOk(
      res,
      {
        transaction: {
          ...txRow,
          status: "success",
        },
        providerResponse,
        pricing,
        request_id,
      },
      "Electricity purchase successful"
    );
  } catch (err) {
    console.error("PROCESS ELECTRICITY PAYMENT ERROR:", safeProviderErrorSummary(err));
    return respondError(res, 500, err?.message || "Unable to process electricity purchase");
  }
}
function requireAdmin(req, res, next) {
  try {
    const token = authHeader(req);
    if (!token) return respondError(res, 401, 'Unauthorized');

    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'admin') return respondError(res, 403, 'Admin access required');

    if (ADMIN_API_KEY) {
      const got = req.headers['x-admin-key'] || req.query.admin_key;
      if (got !== ADMIN_API_KEY) return respondError(res, 403, 'Invalid admin key');
    }

    req.user = decoded;
    next();
  } catch (err) {
    return respondError(res, 401, 'Unauthorized');
  }
}

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
    if (!allowed.includes(String(file.mimetype || "").toLowerCase())) {
      return cb(new Error("Profile picture must be JPG, PNG, or WEBP."));
    }
    cb(null, true);
  }
});

async function uploadAvatarToCloudinary(file, userId) {
  if (!file || !file.buffer) throw new Error("Profile picture file is missing.");
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
    const error = new Error("Cloudinary is not configured. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET to the backend environment.");
    error.code = "CLOUDINARY_NOT_CONFIGURED";
    throw error;
  }

  const publicId = `avatar_${String(userId).replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({
      folder: "funsub/avatars",
      public_id: publicId,
      resource_type: "image",
      overwrite: true,
      invalidate: true,
      transformation: [
        { width: 700, height: 700, crop: "fill", gravity: "auto", quality: "auto", fetch_format: "auto" }
      ]
    }, (error, result) => {
      if (error) return reject(error);
      if (!result || !result.secure_url) return reject(new Error("Cloudinary did not return a secure profile picture URL."));
      resolve({ url: result.secure_url, publicId: result.public_id, bytes: result.bytes || file.size || 0 });
    });
    stream.end(file.buffer);
  });
}

const kycUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, KYC_DIR),
    filename: (req, file, cb) => {
      const safe = file.originalname.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_.-]/g, '');
      cb(null, `kyc-${Date.now()}-${safe}`);
    }
  }),
  limits: { fileSize: 12 * 1024 * 1024 }
});

app.post('/api/auth/register', async (req, res) => {
  try {

    const {
      fullName,
      email,
      phone,
      password,
      confirmPassword,
      state,
      fundPin,
      referralCode,
      role,
      userType,
      accountType
    } = req.body || {};

    // The public registration endpoint can create customer accounts only.
    // Never accept a client-supplied role/account type as authority.
    const requestedAccountType = [role, userType, accountType]
      .map((value) => String(value || '').trim().toLowerCase())
      .filter(Boolean);
    if (requestedAccountType.some((value) => ['admin', 'administrator', 'superadmin', 'super_admin'].includes(value))) {
      return respondError(res, 403, 'Administrator accounts cannot be created through user registration.');
    }

    /*
     * --------------------------------------------------
     * BASIC VALIDATION
     * --------------------------------------------------
     */

    if (
      !fullName ||
      !email ||
      !phone ||
      !password ||
      !confirmPassword ||
      !state ||
      !fundPin
    ) {
      return respondError(
        res,
        400,
        'All fields are required'
      );
    }


    if (
      String(password).length < 6
    ) {
      return respondError(
        res,
        400,
        'Password must be at least 6 characters'
      );
    }


    if (
      String(password) !==
      String(confirmPassword)
    ) {
      return respondError(
        res,
        400,
        'Passwords do not match'
      );
    }


    /*
     * --------------------------------------------------
     * FUND PIN
     * --------------------------------------------------
     */

    const cleanFundPin =
      String(
        fundPin
      ).trim();


    if (
      !/^\d{4}$/.test(
        cleanFundPin
      )
    ) {
      return respondError(
        res,
        400,
        'Fund PIN must be exactly 4 digits'
      );
    }


    /*
     * --------------------------------------------------
     * OPTIONAL REFERRAL CODE
     *
     * Empty referral code is allowed.
     * If supplied, validate it using the
     * EXISTING referral module.
     * --------------------------------------------------
     */

    const cleanReferralCode =
      String(
        referralCode || ''
      ).trim();


    if (
      cleanReferralCode
    ) {

      const referralCheck =
        await referralModule.verifyReferralCode(
          cleanReferralCode
        );


      if (
        !referralCheck.valid
      ) {
        return respondError(
          res,
          400,
          referralCheck.message ||
          'Invalid referral code.'
        );
      }

    }


    /*
     * --------------------------------------------------
     * NORMALIZE USER INFORMATION
     * --------------------------------------------------
     */

    const normalizedEmail =
      normalizeEmail(
        email
      );


    const normalizedPhone =
      normalizePhone(
        phone
      );


    /*
     * --------------------------------------------------
     * CHECK DUPLICATE EMAIL / PHONE
     * --------------------------------------------------
     */

    const exists =
      await query(
        `
          SELECT id
          FROM users

          WHERE
            email = $1
            OR phone = $2

          LIMIT 1
        `,
        [
          normalizedEmail,
          normalizedPhone
        ]
      );


    if (
      exists.rows[0]
    ) {
      return respondError(
        res,
        409,
        'User already exists'
      );
    }


    /*
     * --------------------------------------------------
     * HASH PASSWORD + FUND PIN
     * --------------------------------------------------
     */

    const password_hash =
      await bcrypt.hash(
        String(password),
        10
      );


    const fund_pin_hash =
      await bcrypt.hash(
        cleanFundPin,
        10
      );


    /*
     * --------------------------------------------------
     * CREATE USER
     * --------------------------------------------------
     *
     * IMPORTANT:
     *
     * We DO NOT generate the referral code here.
     *
     * referrer.js is responsible for generating
     * the user's unique referral code through:
     *
     * ensureUserReferralCode()
     *
     * --------------------------------------------------
     */

    const userId =
      uid(
        'usr_'
      );


    const inserted =
      await query(
        `
          INSERT INTO users
          (
            id,
            role,
            full_name,
            email,
            phone,
            password_hash,
            fund_pin_hash,
            fund_pin_set,
            state,
            avatar_url,
            kyc_status,
            profile_complete,
            online,
            created_at,
            updated_at
          )

          VALUES
          (
            $1,
            'user',
            $2,
            $3,
            $4,
            $5,
            $6,
            true,
            $7,
            NULL,
            'unverified',
            false,
            false,
            NOW(),
            NOW()
          )

          RETURNING
            id,
            role,
            full_name,
            email,
            phone,
            state,
            avatar_url,
            kyc_status,
            profile_complete,
            online,
            created_at,
            fund_pin_set
        `,
        [
          userId,
          fullName.trim(),
          normalizedEmail,
          normalizedPhone,
          password_hash,
          fund_pin_hash,
          state.trim()
        ]
      );


    /*
     * --------------------------------------------------
     * MAKE SURE THIS USER HAS THEIR OWN REFERRAL CODE
     *
     * This is handled by referrer.js.
     * --------------------------------------------------
     */

    let userReferralCode = null;


    try {

      userReferralCode =
        await referralModule.ensureUserReferralCode(
          userId
        );

    } catch (referralCodeError) {

      console.error(
        'USER REFERRAL CODE ERROR:',
        referralCodeError?.message ||
        referralCodeError
      );

      /*
       * Do not fail the registration because of
       * a referral-code assignment error.
       *
       * The referral module already has retry logic.
       */
    }


    /*
     * --------------------------------------------------
     * CREATE WALLET
     * --------------------------------------------------
     */

    await ensureWallet(
      userId
    );


    /*
     * --------------------------------------------------
     * ATTACH REFERRER
     *
     * IMPORTANT:
     *
     * This ONLY creates the relationship.
     *
     * NO ₦100 reward is given here.
     *
     * The reward will happen later inside
     * processReferralFunding() when the referred
     * user's qualifying funding reaches ₦5,000.
     * --------------------------------------------------
     */

    let referralAttached = false;


    if (
      cleanReferralCode
    ) {

      try {

        const referralResult =
          await referralModule.attachReferralToNewUser(
            userId,
            cleanReferralCode
          );


        referralAttached =
          referralResult?.attached === true;


        if (
          !referralAttached
        ) {

          console.warn(
            'REFERRAL WAS NOT ATTACHED:',
            referralResult?.reason ||
            'Unknown reason'
          );

        }

      } catch (referralError) {

        console.error(
          'ATTACH REFERRAL ERROR:',
          referralError?.message ||
          referralError
        );


        /*
         * Registration itself can still succeed.
         *
         * However, if the referral was previously
         * validated but could not be attached, we
         * expose a warning in the server log.
         */

      }

    }


    /*
     * --------------------------------------------------
     * WELCOME NOTIFICATION
     * --------------------------------------------------
     */

    await addNotification(
      userId,
      'Welcome to PhoneStop',
      'Registration successful',
      {
        type: 'auth'
      },
      true
    );


    /*
     * --------------------------------------------------
     * ISSUE USER TOKEN
     * --------------------------------------------------
     */

    const token =
      signToken({
        id: userId,
        role: 'user',
        fundPinSet: true
      });


    /*
     * --------------------------------------------------
     * RETURN USER
     * --------------------------------------------------
     */

    const user =
      {
        ...inserted.rows[0],

        referral_code:
          userReferralCode ||
          null,

        referral_attached:
          referralAttached
      };


    return respondOk(
      res,
      {
        token,
        user
      },
      'Registration successful'
    );


  } catch (err) {

    console.error(
      'REGISTER ERROR:',
      err
    );


    return respondError(
      res,
      500,
      'Server error'
    );

  }
});
app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, email, phone, password } = req.body || {};
    const raw = identifier || email || phone || '';
    const cleanEmail = normalizeEmail(raw);
    const cleanPhone = normalizePhone(raw);

    if (!raw || !password) {
      return respondError(res, 400, 'Identifier and password are required');
    }

    const result = await query(
      `SELECT
         id,
         role,
         full_name,
         email,
         phone,
         password_hash,
         state,
         avatar_url,
         kyc_status,
         profile_complete,
         online,
         account_status,
         restriction_reason,
         suspended_until,
         created_at
       FROM users
       WHERE email = $1 OR phone = $2
       LIMIT 1`,
      [cleanEmail, cleanPhone]
    );

    const user = result.rows[0];

    if (!user) {
      return respondError(res, 401, 'Invalid credentials');
    }

    const ok = await bcrypt.compare(
      String(password),
      user.password_hash
    );

    if (!ok) {
      return respondError(res, 401, 'Invalid credentials');
    }

    // A valid administrator password is still not valid for the user portal.
    const loginRole = String(user.role || '').trim().toLowerCase();
    if (loginRole === 'admin') {
      return respondError(res, 403, 'Administrator accounts must sign in through the admin login portal.');
    }
    if (!['user', 'agent'].includes(loginRole)) {
      return respondError(res, 403, 'This account is not authorized to use the user portal.');
    }

    // Blocked accounts cannot log in and no authorization token is created.
    const accountStatus = String(
      user.account_status || 'active'
    ).toLowerCase();

    if (accountStatus === 'blocked') {
      return respondError(
        res,
        403,
        'Your account is blocked.'
      );
    }

    await query(
      `UPDATE users
       SET online = true,
           last_login_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [user.id]
    );

    const wallet = await ensureWallet(user.id);
    const token = signToken({
      id: user.id,
      role: user.role
    });

    await addNotification(
      user.id,
      'Login successful',
      'You are now logged in',
      { type: 'auth' },
      true
    );

    return respondOk(
      res,
      {
        token,
        user: {
          ...user,
          password_hash: undefined
        },
        wallet: {
          id: wallet.id,
          balance: Number(wallet.balance).toFixed(2),
          currency: wallet.currency
        }
      },
      'Login successful'
    );
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});
app.get(
  "/api/manual-funding",
  requireAuth,
  async (req, res) => {
    try {

      const userId =
        req.user.id;


      /*
       * User authentication has already been
       * verified by requireAuth.
       *
       * userId is available if we later need
       * to record funding requests/history.
       *
       * At the moment, the configuration itself
       * is global for all authenticated users.
       */

      const [
        accountsResult,
        contactsResult
      ] = await Promise.all([

        /*
         * ACTIVE PAYMENT ACCOUNTS
         */
        pool.query(`
          SELECT
            id,
            account_name,
            account_number,
            bank_name,
            logo_url,
            sort_order

          FROM manual_funding_accounts

          WHERE is_active = TRUE

          ORDER BY
            sort_order ASC,
            created_at ASC
        `),


        /*
         * ACTIVE CONTACT LINKS
         */
        pool.query(`
          SELECT
            id,
            type,
            label,
            url,
            sort_order

          FROM manual_funding_contacts

          WHERE is_active = TRUE

          ORDER BY
            sort_order ASC,
            created_at ASC
        `)

      ]);


      return respondOk(
        res,
        {
          accounts:
            accountsResult.rows,

          contacts:
            contactsResult.rows
        },
        "Manual funding configuration loaded."
      );


    } catch (err) {

      console.error(
        "MANUAL FUNDING CONFIG ERROR:",
        err?.message || err
      );


      return respondError(
        res,
        500,
        "Unable to load manual funding configuration."
      );

    }
  }
);
app.post(
  "/api/kyc/selfie",
  requireAuth,
  kycSelfieUpload.single("selfie"),
  async (req, res) => {
    try {
      const userId =
        req.user.id;

      if (
        !req.file ||
        !req.file.buffer
      ) {
        return respondError(
          res,
          400,
          "Selfie image is required."
        );
      }

      const existingResult =
        await query(
          `
          SELECT
            *
          FROM kyc_requests

          WHERE user_id = $1

          ORDER BY
            submitted_at DESC NULLS LAST,
            created_at DESC

          LIMIT 1
          `,
          [userId]
        );

      const existing =
        existingResult.rows[0];

      if (
        existing &&
        String(
          existing.status || ""
        )
          .trim()
          .toLowerCase() ===
          "approved"
      ) {
        return respondError(
          res,
          409,
          "Your KYC has already been approved."
        );
      }

      /*
       * Upload the new selfie.
       * A Retake simply calls this route again.
       */
      const uploaded =
        await uploadKycSelfie(
          req.file,
          userId
        );

      if (
        !uploaded ||
        !uploaded.url
      ) {
        throw new Error(
          "Unable to store selfie."
        );
      }

      let result;

      /*
       * If the user already has a KYC record,
       * only update the selfie fields.
       */
      if (existing) {

        result =
          await query(
            `
            UPDATE kyc_requests

            SET
              selfie_url = $2,
              selfie_public_id = $3,
              selfie_storage_provider = $4,
              selfie_mime_type = $5,
              selfie_size = $6,
              selfie_uploaded_at = NOW(),
              updated_at = NOW()

            WHERE
              id = $1
              AND user_id = $7

            RETURNING *
            `,
            [
              existing.id,
              uploaded.url,
              uploaded.publicId,
              "cloudinary",
              req.file.mimetype,
              uploaded.bytes,
              userId
            ]
          );

      } else {

        /*
         * No KYC record exists yet.
         *
         * We create the temporary KYC record now
         * because the selfie is uploaded before the
         * rest of the KYC information is submitted.
         *
         * id_type is explicitly set to 'other' here.
         * This prevents a NOT NULL violation.
         *
         * The /api/kyc route will replace 'other'
         * with the user's actual ID type when the
         * complete KYC form is submitted.
         */
        const kycId =
          crypto.randomUUID();

        result =
          await query(
            `
            INSERT INTO kyc_requests
            (
              id,
              user_id,
              status,

              id_type,

              selfie_url,
              selfie_public_id,
              selfie_storage_provider,
              selfie_mime_type,
              selfie_size,
              selfie_uploaded_at,

              created_at,
              updated_at
            )

            VALUES
            (
              $1,
              $2,
              'pending',

              'other',

              $3,
              $4,
              $5,
              $6,
              $7,
              NOW(),

              NOW(),
              NOW()
            )

            RETURNING *
            `,
            [
              kycId,
              userId,
              uploaded.url,
              uploaded.publicId,
              "cloudinary",
              req.file.mimetype,
              uploaded.bytes
            ]
          );
      }

      const kyc =
        result.rows[0];

      return respondOk(
        res,
        {
          selfie: {
            uploaded: true,
            url: uploaded.url,
            publicId:
              uploaded.publicId,
            mimeType:
              req.file.mimetype,
            size:
              uploaded.bytes
          },

          kyc
        },
        "Selfie uploaded successfully."
      );

    } catch (err) {

      console.error(
        "USER KYC SELFIE ERROR:",
        err?.message || err
      );

      if (
        err?.code ===
        "LIMIT_FILE_SIZE"
      ) {
        return respondError(
          res,
          413,
          "Selfie image is too large."
        );
      }

      return respondError(
        res,
        500,
        err?.message ||
        "Unable to upload selfie."
      );
    }
  }
);
app.post(
  "/api/kyc",
  requireAuth,
  async (req, res) => {
    try {
      const userId =
        req.user.id;

      const body =
        req.body || {};

      const fullName =
        String(
          body.full_name ||
          body.fullName ||
          ""
        ).trim();

      const email =
        String(
          body.email ||
          ""
        )
          .trim()
          .toLowerCase();

      const phone =
        String(
          body.phone ||
          ""
        ).trim();

      const dateOfBirth =
        String(
          body.date_of_birth ||
          body.dateOfBirth ||
          ""
        ).trim();

      const idType =
        String(
          body.id_type ||
          body.idType ||
          ""
        ).trim();

      const idNumber =
        String(
          body.id_number ||
          body.idNumber ||
          ""
        ).trim();

      const state =
        String(
          body.state ||
          ""
        ).trim();

      const address =
        String(
          body.address ||
          ""
        ).trim();

      if (!fullName) {
        return respondError(
          res,
          400,
          "Full name is required."
        );
      }

      if (
        !email ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/
          .test(email)
      ) {
        return respondError(
          res,
          400,
          "A valid email address is required."
        );
      }

      if (
        !phone ||
        phone.replace(
          /\D/g,
          ""
        ).length < 7
      ) {
        return respondError(
          res,
          400,
          "A valid phone number is required."
        );
      }

      if (!dateOfBirth) {
        return respondError(
          res,
          400,
          "Date of birth is required."
        );
      }

      if (!idType) {
        return respondError(
          res,
          400,
          "ID type is required."
        );
      }

      if (!idNumber) {
        return respondError(
          res,
          400,
          "ID number is required."
        );
      }

      if (!state) {
        return respondError(
          res,
          400,
          "State is required."
        );
      }

      if (
        address.length < 5
      ) {
        return respondError(
          res,
          400,
          "Address is required."
        );
      }

      /*
       * Get the latest KYC record.
       */
      const existingResult =
        await query(
          `
          SELECT *
          FROM kyc_requests

          WHERE user_id = $1

          ORDER BY
            submitted_at DESC NULLS LAST,
            created_at DESC

          LIMIT 1
          `,
          [userId]
        );

      const existing =
        existingResult.rows[0];

      if (
        existing &&
        String(
          existing.status || ""
        )
          .trim()
          .toLowerCase() ===
          "approved"
      ) {
        return respondError(
          res,
          409,
          "Your KYC has already been approved."
        );
      }

      /*
       * A selfie must already have been
       * captured/uploaded.
       */
      if (
        !existing ||
        !String(
          existing.selfie_url || ""
        ).trim()
      ) {
        return respondError(
          res,
          400,
          "Please capture your selfie before submitting KYC."
        );
      }

      let result;

      if (existing) {
        result =
          await query(
            `
            UPDATE kyc_requests

            SET
              full_name = $2,
              email = $3,
              phone = $4,
              date_of_birth = $5,
              id_type = $6,
              id_number = $7,
              state = $8,
              address = $9,

              status =
                CASE
                  WHEN status = 'rejected'
                    THEN 'pending'
                  ELSE status
                END,

              submitted_at =
                NOW(),

              reviewed_at =
                CASE
                  WHEN status = 'rejected'
                    THEN NULL
                  ELSE reviewed_at
                END,

              admin_note =
                CASE
                  WHEN status = 'rejected'
                    THEN NULL
                  ELSE admin_note
                END,

              updated_at =
                NOW()

            WHERE
              id = $1
              AND user_id = $10

            RETURNING *
            `,
            [
              existing.id,
              fullName,
              email,
              phone,
              dateOfBirth,
              idType,
              idNumber,
              state,
              address,
              userId
            ]
          );
      } else {
        const kycId =
          crypto.randomUUID();

        result =
          await query(
            `
            INSERT INTO kyc_requests
            (
              id,
              user_id,

              full_name,
              email,
              phone,
              date_of_birth,

              id_type,
              id_number,

              state,
              address,

              status,

              submitted_at,
              created_at,
              updated_at
            )

            VALUES
            (
              $1,
              $2,

              $3,
              $4,
              $5,
              $6,

              $7,
              $8,

              $9,
              $10,

              'pending',

              NOW(),
              NOW(),
              NOW()
            )

            RETURNING *
            `,
            [
              kycId,
              userId,

              fullName,
              email,
              phone,
              dateOfBirth,

              idType,
              idNumber,

              state,
              address
            ]
          );
      }

      const kyc =
        result.rows[0];

      await query(
        `
        UPDATE users

        SET
          kyc_status = 'pending',
          updated_at = NOW()

        WHERE id = $1
        `,
        [userId]
      );

      return respondOk(
        res,
        {
          kyc
        },
        "KYC submitted successfully."
      );

    } catch (err) {
      console.error(
        "USER KYC SUBMISSION ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to submit KYC."
      );
    }
  }
);
app.get(
  "/api/kyc",
  requireAuth,
  async (req, res) => {
    try {
      const userId =
        req.user.id;

      const result =
        await query(
          `
          SELECT
            id,
            user_id,

            full_name,
            email,
            phone,
            date_of_birth,

            id_type,
            id_number,

            state,
            address,

            status,
            admin_note,

            submitted_at,
            reviewed_at,

            selfie_url,
            selfie_public_id,
            selfie_storage_provider,
            selfie_mime_type,
            selfie_size,
            selfie_uploaded_at,

            created_at,
            updated_at

          FROM kyc_requests

          WHERE user_id = $1

          ORDER BY
            submitted_at DESC NULLS LAST,
            created_at DESC

          LIMIT 1
          `,
          [userId]
        );

      const kyc =
        result.rows[0] ||
        null;

      return respondOk(
        res,
        {
          kyc
        },
        "KYC status loaded."
      );

    } catch (err) {
      console.error(
        "USER KYC STATUS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load KYC status."
      );
    }
  }
);
/* JWT authorization refresh */
app.post(
  '/api/auth/session/refresh',
  async (req, res) => {
    try {
      const authHeaderValue =
        req.headers.authorization || '';

      if (
        !authHeaderValue.startsWith('Bearer ')
      ) {
        return respondError(
          res,
          401,
          'Authorization token required'
        );
      }

      const token =
        authHeaderValue.slice(7).trim();

      let decoded;

      try {
        decoded = jwt.verify(
          token,
          JWT_SECRET
        );
      } catch (err) {
        return respondError(
          res,
          401,
          'User session expired. Please login again.'
        );
      }

      const result = await query(
        `SELECT
           id,
           role,
           full_name,
           email,
           phone,
           state,
           avatar_url,
           kyc_status,
           profile_complete,
           online,
           account_status,
           restriction_reason,
           suspended_until,
           created_at,
           updated_at
         FROM users
         WHERE id = $1
         LIMIT 1`,
        [decoded.id]
      );

      const user =
        result.rows[0];

      if (!user) {
        return respondError(
          res,
          401,
          'User not found'
        );
      }

      const refreshRole = String(user.role || '').trim().toLowerCase();
      if (refreshRole === 'admin') {
        return respondError(res, 403, 'Administrator accounts must use the admin login portal.');
      }
      if (!['user', 'agent'].includes(refreshRole)) {
        return respondError(res, 403, 'A valid user account is required to refresh this session.');
      }

      const accountStatus =
        String(
          user.account_status || 'active'
        ).toLowerCase();

      if (
        accountStatus === 'blocked'
      ) {
        return respondError(
          res,
          403,
          'Your account is blocked.'
        );
      }

      if (
        accountStatus === 'suspended'
      ) {
        return respondError(
          res,
          403,
          'Your account is suspended.'
        );
      }

      const newToken =
        signToken({
          id: user.id,
          role: user.role
        });

      return respondOk(
        res,
        {
          token: newToken,
          expiresIn:
            USER_JWT_EXPIRES_IN
        },
        'User session refreshed successfully.'
      );

    } catch (err) {
      console.error(
        'USER SESSION REFRESH ERROR:',
        err?.message || err
      );

      return respondError(
        res,
        500,
        'Unable to refresh user session.'
      );
    }
  }
);

/* ELECTRICITY */
app.post("/api/services/electricity/verify", requireAuth, async (req, res) => {
  try {
    const body = req.body || {};

    const customer_id = String(
      body.customer_id || body.customerId || body.meter_number || body.meterNumber || ""
    ).trim();

    const service_id = String(
      body.service_id || body.serviceId || body.provider || body.disco || ""
    ).trim();

    const variation_id = String(
      body.variation_id || body.variationId || body.meter_type || body.meterType || "prepaid"
    ).trim();

    if (!customer_id || !service_id || !variation_id) {
      return respondError(res, 400, "customer_id, service_id and variation_id are required");
    }

    const activeProvider = await vtuProviderManager.getProviderName("electricity");
    const result = await vtuProviderManager.invoke("electricity", "verifyElectricityCustomer", {
      customer_id,
      service_id,
      variation_id,
    }, activeProvider);

    const customerName =
      result?.data?.customer_name ||
      result?.customer_name ||
      result?.data?.name ||
      result?.name ||
      null;

    const customerAddress =
      result?.data?.customer_address ||
      result?.customer_address ||
      result?.data?.address ||
      result?.address ||
      null;

    return respondOk(
      res,
      {
        verified: true,
        customer_name: customerName,
        customer_address: customerAddress,
        customer_id,
        service_id,
        variation_id,
        raw: result,
      },
      "Meter verified"
    );
  } catch (err) {
    const code = String(
      err?.code ||
      err?.response?.data?.error?.code ||
      err?.response?.data?.code ||
      ""
    ).trim().toLowerCase();

    const message =
      err?.response?.data?.error?.message ||
      err?.response?.data?.message ||
      err?.message ||
      "Unable to verify meter";

    return respondError(res, code === "customer_not_found" ? 404 : 400, message);
  }
});
app.get(
  "/api/announcements",
  requireAuth,
  async (req, res) => {
    try {
      const userId = req.user?.id;

      if (!userId) {
        return respondError(
          res,
          401,
          "Unauthorized."
        );
      }

      const [quickAlertsResult, promosResult] =
        await Promise.all([
          query(
            `
            SELECT
              a.id,
              a.type,
              a.title,
              a.message,
              a.is_active,
              a.starts_at,
              a.ends_at,
              a.created_at,
              av.last_shown_at
            FROM announcements a
            LEFT JOIN announcement_views av
              ON av.announcement_id = a.id
             AND av.user_id = $1
            WHERE a.type = 'quick_alert'
              AND a.is_active = TRUE
              AND (
                a.starts_at IS NULL
                OR a.starts_at <= NOW()
              )
              AND (
                a.ends_at IS NULL
                OR a.ends_at > NOW()
              )
              AND (
                av.last_shown_at IS NULL
                OR av.last_shown_at <= NOW() - INTERVAL '4 hours'
              )
            ORDER BY a.created_at DESC
            `,
            [userId]
          ),

          query(`
            SELECT
              a.id,
              a.type,
              a.title,
              a.message,
              a.image_url,
              a.video_url,
              a.button_text,
              a.button_url,
              a.is_active,
              a.starts_at,
              a.ends_at,
              a.created_at
            FROM announcements a
            WHERE a.type = 'promo'
              AND a.is_active = TRUE
              AND (
                a.starts_at IS NULL
                OR a.starts_at <= NOW()
              )
              AND (
                a.ends_at IS NULL
                OR a.ends_at > NOW()
              )
            ORDER BY a.created_at DESC
          `)
        ]);

      return respondOk(
        res,
        {
          quickAlerts: quickAlertsResult.rows,
          promos: promosResult.rows
        },
        "Announcements loaded."
      );
    } catch (err) {
      console.error(
        "USER ANNOUNCEMENTS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load announcements."
      );
    }
  }
);

app.post(
  "/api/announcements/:announcementId/shown",
  requireAuth,
  async (req, res) => {
    try {
      const userId = req.user?.id;
      const announcementId = String(
        req.params.announcementId || ""
      ).trim();

      if (!userId) {
        return respondError(
          res,
          401,
          "Unauthorized."
        );
      }

      if (!announcementId) {
        return respondError(
          res,
          400,
          "Announcement ID is required."
        );
      }

      const announcementResult =
        await query(
          `
          SELECT
            id,
            type,
            is_active,
            starts_at,
            ends_at
          FROM announcements
          WHERE id = $1
          LIMIT 1
          `,
          [announcementId]
        );

      const announcement =
        announcementResult.rows[0];

      if (!announcement) {
        return respondError(
          res,
          404,
          "Announcement not found."
        );
      }

      if (announcement.type !== "quick_alert") {
        return respondError(
          res,
          400,
          "Only quick alerts can be marked as shown."
        );
      }

      if (!announcement.is_active) {
        return respondError(
          res,
          400,
          "This quick alert is no longer active."
        );
      }

      const now = new Date();

      if (
        announcement.starts_at &&
        new Date(announcement.starts_at) > now
      ) {
        return respondError(
          res,
          400,
          "This quick alert has not started yet."
        );
      }

      if (
        announcement.ends_at &&
        new Date(announcement.ends_at) <= now
      ) {
        return respondError(
          res,
          400,
          "This quick alert has expired."
        );
      }

      await query(
        `
        INSERT INTO announcement_views
        (
          id,
          announcement_id,
          user_id,
          last_shown_at,
          created_at,
          updated_at
        )
        VALUES
        (
          $1,
          $2,
          $3,
          NOW(),
          NOW(),
          NOW()
        )
        ON CONFLICT (
          announcement_id,
          user_id
        )
        DO UPDATE SET
          last_shown_at = NOW(),
          updated_at = NOW()
        `,
        [
          uid("anview_"),
          announcementId,
          userId
        ]
      );

      return respondOk(
        res,
        {
          announcementId,
          shownAt: new Date().toISOString()
        },
        "Quick alert marked as shown."
      );
    } catch (err) {
      console.error(
        "MARK ANNOUNCEMENT SHOWN ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to record announcement view."
      );
    }
  }
);
app.post("/api/services/electricity", requireAuth, async (req, res) => {
  try {
    const body = req.body || {};

    const customer_id = String(
      body.customer_id || body.customerId || body.meter_number || body.meterNumber || ""
    ).trim();

    const service_id = String(
      body.service_id || body.serviceId || body.provider || body.disco || ""
    ).trim();

    const variation_id = String(
      body.variation_id || body.variationId || body.meter_type || body.meterType || "prepaid"
    ).trim();

    const amount = Number(
      String(body.amount || body.finalPrice || body.final_price || "").replace(/[^\d.]/g, "")
    );

    const request_id = String(
      body.request_id || body.requestId || body.reference || buildTxnRef("ELECTRICITY")
    ).trim();

    const fundPin = String(
      body.fundPin || body.fund_pin || body.transaction_pin || body.transactionPin || body.pin || ""
    ).trim();

    if (!customer_id || !service_id || !variation_id) {
      return respondError(res, 400, "customer_id, service_id and variation_id are required");
    }

    if (!Number.isFinite(amount) || amount < 100) {
      return respondError(res, 400, "amount is required and must be at least ₦100");
    }

    if (!fundPin) {
      return respondError(res, 400, "Transaction PIN is required");
    }

    return processElectricityPayment(req, res);
  } catch (err) {
    console.error("ELECTRICITY ROUTE ERROR:", safeProviderErrorSummary(err));
    return respondError(
      res,
      err?.response?.status || 500,
      err?.response?.data?.error?.message || err?.response?.data?.message || err?.message || "Unable to process electricity purchase"
    );
  }
});

app.post('/api/auth/fund-pin', requireAuth, async (req, res) => {
  try {
    const { oldPin, newPin } = req.body || {};

    if (!oldPin || !newPin) {
      return respondError(res, 400, 'oldPin and newPin are required');
    }

    if (!/^\d{4}$/.test(String(newPin))) {
      return respondError(res, 400, 'New fund PIN must be exactly 4 digits');
    }

    const ok = await verifyFundPin(req.user.id, oldPin);
    if (!ok) {
      return respondError(res, 400, 'Invalid current fund PIN');
    }

    const newHash = await bcrypt.hash(String(newPin), 10);

    await query(
      `UPDATE users
       SET fund_pin_hash = $2,
           fund_pin_set = true,
           updated_at = NOW()
       WHERE id = $1`,
      [req.user.id, newHash]
    );

    return respondOk(res, {}, 'Fund PIN updated');
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Unable to update fund PIN');
  }
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
  const userId = req.user.id;
  const result = await query(
    `SELECT id, role, full_name, email, phone, state, avatar_url, kyc_status, profile_complete, online, created_at, updated_at, last_login_at
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [userId]
  );

  const wallet = await ensureWallet(userId);

  return respondOk(res, {
    user: result.rows[0],
    wallet: {
      id: wallet.id,
      balance: Number(wallet.balance).toFixed(2),
      currency: wallet.currency
    }
  });
});
     

app.post("/api/services/epins", requireAuth, async (req, res) => {
  const PROVIDER_TIMEOUT_MS = 60_000;
  const PIN_MAX_ATTEMPTS = 4;
  const PIN_LOCK_MS = 60 * 60 * 1000;

  function normalizeMeta(meta) {
    if (!meta) return {};
    if (typeof meta === "object" && !Array.isArray(meta)) return meta;

    if (typeof meta === "string") {
      try {
        const parsed = JSON.parse(meta);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return { rawMeta: meta };
      }
    }

    return {};
  }

  function mergeMeta(oldMeta, extraMeta) {
    return {
      ...normalizeMeta(oldMeta),
      ...(extraMeta && typeof extraMeta === "object" ? extraMeta : {})
    };
  }

  async function verifyAndTrackPin(userId, fundPin) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const stateResult = await client.query(
        `SELECT
           COALESCE(fund_pin_failed_attempts, 0) AS failed_attempts,
           fund_pin_locked_until
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [userId]
      );

      const row = stateResult.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, message: "User not found" };
      }

      let failedAttempts = Number(row.failed_attempts || 0);
      const lockedUntil = row.fund_pin_locked_until ? new Date(row.fund_pin_locked_until) : null;
      const now = Date.now();

      if (lockedUntil && lockedUntil.getTime() <= now) {
        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = 0,
               fund_pin_locked_until = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [userId]
        );
        failedAttempts = 0;
      }

      if (lockedUntil && lockedUntil.getTime() > now) {
        const minutesLeft = Math.max(1, Math.ceil((lockedUntil.getTime() - now) / 60000));
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 423,
          message: `Too many invalid PIN attempts. Try again in ${minutesLeft} minute(s).`,
          locked: true,
        };
      }

      const pinOk = await verifyFundPin(userId, fundPin);

      if (!pinOk) {
        const nextAttempts = failedAttempts + 1;
        const shouldLock = nextAttempts >= PIN_MAX_ATTEMPTS;
        const lockUntil = shouldLock ? new Date(Date.now() + PIN_LOCK_MS) : null;

        await client.query(
          `UPDATE users
           SET fund_pin_failed_attempts = $2,
               fund_pin_locked_until = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [userId, shouldLock ? PIN_MAX_ATTEMPTS : nextAttempts, lockUntil]
        );

        await client.query("COMMIT");

        return {
          ok: false,
          status: shouldLock ? 423 : 401,
          message: shouldLock
            ? "Invalid PIN. Locked for 1 hour."
            : `Invalid fund PIN. ${PIN_MAX_ATTEMPTS - nextAttempts} attempt(s) left`,
          locked: shouldLock,
        };
      }

      await client.query(
        `UPDATE users
         SET fund_pin_failed_attempts = 0,
             fund_pin_locked_until = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [userId]
      );

      await client.query("COMMIT");
      return { ok: true };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async function reverseAndRefund(txRow, userId, amount, reason, extraMeta = {}) {
    if (!txRow?.id) return;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const txCheck = await client.query(
        `SELECT status, meta
         FROM transactions
         WHERE id = $1
         FOR UPDATE`,
        [txRow.id]
      );

      if (!txCheck.rows.length) {
        await client.query("ROLLBACK");
        return;
      }

      const currentStatus = String(txCheck.rows[0].status || "").toLowerCase();
      if (currentStatus !== "pending") {
        await client.query("ROLLBACK");
        return;
      }

      const currentMeta = normalizeMeta(txCheck.rows[0].meta);
      const mergedMeta = mergeMeta(currentMeta, {
        reverseReason: reason,
        ...extraMeta,
        updatedAt: new Date().toISOString(),
      });

      await client.query(
        `UPDATE wallets
         SET balance = balance + $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, amount]
      );

      await client.query(
        `UPDATE transactions
         SET status = 'reversed',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [txRow.id, reason, JSON.stringify(mergedMeta)]
      );

      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  try {
    const body = req.body || {};
    const userId = req.user?.id || req.user?.userId;
    if (!userId) return respondError(res, 401, "Unauthorized");

    const fundPin = String(
      body.fundPin ??
      body.fund_pin ??
      body.transaction_pin ??
      body.transactionPin ??
      body.pin ??
      ""
    ).trim();

    if (!fundPin) {
      return respondError(res, 400, "Transaction PIN is required");
    }

    const pinCheck = await verifyAndTrackPin(userId, fundPin);
    if (!pinCheck.ok) {
      return respondError(res, pinCheck.status || 401, pinCheck.message || "Invalid fund PIN");
    }

    const service_id = String(body.service_id || "").trim().toLowerCase();
    const value = toNumber(body.value || body.amount || 0, 0);
    const quantity = Math.max(1, Math.floor(toNumber(body.quantity || 1, 1)));
    const request_id = String(body.request_id || body.requestId || body.reference || buildTxnRef("EPIN")).trim();

    if (!["mtn", "airtel", "glo", "9mobile"].includes(service_id)) {
      return respondError(res, 400, "service_id must be mtn, airtel, glo, or 9mobile");
    }

    if (![100, 200, 500, 1000].includes(value)) {
      return respondError(res, 400, "value must be 100, 200, 500, or 1000");
    }

    if (quantity < 1 || quantity > 200) {
      return respondError(res, 400, "quantity must be between 1 and 200");
    }

    const faceValue = value * quantity;
    const providerCharge = Number((faceValue * 0.98).toFixed(2));
    const discountAmount = Number((faceValue - providerCharge).toFixed(2));
    const pricing = await buildRolePricingFromDatabase(
      pool, "recharge_pin", faceValue, req.user?.role,
      { walletProvider: "iacafe", productProvider: service_id }
    );
    const purchaseAmount = pricing.finalPrice;
    const description = `ePINs - ${service_id.toUpperCase()} × ${quantity}`;

    const client = await pool.connect();
    let txRow = null;

    try {
      await client.query("BEGIN");

      const walletResult = await client.query(
        "SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE",
        [userId]
      );

      const wallet = walletResult.rows[0];
      if (!wallet) {
        await client.query("ROLLBACK");
        return respondError(res, 404, "Wallet not found");
      }

      const currentBalance = Number(wallet.balance || 0);
      if (currentBalance < purchaseAmount) {
        await client.query("ROLLBACK");
        return respondError(res, 400, "Insufficient wallet balance");
      }

      await client.query(
        `UPDATE wallets
         SET balance = balance - $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, purchaseAmount]
      );

      const inserted = await client.query(
        `INSERT INTO transactions
         (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
         VALUES ($1, $2, 'purchase', 'recharge_pin', $3, 'NGN', 'pending', $4, $5, $6, NOW())
         RETURNING *`,
        [
          uid("tx_"),
          userId,
          purchaseAmount,
          request_id,
          description,
          JSON.stringify({
            service_id,
            value,
            quantity,
            faceValue,
            purchaseAmount,
            pricing,
            providerCharge,
            discountAmount,
            request_id,
            provider: "iacafe",
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      txRow = inserted.rows[0];
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {}
      throw err;
    } finally {
      client.release();
    }

    let providerResponse;

    try {
      providerResponse = await withTimeout(
        iacafe.buyEpins({
          request_id,
          service_id,
          value,
          quantity,
        }),
        PROVIDER_TIMEOUT_MS,
        "Provider timeout"
      );
    } catch (err) {
      console.error("EPIN PROVIDER CALL ERROR:", safeProviderErrorSummary(err));

      const status = Number(err?.response?.status || 0);
      const providerMessage =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        err?.message ||
        "Provider error";

      if (status && status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
        await reverseAndRefund(
          txRow,
          userId,
          purchaseAmount,
          `${description} failed`,
          {
            service_id,
            value,
            quantity,
            faceValue,
            providerCharge,
            discountAmount,
            request_id,
            providerResponse: err?.response?.data || err?.message,
          }
        );

        return respondError(res, status, providerMessage);
      }

      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          `${description} pending`,
          JSON.stringify({
            service_id,
            value,
            quantity,
            faceValue,
            purchaseAmount,
            pricing,
            providerCharge,
            discountAmount,
            request_id,
            providerError: err?.response?.data || err?.message || "Provider timeout",
            provider: "iacafe",
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      scheduleIacafeRequery(request_id, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerMessage,
        transaction: {
          ...txRow,
          status: "pending",
          amount: purchaseAmount,
        },
        request_id,
      });
    }

    const providerState = classifyProviderResponse(providerResponse);
    const providerText = extractProviderText(providerResponse);
    const providerPins = providerResponse?.data?.pins || providerResponse?.pins || [];

    if (providerState === "pending" || providerState === "unknown") {
      await pool.query(
        `UPDATE transactions
         SET status = 'pending',
             description = $2,
             meta = $3
         WHERE id = $1`,
        [
          txRow.id,
          `${description} pending`,
          JSON.stringify({
            service_id,
            value,
            quantity,
            faceValue,
            purchaseAmount,
            pricing,
            providerCharge,
            discountAmount,
            request_id,
            providerResponse,
            provider: "iacafe",
            status: "pending",
            expiresAt: new Date(Date.now() + PROVIDER_TIMEOUT_MS).toISOString(),
          }),
        ]
      );

      scheduleIacafeRequery(request_id, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });

      return res.status(202).json({
        success: true,
        pending: true,
        message: providerText || "ePINs generation pending",
        transaction: {
          ...txRow,
          status: "pending",
          amount: purchaseAmount,
        },
        providerResponse,
        request_id,
      });
    }

    if (providerState === "failed") {
      await reverseAndRefund(
        txRow,
        userId,
        purchaseAmount,
        `${description} failed`,
        {
          service_id,
          value,
          quantity,
          faceValue,
          providerCharge,
          discountAmount,
          request_id,
          providerResponse,
        }
      );

      return respondError(res, 400, providerText || providerResponse?.message || "ePINs generation failed");
    }

    await pool.query(
      `UPDATE transactions
       SET status = 'success',
           description = $2,
           meta = $3
       WHERE id = $1`,
      [
        txRow.id,
        description,
        JSON.stringify({
          service_id,
          value,
          quantity,
          faceValue,
          purchaseAmount,
          providerCharge,
          discountAmount,
          request_id,
          providerResponse,
          providerPins,
          provider: "iacafe",
          status: "success",
        }),
      ]
    );

    clearPendingRequery(request_id);

    await addNotification(
      userId,
      "ePINs Generated",
      `${quantity} ${service_id.toUpperCase()} ePIN(s) generated successfully`,
      { transactionId: txRow.id, request_id, providerResponse, providerPins },
      true
    );

    return respondOk(
      res,
      {
        transaction: {
          ...txRow,
          status: "success",
          amount: purchaseAmount,
        },
        providerResponse,
        request_id,
        pins: providerPins,
      },
      "ePINs generated successfully"
    );
  } catch (err) {
    console.error("PROCESS EPINS PAYMENT ERROR:", safeProviderErrorSummary(err));
    return respondError(res, 500, err?.message || "Unable to process ePINs");
  }
});
app.patch('/api/auth/profile', requireAuth, async (req, res) => {
  try {
    const { fullName, state } = req.body || {};

    const result = await query(
      `UPDATE users
       SET full_name = COALESCE($2, full_name),
           state = COALESCE($3, state),
           profile_complete = true,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, role, full_name, email, phone, state, avatar_url, kyc_status, profile_complete`,
      [req.user.id, fullName ? String(fullName).trim() : null, state ? String(state).trim() : null]
    );

    return respondOk(res, { user: result.rows[0] }, 'Profile updated');
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});

app.post('/api/auth/avatar', requireAuth, avatarUpload.single('avatar'), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) return respondError(res, 400, 'Avatar file is required');

    const uploaded = await uploadAvatarToCloudinary(req.file, req.user.id);
    const avatar_url = uploaded.url;

    const result = await query(
      `UPDATE users
       SET avatar_url = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING id, full_name, email, phone, avatar_url, updated_at`,
      [req.user.id, avatar_url]
    );

    await addNotification(req.user.id, 'Profile image updated', 'Your profile picture was updated', {
      avatar_url,
      avatar_storage_provider: 'cloudinary',
      avatar_public_id: uploaded.publicId
    }, true);

    return respondOk(res, {
      user: result.rows[0],
      avatar_url,
      avatar: { storageProvider: 'cloudinary', publicId: uploaded.publicId }
    }, 'Avatar updated');
  } catch (err) {
    console.error('CLOUDINARY AVATAR UPLOAD ERROR:', err?.response?.body || err?.message || err);
    const status = err?.code === 'CLOUDINARY_NOT_CONFIGURED' ? 503 : 500;
    return respondError(res, status, err?.message || 'Unable to upload profile picture');
  }
});

app.post('/api/auth/password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};

    if (!currentPassword || !newPassword || !confirmPassword) {
      return respondError(res, 400, 'All password fields are required');
    }

    if (String(newPassword).length < 6) {
      return respondError(res, 400, 'New password must be at least 6 characters');
    }

    if (String(newPassword) !== String(confirmPassword)) {
      return respondError(res, 400, 'Passwords do not match');
    }

    const result = await query('SELECT password_hash FROM users WHERE id = $1 LIMIT 1', [req.user.id]);
    const user = result.rows[0];
    if (!user) return respondError(res, 404, 'User not found');

    const ok = await bcrypt.compare(String(currentPassword), user.password_hash);
    if (!ok) return respondError(res, 400, 'Current password is incorrect');

    const password_hash = await bcrypt.hash(String(newPassword), 10);

    await query(
      `UPDATE users
       SET password_hash = $2, updated_at = NOW()
       WHERE id = $1`,
      [req.user.id, password_hash]
    );

    await addNotification(req.user.id, 'Password changed', 'Your password was updated successfully', { type: 'security' }, true);

    return respondOk(res, {}, 'Password updated');
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});

app.get('/api/wallet/balance', requireAuth, async (req, res) => {
  try {
    const wallet = await ensureWallet(req.user.id);
    return respondOk(res, {
      wallet: {
        id: wallet.id,
        balance: Number(wallet.balance).toFixed(2),
        currency: wallet.currency
      }
    });
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});
app.get('/api/wallet/fund/config', requireAuth, (req, res) => {
  return respondOk(res, {
    fee_percent: roundFundingMoney(FLW_WALLET_FEE_PERCENT),
    minimum_amount: 100,
    currency: 'NGN',
    expiry_seconds: flutterwaveFundingExpirySeconds()
  }, 'Wallet funding configuration loaded');
});

app.get('/api/wallet/fund/active', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1), hashtext('flutterwave-wallet-funding'))",
      [String(req.user.id)]
    );

    const expirySeconds = flutterwaveFundingExpirySeconds();
    await expireUserFundingIntents(client, req.user.id, expirySeconds);

    const activeResult = await client.query(
      `SELECT * FROM payment_intents
       WHERE user_id = $1
         AND provider = 'flutterwave'
         AND status IN ('initiated', 'pending', 'processing')
         AND created_at > NOW() - make_interval(secs => $2::double precision)
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [req.user.id, expirySeconds]
    );

    const activeIntent = activeResult.rows[0] || null;
    await client.query('COMMIT');

    if (!activeIntent) {
      return respondOk(res, { active: false }, 'No active funding account');
    }

    return respondOk(res, {
      active: true,
      ...buildFundingSessionPayload(activeIntent, true)
    }, 'Active funding account loaded');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('FLUTTERWAVE ACTIVE FUNDING LOAD ERROR:', err?.message || err);
    return respondError(res, 500, 'Unable to load active funding account');
  } finally {
    client.release();
  }
});

app.post('/api/wallet/fund/initiate', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const requestedAmount = roundFundingMoney(
      toNumber(req.body?.requested_amount ?? req.body?.requestedAmount ?? req.body?.amount, 0)
    );

    if (!Number.isFinite(requestedAmount) || requestedAmount < 100) {
      return respondError(res, 400, 'Minimum funding amount is 100');
    }

    if (FLW_ACCOUNT_TYPE !== 'dynamic') {
      return respondError(res, 400, 'Wallet funding requires FLW_ACCOUNT_TYPE=dynamic for one-hour account expiry');
    }

    if (!FLW_SECRET_KEY) {
      return respondError(res, 503, 'Flutterwave is not configured. Set FLW_SECRET_KEY in Render.');
    }

    const amounts = calculateFlutterwaveFundingAmounts(requestedAmount);
    const expirySeconds = flutterwaveFundingExpirySeconds();

    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1), hashtext('flutterwave-wallet-funding'))",
      [String(req.user.id)]
    );

    await expireUserFundingIntents(client, req.user.id, expirySeconds);

    const activeResult = await client.query(
      `SELECT * FROM payment_intents
       WHERE user_id = $1
         AND provider = 'flutterwave'
         AND status IN ('initiated', 'pending', 'processing')
         AND created_at > NOW() - make_interval(secs => $2::double precision)
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [req.user.id, expirySeconds]
    );

    const activeIntent = activeResult.rows[0] || null;
    if (activeIntent) {
      await client.query('COMMIT');
      const activePayload = buildFundingSessionPayload(activeIntent, true);
      const isSameAmount = Math.round(activePayload.requested_amount * 100) === Math.round(amounts.requestedAmount * 100);
      return respondOk(res, {
        ...activePayload,
        active: true,
        requested_amount: activePayload.requested_amount,
        same_requested_amount: isSameAmount
      }, isSameAmount
        ? 'Your existing virtual account is still active. Use the same account.'
        : `You already have an active funding account for ₦${activePayload.requested_amount.toLocaleString('en-NG')}. Use that account or wait for it to expire.`);
    }

    const userResult = await client.query(
      `SELECT id, full_name, email, phone
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [req.user.id]
    );
    const user = userResult.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      return respondError(res, 404, 'User not found');
    }

    const reference = flutterwaveTxRef('fund');
    const virtualAccount = await flutterwaveCreateVirtualAccount({
      amount: amounts.payableAmount,
      user,
      reference
    });

    const accountNumber = virtualAccount?.account_number || virtualAccount?.data?.account_number || null;
    const bankName = virtualAccount?.bank_name || virtualAccount?.data?.bank_name || null;
    const accountName = virtualAccount?.account_name || virtualAccount?.data?.account_name || user.full_name || user.email || 'Wallet funding';

    if (!accountNumber || !bankName) {
      throw new Error('Flutterwave did not return a complete virtual account number and bank name');
    }

    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + expirySeconds * 1000).toISOString();
    const intentMeta = {
      purpose: 'wallet_funding',
      requested_amount: amounts.requestedAmount,
      fee_percent: amounts.feePercent,
      fee_amount: amounts.feeAmount,
      payable_amount: amounts.payableAmount,
      accountType: 'dynamic',
      account_name: accountName,
      expires_at: expiresAt,
      virtualAccount
    };

    const intentInsert = await client.query(
      `INSERT INTO payment_intents
       (id, user_id, tx_ref, amount, currency, provider, status, meta, created_at)
       VALUES ($1, $2, $3, $4, 'NGN', 'flutterwave', 'initiated', $5, $6)
       RETURNING *`,
      [uid('pit_'), user.id, reference, amounts.payableAmount.toFixed(2), JSON.stringify(intentMeta), createdAt]
    );
    const intent = intentInsert.rows[0];

    await client.query(
      `INSERT INTO transactions
       (id, user_id, type, category, amount, currency, status, reference, description, meta, created_at)
       VALUES ($1, $2, 'funding', 'wallet', $3, 'NGN', 'pending', $4, 'Wallet funding initiated', $5, $6)`,
      [
        uid('tx_'), user.id, amounts.requestedAmount.toFixed(2), reference,
        JSON.stringify({
          provider: 'flutterwave',
          accountType: 'dynamic',
          requested_amount: amounts.requestedAmount,
          fee_percent: amounts.feePercent,
          fee_amount: amounts.feeAmount,
          payable_amount: amounts.payableAmount,
          expires_at: expiresAt
        }),
        createdAt
      ]
    );

    await client.query('COMMIT');

    console.log('[FUNSUB_FLUTTERWAVE_FUNDING]', JSON.stringify({
      event: 'virtual_account.created',
      reference,
      userId: String(user.id),
      requestedAmount: amounts.requestedAmount,
      payableAmount: amounts.payableAmount,
      expiresAt
    }));

    return respondOk(res, {
      ...buildFundingSessionPayload(intent, false),
      account_number: accountNumber,
      bank_name: bankName,
      account_name: accountName,
      active: true
    }, 'Funding details generated');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('FLUTTERWAVE FUND INITIATE ERROR:', err?.response?.data?.message || err?.message || err);
    return respondError(res, err?.response?.status && err.response.status >= 400 ? 502 : 500, err?.message || 'Unable to initiate funding');
  } finally {
    client.release();
  }
});

app.get('/api/wallet/fund/status/:reference', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const reference = String(req.params.reference || '').trim();
    if (!reference) return respondError(res, 400, 'reference is required');

    await client.query('BEGIN');
    const intentResult = await client.query(
      `SELECT * FROM payment_intents
       WHERE tx_ref = $1 AND user_id = $2
       LIMIT 1
       FOR UPDATE`,
      [reference, req.user.id]
    );
    let intent = intentResult.rows[0] || null;

    if (intent && ['initiated', 'pending', 'processing'].includes(String(intent.status || '').toLowerCase())) {
      const expirySeconds = flutterwaveFundingExpirySeconds();
      const expired = await client.query(
        `UPDATE payment_intents
         SET status = 'funding timeout', updated_at = NOW(),
             meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('timeout_reason', 'Funding timeout after ' || $2::text || ' seconds', 'expired_at', NOW())
         WHERE id = $1
           AND created_at <= NOW() - make_interval(secs => $2::double precision)
         RETURNING *`,
        [intent.id, expirySeconds]
      );
      if (expired.rows[0]) {
        intent = expired.rows[0];
        await client.query(
          `UPDATE transactions
           SET status = 'funding timeout', description = 'Funding timeout', updated_at = NOW()
           WHERE reference = $1 AND user_id = $2 AND status IN ('initiated', 'pending', 'processing')`,
          [reference, req.user.id]
        );
      }
    }

    const transactionResult = await client.query(
      `SELECT * FROM transactions WHERE reference = $1 AND user_id = $2 LIMIT 1`,
      [reference, req.user.id]
    );
    const walletResult = await client.query(
      `SELECT id, balance, currency FROM wallets WHERE user_id = $1 LIMIT 1`,
      [req.user.id]
    );
    await client.query('COMMIT');

    // The browser already polls this endpoint every three seconds. If the
    // webhook is delayed or unavailable, verify this reference with Flutterwave
    // in the background (throttled) and let the next poll return the new balance.
    if (intent && String(intent.status || '').toLowerCase() !== 'successful') {
      setImmediate(() => {
        reconcilePendingFlutterwaveFunding(reference, 'status_poll').catch((reconcileError) => {
          console.error('[FUNSUB_FLUTTERWAVE_FUNDING]', JSON.stringify({
            event: 'funding.status_poll_reconciliation_unhandled_error',
            reference,
            errorName: reconcileError?.name || 'Error',
            errorMessage: reconcileError?.message || 'Reconciliation failed'
          }));
        });
      });
    }

    return respondOk(res, {
      reference,
      intent,
      transaction: transactionResult.rows[0] || null,
      wallet: walletResult.rows[0] ? {
        id: walletResult.rows[0].id,
        balance: Number(walletResult.rows[0].balance).toFixed(2),
        currency: walletResult.rows[0].currency
      } : null
    }, 'Funding status loaded');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('FLUTTERWAVE FUND STATUS ERROR:', err?.message || err);
    return respondError(res, 500, 'Unable to load funding status');
  } finally {
    client.release();
  }
});

app.get('/api/wallet/fund/verify/:transactionId', requireAuth, async (req, res) => {
  try {
    const transactionId = String(req.params.transactionId || '').trim();
    if (!/^\d+$/.test(transactionId)) {
      return respondError(res, 400, 'A valid Flutterwave transaction ID is required');
    }

    const data = await flutterwaveVerify(transactionId);
    if (!data) return respondError(res, 400, 'Unable to verify payment');

    const providerStatus = normalizeStatusValue(data.status || data.tx_status || '');
    const txRef = String(data.tx_ref || data.reference || '').trim();
    if (!txRef) return respondError(res, 400, 'Missing transaction reference');

    const intentResult = await query(
      `SELECT * FROM payment_intents WHERE tx_ref = $1 AND user_id = $2 LIMIT 1`,
      [txRef, req.user.id]
    );
    if (!intentResult.rows[0]) return respondError(res, 404, 'Payment intent not found');

    if (SUCCESS_STATUSES.has(providerStatus) || providerStatus === 'completed' || providerStatus === 'successful') {
      const result = await processFundingSuccess({
        reference: txRef,
        amount: data.charged_amount ?? data.amount,
        flutterwaveData: data,
        rawWebhook: { source: 'manual_verify' }
      });
      if (!result.ok) return respondError(res, 400, result.reason || 'Unable to complete funding');
      return respondOk(res, { verified: true, amount: data.amount, charged_amount: data.charged_amount, reference: txRef }, 'Payment verified and wallet funded');
    }

    return respondError(res, 400, `Payment status is ${providerStatus || 'unknown'}`);
  } catch (err) {
    console.error('FLUTTERWAVE VERIFY ERROR:', err?.response?.data?.message || err?.message || err);
    return respondError(res, 500, 'Unable to verify payment');
  }
});

/* CABLE TV */
app.get("/api/services/cable/options", requireAuth, async (req, res) => {
  try {
    const service_id = String(req.query.service_id || req.query.provider || "").trim();

    if (!service_id) {
      return respondError(res, 400, "service_id is required");
    }

    const walletProvider = await vtuProviderManager.getProviderName("cable_tv");
    const result = await vtuProviderManager.invoke("cable_tv", "getCablePlans", { service_id }, walletProvider);
    const rawPlans = Array.isArray(result?.plans) ? result.plans : [];
    const plans = await Promise.all(rawPlans.map(async (plan) => {
      const basePrice = toNumber(plan.rawPrice ?? plan.price ?? plan.amount ?? plan.cost, 0);
      const pricing = await buildRolePricingFromDatabase(
        pool, "cable_tv", basePrice, req.user?.role,
        { walletProvider, productProvider: service_id }
      );
      return {
        ...plan,
        rawPrice: basePrice,
        price: pricing.finalPrice,
        pricing,
      };
    }));

    return respondOk(
      res,
      {
        serviceType: "cable_tv",
        provider: walletProvider,
        service_id,
        options: plans,
        plans,
        raw: result,
      },
      "Cable packages loaded"
    );
  } catch (err) {
    console.error("CABLE OPTIONS ERROR:", err?.response?.data || err?.message);
    return respondError(
      res,
      err?.response?.status || 500,
      err?.response?.data?.error?.message || err?.response?.data?.message || err?.message || "Unable to load cable packages"
    );
  }
});

app.get("/api/services/cable/plans", requireAuth, async (req, res) => {
  try {
    const service_id = String(req.query.service_id || req.query.provider || "").trim();

    if (!service_id) {
      return respondError(res, 400, "service_id is required");
    }

    const walletProvider = await vtuProviderManager.getProviderName("cable_tv");
    const result = await vtuProviderManager.invoke("cable_tv", "getCablePlans", { service_id }, walletProvider);
    const rawPlans = Array.isArray(result?.plans) ? result.plans : [];
    const plans = await Promise.all(rawPlans.map(async (plan) => {
      const basePrice = toNumber(plan.rawPrice ?? plan.price ?? plan.amount ?? plan.cost, 0);
      const pricing = await buildRolePricingFromDatabase(
        pool, "cable_tv", basePrice, req.user?.role,
        { walletProvider, productProvider: service_id }
      );
      return {
        ...plan,
        rawPrice: basePrice,
        price: pricing.finalPrice,
        pricing,
      };
    }));

    return respondOk(
      res,
      {
        serviceType: "cable_tv",
        provider: walletProvider,
        service_id,
        options: plans,
        plans,
        raw: result,
      },
      "Cable packages loaded"
    );
  } catch (err) {
    console.error("CABLE PLANS ERROR:", err?.response?.data || err?.message);
    return respondError(
      res,
      err?.response?.status || 500,
      err?.response?.data?.error?.message || err?.response?.data?.message || err?.message || "Unable to load cable packages"
    );
  }
});

app.post("/api/services/cable/verify", requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const customer_id = String(
      body.customer_id || body.customerId || body.smartcard_number || body.iuc_number || ""
    ).trim();

    const service_id = String(
      body.service_id || body.serviceId || body.provider || body.platform || ""
    ).trim();

    if (!customer_id || !service_id) {
      return respondError(res, 400, "customer_id and service_id are required");
    }

    const result = await vtuProviderManager.invoke("cable_tv", "verifyCableCustomer", { customer_id, service_id });

    const customerName =
      result?.data?.customer_name ||
      result?.customer_name ||
      result?.data?.name ||
      result?.name ||
      null;

    return respondOk(
      res,
      {
        verified: true,
        customer_name: customerName,
        customer_id,
        service_id,
        raw: result,
      },
      "Customer verified"
    );
  } catch (err) {
    const code = String(
      err?.code ||
      err?.response?.data?.error?.code ||
      err?.response?.data?.code ||
      ""
    ).trim().toLowerCase();

    const message =
      err?.response?.data?.error?.message ||
      err?.response?.data?.message ||
      err?.message ||
      "Unable to verify customer";

    return respondError(res, code === "customer_not_found" ? 404 : 400, message);
  }
});

app.post("/api/services/cable", requireAuth, async (req, res) => {
  return processCablePayment(req, res);
});
/* TRANSACTIONS */

app.get('/api/wallet/transactions', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 20), 100);

    const result = await query(
      `SELECT * FROM transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [req.user.id, limit]
    );

    return respondOk(res, { transactions: result.rows });
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});

/* NOTIFICATIONS */

app.get('/api/notifications', requireAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [req.user.id]
    );

    return respondOk(res, { notifications: result.rows });
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});

app.get('/api/notifications/unread-count', requireAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT COUNT(*)::int AS count
       FROM notifications
       WHERE user_id = $1 AND is_read = false`,
      [req.user.id]
    );

    return respondOk(res, { count: result.rows[0]?.count || 0 });
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});

app.patch('/api/notifications/:id/read', requireAuth, async (req, res) => {
  try {
    const result = await query(
      `UPDATE notifications
       SET is_read = true
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [req.params.id, req.user.id]
    );

    if (!result.rows[0]) return respondError(res, 404, 'Notification not found');

    return respondOk(res, { notification: result.rows[0] }, 'Notification marked read');
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});
/* SERVICES LIST */

app.get('/api/services', requireAuth, async (req, res) => {
  try {
    return respondOk(res, {
      services: SERVICE_CATALOG
    }, 'Services loaded');
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});

function toNetworkId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function getDataPlanDescription(plan) {
  const meta = plan?.meta && typeof plan.meta === "object" ? plan.meta : {};
  const planName = String(plan?.name || plan?.plan_name || "").trim().toLowerCase();
  const candidates = [
    plan?.description, plan?.plan_description, plan?.data_description,
    plan?.description_text, plan?.desc, plan?.details, plan?.benefits,
    meta.plan_description, meta.data_description, meta.description_text,
    meta.description, meta.desc, meta.details, meta.benefits,
  ];

  // Preserve an explicit provider description as the first choice.
  for (const value of candidates) {
    if (typeof value !== "string") continue;
    const description = value.trim();
    if (description && description.toLowerCase() !== planName) return description;
  }

  // Some data providers expose a plan classification (for example,
  // network_type=SOCIAL) but omit a separate description field. Use only
  // those provider-supplied classification values as the display fallback.
  const classificationFields = [
    plan?.category, plan?.category_name, plan?.categoryName,
    plan?.plan_category, plan?.planCategory, plan?.data_category,
    plan?.dataCategory, plan?.plan_type, plan?.planType,
    plan?.package_type, plan?.packageType, plan?.bundle_type,
    plan?.bundleType, plan?.product_type, plan?.productType,
    plan?.plan_class, plan?.planClass, plan?.network_type,
    plan?.networkType, plan?.type, plan?.name, plan?.plan_name,
    meta.category, meta.category_name, meta.categoryName,
    meta.plan_category, meta.planCategory, meta.data_category,
    meta.dataCategory, meta.plan_type, meta.planType,
    meta.package_type, meta.packageType, meta.bundle_type,
    meta.bundleType, meta.product_type, meta.productType,
    meta.plan_class, meta.planClass, meta.network_type,
    meta.networkType, meta.type, meta.name, meta.plan_name,
  ];
  const classification = classificationFields
    .filter((value) => value !== undefined && value !== null)
    .map((value) => String(value).replace(/[_-]+/g, " "))
    .join(" ")
    .toLowerCase();

  if (/\bsocial\b/.test(classification)) return "Social Bundle";
  if (/\bsme\s*2\b|\bsme2\b/.test(classification)) return "SME 2 Data";
  if (/\bsme\b/.test(classification)) return "SME Data";
  if (/\bawuf\b|\bawoof\b/.test(classification)) return "Awuf Data";
  if (/\bgifting\b|\bgift\s*data\b/.test(classification)) return "Gifting Data";
  if (/\bnormal\s*data\b/.test(classification)) return "Normal Data";

  // No description or recognizable provider classification: leave blank.
  return "";
}

function removeEmbeddedProviderPrice(planName) {
  return String(planName || "")
    .replace(/\s*=\s*(?:(?:₦|NGN|N)\s*[\d,]+(?:\.\d{1,2})?|[\d,]+\.\d{2})/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function getNetworkServiceId(networkId, providerName = "iacafe") {
  const iacafeMap = {
    1: 'mtn',
    2: 'glo',
    3: '9mobile',
    4: 'airtel'
  };
  const mySubWalletMap = {
    1: 'mtn',
    2: 'airtel',
    3: 'glo',
    4: '9mobile'
  };
  const map = String(providerName).toLowerCase() === "mysubwallet" ? mySubWalletMap : iacafeMap;
  return map[networkId] || null;
}

function getIacafeBudgetNetworkId(networkId, serviceId) {
  const supplied = Number(networkId);
  if (Number.isInteger(supplied) && supplied >= 1 && supplied <= 4) return supplied;

  const byService = { mtn: 1, glo: 2, "9mobile": 3, airtel: 4 };
  return byService[String(serviceId || "").trim().toLowerCase()] || null;
}

function extractArray(payload) {
  return extractProviderArray(payload);
}

/* BILLS / SERVICES */

app.get('/api/services/:serviceType/plans', requireAuth, async (req, res) => {
  const debugStartedAt = Date.now();
  let debugServiceType = String(req.params.serviceType || '').toLowerCase();
  let debugProvider = null;
  providerDebugLogger.log('catalogue.request.started', {
    service: debugServiceType,
    queryParameterNames: Object.keys(req.query || {}).slice(0, 20),
  });
  try {
    const serviceType = normalizeServiceType(req.params.serviceType);

    const allowed = new Set([
      'airtime',
      'data',
      'cable_tv',
      'electricity',
      'betting',
      'recharge_pin',
      'data_pin',
      'exam_pin'
    ]);

    if (!allowed.has(serviceType)) {
      return respondError(res, 400, 'Invalid service type');
    }

    const includeUnavailable =
      String(req.query.include_unavailable || '').toLowerCase() === 'true';

    // DATA PLANS
    if (serviceType === 'data') {
      const requestedNetworkId = toNumber(req.query.network_id || req.query.networkId, 0) || null;
      const activeProvider = await vtuProviderManager.getProviderName("data");
      debugProvider = activeProvider;

      const explicitServiceId = String(
        req.query.service_id ||
        req.query.serviceId ||
        ''
      ).trim().toLowerCase();

      // IA-Café Budget Data has its own network ID contract:
      // MTN=1, Glo=2, 9mobile=3, Airtel=4.
      const budgetNetworkId = activeProvider === "iacafe"
        ? getIacafeBudgetNetworkId(requestedNetworkId, explicitServiceId)
        : null;
      const networkId = activeProvider === "iacafe" ? budgetNetworkId : requestedNetworkId;
      const mappedServiceId = networkId ? getNetworkServiceId(networkId, activeProvider) : null;
      const service_id = explicitServiceId || mappedServiceId;

      providerDebugLogger.log('catalogue.provider.selected', {
        service: 'data',
        provider: activeProvider,
        networkId: networkId || null,
        serviceId: service_id || null,
        catalogueMode: activeProvider === 'iacafe' ? 'budget-data-only' : 'provider-native-data',
      });

      if (!service_id) {
        return respondError(
          res,
          400,
          'service_id or network_id is required for data plans'
        );
      }

      let plans = [];

      // This router invokes exactly one provider-specific catalogue method.
      // In particular, AICAF can only reach getBudgetPlans here.
      const selectedCatalogue = await loadDataPlansForProvider({
        provider: activeProvider,
        networkId: budgetNetworkId,
        serviceId: service_id,
        invoke: (method, args, selectedProvider) =>
          vtuProviderManager.invoke('data', method, args, selectedProvider),
        onFailure: ({ source, error }) => providerDebugLogger.logError(
          source === 'budget-data'
            ? 'catalogue.budget_plans.failed'
            : 'catalogue.mysubwallet_data.failed',
          error,
          { service: 'data', provider: activeProvider, networkId: networkId || null, serviceId: service_id }
        ),
      });
      const catalogueResponse = selectedCatalogue.response;

      if (activeProvider === 'iacafe') {
        // AICAF data is intentionally Budget Data only. Do not request
        // /variations and do not mix regular VTU data plans into this catalogue.
        const budgetPlansRaw = extractArray(catalogueResponse);
        plans = budgetPlansRaw.map((plan) => {
          const planId = plan.data_plan ?? plan.id ?? plan.code;
          return {
            id: planId,
            name: plan.name ?? plan.plan_name ?? 'Budget Data Plan',
            description: getDataPlanDescription(plan),
            rawPrice: Number(plan.price ?? plan.api_user_price ?? plan.amount ?? 0),
            availability: plan.availability ?? 'Available',
            source: 'budget-data',
            purchase_route: '/budget-data',
            purchase_key: planId,
            meta: { ...plan, network_id: budgetNetworkId, network: service_id },
          };
        }).filter((plan) =>
          plan.id !== undefined && plan.id !== null &&
          Number.isFinite(plan.rawPrice) && plan.rawPrice > 0
        );

        providerDebugLogger.log('catalogue.budget_plans.normalized', {
          service: 'data',
          provider: activeProvider,
          networkId: budgetNetworkId,
          planCount: plans.length,
          providerResponse: providerDebugLogger.summarizePayload(catalogueResponse),
        });
      } else {
        // MySubWallet keeps using its own native data catalogue. Its adapter
        // translates this call to MySubWallet's /data-plan endpoint.
        const providerPlansRaw = extractArray(catalogueResponse);
        plans = providerPlansRaw.map((plan) => {
          const planId = plan.variation_id ?? plan.plan_id ?? plan.id ?? plan.code;
          return {
            id: planId,
            name: plan.name ?? plan.plan_name ?? plan.variation_name ?? plan.data_plan ?? 'Data Plan',
            description: getDataPlanDescription(plan),
            rawPrice: Number(plan.rawPrice ?? plan.reseller_price ?? plan.price ?? plan.amount ?? 0),
            availability: plan.availability ?? plan.status ?? 'Available',
            source: 'regular',
            purchase_route: '/data',
            purchase_key: planId,
            meta: { ...(plan.meta || plan), service_id, network: service_id },
          };
        }).filter((plan) =>
          plan.id !== undefined && plan.id !== null &&
          Number.isFinite(plan.rawPrice) && plan.rawPrice > 0
        );
      }

      plans = plans.filter((plan) => {
        const available = String(plan.availability).toLowerCase() === 'available';
        return available || includeUnavailable;
      });

      providerDebugLogger.log('catalogue.plans.normalized', {
        service: 'data',
        provider: activeProvider,
        networkId: networkId || null,
        serviceId: service_id,
        catalogueMode: activeProvider === 'iacafe' ? 'budget-data-only' : 'provider-native-data',
        returnedPlanCount: plans.length,
        includeUnavailable,
        providerResponse: providerDebugLogger.summarizePayload(catalogueResponse),
      });

      const withPricing = [];
      for (const plan of plans) {
        const pricing = await buildRolePricingFromDatabase(pool, 'data', plan.rawPrice, req.user?.role, {
          walletProvider: activeProvider,
          productProvider: service_id,
          network: service_id
        });

        withPricing.push({
          ...plan,
          pricing: {
            basePrice: pricing.basePrice,
            markupPercent: pricing.markupPercent,
            markupFee: pricing.markupFee,
            finalPriceBeforeAgentDiscount: pricing.finalPriceBeforeAgentDiscount,
            agentDiscountPercent: pricing.agentDiscountPercent,
            agentDiscountAmount: pricing.agentDiscountAmount,
            finalPrice: pricing.finalPrice
          }
        });
      }

      providerDebugLogger.log('catalogue.request.succeeded', {
        service: 'data',
        provider: activeProvider,
        serviceId: service_id,
        returnedPlanCount: withPricing.length,
        durationMs: Date.now() - debugStartedAt,
      });
      return respondOk(res, {
        serviceType: 'data',
        provider: activeProvider,
        network_id: networkId,
        service_id,
        plans: withPricing
      }, 'Data plans loaded');
    }

    // CABLE TV PLANS
    if (serviceType === 'cable_tv') {
      const service_id = String(
        req.query.service_id ||
        req.query.serviceId ||
        req.query.provider ||
        ''
      ).trim().toLowerCase();

      if (!service_id) {
        return respondError(res, 400, 'service_id is required for cable plans');
      }

      const cableProvider = await vtuProviderManager.getProviderName("cable_tv");
      debugProvider = cableProvider;
      providerDebugLogger.log('catalogue.provider.selected', {
        service: 'cable_tv', provider: cableProvider, serviceId: service_id,
      });
      const cableRes = await vtuProviderManager.invoke("cable_tv", "getCablePlans", {
        service_id
      }, cableProvider).catch((err) => {
        console.error('CABLE PLANS ERROR:', safeProviderErrorSummary(err));
        throw err;
      });

      const cablePlansRaw = extractArray(cableRes);

      const plans = cablePlansRaw
        .map((plan) => ({
          id: plan.variation_id ?? plan.id ?? plan.code,
          name: plan.name ?? plan.variation_name ?? 'Cable Plan',
          rawPrice: Number(plan.reseller_price ?? plan.price ?? plan.amount ?? plan.rawPrice ?? 0),
          availability: plan.availability ?? 'Available',
          source: 'cable',
          meta: plan
        }))
        .filter((plan) => {
          const available = String(plan.availability).toLowerCase() === 'available';
          return available || includeUnavailable;
        });

      providerDebugLogger.log('catalogue.plans.normalized', {
        service: 'cable_tv', provider: cableProvider, serviceId: service_id,
        returnedPlanCount: plans.length,
        providerResponse: providerDebugLogger.summarizePayload(cableRes),
      });
      const withPricing = [];
      for (const plan of plans) {
        const pricing = await buildRolePricingFromDatabase(pool, 'cable_tv', plan.rawPrice, req.user?.role, {
          walletProvider: cableProvider,
          productProvider: service_id,
          provider: service_id
        });

        withPricing.push({
          ...plan,
          price: pricing.finalPrice,
          pricing: {
            basePrice: pricing.basePrice,
            markupPercent: pricing.markupPercent,
            markupFee: pricing.markupFee,
            finalPriceBeforeAgentDiscount: pricing.finalPriceBeforeAgentDiscount,
            agentDiscountPercent: pricing.agentDiscountPercent,
            agentDiscountAmount: pricing.agentDiscountAmount,
            finalPrice: pricing.finalPrice
          }
        });
      }

      providerDebugLogger.log('catalogue.request.succeeded', {
        service: 'cable_tv', provider: cableProvider, serviceId: service_id,
        returnedPlanCount: withPricing.length, durationMs: Date.now() - debugStartedAt,
      });
      return respondOk(res, {
        serviceType: 'cable_tv',
        provider: cableProvider,
        service_id,
        plans: withPricing
      }, 'Cable plans loaded');
    }

    // OTHER SERVICES: RETURN SUPPORTED OPTIONS
    const optionsProvider = await vtuProviderManager.getProviderName(serviceType);
    debugProvider = optionsProvider;
    providerDebugLogger.log('catalogue.provider.selected', {
      service: serviceType, provider: optionsProvider,
    });
    const providersRes = await vtuProviderManager.invoke(serviceType, "getProviders", {}, optionsProvider);

    const providers = providersRes?.data || {};
    let options = [];

    switch (serviceType) {
      case 'airtime':
        options = (providers.airtime || []).map((x) => ({
          id: x,
          name: String(x).toUpperCase()
        }));
        break;

      case 'electricity':
        options = (providers.electricity || []).map((x) => ({
          id: typeof x === "object" ? (x.id ?? x.plan_id ?? x.value) : x,
          name: typeof x === "object"
            ? String(x.name ?? x.disco_name ?? x.label ?? x.id ?? "").toUpperCase()
            : String(x).replace(/-/g, ' ').toUpperCase()
        }));
        break;

      case 'betting':
        options = (providers.betting || []).map((x) => ({
          id: x,
          name: x
        }));
        break;

      case 'recharge_pin':
      case 'data_pin':
      case 'exam_pin':
        options = (providers.epins || []).map((x) => ({
          id: x,
          name: String(x).toUpperCase()
        }));
        break;

      default:
        options = [];
        break;
    }

    providerDebugLogger.log('catalogue.options.normalized', {
      service: serviceType, provider: optionsProvider, optionCount: options.length,
      providerResponse: providerDebugLogger.summarizePayload(providersRes),
      durationMs: Date.now() - debugStartedAt,
    });
    return respondOk(res, {
      serviceType,
      provider: optionsProvider,
      options
    }, 'Service options loaded');
  } catch (err) {
    providerDebugLogger.logError('catalogue.request.failed', err, {
      service: debugServiceType,
      provider: debugProvider,
      durationMs: Date.now() - debugStartedAt,
    });
    console.error('LOAD PLANS ERROR:', {
      serviceType: req.params.serviceType,
      ...safeProviderErrorSummary(err),
    });

    return respondError(
      res,
      err?.response?.status || 500,
      err?.response?.data?.error?.message || err?.message || 'Unable to load plans'
    );
  }
});

app.post('/api/services/data', requireAuth, async (req, res) => {
  return processServicePayment(req, res, 'data', 'Data');
});

app.post('/api/services/airtime', requireAuth, async (req, res) => {
  return processServicePayment(req, res, 'airtime', 'Airtime');
});
/* WEBHOOK */

app.get('/api/webhooks/flutterwave', (req, res) => {
  return res.status(200).send('Flutterwave webhook endpoint is live');
});

app.post('/api/webhooks/flutterwave', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const data = body.data && typeof body.data === 'object' ? body.data : body;
    const eventType = String(body.type || body.event || body.event_type || '').trim().toLowerCase();
    const hasV4Signature = Boolean(req.headers['flutterwave-signature']);

    console.log('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
      event: 'flutterwave.webhook.received',
      timestamp: new Date().toISOString(),
      eventType: eventType || null,
      webhookVersion: hasV4Signature ? 'v4' : 'v3-or-unknown',
      hasV4Signature,
      hasVerificationHash: Boolean(req.headers['verif-hash']),
      rawBodyPresent: typeof req.rawBody === 'string' && req.rawBody.length > 0,
      bodyFieldNames: Object.keys(body).slice(0, 20),
      dataFieldNames: Object.keys(data || {}).slice(0, 30)
    }));

    if (!isValidFlutterwaveWebhook(req)) {
      console.warn('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
        event: 'flutterwave.webhook.rejected',
        reason: 'invalid_signature',
        webhookVersion: hasV4Signature ? 'v4' : 'v3-or-unknown',
        webhookSecretConfigured: Boolean(FLW_WEBHOOK_HASH),
        timestamp: new Date().toISOString()
      }));
      return res.status(401).json({ success: false, message: 'Invalid webhook signature' });
    }

    if (eventType && !['charge.completed', 'wallet.funding'].includes(eventType)) {
      return res.status(200).json({ received: true, ignored: true });
    }

    const reference = String(
      data.tx_ref ||
      data.reference ||
      data.meta?.tx_ref ||
      data.meta?.reference ||
      body.tx_ref ||
      body.reference ||
      ''
    ).trim();
    const transactionId = String(data.id || '').trim();

    if (!reference) {
      console.warn('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
        event: 'flutterwave.webhook.retry_requested',
        reason: 'missing_reference',
        eventType
      }));
      return res.status(500).json({ success: false, message: 'Funding reference missing; retry requested' });
    }

    const intentResult = await query(
      `SELECT tx_ref, status FROM payment_intents
       WHERE tx_ref = $1 AND provider = 'flutterwave'
       LIMIT 1`,
      [reference]
    );
    if (!intentResult.rows[0]) {
      console.warn('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
        event: 'flutterwave.webhook.retry_requested',
        reason: 'payment_intent_not_found',
        reference
      }));
      return res.status(500).json({ success: false, message: 'Payment intent not found; retry requested' });
    }

    // The application creates these NGN virtual accounts through Flutterwave V3.
    // V3 notifications carry a numeric transaction id; V4 notifications carry
    // a charge id such as chg_*. Verify V3-created VA payments by our tx_ref in
    // either case so the same live API credentials can safely verify the charge.
    const verifiedData = /^\d+$/.test(transactionId)
      ? await flutterwaveVerify(transactionId)
      : await flutterwaveVerifyByReference(reference);

    if (!verifiedData) {
      throw new Error('Flutterwave transaction verification returned no data');
    }

    const verifiedReference = String(
      verifiedData.tx_ref || verifiedData.reference || ''
    ).trim();
    if (verifiedReference !== reference) {
      console.warn('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
        event: 'flutterwave.webhook.rejected',
        reason: 'verified_reference_mismatch',
        reference,
        verifiedReference: verifiedReference || null
      }));
      return res.status(400).json({ success: false, message: 'Verified payment reference mismatch' });
    }

    const providerStatus = normalizeStatusValue(
      verifiedData.status || verifiedData.tx_status || data.status || ''
    );
    if (!SUCCESS_STATUSES.has(providerStatus)) {
      if (['pending', 'processing'].includes(providerStatus)) {
        return res.status(500).json({ success: false, message: 'Payment is not final yet; retry requested' });
      }
      return res.status(200).json({ received: true, ignored: true, status: providerStatus || 'unknown' });
    }

    if (String(verifiedData.currency || data.currency || '').toUpperCase() !== 'NGN') {
      console.warn('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
        event: 'flutterwave.webhook.rejected',
        reason: 'currency_mismatch',
        reference,
        currency: String(verifiedData.currency || data.currency || '').toUpperCase()
      }));
      return res.status(400).json({ success: false, message: 'Unexpected payment currency' });
    }

    // processFundingSuccess validates both amount (wallet value) and
    // charged_amount (the exact customer transfer), then credits only requested_amount.
    const result = await processFundingSuccess({
      reference,
      amount: verifiedData.charged_amount ?? verifiedData.amount,
      flutterwaveData: verifiedData,
      rawWebhook: body
    });

    if (!result.ok) {
      console.warn('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
        event: 'flutterwave.webhook.not_credited',
        reference,
        reason: result.reason
      }));
      // The payment was verified but rejected by funding validation; acknowledge
      // it so retries do not cause duplicate investigations/credits.
      return res.status(200).json({ received: true, processed: false });
    }

    clearPendingRequery(reference);
    flutterwaveFundingRequeryAt.delete(reference);
    console.log('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
      event: 'flutterwave.webhook.processed',
      reference,
      alreadyProcessed: Boolean(result.alreadyProcessed),
      creditedAmount: result.creditedAmount || null,
      chargedAmount: result.chargedAmount || null
    }));

    return res.status(200).json({ received: true, processed: true });
  } catch (err) {
    console.error('[FUNSUB_WEBHOOK_DEBUG]', JSON.stringify({
      event: 'flutterwave.webhook.error',
      errorName: err?.name || 'Error',
      errorCode: err?.code || err?.response?.status || null,
      errorMessage: err?.response?.data?.message || err?.message || 'Unknown error'
    }));
    // A 500 tells Flutterwave to retry after a temporary verification/database failure.
    return res.status(500).json({ success: false, message: 'Webhook processing failed; retry requested' });
  }
});

app.post('/api/webhooks/iacafe', async (req, res) => {
  try {
    const payload = req.body || {};

    const webhookSecret =
      process.env.IACAFE_WEBHOOK_SECRET ||
      process.env.ICAFE_WEBHOOK_SECRET ||
      process.env.IACAFE_SECRET;

    if (!verifyIacafeWebhookSignature(req, webhookSecret)) {
      return res.status(401).json({
        success: false,
        message: "Invalid webhook signature",
      });
    }

    const event =
      payload?.data && typeof payload.data === "object"
        ? payload.data
        : payload;

    const requestId =
      event.request_id ||
      event.reference ||
      event.tx_ref ||
      event.transaction_id ||
      event.id;

    if (!requestId) {
      return res.status(400).json({
        success: false,
        message: "Missing request reference",
      });
    }

    const providerResponse = {
      ...payload,
      ...event,
    };

    const result = await applyProviderOutcomeByReference({
      requestId,
      providerResponse,
      source: "webhook",
      webhookPayload: payload,
    });

    if (!result.found) {
      return res.status(404).json({
        success: false,
        message: "Transaction not found",
      });
    }

    if (result.state === "pending" || result.state === "unknown") {
      scheduleIacafeRequery(requestId, { delayMs: ICAFE_REQUERY_DELAY_MS, attempt: 1 });
    }

    if (result.state === "success" || result.state === "failed") {
      clearPendingRequery(requestId);
    }

    return res.json({
      success: true,
      message: "Webhook processed",
      status: result.state,
    });
  } catch (err) {
    console.error("ICAFE WEBHOOK ERROR:", safeProviderErrorSummary(err));
    return res.status(500).json({
      success: false,
      message: err?.message || "Webhook error",
    });
  }
});

/* BETTING */

app.get('/api/services/betting/options', requireAuth, async (req, res) => {
  const debugStartedAt = Date.now();
  let debugProvider = null;
  try {
    const optionsProvider = await vtuProviderManager.getProviderName("betting");
    debugProvider = optionsProvider;
    providerDebugLogger.log('catalogue.provider.selected', {
      service: 'betting', provider: optionsProvider,
    });
    const providersRes = await vtuProviderManager.invoke("betting", "getProviders", {}, optionsProvider);

    const providers = providersRes?.data || {};
    const options = (providers.betting || []).map((x) => ({
      id: x,
      name: String(x).trim(),
    }));

    providerDebugLogger.log('catalogue.options.normalized', {
      service: 'betting', provider: optionsProvider,
      optionCount: options.length,
      providerResponse: providerDebugLogger.summarizePayload(providersRes),
      durationMs: Date.now() - debugStartedAt,
    });
    return respondOk(
      res,
      {
        serviceType: 'betting',
        provider: optionsProvider,
        options,
      },
      'Betting options loaded'
    );
  } catch (err) {
    providerDebugLogger.logError('catalogue.request.failed', err, {
      service: 'betting', provider: debugProvider,
      durationMs: Date.now() - debugStartedAt,
    });
    console.error('LOAD BETTING OPTIONS ERROR:', safeProviderErrorSummary(err));
    return respondError(
      res,
      err?.response?.status || 500,
      err?.response?.data?.error?.message || err?.message || 'Unable to load betting options'
    );
  }
});

/**
 * Step 2: Verify betting customer before funding
 * If customer_not_found, stop here.
 */
app.post('/api/services/betting/verify', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};

    const customer_id = String(
      body.customer_id ||
      body.customerId ||
      body.user_id ||
      body.account_id ||
      body.betting_id ||
      ''
    ).trim();

    const service_id = String(
      body.service_id ||
      body.serviceId ||
      body.provider ||
      body.platform ||
      ''
    ).trim();

    if (!customer_id || !service_id) {
      return respondError(res, 400, 'customer_id and service_id are required');
    }

    const activeProvider = await vtuProviderManager.getProviderName("betting");
    const result = await vtuProviderManager.invoke("betting", "verifyBettingCustomer", {
      customer_id,
      service_id,
    }, activeProvider);

    const customerName =
      result?.customer_name ||
      result?.data?.customer_name ||
      result?.name ||
      result?.data?.name ||
      result?.customer?.name ||
      result?.data?.customer?.name ||
      null;

    return respondOk(
      res,
      {
        verified: true,
        customer_name: customerName,
        customer_id,
        service_id,
        raw: result,
      },
      'Customer verified'
    );
  } catch (err) {
    const code = String(
      err?.code ||
      err?.response?.data?.error?.code ||
      err?.response?.data?.code ||
      ''
    ).trim().toLowerCase();

    const message =
      err?.response?.data?.error?.message ||
      err?.response?.data?.message ||
      err?.message ||
      'Unable to verify customer';

    return respondError(
      res,
      code === 'customer_not_found' ? 404 : 400,
      message
    );
  }
});

/**
 * Step 3: Fund betting account only after verification succeeds
 */
app.post('/api/services/betting', requireAuth, async (req, res) => {
  return processBettingPayment(req, res);
});


/* LOGOUT */

app.post('/api/auth/logout', requireAuth, async (req, res) => {
  try {
    await query(
      `UPDATE users
       SET online = false, updated_at = NOW()
       WHERE id = $1`,
      [req.user.id]
    );
    return respondOk(res, {}, 'Logged out');
  } catch (err) {
    console.error(err);
    return respondError(res, 500, 'Server error');
  }
});


/* FRONTEND HOSTING AND RUNTIME API CONFIGURATION
   The web application is served from this same Express deployment. This lets
   the browser load /api-config.js from the backend origin; that script is
   generated from FUNSUB_BACKEND_URL instead of baking a deployment URL into
   HTML/JavaScript files. Backend source files are never exposed as static files.
*/
const PUBLIC_FRONTEND_ROOT = path.resolve(__dirname, "..");

function getPublicBackendUrl(req) {
  const configured = String(process.env.FUNSUB_BACKEND_URL || "").trim();
  const fallback = `${req.protocol}://${req.get("host")}`;
  const candidate = configured || fallback;
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Unsupported protocol');
    parsed.search = '';
    parsed.hash = '';
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return parsed.toString().replace(/\/$/, '');
  } catch (error) {
    console.error('Invalid FUNSUB_BACKEND_URL; using request origin:', error.message);
    return fallback.replace(/\/$/, '');
  }
}

app.get('/api/public-config', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return res.json({ success: true, backendUrl: getPublicBackendUrl(req) });
});

app.get('/api-config.js', (req, res) => {
  const backendUrl = JSON.stringify(getPublicBackendUrl(req));
  const script = `(function(){\n` +
    `  var base = ${backendUrl};\n` +
    `  window.FUNSUB_API_BASE = base;\n` +
    `  window.FUNSUB_BACKEND_URL = base;\n` +
    `  window.FUNSUB_API_CONFIG_LOADED = true;\n` +
    `})();`;
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.type('application/javascript').send(script);
});

// Public static assets only. The Backend directory is deliberately not mounted.
app.use('/images', express.static(path.join(PUBLIC_FRONTEND_ROOT, 'images'), {
  dotfiles: 'deny', index: false, maxAge: '7d', fallthrough: true
}));
app.use('/icons', express.static(path.join(PUBLIC_FRONTEND_ROOT, 'icons'), {
  dotfiles: 'deny', index: false, maxAge: '7d', fallthrough: true
}));

const PUBLIC_ROOT_EXTENSIONS = new Set([
  '.html', '.js', '.css', '.webmanifest', '.png', '.jpg', '.jpeg', '.svg', '.webp', '.ico'
]);
const PUBLIC_ROOT_FILES = new Set(
  fs.readdirSync(PUBLIC_FRONTEND_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && PUBLIC_ROOT_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
);

app.get('/', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  return res.sendFile(path.join(PUBLIC_FRONTEND_ROOT, 'index.html'));
});

app.get('/:asset', (req, res, next) => {
  const requested = String(req.params.asset || '');
  if (requested === 'api-config.js') return next();
  const asset = PUBLIC_ROOT_FILES.has(requested)
    ? requested
    : (!path.extname(requested) && PUBLIC_ROOT_FILES.has(`${requested}.html`)
      ? `${requested}.html`
      : null);
  if (!asset) return next();
  if (asset.endsWith('.html') || asset === 'sw.js') res.set('Cache-Control', 'no-cache');
  return res.sendFile(path.join(PUBLIC_FRONTEND_ROOT, asset));
});

/* ERRORS */

app.use((err, req, res, next) => {
  console.error("UNHANDLED REQUEST ERROR:", {
    message: String(err?.message || "Internal server error").slice(0, 240),
    code: err?.code || null,
    status: Number(err?.status || err?.response?.status || 0) || null,
  });
  return respondError(res, 500, 'Internal server error');
});

/* START */

(async () => {
  try {
    await query('SELECT 1');
    await initDb();
    await vtuProviderManager.ensureSchema();
    providerDebugLogger.log('provider.runtime.ready', {
      debugEnabled: providerDebugLogger.enabled,
      iacafeConfigured: Boolean(process.env.IACAFE_BASE_URL && process.env.IACAFE_API_KEY),
      iacafeOrigin: safeProviderOrigin(process.env.IACAFE_BASE_URL),
      aicafAuthScheme: String(process.env.IACAFE_AUTH_TYPE || "bearer").toLowerCase(),
      mysubwalletConfigured: mySubWallet.isConfigured(),
      mysubwalletOrigin: safeProviderOrigin(process.env.MYSUBWALLET_BASE_URL || "https://api.mysubwallet.ng/api"),
      mysubwalletAuthScheme: "Token",
    });
    await ensureAdminSchema();
    await ensureMarkupSchema(pool);
    const seededMarkupRules = await seedMarkupRules(pool);
    console.log(`[FUNSUB_MARKUP] ${seededMarkupRules} default markup rules initialized.`);
    await ensureKycLivenessSchema();
    await referralModule.backfillReferralCodes();
    if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
      const existing = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [adminEmail]);

      if (!existing.rows[0]) {
        const password_hash = await bcrypt.hash(String(process.env.ADMIN_PASSWORD), 10);
        const adminId = uid('usr_');

        await query(
          `INSERT INTO users
           (id, role, full_name, email, phone, password_hash, state, kyc_status, profile_complete, online, created_at, updated_at)
           VALUES ($1, 'admin', $2, $3, $4, $5, $6, 'verified', true, false, NOW(), NOW())`,
          [
            adminId,
            process.env.ADMIN_NAME || 'Super Admin',
            adminEmail,
            process.env.ADMIN_PHONE || '0000000000',
            password_hash,
            process.env.ADMIN_STATE || 'Admin'
          ]
        );

        await ensureWallet(adminId);
      }
    }

    app.listen(PORT, () => {
      console.log(`PhoneStop backend running on port ${PORT}`);
    });
  } catch (err) {
    console.error('Startup error:', err);
    process.exit(1);
  }
})();