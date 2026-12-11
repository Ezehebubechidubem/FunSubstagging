"use strict";

const express = require("express");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const {
  getServiceMarkupUiConfig,
  validateMarkupRule,
} = require("./services/markupConfig");

function createAdminRouter({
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
  providerDebugLogger = null,
  providerStatus = {}
}) {
  if (!pool) throw new Error("Admin router: pool is required");
  if (!jwt) throw new Error("Admin router: jwt is required");
  if (!bcrypt) throw new Error("Admin router: bcrypt is required");
  if (!JWT_SECRET) throw new Error("Admin router: JWT_SECRET is required");

  const router = express.Router();

  const ADMIN_JWT_EXPIRES_IN = process.env.ADMIN_JWT_EXPIRES_IN || "2m";
  const ADMIN_CHALLENGE_EXPIRES_IN =
    process.env.ADMIN_CHALLENGE_EXPIRES_IN || "5m";

  const PIN_MAX_ATTEMPTS = 4;
  const PIN_LOCK_MS = 60 * 60 * 1000;

  const adminLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: "Too many admin login attempts. Try again later."
    }
  });

  const adminPinLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: "Too many admin verification attempts. Try again later."
    }
  });

  function cleanText(value) {
    return String(value ?? "").trim();
  }

  function normalizeStatus(value) {
    return String(value || "").trim().toLowerCase();
  }

  function number(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function positiveMoney(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0
      ? Number(n.toFixed(2))
      : 0;
  }

  function getBearerToken(req) {
    const header = String(req.headers.authorization || "");

    if (!header.startsWith("Bearer ")) {
      return "";
    }

    return header.slice(7).trim();
  }
  function getTransactionMeta(transaction) {
  return (
    transaction?.meta &&
    typeof transaction.meta === "object"
  )
    ? transaction.meta
    : {};
}

function getWalletEffect(transaction) {
  const meta =
    getTransactionMeta(transaction);

  const effect =
    meta?.walletEffect ||
    meta?.wallet_effect ||
    "unknown";

  const normalized =
    String(effect)
      .trim()
      .toLowerCase();

  if (
    normalized === "debited" ||
    normalized === "debit"
  ) {
    return "debited";
  }

  if (
    normalized === "refunded" ||
    normalized === "refund"
  ) {
    return "refunded";
  }

  if (
    normalized === "none" ||
    normalized === "not_affected"
  ) {
    return "none";
  }

  return "unknown";
}
function verifyAndRefreshAdminToken(
  currentToken
) {
  try {
    if (!currentToken) {
      return {
        ok: false,
        status: 401,
        message:
          "Admin authorization token required."
      };
    }

    const decoded =
      jwt.verify(
        currentToken,
        JWT_SECRET
      );

    if (
      decoded.role !== "admin" ||
      decoded.admin_verified !== true ||
      !decoded.id
    ) {
      return {
        ok: false,
        status: 403,
        message:
          "Valid verified admin authorization required."
      };
    }

    return {
      ok: true,
      decoded
    };

  } catch (err) {

    /*
     * This includes:
     * - expired token
     * - invalid token
     * - malformed token
     */
    return {
      ok: false,
      status: 401,
      message:
        "Admin session expired or invalid."
    };
  }
}
function setWalletEffect(
  meta,
  effect,
  extra = {}
) {
  return {
    ...meta,
    walletEffect: effect,
    walletEffectUpdatedAt:
      new Date().toISOString(),
    ...extra
  };
}

function normalizeTransactionStatus(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function isAllowedManualTransition(
  currentStatus,
  newStatus
) {
  const allowed = {
    pending: [
      "success",
      "failed",
      "reversed"
    ],

    failed: [
      "success",
      "pending"
    ],

    success: [
      "failed",
      "reversed"
    ],

    reversed: []
  };

  return Boolean(
    allowed[currentStatus]?.includes(
      newStatus
    )
  );
}

function normalizeTransactionStatus(
  value
) {
  return String(
    value || ""
  )
    .trim()
    .toLowerCase();
}
  function safeSecretCompare(provided, expected) {
    if (!provided || !expected) return false;

    const a = Buffer.from(String(provided));
    const b = Buffer.from(String(expected));

    if (a.length !== b.length) return false;

    return crypto.timingSafeEqual(a, b);
  }

  function signAdminChallenge(admin) {
    return jwt.sign(
      {
        id: admin.id,
        role: "admin",
        admin_stage: "pin"
      },
      JWT_SECRET,
      {
        expiresIn: ADMIN_CHALLENGE_EXPIRES_IN
      }
    );
  }

  function signAdminToken(admin) {
    return jwt.sign(
      {
        id: admin.id,
        role: "admin",
        admin_verified: true,
        admin_session: crypto.randomUUID()
      },
      JWT_SECRET,
      {
        expiresIn: ADMIN_JWT_EXPIRES_IN
      }
    );
  }

  function getRequestMeta(req) {
    return {
      ip:
        req.headers["x-forwarded-for"] ||
        req.socket?.remoteAddress ||
        null,
      userAgent: req.headers["user-agent"] || null
    };
  }

  async function writeAdminLog(
    adminId,
    action,
    meta = {},
    req = null
  ) {
    try {
      const requestMeta = req ? getRequestMeta(req) : {};

      await pool.query(
        `INSERT INTO admin_logs
         (id, admin_id, action, meta, created_at)
         VALUES ($1, $2, $3, $4, NOW())`,
        [
          uid("alog_"),
          adminId || null,
          action,
          JSON.stringify({
            ...meta,
            ...requestMeta
          })
        ]
      );
    } catch (err) {
      console.error(
        "ADMIN LOG WRITE ERROR:",
        err?.message || err
      );
    }
  }

  async function ensureAdminSchema() {

  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active',
      ADD COLUMN IF NOT EXISTS restriction_reason TEXT,
      ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;
  `);


  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_security (
      admin_id TEXT PRIMARY KEY
        REFERENCES users(id)
        ON DELETE CASCADE,

      pin_hash TEXT,

      failed_attempts INTEGER NOT NULL DEFAULT 0,

      locked_until TIMESTAMPTZ,

      last_verified_at TIMESTAMPTZ,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);


  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,

      type TEXT NOT NULL
        CHECK (type IN ('quick_alert', 'promo')),

      title TEXT NOT NULL,

      message TEXT,

      image_url TEXT,

      video_url TEXT,

      button_text TEXT,

      button_url TEXT,

      is_active BOOLEAN NOT NULL DEFAULT TRUE,

      starts_at TIMESTAMPTZ,

      ends_at TIMESTAMPTZ,

      created_by TEXT
        REFERENCES users(id)
        ON DELETE SET NULL,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);


  await pool.query(`ALTER TABLE announcements ADD COLUMN IF NOT EXISTS video_url TEXT`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcement_views (
      id TEXT PRIMARY KEY,

      announcement_id TEXT NOT NULL
        REFERENCES announcements(id)
        ON DELETE CASCADE,

      user_id TEXT NOT NULL
        REFERENCES users(id)
        ON DELETE CASCADE,

      last_shown_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      UNIQUE (
        announcement_id,
        user_id
      )
    );
  `);


  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_announcements_type_active
    ON announcements(type, is_active);
  `);


  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_announcements_dates
    ON announcements(starts_at, ends_at);
  `);


  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_announcement_views_user
    ON announcement_views(user_id);
  `);


  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_announcement_views_alert
    ON announcement_views(announcement_id);
  `);


  await pool.query(`
    ALTER TABLE kyc_requests
      ADD COLUMN IF NOT EXISTS liveness_video_url TEXT;
  `);


  /*
   * ==========================================================
   * MANUAL FUNDING PAYMENT ACCOUNTS
   * ==========================================================
   *
   * Each row represents one account shown to users.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS manual_funding_accounts (

      id TEXT PRIMARY KEY,

      account_name TEXT NOT NULL,

      account_number TEXT NOT NULL,

      bank_name TEXT NOT NULL,

      logo_url TEXT,

      is_active BOOLEAN NOT NULL DEFAULT TRUE,

      sort_order INTEGER NOT NULL DEFAULT 0,

      created_by TEXT
        REFERENCES users(id)
        ON DELETE SET NULL,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()

    );
  `);


  /*
   * Useful lookup/index for active accounts.
   */
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_manual_funding_accounts_active
    ON manual_funding_accounts(is_active, sort_order, created_at);
  `);


  /*
   * ==========================================================
   * MANUAL FUNDING CONTACT LINKS
   * ==========================================================
   *
   * Generic contact system.
   *
   * Examples:
   * whatsapp
   * telegram
   * facebook
   * instagram
   * etc.
   *
   * One contact type can exist only once.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS manual_funding_contacts (

      id TEXT PRIMARY KEY,

      type TEXT NOT NULL,

      label TEXT NOT NULL,

      url TEXT NOT NULL,

      is_active BOOLEAN NOT NULL DEFAULT TRUE,

      sort_order INTEGER NOT NULL DEFAULT 0,

      created_by TEXT
        REFERENCES users(id)
        ON DELETE SET NULL,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      CONSTRAINT manual_funding_contacts_type_unique
        UNIQUE(type)

    );
  `);


  /*
   * Index for user-side retrieval.
   */
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_manual_funding_contacts_active
    ON manual_funding_contacts(is_active, sort_order, created_at);
  `);

}

  async function getAdminById(adminId) {
    const result = await pool.query(
      `SELECT
         id,
         role,
         full_name,
         email,
         phone,
         state,
         avatar_url,
         account_status,
         kyc_status,
         created_at,
         updated_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [adminId]
    );

    return result.rows[0] || null;
  }

  async function getAdminSecurity(adminId) {
    const result = await pool.query(
      `SELECT *
       FROM admin_security
       WHERE admin_id = $1
       LIMIT 1`,
      [adminId]
    );

    return result.rows[0] || null;
  }

  async function verifyAdminPin(adminId, pin) {
    const cleanPin = cleanText(pin);

    if (!/^\d{8}$/.test(cleanPin)) {
      return {
        ok: false,
        status: 400,
        message: "Admin PIN must be exactly 8 digits."
      };
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `SELECT
           admin_id,
           pin_hash,
           COALESCE(failed_attempts, 0) AS failed_attempts,
           locked_until
         FROM admin_security
         WHERE admin_id = $1
         FOR UPDATE`,
        [adminId]
      );

      const security = result.rows[0];

      if (!security || !security.pin_hash) {
        await client.query("ROLLBACK");

        return {
          ok: false,
          status: 409,
          message: "Admin PIN has not been configured yet."
        };
      }

      const lockedUntil = security.locked_until
        ? new Date(security.locked_until)
        : null;

      const now = Date.now();

      if (
        lockedUntil &&
        lockedUntil.getTime() > now
      ) {
        const minutesLeft = Math.max(
          1,
          Math.ceil(
            (lockedUntil.getTime() - now) / 60000
          )
        );

        await client.query("ROLLBACK");

        return {
          ok: false,
          status: 423,
          message:
            `Admin PIN is locked. Try again in ${minutesLeft} minute(s).`,
          locked: true
        };
      }

      if (
        lockedUntil &&
        lockedUntil.getTime() <= now
      ) {
        await client.query(
          `UPDATE admin_security
           SET failed_attempts = 0,
               locked_until = NULL,
               updated_at = NOW()
           WHERE admin_id = $1`,
          [adminId]
        );
      }

      const pinOk = await bcrypt.compare(
        cleanPin,
        security.pin_hash
      );

      if (!pinOk) {
        const currentAttempts = Number(
          security.failed_attempts || 0
        );

        const nextAttempts = currentAttempts + 1;
        const shouldLock =
          nextAttempts >= PIN_MAX_ATTEMPTS;

        const lockUntil = shouldLock
          ? new Date(Date.now() + PIN_LOCK_MS)
          : null;

        await client.query(
          `UPDATE admin_security
           SET failed_attempts = $2,
               locked_until = $3,
               updated_at = NOW()
           WHERE admin_id = $1`,
          [
            adminId,
            shouldLock
              ? PIN_MAX_ATTEMPTS
              : nextAttempts,
            lockUntil
          ]
        );

        await client.query("COMMIT");

        return {
          ok: false,
          status: shouldLock ? 423 : 401,
          message: shouldLock
            ? "Invalid Admin PIN. Locked for 1 hour."
            : `Invalid Admin PIN. ${Math.max(
                0,
                PIN_MAX_ATTEMPTS - nextAttempts
              )} attempt(s) left.`,
          locked: shouldLock
        };
      }

      await client.query(
        `UPDATE admin_security
         SET failed_attempts = 0,
             locked_until = NULL,
             last_verified_at = NOW(),
             updated_at = NOW()
         WHERE admin_id = $1`,
        [adminId]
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
/*
 * ============================================================
 * MANUAL FUNDING ACCOUNT HELPERS
 * ============================================================
 */

function generateManualFundingId(prefix = "mfa") {

  return `${prefix}_${crypto.randomUUID()}`;

}


function cleanString(value) {

  return String(value ?? "").trim();

}


function isValidUrl(value) {

  try {

    const url =
      new URL(
        String(value).trim()
      );

    return (
      url.protocol === "http:" ||
      url.protocol === "https:"
    );

  } catch (_) {

    return false;

  }

}
  async function requireAdminVerified(req, res, next) {
    try {
      const token = getBearerToken(req);

      if (!token) {
        return respondError(
          res,
          401,
          "Admin authorization token required."
        );
      }

      const decoded = jwt.verify(
        token,
        JWT_SECRET
      );

      if (
        decoded.role !== "admin" ||
        decoded.admin_verified !== true
      ) {
        return respondError(
          res,
          403,
          "Admin verification required."
        );
      }

      const admin = await getAdminById(decoded.id);

      if (!admin) {
        return respondError(
          res,
          401,
          "Admin account not found."
        );
      }

      if (admin.role !== "admin") {
        return respondError(
          res,
          403,
          "Admin access required."
        );
      }

      const accountStatus =
        normalizeStatus(admin.account_status);

      if (
        accountStatus === "blocked" ||
        accountStatus === "suspended"
      ) {
        return respondError(
          res,
          403,
          "Admin account is not active."
        );
      }

      req.admin = {
        ...decoded,
        ...admin
      };

      next();
    } catch (err) {
      return respondError(
        res,
        401,
        "Admin session expired or invalid."
      );
    }
  }

  async function requireAdminActionPin(
    req,
    res,
    next
  ) {
    try {
      const adminPin =
        req.body?.adminPin ||
        req.body?.admin_pin ||
        req.headers["x-admin-pin"];

      if (!adminPin) {
        return respondError(
          res,
          400,
          "Admin PIN is required for this action."
        );
      }

      const result = await verifyAdminPin(
        req.admin.id,
        adminPin
      );

      if (!result.ok) {
        return respondError(
          res,
          result.status || 401,
          result.message || "Invalid Admin PIN."
        );
      }

      next();
    } catch (err) {
      console.error(
        "ADMIN PIN CHECK ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to verify Admin PIN."
      );
    }
  }

  router.post(
  "/login",
  adminLoginLimiter,
  async (req, res) => {
    try {
      const body = req.body || {};

      const identifier = cleanText(
        body.identifier ||
        body.email ||
        body.phone
      );

      const password = String(
        body.password || ""
      );

      if (!identifier || !password) {
        return respondError(
          res,
          400,
          "Identifier and password are required."
        );
      }

      const email = normalizeEmail
        ? normalizeEmail(identifier)
        : identifier.toLowerCase();

      const phone = identifier.replace(
        /\D/g,
        ""
      );

      const result =
        await pool.query(
          `SELECT *
           FROM users
           WHERE email = $1
              OR phone = $2
           LIMIT 1`,
          [email, phone]
        );

      const admin =
        result.rows[0];

      if (!admin) {
        return respondError(
          res,
          401,
          "Invalid admin credentials."
        );
      }

      if (
        admin.role !== "admin"
      ) {
        return respondError(
          res,
          403,
          "This account is not an administrator."
        );
      }

      const passwordOk =
        await bcrypt.compare(
          password,
          admin.password_hash
        );

      if (!passwordOk) {
        await writeAdminLog(
          admin.id,
          "admin_login_failed",
          {
            reason:
              "invalid_password"
          },
          req
        );

        return respondError(
          res,
          401,
          "Invalid admin credentials."
        );
      }

      const accountStatus =
        normalizeStatus(
          admin.account_status ||
          "active"
        );

      if (
        accountStatus === "blocked" ||
        accountStatus === "suspended"
      ) {
        return respondError(
          res,
          403,
          "Admin account is not active."
        );
      }

      const security =
        await getAdminSecurity(
          admin.id
        );

      const challengeToken =
        signAdminChallenge(
          admin
        );

      await writeAdminLog(
        admin.id,
        "admin_password_verified",
        {},
        req
      );

      return respondOk(
        res,
        {
          requiresPin: true,
          pinConfigured:
            Boolean(
              security?.pin_hash
            ),
          challengeToken,
          expiresIn:
            ADMIN_CHALLENGE_EXPIRES_IN
        },
        "Admin credentials accepted. Admin PIN verification required."
      );

    } catch (err) {
      console.error(
        "ADMIN LOGIN ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to process admin login."
      );
    }
  }
);

  router.post(
    "/verify",
    adminPinLimiter,
    async (req, res) => {
      try {
        const body = req.body || {};

        const challengeToken = cleanText(
          body.challengeToken ||
          body.challenge_token
        );

        const adminPin = cleanText(
          body.adminPin ||
          body.admin_pin
        );

        if (!challengeToken) {
          return respondError(
            res,
            400,
            "Admin challenge token is required."
          );
        }

        if (!/^\d{8}$/.test(adminPin)) {
          return respondError(
            res,
            400,
            "Admin PIN must be exactly 8 digits."
          );
        }

        let decoded;

        try {
          decoded = jwt.verify(
            challengeToken,
            JWT_SECRET
          );
        } catch (_) {
          return respondError(
            res,
            401,
            "Admin challenge has expired. Login again."
          );
        }

        if (
          decoded.role !== "admin" ||
          decoded.admin_stage !== "pin"
        ) {
          return respondError(
            res,
            403,
            "Invalid admin verification challenge."
          );
        }

        const admin =
          await getAdminById(decoded.id);

        if (
          !admin ||
          admin.role !== "admin"
        ) {
          return respondError(
            res,
            403,
            "Admin account not found."
          );
        }

        const pinResult =
          await verifyAdminPin(
            admin.id,
            adminPin
          );

        if (!pinResult.ok) {
          await writeAdminLog(
            admin.id,
            "admin_pin_verification_failed",
            {
              locked: Boolean(
                pinResult.locked
              )
            },
            req
          );

          return respondError(
            res,
            pinResult.status || 401,
            pinResult.message ||
              "Invalid Admin PIN."
          );
        }

        const adminToken =
          signAdminToken(admin);

        await writeAdminLog(
          admin.id,
          "admin_authenticated",
          {},
          req
        );

        return respondOk(
          res,
          {
            token: adminToken,
            admin: {
              id: admin.id,
              full_name: admin.full_name,
              email: admin.email,
              phone: admin.phone,
              role: "admin"
            },
            expiresIn:
              ADMIN_JWT_EXPIRES_IN
          },
          "Admin authentication successful."
        );
      } catch (err) {
        console.error(
          "ADMIN VERIFY ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to verify administrator."
        );
      }
    }
  );

  router.post(
    "/pin/setup",
    requireAdminVerified,
    async (req, res) => {
      try {
        const newPin = cleanText(
          req.body?.newPin ||
          req.body?.new_pin
        );

        if (!/^\d{8}$/.test(newPin)) {
          return respondError(
            res,
            400,
            "Admin PIN must be exactly 8 digits."
          );
        }

        const existing =
          await getAdminSecurity(
            req.admin.id
          );

        if (existing?.pin_hash) {
          return respondError(
            res,
            409,
            "Admin PIN is already configured. Use the change PIN option."
          );
        }

        const hash =
          await bcrypt.hash(
            newPin,
            12
          );

        await pool.query(
          `INSERT INTO admin_security
           (admin_id, pin_hash, failed_attempts, locked_until, created_at, updated_at)
           VALUES ($1, $2, 0, NULL, NOW(), NOW())
           ON CONFLICT (admin_id)
           DO UPDATE SET
             pin_hash = EXCLUDED.pin_hash,
             failed_attempts = 0,
             locked_until = NULL,
             updated_at = NOW()`,
          [req.admin.id, hash]
        );

        await writeAdminLog(
          req.admin.id,
          "admin_pin_created",
          {},
          req
        );

        return respondOk(
          res,
          {},
          "Admin PIN configured successfully."
        );
      } catch (err) {
        console.error(
          "ADMIN PIN SETUP ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to configure Admin PIN."
        );
      }
    }
  );

  router.post(
    "/pin/change",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      try {
        const currentPin = cleanText(
          req.body?.adminPin ||
          req.body?.admin_pin
        );

        const newPin = cleanText(
          req.body?.newPin ||
          req.body?.new_pin
        );

        if (!/^\d{8}$/.test(newPin)) {
          return respondError(
            res,
            400,
            "New Admin PIN must be exactly 8 digits."
          );
        }

        if (currentPin === newPin) {
          return respondError(
            res,
            400,
            "New Admin PIN must be different from the current PIN."
          );
        }

        const newHash =
          await bcrypt.hash(
            newPin,
            12
          );

        await pool.query(
          `UPDATE admin_security
           SET pin_hash = $2,
               failed_attempts = 0,
               locked_until = NULL,
               updated_at = NOW()
           WHERE admin_id = $1`,
          [
            req.admin.id,
            newHash
          ]
        );

        await writeAdminLog(
          req.admin.id,
          "admin_pin_changed",
          {},
          req
        );

        return respondOk(
          res,
          {},
          "Admin PIN changed successfully."
        );
      } catch (err) {
        console.error(
          "ADMIN PIN CHANGE ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to change Admin PIN."
        );
      }
    }
  );

  router.get(
    "/me",
    requireAdminVerified,
    async (req, res) => {
      const security =
        await getAdminSecurity(
          req.admin.id
        );

      return respondOk(
        res,
        {
          admin: {
            id: req.admin.id,
            role: req.admin.role,
            full_name: req.admin.full_name,
            email: req.admin.email,
            phone: req.admin.phone,
            state: req.admin.state,
            avatar_url: req.admin.avatar_url,
            account_status:
              req.admin.account_status,
            kyc_status:
              req.admin.kyc_status,
            adminPinConfigured:
              Boolean(security?.pin_hash)
          }
        },
        "Admin profile loaded."
      );
    }
  );
router.post(
  "/session/refresh",
  async (req, res) => {
    try {

      const currentToken =
        getBearerToken(req);

      const verification =
        verifyAndRefreshAdminToken(
          currentToken
        );

      if (!verification.ok) {

        return respondError(
          res,
          verification.status,
          verification.message
        );
      }

      const decoded =
        verification.decoded;

      const admin =
        await getAdminById(
          decoded.id
        );

      if (!admin) {

        return respondError(
          res,
          401,
          "Admin account not found."
        );
      }

      if (
        admin.role !== "admin"
      ) {

        return respondError(
          res,
          403,
          "Admin access required."
        );
      }

      const accountStatus =
        normalizeStatus(
          admin.account_status ||
          "active"
        );

      if (
        accountStatus === "blocked" ||
        accountStatus === "suspended"
      ) {

        return respondError(
          res,
          403,
          "Admin account is not active."
        );
      }

      /*
       * The current JWT is valid,
       * therefore we issue a completely
       * new Admin JWT.
       *
       * The new token receives a fresh
       * ADMIN_JWT_EXPIRES_IN lifetime.
       */
      const newAdminToken =
        signAdminToken(
          admin
        );

      await writeAdminLog(
        admin.id,
        "admin_session_refreshed",
        {
          previousAdminSession:
            decoded.admin_session ||
            null
        },
        req
      );

      return respondOk(
        res,
        {
          token:
            newAdminToken,

          expiresIn:
            ADMIN_JWT_EXPIRES_IN,

          admin: {
            id:
              admin.id,

            full_name:
              admin.full_name,

            email:
              admin.email,

            role:
              "admin"
          }
        },
        "Admin session refreshed successfully."
      );

    } catch (err) {

      console.error(
        "ADMIN SESSION REFRESH ERROR:",
        err?.message ||
        err
      );

      return respondError(
        res,
        500,
        "Unable to refresh admin session."
      );
    }
  }
);
router.get(
  "/account-details/accounts",
  requireAdminVerified,
  async (req, res) => {

    try {

      const result =
        await pool.query(`
          SELECT
            id,
            account_name,
            account_number,
            bank_name,
            logo_url,
            is_active,
            sort_order,
            created_at,
            updated_at

          FROM manual_funding_accounts

          ORDER BY
            sort_order ASC,
            created_at ASC
        `);


      return respondOk(
        res,
        {
          accounts:
            result.rows
        },
        "Payment accounts loaded."
      );

    } catch (err) {

      console.error(
        "ADMIN PAYMENT ACCOUNTS GET ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load payment accounts."
      );

    }

  }
);
router.post(
  "/account-details/accounts",
  requireAdminVerified,
  async (req, res) => {

    try {

      const accountName =
        cleanString(
          req.body?.account_name
        );


      const accountNumber =
        cleanString(
          req.body?.account_number
        );


      const bankName =
        cleanString(
          req.body?.bank_name
        );


      const logoUrl =
        cleanString(
          req.body?.logo_url
        );


      const isActive =
        req.body?.is_active === undefined
          ? true
          : Boolean(
              req.body.is_active
            );


      const sortOrder =
        Number(
          req.body?.sort_order ?? 0
        );


      if (!accountName) {

        return respondError(
          res,
          400,
          "Account name is required."
        );

      }


      if (!accountNumber) {

        return respondError(
          res,
          400,
          "Account number is required."
        );

      }


      if (!bankName) {

        return respondError(
          res,
          400,
          "Bank or wallet name is required."
        );

      }


      if (
        logoUrl &&
        !isValidUrl(logoUrl)
      ) {

        return respondError(
          res,
          400,
          "Logo URL must be a valid HTTP or HTTPS URL."
        );

      }


      const safeSortOrder =
        Number.isFinite(
          sortOrder
        )
          ? Math.trunc(
              sortOrder
            )
          : 0;


      const id =
        generateManualFundingId(
          "mfa"
        );


      /*
       * req.admin.id is assumed to be
       * available from requireAdminVerified.
       *
       * If your middleware uses another property,
       * change only that reference.
       */
      const adminId =
        req.admin?.id ||
        req.user?.id ||
        null;


      const result =
        await pool.query(
          `
            INSERT INTO manual_funding_accounts (
              id,
              account_name,
              account_number,
              bank_name,
              logo_url,
              is_active,
              sort_order,
              created_by
            )

            VALUES (
              $1,
              $2,
              $3,
              $4,
              $5,
              $6,
              $7,
              $8
            )

            RETURNING
              id,
              account_name,
              account_number,
              bank_name,
              logo_url,
              is_active,
              sort_order,
              created_at,
              updated_at
          `,
          [
            id,
            accountName,
            accountNumber,
            bankName,
            logoUrl || null,
            isActive,
            safeSortOrder,
            adminId
          ]
        );


      return respondOk(
        res,
        {
          account:
            result.rows[0]
        },
        "Payment account created."
      );

    } catch (err) {

      console.error(
        "ADMIN PAYMENT ACCOUNT CREATE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to create payment account."
      );

    }

  }
);
router.patch(
  "/account-details/accounts/:id",
  requireAdminVerified,
  async (req, res) => {

    try {

      const id =
        cleanString(
          req.params.id
        );


      if (!id) {

        return respondError(
          res,
          400,
          "Account ID is required."
        );

      }


      const existing =
        await pool.query(
          `
            SELECT
              id,
              account_name,
              account_number,
              bank_name,
              logo_url,
              is_active,
              sort_order

            FROM manual_funding_accounts

            WHERE id = $1

            LIMIT 1
          `,
          [id]
        );


      if (!existing.rows.length) {

        return respondError(
          res,
          404,
          "Payment account not found."
        );

      }


      const current =
        existing.rows[0];


      const accountName =
        req.body?.account_name === undefined
          ? current.account_name
          : cleanString(
              req.body.account_name
            );


      const accountNumber =
        req.body?.account_number === undefined
          ? current.account_number
          : cleanString(
              req.body.account_number
            );


      const bankName =
        req.body?.bank_name === undefined
          ? current.bank_name
          : cleanString(
              req.body.bank_name
            );


      const logoUrl =
        req.body?.logo_url === undefined
          ? current.logo_url
          : cleanString(
              req.body.logo_url
            );


      const isActive =
        req.body?.is_active === undefined
          ? current.is_active
          : Boolean(
              req.body.is_active
            );


      let sortOrder =
        req.body?.sort_order === undefined
          ? current.sort_order
          : Number(
              req.body.sort_order
            );


      if (!accountName) {

        return respondError(
          res,
          400,
          "Account name cannot be empty."
        );

      }


      if (!accountNumber) {

        return respondError(
          res,
          400,
          "Account number cannot be empty."
        );

      }


      if (!bankName) {

        return respondError(
          res,
          400,
          "Bank or wallet name cannot be empty."
        );

      }


      if (
        logoUrl &&
        !isValidUrl(logoUrl)
      ) {

        return respondError(
          res,
          400,
          "Logo URL must be a valid HTTP or HTTPS URL."
        );

      }


      if (
        !Number.isFinite(
          sortOrder
        )
      ) {

        sortOrder =
          current.sort_order;

      }


      const result =
        await pool.query(
          `
            UPDATE manual_funding_accounts

            SET
              account_name = $2,
              account_number = $3,
              bank_name = $4,
              logo_url = $5,
              is_active = $6,
              sort_order = $7,
              updated_at = NOW()

            WHERE id = $1

            RETURNING
              id,
              account_name,
              account_number,
              bank_name,
              logo_url,
              is_active,
              sort_order,
              created_at,
              updated_at
          `,
          [
            id,
            accountName,
            accountNumber,
            bankName,
            logoUrl || null,
            isActive,
            Math.trunc(
              sortOrder
            )
          ]
        );


      return respondOk(
        res,
        {
          account:
            result.rows[0]
        },
        "Payment account updated."
      );

    } catch (err) {

      console.error(
        "ADMIN PAYMENT ACCOUNT UPDATE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to update payment account."
      );

    }

  }
);
router.delete(
  "/account-details/accounts/:id",
  requireAdminVerified,
  async (req, res) => {

    try {

      const id =
        cleanString(
          req.params.id
        );


      if (!id) {

        return respondError(
          res,
          400,
          "Account ID is required."
        );

      }


      const result =
        await pool.query(
          `
            DELETE FROM manual_funding_accounts

            WHERE id = $1

            RETURNING
              id,
              account_name,
              account_number,
              bank_name,
              logo_url
          `,
          [id]
        );


      if (!result.rows.length) {

        return respondError(
          res,
          404,
          "Payment account not found."
        );

      }


      return respondOk(
        res,
        {
          account:
            result.rows[0]
        },
        "Payment account deleted."
      );

    } catch (err) {

      console.error(
        "ADMIN PAYMENT ACCOUNT DELETE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to delete payment account."
      );

    }

  }
);
router.patch(
  "/account-details/accounts/:id/status",
  requireAdminVerified,
  async (req, res) => {

    try {

      const id =
        cleanString(
          req.params.id
        );


      const isActive =
        Boolean(
          req.body?.is_active
        );


      const result =
        await pool.query(
          `
            UPDATE manual_funding_accounts

            SET
              is_active = $2,
              updated_at = NOW()

            WHERE id = $1

            RETURNING
              id,
              account_name,
              account_number,
              bank_name,
              logo_url,
              is_active,
              sort_order,
              updated_at
          `,
          [
            id,
            isActive
          ]
        );


      if (!result.rows.length) {

        return respondError(
          res,
          404,
          "Payment account not found."
        );

      }


      return respondOk(
        res,
        {
          account:
            result.rows[0]
        },
        isActive
          ? "Payment account activated."
          : "Payment account deactivated."
      );

    } catch (err) {

      console.error(
        "ADMIN PAYMENT ACCOUNT STATUS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to update payment account status."
      );

    }

  }
);
router.get(
  "/account-details/contacts",
  requireAdminVerified,
  async (req, res) => {

    try {

      const result =
        await pool.query(`
          SELECT
            id,
            type,
            label,
            url,
            is_active,
            sort_order,
            created_at,
            updated_at

          FROM manual_funding_contacts

          ORDER BY
            sort_order ASC,
            created_at ASC
        `);


      return respondOk(
        res,
        {
          contacts:
            result.rows
        },
        "Contact links loaded."
      );

    } catch (err) {

      console.error(
        "ADMIN FUNDING CONTACT GET ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load contact links."
      );

    }

  }
);
router.post(
  "/account-details/contacts",
  requireAdminVerified,
  async (req, res) => {

    try {

      const type =
        cleanString(
          req.body?.type
        ).toLowerCase();


      const label =
        cleanString(
          req.body?.label
        );


      const url =
        cleanString(
          req.body?.url
        );


      const isActive =
        req.body?.is_active === undefined
          ? true
          : Boolean(
              req.body.is_active
            );


      const sortOrder =
        Number(
          req.body?.sort_order ?? 0
        );


      if (!type) {

        return respondError(
          res,
          400,
          "Contact type is required."
        );

      }


      if (!/^[a-z0-9_-]+$/.test(type)) {

        return respondError(
          res,
          400,
          "Invalid contact type."
        );

      }


      if (!label) {

        return respondError(
          res,
          400,
          "Contact label is required."
        );

      }


      if (!url) {

        return respondError(
          res,
          400,
          "Contact URL is required."
        );

      }


      if (!isValidUrl(url)) {

        return respondError(
          res,
          400,
          "Contact URL must be a valid HTTP or HTTPS URL."
        );

      }


      const duplicate =
        await pool.query(
          `
            SELECT id
            FROM manual_funding_contacts
            WHERE type = $1
            LIMIT 1
          `,
          [type]
        );


      if (duplicate.rows.length) {

        return respondError(
          res,
          409,
          `A ${type} contact already exists. Edit the existing contact instead.`
        );

      }


      const safeSortOrder =
        Number.isFinite(
          sortOrder
        )
          ? Math.trunc(
              sortOrder
            )
          : 0;


      const id =
        generateManualFundingId(
          "mfc"
        );


      const adminId =
        req.admin?.id ||
        req.user?.id ||
        null;


      const result =
        await pool.query(
          `
            INSERT INTO manual_funding_contacts (
              id,
              type,
              label,
              url,
              is_active,
              sort_order,
              created_by
            )

            VALUES (
              $1,
              $2,
              $3,
              $4,
              $5,
              $6,
              $7
            )

            RETURNING
              id,
              type,
              label,
              url,
              is_active,
              sort_order,
              created_at,
              updated_at
          `,
          [
            id,
            type,
            label,
            url,
            isActive,
            safeSortOrder,
            adminId
          ]
        );


      return respondOk(
        res,
        {
          contact:
            result.rows[0]
        },
        "Contact link created."
      );

    } catch (err) {

      console.error(
        "ADMIN FUNDING CONTACT CREATE ERROR:",
        err?.message || err
      );


      /*
       * PostgreSQL unique constraint
       * safety net in case two requests
       * attempt the same contact type.
       */
      if (
        err?.code === "23505"
      ) {

        return respondError(
          res,
          409,
          "A contact with this type already exists."
        );

      }


      return respondError(
        res,
        500,
        "Unable to create contact link."
      );

    }

  }
);
router.patch(
  "/account-details/contacts/:id",
  requireAdminVerified,
  async (req, res) => {

    try {

      const id =
        cleanString(
          req.params.id
        );


      if (!id) {

        return respondError(
          res,
          400,
          "Contact ID is required."
        );

      }


      const existing =
        await pool.query(
          `
            SELECT
              id,
              type,
              label,
              url,
              is_active,
              sort_order

            FROM manual_funding_contacts

            WHERE id = $1

            LIMIT 1
          `,
          [id]
        );


      if (!existing.rows.length) {

        return respondError(
          res,
          404,
          "Contact link not found."
        );

      }


      const current =
        existing.rows[0];


      const type =
        req.body?.type === undefined
          ? current.type
          : cleanString(
              req.body.type
            ).toLowerCase();


      const label =
        req.body?.label === undefined
          ? current.label
          : cleanString(
              req.body.label
            );


      const url =
        req.body?.url === undefined
          ? current.url
          : cleanString(
              req.body.url
            );


      const isActive =
        req.body?.is_active === undefined
          ? current.is_active
          : Boolean(
              req.body.is_active
            );


      let sortOrder =
        req.body?.sort_order === undefined
          ? current.sort_order
          : Number(
              req.body.sort_order
            );


      if (!/^[a-z0-9_-]+$/.test(type)) {

        return respondError(
          res,
          400,
          "Invalid contact type."
        );

      }


      if (!label) {

        return respondError(
          res,
          400,
          "Contact label cannot be empty."
        );

      }


      if (!url) {

        return respondError(
          res,
          400,
          "Contact URL cannot be empty."
        );

      }


      if (!isValidUrl(url)) {

        return respondError(
          res,
          400,
          "Contact URL must be a valid HTTP or HTTPS URL."
        );

      }


      if (
        type !==
        current.type
      ) {

        const duplicate =
          await pool.query(
            `
              SELECT id
              FROM manual_funding_contacts

              WHERE
                type = $1
                AND id <> $2

              LIMIT 1
            `,
            [
              type,
              id
            ]
          );


        if (duplicate.rows.length) {

          return respondError(
            res,
            409,
            `A ${type} contact already exists.`
          );

        }

      }


      if (
        !Number.isFinite(
          sortOrder
        )
      ) {

        sortOrder =
          current.sort_order;

      }


      const result =
        await pool.query(
          `
            UPDATE manual_funding_contacts

            SET
              type = $2,
              label = $3,
              url = $4,
              is_active = $5,
              sort_order = $6,
              updated_at = NOW()

            WHERE id = $1

            RETURNING
              id,
              type,
              label,
              url,
              is_active,
              sort_order,
              created_at,
              updated_at
          `,
          [
            id,
            type,
            label,
            url,
            isActive,
            Math.trunc(
              sortOrder
            )
          ]
        );


      return respondOk(
        res,
        {
          contact:
            result.rows[0]
        },
        "Contact link updated."
      );

    } catch (err) {

      console.error(
        "ADMIN FUNDING CONTACT UPDATE ERROR:",
        err?.message || err
      );


      if (
        err?.code === "23505"
      ) {

        return respondError(
          res,
          409,
          "A contact with this type already exists."
        );

      }


      return respondError(
        res,
        500,
        "Unable to update contact link."
      );

    }

  }
);
router.delete(
  "/account-details/contacts/:id",
  requireAdminVerified,
  async (req, res) => {

    try {

      const id =
        cleanString(
          req.params.id
        );


      const result =
        await pool.query(
          `
            DELETE FROM manual_funding_contacts

            WHERE id = $1

            RETURNING
              id,
              type,
              label,
              url
          `,
          [id]
        );


      if (!result.rows.length) {

        return respondError(
          res,
          404,
          "Contact link not found."
        );

      }


      return respondOk(
        res,
        {
          contact:
            result.rows[0]
        },
        "Contact link deleted."
      );

    } catch (err) {

      console.error(
        "ADMIN FUNDING CONTACT DELETE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to delete contact link."
      );

    }

  }
);
router.patch(
  "/account-details/contacts/:id/status",
  requireAdminVerified,
  async (req, res) => {

    try {

      const id =
        cleanString(
          req.params.id
        );


      const isActive =
        Boolean(
          req.body?.is_active
        );


      const result =
        await pool.query(
          `
            UPDATE manual_funding_contacts

            SET
              is_active = $2,
              updated_at = NOW()

            WHERE id = $1

            RETURNING
              id,
              type,
              label,
              url,
              is_active,
              sort_order,
              updated_at
          `,
          [
            id,
            isActive
          ]
        );


      if (!result.rows.length) {

        return respondError(
          res,
          404,
          "Contact link not found."
        );

      }


      return respondOk(
        res,
        {
          contact:
            result.rows[0]
        },
        isActive
          ? "Contact link activated."
          : "Contact link deactivated."
      );

    } catch (err) {

      console.error(
        "ADMIN FUNDING CONTACT STATUS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to update contact status."
      );

    }

  }
);

  router.get(
  "/dashboard",
  requireAdminVerified,
  async (req, res) => {
    try {

      const [
        walletResult,
        usersResult,
        moneyInResult,
        moneyOutResult,
        profitResult,
        statusResult,
        pendingResult,

        /*
         * Daily service earnings.
         *
         * Uses Nigeria time so that a transaction made
         * around midnight is grouped into the correct
         * Nigerian calendar day.
         */
        dailyEarningsResult,

        /*
         * Money flow history.
         *
         * Money In  = successful wallet funding
         * Money Out = successful service purchase
         */
        moneyFlowResult

      ] = await Promise.all([

        /*
         * WALLET LIABILITY
         */
        pool.query(`
          SELECT
            COALESCE(
              SUM(balance),
              0
            ) AS wallet_liability
          FROM wallets
        `),


        /*
         * USERS
         */
        pool.query(`
          SELECT
            COUNT(*)::int AS total_users,

            COUNT(*) FILTER (
              WHERE role = 'admin'
            )::int AS total_admins,

            COUNT(*) FILTER (
              WHERE role = 'user'
            )::int AS total_users_only,

            COUNT(*) FILTER (
              WHERE account_status = 'active'
            )::int AS active_users,

            COUNT(*) FILTER (
              WHERE account_status = 'blocked'
            )::int AS blocked_users,

            COUNT(*) FILTER (
              WHERE account_status = 'suspended'
            )::int AS suspended_users,

            COUNT(*) FILTER (
              WHERE account_status = 'restricted'
            )::int AS restricted_users

          FROM users
        `),


        /*
         * TOTAL MONEY IN
         *
         * Only successful wallet funding.
         */
        pool.query(`
          SELECT
            COALESCE(
              SUM(amount),
              0
            ) AS total_money_in,

            COUNT(*)::int AS funding_count

          FROM transactions

          WHERE status = 'success'
            AND category = 'wallet'
            AND type = 'funding'
        `),


        /*
         * TOTAL MONEY OUT
         *
         * Only successful service purchases.
         */
        pool.query(`
          SELECT
            COALESCE(
              SUM(amount),
              0
            ) AS total_money_out,

            COUNT(*)::int AS service_count

          FROM transactions

          WHERE status = 'success'
            AND type = 'purchase'
            AND category <> 'wallet'
        `),


        /*
         * PROFIT / PROVIDER COST / DISCOUNT
         *
         * This keeps the same provider-cost logic
         * already used by your existing dashboard,
         * finance and service-analytics routes.
         */
        pool.query(`
          SELECT

            COALESCE(
              SUM(
                CASE
                  WHEN status = 'success'
                    AND type = 'purchase'
                    AND category <> 'wallet'
                  THEN
                    CASE

                      WHEN
                        meta->'providerResponse'->'data'->>'amount_charged'
                        ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN
                        (
                          meta->'providerResponse'->'data'->>'amount_charged'
                        )::numeric

                      WHEN
                        meta->>'providerAmount'
                        ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN
                        (
                          meta->>'providerAmount'
                        )::numeric

                      ELSE 0

                    END

                  ELSE 0

                END
              ),
              0
            ) AS provider_cost,


            COALESCE(
              SUM(
                CASE
                  WHEN status = 'success'
                    AND type = 'purchase'
                    AND category <> 'wallet'
                  THEN
                    GREATEST(
                      amount -

                      CASE

                        WHEN
                          meta->'providerResponse'->'data'->>'amount_charged'
                          ~ '^[0-9]+(\\.[0-9]+)?$'
                        THEN
                          (
                            meta->'providerResponse'->'data'->>'amount_charged'
                          )::numeric

                        WHEN
                          meta->>'providerAmount'
                          ~ '^[0-9]+(\\.[0-9]+)?$'
                        THEN
                          (
                            meta->>'providerAmount'
                          )::numeric

                        ELSE 0

                      END,

                      0
                    )

                  ELSE 0

                END
              ),
              0
            ) AS estimated_profit,


            COALESCE(
              SUM(
                CASE
                  WHEN status = 'success'
                    AND type = 'purchase'
                    AND category <> 'wallet'
                    AND
                      meta->'providerResponse'->'data'->>'discount'
                      ~ '^[0-9]+(\\.[0-9]+)?$'
                  THEN
                    (
                      meta->'providerResponse'->'data'->>'discount'
                    )::numeric

                  ELSE 0

                END
              ),
              0
            ) AS provider_discount

          FROM transactions
        `),


        /*
         * TRANSACTION STATUS
         */
        pool.query(`
          SELECT
            status,

            COUNT(*)::int AS count,

            COALESCE(
              SUM(amount),
              0
            ) AS amount

          FROM transactions

          GROUP BY status

          ORDER BY status
        `),


        /*
         * PENDING TRANSACTIONS
         */
        pool.query(`
          SELECT
            COUNT(*)::int AS pending_count,

            COALESCE(
              SUM(amount),
              0
            ) AS pending_amount

          FROM transactions

          WHERE status = 'pending'
        `),


        /*
         * =====================================================
         * DAILY EARNINGS
         * =====================================================
         *
         * One row per day.
         *
         * Profit rules:
         *
         * 1. agent_upgrade
         *    successful amount = profit
         *
         * 2. normal provider service
         *    customer amount - provider cost
         *
         * Pending / failed / reversed = zero profit.
         */
        pool.query(`
          SELECT

            DATE(
              created_at
              AT TIME ZONE 'Africa/Lagos'
            ) AS date,


            COALESCE(
              SUM(
                CASE

                  /*
                   * AGENT UPGRADE
                   */
                  WHEN status = 'success'
                    AND category = 'agent_upgrade'
                  THEN
                    GREATEST(
                      amount,
                      0
                    )


                  /*
                   * NORMAL SERVICE PURCHASE
                   */
                  WHEN status = 'success'
                    AND type = 'purchase'
                    AND category <> 'wallet'
                  THEN
                    GREATEST(

                      amount -

                      CASE

                        WHEN
                          meta->'providerResponse'->'data'->>'amount_charged'
                          ~ '^[0-9]+(\\.[0-9]+)?$'
                        THEN
                          (
                            meta->'providerResponse'->'data'->>'amount_charged'
                          )::numeric

                        WHEN
                          meta->>'providerAmount'
                          ~ '^[0-9]+(\\.[0-9]+)?$'
                        THEN
                          (
                            meta->>'providerAmount'
                          )::numeric

                        ELSE 0

                      END,

                      0

                    )

                  ELSE 0

                END
              ),
              0
            ) AS total_profit,


            COUNT(*) FILTER (
              WHERE
                status = 'success'
                AND (
                  (
                    type = 'purchase'
                    AND category <> 'wallet'
                  )
                  OR category = 'agent_upgrade'
                )
            )::int AS transaction_count

          FROM transactions

          WHERE
            (
              status = 'success'
              AND (
                (
                  type = 'purchase'
                  AND category <> 'wallet'
                )
                OR category = 'agent_upgrade'
              )
            )

          GROUP BY
            DATE(
              created_at
              AT TIME ZONE 'Africa/Lagos'
            )

          ORDER BY date DESC

          LIMIT 30
        `),


        /*
         * =====================================================
         * MONEY FLOW HISTORY
         * =====================================================
         *
         * Money In:
         * successful wallet funding
         *
         * Money Out:
         * successful service purchases
         *
         * Both are grouped by Nigerian calendar date.
         */
        pool.query(`
          WITH dates AS (

            SELECT
              DATE(
                created_at
                AT TIME ZONE 'Africa/Lagos'
              ) AS date,

              COALESCE(
                SUM(
                  CASE
                    WHEN status = 'success'
                      AND category = 'wallet'
                      AND type = 'funding'
                    THEN amount
                    ELSE 0
                  END
                ),
                0
              ) AS money_in,

              COALESCE(
                SUM(
                  CASE
                    WHEN status = 'success'
                      AND type = 'purchase'
                      AND category <> 'wallet'
                    THEN amount
                    ELSE 0
                  END
                ),
                0
              ) AS money_out

            FROM transactions

            WHERE status = 'success'

            GROUP BY
              DATE(
                created_at
                AT TIME ZONE 'Africa/Lagos'
              )

          )

          SELECT
            date,
            money_in,
            money_out

          FROM dates

          ORDER BY date DESC

          LIMIT 30
        `)

      ]);


      /*
       * =====================================================
       * RAW RESULTS
       * =====================================================
       */

      const walletLiability =
        number(
          walletResult.rows[0]
            ?.wallet_liability
        );


      const users =
        usersResult.rows[0] ||
        {};


      const moneyIn =
        moneyInResult.rows[0] ||
        {};


      const moneyOut =
        moneyOutResult.rows[0] ||
        {};


      const profit =
        profitResult.rows[0] ||
        {};


      const pending =
        pendingResult.rows[0] ||
        {};


      /*
       * =====================================================
       * NUMERIC VALUES
       * =====================================================
       */

      const successfulMoneyIn =
        number(
          moneyIn.total_money_in
        );


      const successfulMoneyOut =
        number(
          moneyOut.total_money_out
        );


      const providerCost =
        number(
          profit.provider_cost
        );


      const providerDiscount =
        number(
          profit.provider_discount
        );


      const estimatedProfit =
        number(
          profit.estimated_profit
        );


      /*
       * =====================================================
       * DAILY EARNINGS
       * =====================================================
       */

      const dailyEarnings =
        dailyEarningsResult.rows.map(
          row => ({

            date:
              row.date,

            total_profit:
              Number(
                number(
                  row.total_profit
                ).toFixed(2)
              ),

            transactions:
              Number(
                row.transaction_count || 0
              )

          })
        );


      /*
       * =====================================================
       * TODAY'S EARNINGS
       * =====================================================
       */

      const todayEarnings =
        dailyEarnings.length
          ? Number(
              dailyEarnings[0]
                .total_profit
            )
          : 0;


      /*
       * Yesterday's profit.
       *
       * Because rows are DESC:
       *
       * [0] = today
       * [1] = yesterday
       */
      const yesterdayEarnings =
        dailyEarnings.length > 1
          ? Number(
              dailyEarnings[1]
                .total_profit
            )
          : 0;


      let todayEarningsChangePercent =
        null;


      if(
        yesterdayEarnings !== 0
      ){

        todayEarningsChangePercent =
          (
            (
              todayEarnings -
              yesterdayEarnings
            ) /
            Math.abs(
              yesterdayEarnings
            )
          ) *
          100;

      }


      /*
       * =====================================================
       * MONEY FLOW
       * =====================================================
       */

      const moneyFlowHistory =
        moneyFlowResult.rows
          .map(
            row => ({

              label:
                String(
                  row.date
                ),

              date:
                row.date,

              money_in:
                Number(
                  number(
                    row.money_in
                  ).toFixed(2)
                ),

              money_out:
                Number(
                  number(
                    row.money_out
                  ).toFixed(2)
                )

            })
          )
          .reverse();


      /*
       * We reverse the history so that the oldest
       * date comes first and the newest date is last.
       *
       * This makes the chart render naturally from
       * left -> right.
       */


      /*
       * =====================================================
       * RESPONSE
       * =====================================================
       */

      return respondOk(
        res,
        {

          dashboard: {

            /*
             * TODAY
             */
            today_earnings:
              Number(
                todayEarnings.toFixed(2)
              ),

            today_earnings_change_percent:
              todayEarningsChangePercent === null
                ? null
                : Number(
                    todayEarningsChangePercent
                      .toFixed(2)
                  ),


            /*
             * USERS
             */
            total_users:
              number(
                users.total_users
              ),

            active_users:
              number(
                users.active_users
              ),

            blocked_users:
              number(
                users.blocked_users
              ),

            suspended_users:
              number(
                users.suspended_users
              ),

            restricted_users:
              number(
                users.restricted_users
              ),


            /*
             * WALLET
             */
            wallet_liability:
              Number(
                walletLiability
                  .toFixed(2)
              ),


            /*
             * MONEY FLOW TOTALS
             */
            total_money_in:
              Number(
                successfulMoneyIn
                  .toFixed(2)
              ),

            total_money_out:
              Number(
                successfulMoneyOut
                  .toFixed(2)
              ),


            /*
             * PROVIDER / PROFIT
             */
            provider_cost:
              Number(
                providerCost
                  .toFixed(2)
              ),

            provider_discount:
              Number(
                providerDiscount
                  .toFixed(2)
              ),

            estimated_profit:
              Number(
                estimatedProfit
                  .toFixed(2)
              ),


            /*
             * PENDING
             */
            pending_transactions:
              number(
                pending.pending_count
              ),

            pending_amount:
              Number(
                number(
                  pending.pending_amount
                ).toFixed(2)
              ),


            /*
             * NET SERVICE FLOW
             */
            net_service_flow:
              Number(
                (
                  successfulMoneyIn -
                  successfulMoneyOut
                ).toFixed(2)
              ),


            /*
             * DAILY EARNINGS
             *
             * This is what your frontend was
             * already waiting for.
             */
            daily_earnings:
              dailyEarnings,


            /*
             * MONEY FLOW HISTORY
             *
             * This is what the Money Flow chart
             * expects.
             */
            money_flow_history:
              moneyFlowHistory

          },


          /*
           * TRANSACTION STATUS
           */
          transaction_statuses:
            statusResult.rows.map(
              row => ({

                status:
                  row.status,

                count:
                  number(
                    row.count
                  ),

                amount:
                  Number(
                    number(
                      row.amount
                    ).toFixed(2)
                  )

              })
            )

        },

        "Admin dashboard loaded."
      );


    } catch (err) {

      console.error(
        "ADMIN DASHBOARD ERROR:",
        err?.message || err
      );


      console.error(
        err?.stack || ""
      );


      return respondError(
        res,
        500,
        "Unable to load admin dashboard."
      );

    }
  }
);
router.post(
  "/pin/initial-setup",
  adminPinLimiter,
  async (req, res) => {
    try {
      const challengeToken = cleanText(
        req.body?.challengeToken ||
        req.body?.challenge_token
      );

      const newPin = cleanText(
        req.body?.newPin ||
        req.body?.new_pin
      );

      if (!challengeToken) {
        return respondError(
          res,
          400,
          "Admin challenge token is required."
        );
      }

      if (!/^\d{8}$/.test(newPin)) {
        return respondError(
          res,
          400,
          "Admin PIN must be exactly 8 digits."
        );
      }

      let decoded;

      try {
        decoded = jwt.verify(
          challengeToken,
          JWT_SECRET
        );
      } catch (_) {
        return respondError(
          res,
          401,
          "Admin challenge has expired or is invalid. Login again."
        );
      }

      if (
        decoded.role !== "admin" ||
        decoded.admin_stage !== "pin"
      ) {
        return respondError(
          res,
          403,
          "Invalid admin setup challenge."
        );
      }

      const admin = await getAdminById(decoded.id);

      if (!admin) {
        return respondError(
          res,
          404,
          "Admin account not found."
        );
      }

      if (admin.role !== "admin") {
        return respondError(
          res,
          403,
          "Admin access required."
        );
      }

      const existing = await getAdminSecurity(
        admin.id
      );

      if (existing?.pin_hash) {
        return respondError(
          res,
          409,
          "Admin PIN is already configured. Use the change PIN option."
        );
      }

      const hash = await bcrypt.hash(
        newPin,
        12
      );

      await pool.query(
        `INSERT INTO admin_security
         (
           admin_id,
           pin_hash,
           failed_attempts,
           locked_until,
           last_verified_at,
           created_at,
           updated_at
         )
         VALUES
         (
           $1,
           $2,
           0,
           NULL,
           NULL,
           NOW(),
           NOW()
         )
         ON CONFLICT (admin_id)
         DO UPDATE SET
           pin_hash = EXCLUDED.pin_hash,
           failed_attempts = 0,
           locked_until = NULL,
           updated_at = NOW()`,
        [
          admin.id,
          hash
        ]
      );

      await writeAdminLog(
        admin.id,
        "admin_initial_pin_configured",
        {
          setupMethod: "initial_setup"
        },
        req
      );

      return respondOk(
        res,
        {
          pinConfigured: true
        },
        "Admin PIN configured successfully."
      );
    } catch (err) {
      console.error(
        "ADMIN INITIAL PIN SETUP ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to configure initial Admin PIN."
      );
    }
  }
);

router.patch(
  "/transactions/:transactionId/status",
  requireAdminVerified,
  requireAdminActionPin,
  async (req, res) => {
    const client = await pool.connect();

    try {
      const transactionId =
        cleanText(
          req.params.transactionId
        );

      const newStatus =
        normalizeTransactionStatus(
          req.body?.status
        );

      const reason =
        cleanText(
          req.body?.reason
        );

      if (!transactionId) {
        return respondError(
          res,
          400,
          "Transaction ID is required."
        );
      }

      const allowedStatuses = [
        "pending",
        "success",
        "failed",
        "reversed"
      ];

      if (
        !allowedStatuses.includes(
          newStatus
        )
      ) {
        return respondError(
          res,
          400,
          "Invalid transaction status."
        );
      }

      if (!reason) {
        return respondError(
          res,
          400,
          "A reason is required for manual transaction correction."
        );
      }

      await client.query("BEGIN");

      const result = await client.query(
        `SELECT
           t.*,
           u.full_name,
           u.email
         FROM transactions t
         LEFT JOIN users u
           ON u.id = t.user_id
         WHERE t.id = $1
         FOR UPDATE OF t`,
        [transactionId]
      );

      const tx = result.rows[0];

      if (!tx) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          404,
          "Transaction not found."
        );
      }

      const currentStatus =
        normalizeTransactionStatus(
          tx.status
        );

      if (
        currentStatus ===
        newStatus
      ) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          409,
          `Transaction is already ${newStatus}.`
        );
      }

      if (
        !isAllowedManualTransition(
          currentStatus,
          newStatus
        )
      ) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          409,
          `Manual transition from ${currentStatus} to ${newStatus} is not allowed.`
        );
      }

      if (
        tx.type !== "purchase" ||
        !tx.user_id
      ) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          400,
          "This transaction is not eligible for manual wallet settlement."
        );
      }

      const walletResult =
        await client.query(
          `SELECT *
           FROM wallets
           WHERE user_id = $1
           FOR UPDATE`,
          [tx.user_id]
        );

      const wallet =
        walletResult.rows[0];

      if (!wallet) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          404,
          "User wallet not found."
        );
      }

      const amount =
        positiveMoney(tx.amount);

      const existingMeta =
        getTransactionMeta(tx);

      let walletEffect =
        getWalletEffect(tx);

      let walletAction =
        "none";

      let walletAmount =
        0;

      /*
       * FAILED / REVERSED -> SUCCESS
       */
      if (
        newStatus === "success"
      ) {
        if (
          walletEffect ===
          "debited"
        ) {
          walletAction = "none";
        } else if (
          walletEffect ===
          "refunded"
        ) {
          if (
            Number(wallet.balance) <
            amount
          ) {
            await client.query(
              "ROLLBACK"
            );

            return respondError(
              res,
              409,
              "Insufficient wallet balance to restore the transaction."
            );
          }

          await client.query(
            `UPDATE wallets
             SET balance = balance - $2,
                 updated_at = NOW()
             WHERE user_id = $1`,
            [
              tx.user_id,
              amount
            ]
          );

          walletAction = "debit";
          walletAmount = amount;
        } else {
          const walletAlreadyDebited =
            req.body?.walletAlreadyDebited === true;

          if (
            walletAlreadyDebited
          ) {
            walletAction = "none";
          } else {
            if (
              Number(wallet.balance) <
              amount
            ) {
              await client.query(
                "ROLLBACK"
              );

              return respondError(
                res,
                409,
                "Insufficient wallet balance to settle this transaction."
              );
            }

            await client.query(
              `UPDATE wallets
               SET balance = balance - $2,
                   updated_at = NOW()
               WHERE user_id = $1`,
              [
                tx.user_id,
                amount
              ]
            );

            walletAction = "debit";
            walletAmount = amount;
          }
        }
      }

      /*
       * SUCCESS -> FAILED
       *
       * Refund only if the wallet was previously debited.
       */
      if (
        newStatus === "failed"
      ) {
        if (
          walletEffect ===
          "debited"
        ) {
          await client.query(
            `UPDATE wallets
             SET balance = balance + $2,
                 updated_at = NOW()
             WHERE user_id = $1`,
            [
              tx.user_id,
              amount
            ]
          );

          walletAction = "refund";
          walletAmount = amount;
        } else if (
          walletEffect ===
          "refunded"
        ) {
          walletAction = "none";
        } else {
          const walletWasDebited =
            req.body?.walletWasDebited === true;

          if (
            walletWasDebited
          ) {
            await client.query(
              `UPDATE wallets
               SET balance = balance + $2,
                   updated_at = NOW()
               WHERE user_id = $1`,
              [
                tx.user_id,
                amount
              ]
            );

            walletAction = "refund";
            walletAmount = amount;
          }
        }
      }

      /*
       * PENDING
       *
       * No wallet movement.
       */
      if (
        newStatus === "pending"
      ) {
        walletAction = "none";
      }

      /*
       * REVERSED
       *
       * Only reachable from pending or success.
       */
      if (
        newStatus === "reversed"
      ) {
        if (
          walletEffect ===
          "debited"
        ) {
          await client.query(
            `UPDATE wallets
             SET balance = balance + $2,
                 updated_at = NOW()
             WHERE user_id = $1`,
            [
              tx.user_id,
              amount
            ]
          );

          walletAction = "refund";
          walletAmount = amount;
        } else if (
          walletEffect ===
          "refunded"
        ) {
          walletAction = "none";
        } else {
          const walletWasDebited =
            req.body?.walletWasDebited === true;

          if (
            walletWasDebited
          ) {
            await client.query(
              `UPDATE wallets
               SET balance = balance + $2,
                   updated_at = NOW()
               WHERE user_id = $1`,
              [
                tx.user_id,
                amount
              ]
            );

            walletAction = "refund";
            walletAmount = amount;
          }
        }
      }

      if (
        walletAction === "debit"
      ) {
        walletEffect = "debited";
      }

      if (
        walletAction === "refund"
      ) {
        walletEffect = "refunded";
      }

      let newMeta =
        setWalletEffect(
          existingMeta,
          walletEffect,
          {
            manualStatusCorrection: true,
            manuallyCorrectedBy:
              req.admin.id,
            manuallyCorrectedByName:
              req.admin.full_name,
            previousStatus:
              currentStatus,
            newStatus,
            manualStatusReason:
              reason,
            manualWalletAction:
              walletAction,
            manualWalletAmount:
              walletAmount,
            manuallyCorrectedAt:
              new Date().toISOString()
          }
        );

      const updated =
        await client.query(
          `UPDATE transactions
           SET status = $2,
               description = $3,
               meta = $4,
               updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [
            transactionId,
            newStatus,
            `Manually changed from ${currentStatus} to ${newStatus}: ${reason}`,
            JSON.stringify(newMeta)
          ]
        );

      await client.query("COMMIT");

      if (addNotification) {
        await addNotification(
          tx.user_id,
          "Transaction status updated",
          `Your transaction has been manually updated to ${newStatus}.`,
          {
            transactionId,
            reference:
              tx.reference,
            previousStatus:
              currentStatus,
            newStatus,
            walletAction
          },
          true
        );
      }

      await writeAdminLog(
        req.admin.id,
        "manual_transaction_status_change",
        {
          transactionId,
          userId:
            tx.user_id,
          reference:
            tx.reference,
          previousStatus:
            currentStatus,
          newStatus,
          amount,
          walletAction,
          walletAmount,
          reason
        },
        req
      );

      return respondOk(
        res,
        {
          transaction:
            updated.rows[0],
          previousStatus:
            currentStatus,
          newStatus,
          walletAction,
          walletAmount
        },
        `Transaction changed from ${currentStatus} to ${newStatus}.`
      );

    } catch (err) {

      try {
        await client.query(
          "ROLLBACK"
        );
      } catch (_) {}

      console.error(
        "ADMIN MANUAL STATUS CHANGE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to manually update transaction status."
      );

    } finally {
      client.release();
    }
  }
);
  router.get(
  "/finance",
  requireAdminVerified,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          COUNT(*) FILTER (
            WHERE status = 'success'
              AND category = 'wallet'
              AND type = 'funding'
          )::int AS funding_transactions,

          COALESCE(
            SUM(amount) FILTER (
              WHERE status = 'success'
                AND category = 'wallet'
                AND type = 'funding'
            ),
            0
          ) AS external_money_in,

          COUNT(*) FILTER (
            WHERE status = 'success'
              AND type = 'purchase'
              AND category <> 'wallet'
          )::int AS successful_purchases,

          COALESCE(
            SUM(amount) FILTER (
              WHERE status = 'success'
                AND type = 'purchase'
                AND category <> 'wallet'
            ),
            0
          ) AS money_out,

          /*
           * Actual amount charged by the provider for
           * successful service purchases.
           *
           * Priority:
           * 1. providerResponse.data.amount_charged
           * 2. providerAmount
           */
          COALESCE(
            SUM(
              CASE
                WHEN status = 'success'
                  AND type = 'purchase'
                  AND category <> 'wallet'
                THEN
                  CASE
                    WHEN
                      meta->'providerResponse'->'data'->>'amount_charged'
                      ~ '^[0-9]+(\\.[0-9]+)?$'
                    THEN
                      (meta->'providerResponse'->'data'->>'amount_charged')::numeric

                    WHEN
                      meta->>'providerAmount'
                      ~ '^[0-9]+(\\.[0-9]+)?$'
                    THEN
                      (meta->>'providerAmount')::numeric

                    ELSE 0
                  END
                ELSE 0
              END
            ),
            0
          ) AS provider_cost,

          /*
           * Gross profit:
           * customer purchase amount
           * minus actual provider cost.
           */
          COALESCE(
            SUM(
              CASE
                WHEN status = 'success'
                  AND type = 'purchase'
                  AND category <> 'wallet'
                THEN
                  GREATEST(
                    amount -
                    CASE
                      WHEN
                        meta->'providerResponse'->'data'->>'amount_charged'
                        ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN
                        (meta->'providerResponse'->'data'->>'amount_charged')::numeric

                      WHEN
                        meta->>'providerAmount'
                        ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN
                        (meta->>'providerAmount')::numeric

                      ELSE 0
                    END,
                    0
                  )
                ELSE 0
              END
            ),
            0
          ) AS estimated_profit,

          /*
           * Provider discounts captured from the provider response.
           *
           * This is informational. The discount is already reflected
           * in the provider cost when amount_charged is available.
           */
          COALESCE(
            SUM(
              CASE
                WHEN status = 'success'
                  AND type = 'purchase'
                  AND category <> 'wallet'
                  AND
                    meta->'providerResponse'->'data'->>'discount'
                    ~ '^[0-9]+(\\.[0-9]+)?$'
                THEN
                  (meta->'providerResponse'->'data'->>'discount')::numeric
                ELSE 0
              END
            ),
            0
          ) AS provider_discount,

          COALESCE(
            SUM(amount) FILTER (
              WHERE status = 'pending'
            ),
            0
          ) AS pending_amount,

          COALESCE(
            SUM(amount) FILTER (
              WHERE status = 'reversed'
            ),
            0
          ) AS reversed_amount,

          COALESCE(
            SUM(amount) FILTER (
              WHERE status = 'failed'
            ),
            0
          ) AS failed_amount

        FROM transactions
      `);

      const wallets = await pool.query(`
        SELECT
          COALESCE(
            SUM(balance),
            0
          ) AS wallet_liability,

          COUNT(*)::int AS wallet_count

        FROM wallets
      `);

      return respondOk(
        res,
        {
          finance: {
            ...Object.fromEntries(
              Object.entries(
                result.rows[0] || {}
              ).map(([key, value]) => [
                key,
                key.endsWith("_transactions")
                  ? number(value)
                  : Number(
                      number(value).toFixed(2)
                    )
              ])
            ),

            wallet_liability:
              Number(
                number(
                  wallets.rows[0]?.wallet_liability
                ).toFixed(2)
              ),

            wallet_count:
              number(
                wallets.rows[0]?.wallet_count
              )
          }
        },
        "Financial summary loaded."
      );
    } catch (err) {
      console.error(
        "ADMIN FINANCE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load financial summary."
      );
    }
  }
);

router.post(
  "/announcements",
  requireAdminVerified,
  requireAdminActionPin,
  async (req, res) => {
    try {
      const type = cleanText(
        req.body?.type
      ).toLowerCase();

      const title = cleanText(
        req.body?.title
      );

      const message = cleanText(
        req.body?.message
      );

      const imageUrl = cleanText(
        req.body?.image_url ||
        req.body?.imageUrl
      );

      const videoUrl = cleanText(
        req.body?.video_url ||
        req.body?.videoUrl
      );

      const buttonText = cleanText(
        req.body?.button_text ||
        req.body?.buttonText
      );

      const buttonUrl = cleanText(
        req.body?.button_url ||
        req.body?.buttonUrl
      );

      const isActive =
        req.body?.is_active !== false;

      const startsAtRaw = cleanText(
        req.body?.starts_at ||
        req.body?.startsAt
      );

      const endsAtRaw = cleanText(
        req.body?.ends_at ||
        req.body?.endsAt
      );

      if (
        !["quick_alert", "promo"].includes(type)
      ) {
        return respondError(
          res,
          400,
          "Announcement type must be quick_alert or promo."
        );
      }

      if (!title) {
        return respondError(
          res,
          400,
          "Announcement title is required."
        );
      }

      if (type === "quick_alert" && (imageUrl || videoUrl)) {
        return respondError(
          res,
          400,
          "Quick alerts cannot contain promotional media."
        );
      }

      if (type === "promo" && !imageUrl && !videoUrl) {
        return respondError(
          res,
          400,
          "Promo announcements require an image or video URL."
        );
      }

      if (type === "promo" && imageUrl && videoUrl) {
        return respondError(
          res,
          400,
          "Choose either an image or a video for each promo."
        );
      }

      let startsAt = null;
      let endsAt = null;

      if (startsAtRaw) {
        const parsed = new Date(startsAtRaw);

        if (Number.isNaN(parsed.getTime())) {
          return respondError(
            res,
            400,
            "Invalid starts_at date."
          );
        }

        startsAt = parsed.toISOString();
      }

      if (endsAtRaw) {
        const parsed = new Date(endsAtRaw);

        if (Number.isNaN(parsed.getTime())) {
          return respondError(
            res,
            400,
            "Invalid ends_at date."
          );
        }

        endsAt = parsed.toISOString();
      }

      if (
        startsAt &&
        endsAt &&
        new Date(startsAt) >= new Date(endsAt)
      ) {
        return respondError(
          res,
          400,
          "ends_at must be later than starts_at."
        );
      }

      const result = await pool.query(
        `
        INSERT INTO announcements
        (
          id,
          type,
          title,
          message,
          image_url,
          video_url,
          button_text,
          button_url,
          is_active,
          starts_at,
          ends_at,
          created_by,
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
          $11,
          $12,
          NOW(),
          NOW()
        )
        RETURNING *
        `,
        [
          uid("ann_"),
          type,
          title,
          message || null,
          type === "quick_alert"
            ? null
            : imageUrl || null,
          type === "quick_alert"
            ? null
            : videoUrl || null,
          buttonText || null,
          buttonUrl || null,
          isActive,
          startsAt,
          endsAt,
          req.admin.id
        ]
      );

      const announcement =
        result.rows[0];

      await writeAdminLog(
        req.admin.id,
        "announcement_created",
        {
          announcementId:
            announcement.id,
          type,
          title,
          isActive
        },
        req
      );

      return respondOk(
        res,
        {
          announcement
        },
        "Announcement created successfully."
      );
    } catch (err) {
      console.error(
        "ADMIN ANNOUNCEMENT CREATE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to create announcement."
      );
    }
  }
);
router.get(
  "/announcements",
  requireAdminVerified,
  async (req, res) => {
    try {
      const type = cleanText(
        req.query.type
      ).toLowerCase();

      const activeOnly =
        String(
          req.query.active_only ||
          req.query.activeOnly ||
          ""
        ).toLowerCase() === "true";

      const conditions = [];
      const values = [];

      if (
        ["quick_alert", "promo"].includes(type)
      ) {
        values.push(type);

        conditions.push(
          `a.type = $${values.length}`
        );
      }

      if (activeOnly) {
        conditions.push(
          `a.is_active = TRUE`
        );
      }

      const result = await pool.query(
        `
        SELECT
          a.*,
          u.full_name AS creator_name,
          u.email AS creator_email
        FROM announcements a

        LEFT JOIN users u
          ON u.id = a.created_by

        ${
          conditions.length
            ? `WHERE ${conditions.join(" AND ")}`
            : ""
        }

        ORDER BY
          a.created_at DESC
        `,
        values
      );

      return respondOk(
        res,
        {
          announcements:
            result.rows
        },
        "Announcements loaded."
      );
    } catch (err) {
      console.error(
        "ADMIN ANNOUNCEMENTS ERROR:",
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
router.get(
  "/announcements/:announcementId",
  requireAdminVerified,
  async (req, res) => {
    try {
      const announcementId =
        cleanText(
          req.params.announcementId
        );

      const result = await pool.query(
        `
        SELECT
          a.*,
          u.full_name AS creator_name,
          u.email AS creator_email
        FROM announcements a

        LEFT JOIN users u
          ON u.id = a.created_by

        WHERE a.id = $1
        LIMIT 1
        `,
        [announcementId]
      );

      if (!result.rows[0]) {
        return respondError(
          res,
          404,
          "Announcement not found."
        );
      }

      return respondOk(
        res,
        {
          announcement:
            result.rows[0]
        },
        "Announcement loaded."
      );
    } catch (err) {
      console.error(
        "ADMIN ANNOUNCEMENT DETAILS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load announcement."
      );
    }
  }
);
router.patch(
  "/announcements/:announcementId",
  requireAdminVerified,
  requireAdminActionPin,
  async (req, res) => {
    try {
      const announcementId =
        cleanText(
          req.params.announcementId
        );

      const existingResult =
        await pool.query(
          `
          SELECT *
          FROM announcements
          WHERE id = $1
          LIMIT 1
          `,
          [announcementId]
        );

      const existing =
        existingResult.rows[0];

      if (!existing) {
        return respondError(
          res,
          404,
          "Announcement not found."
        );
      }

      const type =
        cleanText(
          req.body?.type ||
          existing.type
        ).toLowerCase();

      const title =
        cleanText(
          req.body?.title ??
          existing.title
        );

      const message =
        cleanText(
          req.body?.message ??
          existing.message
        );

      const imageUrl = cleanText(
        req.body?.image_url !== undefined || req.body?.imageUrl !== undefined
          ? (req.body?.image_url ?? req.body?.imageUrl)
          : existing.image_url
      );

      const videoUrl = cleanText(
        req.body?.video_url !== undefined || req.body?.videoUrl !== undefined
          ? (req.body?.video_url ?? req.body?.videoUrl)
          : existing.video_url
      );

      const buttonText =
        cleanText(
          req.body?.button_text ??
          req.body?.buttonText ??
          existing.button_text
        );

      const buttonUrl =
        cleanText(
          req.body?.button_url ??
          req.body?.buttonUrl ??
          existing.button_url
        );

      const isActive =
        req.body?.is_active === undefined
          ? existing.is_active
          : req.body.is_active === true;

      const startsAtRaw =
        req.body?.starts_at === undefined &&
        req.body?.startsAt === undefined
          ? existing.starts_at
          : cleanText(
              req.body?.starts_at ||
              req.body?.startsAt
            );

      const endsAtRaw =
        req.body?.ends_at === undefined &&
        req.body?.endsAt === undefined
          ? existing.ends_at
          : cleanText(
              req.body?.ends_at ||
              req.body?.endsAt
            );

      if (
        !["quick_alert", "promo"].includes(type)
      ) {
        return respondError(
          res,
          400,
          "Announcement type must be quick_alert or promo."
        );
      }

      if (!title) {
        return respondError(
          res,
          400,
          "Announcement title is required."
        );
      }

      if (type === "quick_alert" && (imageUrl || videoUrl)) {
        return respondError(
          res,
          400,
          "Quick alerts cannot contain promotional media."
        );
      }

      if (type === "promo" && !imageUrl && !videoUrl) {
        return respondError(
          res,
          400,
          "Promo announcements require an image or video URL."
        );
      }

      if (type === "promo" && imageUrl && videoUrl) {
        return respondError(
          res,
          400,
          "Choose either an image or a video for each promo."
        );
      }

      let startsAt = null;
      let endsAt = null;

      if (startsAtRaw) {
        const parsed =
          new Date(startsAtRaw);

        if (
          Number.isNaN(
            parsed.getTime()
          )
        ) {
          return respondError(
            res,
            400,
            "Invalid starts_at date."
          );
        }

        startsAt =
          parsed.toISOString();
      }

      if (endsAtRaw) {
        const parsed =
          new Date(endsAtRaw);

        if (
          Number.isNaN(
            parsed.getTime()
          )
        ) {
          return respondError(
            res,
            400,
            "Invalid ends_at date."
          );
        }

        endsAt =
          parsed.toISOString();
      }

      if (
        startsAt &&
        endsAt &&
        new Date(startsAt) >=
          new Date(endsAt)
      ) {
        return respondError(
          res,
          400,
          "ends_at must be later than starts_at."
        );
      }

      const result =
        await pool.query(
          `
          UPDATE announcements
          SET
            type = $2,
            title = $3,
            message = $4,
            image_url = $5,
            video_url = $6,
            button_text = $7,
            button_url = $8,
            is_active = $9,
            starts_at = $10,
            ends_at = $11,
            updated_at = NOW()
          WHERE id = $1
          RETURNING *
          `,
          [
            announcementId,
            type,
            title,
            message || null,
            type === "quick_alert"
              ? null
              : imageUrl || null,
            type === "quick_alert"
              ? null
              : videoUrl || null,
            buttonText || null,
            buttonUrl || null,
            isActive,
            startsAt,
            endsAt
          ]
        );

      await writeAdminLog(
        req.admin.id,
        "announcement_updated",
        {
          announcementId,
          type,
          title,
          isActive
        },
        req
      );

      return respondOk(
        res,
        {
          announcement:
            result.rows[0]
        },
        "Announcement updated successfully."
      );
    } catch (err) {
      console.error(
        "ADMIN ANNOUNCEMENT UPDATE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to update announcement."
      );
    }
  }
);
router.patch(
  "/announcements/:announcementId/status",
  requireAdminVerified,
  requireAdminActionPin,
  async (req, res) => {
    try {
      const announcementId =
        cleanText(
          req.params.announcementId
        );

      const isActive =
        req.body?.is_active === true;

      const result =
        await pool.query(
          `
          UPDATE announcements
          SET
            is_active = $2,
            updated_at = NOW()
          WHERE id = $1
          RETURNING *
          `,
          [
            announcementId,
            isActive
          ]
        );

      if (!result.rows[0]) {
        return respondError(
          res,
          404,
          "Announcement not found."
        );
      }

      await writeAdminLog(
        req.admin.id,
        "announcement_status_changed",
        {
          announcementId,
          isActive
        },
        req
      );

      return respondOk(
        res,
        {
          announcement:
            result.rows[0]
        },
        isActive
          ? "Announcement activated."
          : "Announcement deactivated."
      );
    } catch (err) {
      console.error(
        "ADMIN ANNOUNCEMENT STATUS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to update announcement status."
      );
    }
  }
);
router.delete(
  "/announcements/:announcementId",
  requireAdminVerified,
  requireAdminActionPin,
  async (req, res) => {
    try {
      const announcementId =
        cleanText(
          req.params.announcementId
        );

      const result =
        await pool.query(
          `
          DELETE FROM announcements
          WHERE id = $1
          RETURNING *
          `,
          [announcementId]
        );

      if (!result.rows[0]) {
        return respondError(
          res,
          404,
          "Announcement not found."
        );
      }

      await writeAdminLog(
        req.admin.id,
        "announcement_deleted",
        {
          announcementId,
          type:
            result.rows[0].type,
          title:
            result.rows[0].title
        },
        req
      );

      return respondOk(
        res,
        {},
        "Announcement deleted successfully."
      );
    } catch (err) {
      console.error(
        "ADMIN ANNOUNCEMENT DELETE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to delete announcement."
      );
    }
  }
);

  router.get(
  "/service-analytics",
  requireAdminVerified,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          category,

          COUNT(*)::int AS total_transactions,

          COUNT(*) FILTER (
            WHERE status = 'success'
          )::int AS successful_transactions,

          COUNT(*) FILTER (
            WHERE status = 'pending'
          )::int AS pending_transactions,

          COUNT(*) FILTER (
            WHERE status = 'failed'
          )::int AS failed_transactions,

          COUNT(*) FILTER (
            WHERE status = 'reversed'
          )::int AS reversed_transactions,

          /*
           * Total amount actually paid by customers
           * for successful service purchases.
           *
           * Agent upgrade is handled separately because
           * it may not use type = 'purchase'.
           */
          COALESCE(
            SUM(
              CASE
                WHEN status = 'success'
                  AND (
                    type = 'purchase'
                    OR category = 'agent_upgrade'
                  )
                THEN amount
                ELSE 0
              END
            ),
            0
          ) AS successful_volume,

          /*
           * Total amount returned through reversed transactions.
           */
          COALESCE(
            SUM(amount) FILTER (
              WHERE status = 'reversed'
            ),
            0
          ) AS reversed_volume,

          /*
           * Actual amount charged by the provider.
           *
           * Priority:
           * 1. providerResponse.data.amount_charged
           * 2. providerAmount
           *
           * Agent upgrades do not have provider cost,
           * so they naturally remain zero here.
           */
          COALESCE(
            SUM(
              CASE
                WHEN status = 'success'
                  AND type = 'purchase'
                  AND category <> 'agent_upgrade'
                THEN
                  CASE
                    WHEN
                      meta->'providerResponse'->'data'->>'amount_charged'
                      ~ '^[0-9]+(\\.[0-9]+)?$'
                    THEN
                      (meta->'providerResponse'->'data'->>'amount_charged')::numeric

                    WHEN
                      meta->>'providerAmount'
                      ~ '^[0-9]+(\\.[0-9]+)?$'
                    THEN
                      (meta->>'providerAmount')::numeric

                    ELSE 0
                  END

                ELSE 0
              END
            ),
            0
          ) AS provider_cost,

          /*
           * Provider discount received.
           *
           * Agent upgrades do not use provider discount,
           * so they remain zero here.
           */
          COALESCE(
            SUM(
              CASE
                WHEN status = 'success'
                  AND type = 'purchase'
                  AND category <> 'agent_upgrade'
                  AND
                    meta->'providerResponse'->'data'->>'discount'
                    ~ '^[0-9]+(\\.[0-9]+)?$'
                THEN
                  (meta->'providerResponse'->'data'->>'discount')::numeric

                ELSE 0
              END
            ),
            0
          ) AS provider_discount,

          /*
           * Actual gross profit.
           *
           * NORMAL SERVICES:
           * Customer paid minus provider cost.
           *
           * AGENT UPGRADE:
           * The successful upgrade amount itself is treated
           * as the service profit because there is no provider
           * cost attached to the upgrade.
           *
           * Failed, pending and reversed transactions
           * contribute zero profit.
           */
          COALESCE(
            SUM(
              CASE

                /*
                 * Agent upgrade profit.
                 */
                WHEN status = 'success'
                  AND category = 'agent_upgrade'
                THEN
                  GREATEST(
                    amount,
                    0
                  )

                /*
                 * Existing provider-based service profit.
                 */
                WHEN status = 'success'
                  AND type = 'purchase'
                THEN
                  GREATEST(
                    amount -
                    CASE
                      WHEN
                        meta->'providerResponse'->'data'->>'amount_charged'
                        ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN
                        (meta->'providerResponse'->'data'->>'amount_charged')::numeric

                      WHEN
                        meta->>'providerAmount'
                        ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN
                        (meta->>'providerAmount')::numeric

                      ELSE 0
                    END,
                    0
                  )

                ELSE 0

              END
            ),
            0
          ) AS estimated_profit

        FROM transactions

        GROUP BY category

        ORDER BY successful_volume DESC
      `);

      return respondOk(
        res,
        {
          services:
            result.rows.map(
              row => ({
                category:
                  row.category,

                total_transactions:
                  number(
                    row.total_transactions
                  ),

                successful_transactions:
                  number(
                    row.successful_transactions
                  ),

                pending_transactions:
                  number(
                    row.pending_transactions
                  ),

                failed_transactions:
                  number(
                    row.failed_transactions
                  ),

                reversed_transactions:
                  number(
                    row.reversed_transactions
                  ),

                successful_volume:
                  Number(
                    number(
                      row.successful_volume
                    ).toFixed(2)
                  ),

                reversed_volume:
                  Number(
                    number(
                      row.reversed_volume
                    ).toFixed(2)
                  ),

                provider_cost:
                  Number(
                    number(
                      row.provider_cost
                    ).toFixed(2)
                  ),

                provider_discount:
                  Number(
                    number(
                      row.provider_discount
                    ).toFixed(2)
                  ),

                estimated_profit:
                  Number(
                    number(
                      row.estimated_profit
                    ).toFixed(2)
                  )
              })
            )
        },
        "Service analytics loaded."
      );

    } catch (err) {

      console.error(
        "ADMIN SERVICE ANALYTICS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load service analytics."
      );
    }
  }
);
 router.get(
    "/users",
    requireAdminVerified,
    async (req, res) => {
      try {
        const search = cleanText(
          req.query.search
        );

        const status = cleanText(
          req.query.status
        ).toLowerCase();

        const sort =
          cleanText(
            req.query.sort
          ).toLowerCase() ||
          "created_at";

        const allowedSorts = {
          created_at:
            "u.created_at DESC",
          highest_funded:
            "total_funded DESC",
          highest_spent:
            "total_spent DESC",
          highest_balance:
            "COALESCE(w.balance,0) DESC",
          name:
            "u.full_name ASC"
        };

        const orderBy =
          allowedSorts[sort] ||
          allowedSorts.created_at;

        const limit = Math.min(
          Math.max(
            number(
              req.query.limit,
              25
            ),
            1
          ),
          100
        );

        const offset = Math.max(
          number(
            req.query.offset,
            0
          ),
          0
        );

        const values = [];
        const where = [
          "u.role <> 'admin'"
        ];

        if (search) {
          values.push(
            `%${search}%`
          );

          where.push(
            `(u.full_name ILIKE $${values.length}
              OR u.email ILIKE $${values.length}
              OR u.phone ILIKE $${values.length}
              OR u.id ILIKE $${values.length})`
          );
        }

        if (
          [
            "active",
            "restricted",
            "suspended",
            "blocked"
          ].includes(status)
        ) {
          values.push(status);

          where.push(
            `u.account_status = $${values.length}`
          );
        }

        values.push(limit);
        const limitIndex = values.length;

        values.push(offset);
        const offsetIndex = values.length;

        const result =
          await pool.query(
            `
            SELECT
              u.id,
              u.full_name,
              u.email,
              u.phone,
              u.state,
              u.avatar_url,
              u.kyc_status,
              u.account_status,
              u.restriction_reason,
              u.suspended_until,
              u.online,
              u.created_at,
              u.last_login_at,

              COALESCE(w.balance, 0)
                AS balance,

              COALESCE(
                SUM(
                  t.amount
                ) FILTER (
                  WHERE t.status = 'success'
                    AND t.category = 'wallet'
                    AND t.type = 'funding'
                ),
                0
              ) AS total_funded,

              COALESCE(
                SUM(
                  t.amount
                ) FILTER (
                  WHERE t.status = 'success'
                    AND t.type = 'purchase'
                    AND t.category <> 'wallet'
                ),
                0
              ) AS total_spent,

              COUNT(t.id)::int
                AS transaction_count

            FROM users u

            LEFT JOIN wallets w
              ON w.user_id = u.id

            LEFT JOIN transactions t
              ON t.user_id = u.id

            WHERE ${where.join(" AND ")}

            GROUP BY
              u.id,
              w.balance

            ORDER BY ${orderBy}

            LIMIT $${limitIndex}
            OFFSET $${offsetIndex}
            `,
            values
          );

        return respondOk(
          res,
          {
            users:
              result.rows.map(
                user => ({
                  ...user,
                  balance:
                    Number(
                      number(
                        user.balance
                      ).toFixed(2)
                    ),

                  total_funded:
                    Number(
                      number(
                        user.total_funded
                      ).toFixed(2)
                    ),

                  total_spent:
                    Number(
                      number(
                        user.total_spent
                      ).toFixed(2)
                    ),

                  transaction_count:
                    number(
                      user.transaction_count
                    )
                })
              ),

            pagination: {
              limit,
              offset,
              returned:
                result.rows.length
            }
          },
          "Users loaded."
        );
      } catch (err) {
        console.error(
          "ADMIN USERS ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to load users."
        );
      }
    }
  );

  router.get(
    "/users/:userId",
    requireAdminVerified,
    async (req, res) => {
      try {
        const userId =
          cleanText(
            req.params.userId
          );

        const userResult =
          await pool.query(
            `SELECT
               id,
               full_name,
               email,
               phone,
               state,
               avatar_url,
               role,
               kyc_status,
               account_status,
               restriction_reason,
               suspended_until,
               online,
               created_at,
               updated_at,
               last_login_at
             FROM users
             WHERE id = $1
             LIMIT 1`,
            [userId]
          );

        const user =
          userResult.rows[0];

        if (!user) {
          return respondError(
            res,
            404,
            "User not found."
          );
        }

        const walletResult =
          await pool.query(
            `SELECT
               id,
               balance,
               currency,
               updated_at
             FROM wallets
             WHERE user_id = $1
             LIMIT 1`,
            [userId]
          );

        const statsResult =
          await pool.query(`
            SELECT
              COALESCE(
                SUM(amount) FILTER (
                  WHERE status = 'success'
                    AND type = 'funding'
                    AND category = 'wallet'
                ),
                0
              ) AS total_funded,

              COALESCE(
                SUM(amount) FILTER (
                  WHERE status = 'success'
                    AND type = 'purchase'
                    AND category <> 'wallet'
                ),
                0
              ) AS total_spent,

              COUNT(*)::int
                AS transaction_count,

              COUNT(*) FILTER (
                WHERE status = 'pending'
              )::int AS pending_count

            FROM transactions
            WHERE user_id = $1
          `, [userId]);

        const recentTransactions =
          await pool.query(
            `SELECT *
             FROM transactions
             WHERE user_id = $1
             ORDER BY created_at DESC
             LIMIT 20`,
            [userId]
          );

        return respondOk(
          res,
          {
            user,
            wallet:
              walletResult.rows[0] || null,
            statistics: {
              total_funded:
                Number(
                  number(
                    statsResult.rows[0]
                      ?.total_funded
                  ).toFixed(2)
                ),

              total_spent:
                Number(
                  number(
                    statsResult.rows[0]
                      ?.total_spent
                  ).toFixed(2)
                ),

              transaction_count:
                number(
                  statsResult.rows[0]
                    ?.transaction_count
                ),

              pending_count:
                number(
                  statsResult.rows[0]
                    ?.pending_count
                )
            },
            recentTransactions:
              recentTransactions.rows
          },
          "User details loaded."
        );
      } catch (err) {
        console.error(
          "ADMIN USER DETAILS ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to load user details."
        );
      }
    }
  );
  router.post(
  "/users/deduct",
  requireAdminVerified,
  requireAdminActionPin,
  async (req, res) => {
    const client = await pool.connect();

    try {
      const email =
        normalizeEmail
          ? normalizeEmail(req.body?.email)
          : cleanText(req.body?.email).toLowerCase();

      const amount = positiveMoney(req.body?.amount);

      const reason =
        cleanText(req.body?.reason) ||
        "Manual wallet deduction by admin";

      if (!email) {
        return respondError(
          res,
          400,
          "User email is required."
        );
      }

      if (amount <= 0) {
        return respondError(
          res,
          400,
          "Amount must be greater than zero."
        );
      }

      await client.query("BEGIN");

      const userResult = await client.query(
        `SELECT
           id,
           full_name,
           email,
           role,
           account_status
         FROM users
         WHERE email = $1
         LIMIT 1
         FOR UPDATE`,
        [email]
      );

      const user = userResult.rows[0];

      if (!user) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          404,
          "User not found."
        );
      }

      if (user.role === "admin") {
        await client.query("ROLLBACK");

        return respondError(
          res,
          400,
          "Use a normal user account for manual wallet deduction."
        );
      }

      const walletResult = await client.query(
        `SELECT *
         FROM wallets
         WHERE user_id = $1
         FOR UPDATE`,
        [user.id]
      );

      const wallet = walletResult.rows[0];

      if (!wallet) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          404,
          "User wallet not found."
        );
      }

      const currentBalance = Number(wallet.balance || 0);

      if (!Number.isFinite(currentBalance)) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          500,
          "Unable to read user wallet balance."
        );
      }

      if (currentBalance < amount) {
        await client.query("ROLLBACK");

        return respondError(
          res,
          400,
          `Insufficient wallet balance. Current balance is ₦${currentBalance.toLocaleString("en-NG", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
          })}.`
        );
      }

      const newBalance = currentBalance - amount;

      await client.query(
        `UPDATE wallets
         SET balance = balance - $2,
             updated_at = NOW()
         WHERE user_id = $1`,
        [
          user.id,
          amount
        ]
      );

      const reference = uid("ADMINDEDUCT_");

      const transaction = await client.query(
        `INSERT INTO transactions
         (
           id,
           user_id,
           type,
           category,
           amount,
           currency,
           status,
           reference,
           description,
           meta,
           created_at
         )
         VALUES
         (
           $1,
           $2,
           'debit',
           'wallet',
           $3,
           'NGN',
           'success',
           $4,
           $5,
           $6,
           NOW()
         )
         RETURNING *`,
        [
          uid("tx_"),
          user.id,
          amount,
          reference,
          reason,
          JSON.stringify({
            source: "admin_manual_deduction",
            admin_id: req.admin.id,
            admin_name: req.admin.full_name,
            reason,
            previousBalance: currentBalance,
            newBalance
          })
        ]
      );

      await client.query("COMMIT");

      if (addNotification) {
        await addNotification(
          user.id,
          "Wallet debited",
          `₦${amount.toLocaleString("en-NG")} was deducted from your wallet by administration.`,
          {
            reference,
            source: "admin_manual_deduction",
            reason,
            previousBalance: currentBalance,
            newBalance
          },
          true
        );
      }

      await writeAdminLog(
        req.admin.id,
        "manual_wallet_deduction",
        {
          userId: user.id,
          email: user.email,
          amount,
          reference,
          reason,
          previousBalance: currentBalance,
          newBalance
        },
        req
      );

      return respondOk(
        res,
        {
          reference,
          user: {
            id: user.id,
            full_name: user.full_name,
            email: user.email
          },
          amount,
          previousBalance: currentBalance,
          newBalance,
          transaction: transaction.rows[0]
        },
        "User wallet deducted successfully."
      );
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}

      console.error(
        "ADMIN MANUAL DEDUCTION ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to deduct user wallet."
      );
    } finally {
      client.release();
    }
  }
);
  router.post(
    "/users/fund",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      const client =
        await pool.connect();

      try {
        const email =
          normalizeEmail
            ? normalizeEmail(
                req.body?.email
              )
            : cleanText(
                req.body?.email
              ).toLowerCase();

        const amount =
          positiveMoney(
            req.body?.amount
          );

        const reason =
          cleanText(
            req.body?.reason
          ) ||
          "Manual wallet funding by admin";

        if (!email) {
          return respondError(
            res,
            400,
            "User email is required."
          );
        }

        if (amount <= 0) {
          return respondError(
            res,
            400,
            "Amount must be greater than zero."
          );
        }

        await client.query(
          "BEGIN"
        );

        const userResult =
          await client.query(
            `SELECT
               id,
               full_name,
               email,
               role,
               account_status
             FROM users
             WHERE email = $1
             LIMIT 1
             FOR UPDATE`,
            [email]
          );

        const user =
          userResult.rows[0];

        if (!user) {
          await client.query(
            "ROLLBACK"
          );

          return respondError(
            res,
            404,
            "User not found."
          );
        }

        if (user.role === "admin") {
          await client.query(
            "ROLLBACK"
          );

          return respondError(
            res,
            400,
            "Use a normal user account for manual wallet funding."
          );
        }

        const walletResult =
          await client.query(
            `SELECT *
             FROM wallets
             WHERE user_id = $1
             FOR UPDATE`,
            [user.id]
          );

        if (!walletResult.rows[0]) {
          await client.query(
            `INSERT INTO wallets
             (id, user_id, balance, currency)
             VALUES ($1, $2, 0, 'NGN')`,
            [
              uid("wal_"),
              user.id
            ]
          );
        }

        await client.query(
          `UPDATE wallets
           SET balance = balance + $2,
               updated_at = NOW()
           WHERE user_id = $1`,
          [
            user.id,
            amount
          ]
        );

        const reference =
          uid("ADMINFUND_");

        const transaction =
          await client.query(
            `INSERT INTO transactions
             (
               id,
               user_id,
               type,
               category,
               amount,
               currency,
               status,
               reference,
               description,
               meta,
               created_at
             )
             VALUES
             (
               $1,
               $2,
               'funding',
               'wallet',
               $3,
               'NGN',
               'success',
               $4,
               $5,
               $6,
               NOW()
             )
             RETURNING *`,
            [
              uid("tx_"),
              user.id,
              amount,
              reference,
              reason,
              JSON.stringify({
                source:
                  "admin_manual_funding",
                admin_id:
                  req.admin.id,
                admin_name:
                  req.admin.full_name,
                reason
              })
            ]
          );

        await client.query(
          "COMMIT"
        );

        if (addNotification) {
          await addNotification(
            user.id,
            "Wallet funded",
            `₦${amount.toLocaleString("en-NG")} was added to your wallet by administration.`,
            {
              reference,
              source:
                "admin_manual_funding"
            },
            true
          );
        }

        await writeAdminLog(
          req.admin.id,
          "manual_wallet_funding",
          {
            userId: user.id,
            email: user.email,
            amount,
            reference,
            reason
          },
          req
        );

        return respondOk(
          res,
          {
            reference,
            user: {
              id: user.id,
              full_name:
                user.full_name,
              email: user.email
            },
            amount,
            transaction:
              transaction.rows[0]
          },
          "User wallet funded successfully."
        );
      } catch (err) {
        try {
          await client.query(
            "ROLLBACK"
          );
        } catch (_) {}

        console.error(
          "ADMIN MANUAL FUND ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to fund user wallet."
        );
      } finally {
        client.release();
      }
    }
  );
  router.patch(
    "/users/:userId/status",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      try {
        const userId =
          cleanText(
            req.params.userId
          );

        const status =
          cleanText(
            req.body?.status
          ).toLowerCase();

        const reason =
          cleanText(
            req.body?.reason
          );

        const suspendedUntilRaw =
          cleanText(
            req.body?.suspended_until
          );

        const allowedStatuses = new Set([
          "active",
          "restricted",
          "suspended",
          "blocked"
        ]);

        if (!allowedStatuses.has(status)) {
          return respondError(
            res,
            400,
            "Invalid account status."
          );
        }

        if (userId === req.admin.id) {
          return respondError(
            res,
            400,
            "An administrator cannot change their own account status."
          );
        }

        const userResult =
          await pool.query(
            `SELECT
               id,
               role,
               full_name,
               email,
               account_status
             FROM users
             WHERE id = $1
             LIMIT 1`,
            [userId]
          );

        const user =
          userResult.rows[0];

        if (!user) {
          return respondError(
            res,
            404,
            "User not found."
          );
        }

        if (user.role === "admin") {
          return respondError(
            res,
            403,
            "Administrator accounts cannot be managed from this route."
          );
        }

        let suspendedUntil = null;

        if (status === "suspended") {
          if (suspendedUntilRaw) {
            const parsed =
              new Date(
                suspendedUntilRaw
              );

            if (
              Number.isNaN(
                parsed.getTime()
              )
            ) {
              return respondError(
                res,
                400,
                "Invalid suspended_until date."
              );
            }

            suspendedUntil =
              parsed.toISOString();
          } else {
            suspendedUntil =
              new Date(
                Date.now() +
                  24 * 60 * 60 * 1000
              ).toISOString();
          }
        }

        const result =
          await pool.query(
            `UPDATE users
             SET account_status = $2,
                 restriction_reason = $3,
                 suspended_until = $4,
                 online = CASE
                   WHEN $2 IN ('blocked', 'suspended')
                   THEN false
                   ELSE online
                 END,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING
               id,
               full_name,
               email,
               phone,
               account_status,
               restriction_reason,
               suspended_until`,
            [
              userId,
              status,
              reason || null,
              suspendedUntil
            ]
          );

        if (addNotification) {
          const notificationMessage =
            status === "active"
              ? "Your account has been restored."
              : `Your account status is now ${status}.`;

          await addNotification(
            userId,
            "Account status updated",
            notificationMessage,
            {
              status,
              reason
            },
            true
          );
        }

        await writeAdminLog(
          req.admin.id,
          "user_account_status_changed",
          {
            userId,
            previousStatus:
              user.account_status,
            newStatus: status,
            reason
          },
          req
        );

        return respondOk(
          res,
          {
            user:
              result.rows[0]
          },
          "User account status updated."
        );
      } catch (err) {
        console.error(
          "ADMIN USER STATUS ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to update user account status."
        );
      }
    }
  );

  router.get(
    "/transactions",
    requireAdminVerified,
    async (req, res) => {
      try {
        const status =
          cleanText(
            req.query.status
          ).toLowerCase();

        const category =
          cleanText(
            req.query.category
          ).toLowerCase();

        const search =
          cleanText(
            req.query.search
          );

        const limit = Math.min(
          Math.max(
            number(
              req.query.limit,
              50
            ),
            1
          ),
          200
        );

        const offset = Math.max(
          number(
            req.query.offset,
            0
          ),
          0
        );

        const values = [];
        const conditions = [];

        if (status) {
          values.push(status);

          conditions.push(
            `t.status = $${values.length}`
          );
        }

        if (category) {
          values.push(category);

          conditions.push(
            `t.category = $${values.length}`
          );
        }

        if (search) {
          values.push(
            `%${search}%`
          );

          conditions.push(
            `(t.reference ILIKE $${values.length}
              OR t.description ILIKE $${values.length}
              OR u.email ILIKE $${values.length}
              OR u.phone ILIKE $${values.length}
              OR u.full_name ILIKE $${values.length})`
          );
        }

        values.push(limit);
        const limitIndex =
          values.length;

        values.push(offset);
        const offsetIndex =
          values.length;

        const result =
          await pool.query(
            `
            SELECT
              t.*,
              u.full_name,
              u.email,
              u.phone
            FROM transactions t

            LEFT JOIN users u
              ON u.id = t.user_id

            ${
              conditions.length
                ? `WHERE ${conditions.join(
                    " AND "
                  )}`
                : ""
            }

            ORDER BY
              t.created_at DESC

            LIMIT $${limitIndex}
            OFFSET $${offsetIndex}
            `,
            values
          );

        return respondOk(
          res,
          {
            transactions:
              result.rows,
            pagination: {
              limit,
              offset,
              returned:
                result.rows.length
            }
          },
          "Transactions loaded."
        );
      } catch (err) {
        console.error(
          "ADMIN TRANSACTIONS ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to load transactions."
        );
      }
    }
  );

  router.post(
    "/transactions/:transactionId/reverse",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      const client =
        await pool.connect();

      try {
        const transactionId =
          cleanText(
            req.params.transactionId
          );

        const reason =
          cleanText(
            req.body?.reason
          );

        const providerReference =
          cleanText(
            req.body?.providerReference ||
            req.body?.provider_reference
          );

        const providerConfirmed =
          req.body?.providerConfirmedRefund === true ||
          req.body?.provider_confirmed_refund === true;

        if (!providerConfirmed) {
          return respondError(
            res,
            400,
            "Provider refund must be confirmed before a manual reversal."
          );
        }

        if (!reason) {
          return respondError(
            res,
            400,
            "A reversal reason is required."
          );
        }

        await client.query(
          "BEGIN"
        );

        const result =
  await client.query(
    `SELECT
       t.*,
       u.full_name,
       u.email
     FROM transactions t
     LEFT JOIN users u
       ON u.id = t.user_id
     WHERE t.id = $1
     FOR UPDATE OF t`,
    [transactionId]
  );

        const tx =
          result.rows[0];

        if (!tx) {
          await client.query(
            "ROLLBACK"
          );

          return respondError(
            res,
            404,
            "Transaction not found."
          );
        }

        if (
          normalizeStatus(
            tx.status
          ) !== "pending"
        ) {
          await client.query(
            "ROLLBACK"
          );

          return respondError(
            res,
            409,
            `Only pending transactions can be manually reversed. Current status: ${tx.status}.`
          );
        }

        if (
          tx.type !== "purchase" ||
          !tx.user_id
        ) {
          await client.query(
            "ROLLBACK"
          );

          return respondError(
            res,
            400,
            "This transaction is not eligible for manual service reversal."
          );
        }

        const walletResult =
          await client.query(
            `SELECT *
             FROM wallets
             WHERE user_id = $1
             FOR UPDATE`,
            [tx.user_id]
          );

        if (!walletResult.rows[0]) {
          await client.query(
            "ROLLBACK"
          );

          return respondError(
            res,
            404,
            "User wallet not found."
          );
        }

        const amount =
          positiveMoney(
            tx.amount
          );

        await client.query(
          `UPDATE wallets
           SET balance = balance + $2,
               updated_at = NOW()
           WHERE user_id = $1`,
          [
            tx.user_id,
            amount
          ]
        );

        const existingMeta =
          tx.meta &&
          typeof tx.meta === "object"
            ? tx.meta
            : {};

        const newMeta = {
          ...existingMeta,
          manuallyReversed:
            true,
          manuallyReversedBy:
            req.admin.id,
          manuallyReversedByName:
            req.admin.full_name,
          reverseReason:
            reason,
          providerReference:
            providerReference ||
            null,
          reversedAt:
            new Date().toISOString()
        };

        const updated =
          await client.query(
            `UPDATE transactions
             SET status = 'reversed',
                 description = $2,
                 meta = $3,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
              transactionId,
              `Manually reversed: ${reason}`,
              JSON.stringify(
                newMeta
              )
            ]
          );

        await client.query(
          "COMMIT"
        );

        if (addNotification) {
          await addNotification(
            tx.user_id,
            "Transaction reversed",
            `₦${amount.toLocaleString("en-NG")} has been returned to your wallet.`,
            {
              transactionId,
              reference:
                tx.reference,
              reason
            },
            true
          );
        }

        await writeAdminLog(
          req.admin.id,
          "manual_transaction_reversal",
          {
            transactionId,
            userId:
              tx.user_id,
            amount,
            reference:
              tx.reference,
            reason,
            providerReference
          },
          req
        );

        return respondOk(
          res,
          {
            transaction:
              updated.rows[0],
            refundedAmount:
              amount
          },
          "Pending transaction manually reversed and wallet refunded."
        );
      } catch (err) {
        try {
          await client.query(
            "ROLLBACK"
          );
        } catch (_) {}

        console.error(
          "ADMIN MANUAL REVERSAL ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to reverse transaction."
        );
      } finally {
        client.release();
      }
    }
  );
  
router.get(
  "/kyc",
  requireAdminVerified,
  async (req, res) => {

    try {

      const status =
        cleanText(
          req.query.status
        ).toLowerCase();

      const search =
        cleanText(
          req.query.search
        );

      const values = [];
      const conditions = [];

      if (status) {

        values.push(
          status
        );

        conditions.push(
          `k.status = $${values.length}`
        );

      }


      if (search) {

        values.push(
          `%${search}%`
        );

        conditions.push(
          `(
            k.id::text ILIKE $${values.length}

            OR u.full_name ILIKE $${values.length}

            OR u.email ILIKE $${values.length}

            OR u.phone ILIKE $${values.length}
          )`
        );

      }


      const result =
        await pool.query(
          `
          SELECT

            k.*,

            u.full_name,
            u.email,
            u.phone,
            u.avatar_url,
            u.account_status

          FROM kyc_requests k

          INNER JOIN users u
            ON u.id = k.user_id

          ${
            conditions.length
              ? `WHERE ${conditions.join(
                  " AND "
                )}`
              : ""
          }

          ORDER BY
            k.submitted_at DESC

          LIMIT 200
          `,
          values
        );


      return respondOk(
        res,
        {
          kycRequests:
            result.rows
        },
        "KYC requests loaded."
      );

    } catch (err) {

      console.error(
        "ADMIN KYC ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load KYC requests."
      );

    }

  }
);


router.get(
  "/kyc/:kycId",
  requireAdminVerified,
  async (req, res) => {

    try {

      const result =
        await pool.query(
          `
          SELECT

            k.*,

            u.full_name,
            u.email,
            u.phone,
            u.avatar_url,
            u.account_status,
            u.kyc_status

          FROM kyc_requests k

          INNER JOIN users u
            ON u.id = k.user_id

          WHERE k.id = $1

          LIMIT 1
          `,
          [
            cleanText(
              req.params.kycId
            )
          ]
        );


      if (
        !result.rows[0]
      ) {

        return respondError(
          res,
          404,
          "KYC request not found."
        );

      }


      return respondOk(
        res,
        {
          kyc:
            result.rows[0]
        },
        "KYC request loaded."
      );

    } catch (err) {

      console.error(
        "ADMIN KYC DETAILS ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to load KYC request."
      );

    }

  }
);


router.patch(
  "/kyc/:kycId",
  requireAdminVerified,
  requireAdminActionPin,
  async (req, res) => {

    try {

      const status =
        cleanText(
          req.body?.status
        ).toLowerCase();

      const adminNote =
        cleanText(
          req.body?.admin_note ||
          req.body?.note
        );


      if (
        ![
          "pending",
          "approved",
          "rejected"
        ].includes(
          status
        )
      ) {

        return respondError(
          res,
          400,
          "KYC status must be pending, approved or rejected."
        );

      }


      const kycId =
        cleanText(
          req.params.kycId
        );


      const result =
        await pool.query(
          `
          UPDATE kyc_requests

          SET
            status = $2,

            admin_note = $3,

            reviewed_at =
              NOW(),

            updated_at =
              NOW()

          WHERE id = $1

          RETURNING *
          `,
          [
            kycId,
            status,
            adminNote || null
          ]
        );


      const kyc =
        result.rows[0];


      if (!kyc) {

        return respondError(
          res,
          404,
          "KYC request not found."
        );

      }


      await pool.query(
        `
        UPDATE users

        SET
          kyc_status = $2,

          updated_at =
            NOW()

        WHERE id = $1
        `,
        [
          kyc.user_id,

          status === "approved"
            ? "verified"

            : status === "rejected"
              ? "rejected"

              : "pending"
        ]
      );


      if (addNotification) {

        await addNotification(
          kyc.user_id,

          "KYC status updated",

          `Your KYC verification status is now ${status}.`,

          {
            kycId,

            status,

            adminNote
          },

          true
        );

      }


      await writeAdminLog(
        req.admin.id,

        "kyc_status_changed",

        {
          kycId,

          userId:
            kyc.user_id,

          status,

          adminNote
        },

        req
      );


      return respondOk(
        res,
        {
          kyc
        },
        "KYC status updated."
      );


    } catch (err) {

      console.error(
        "ADMIN KYC UPDATE ERROR:",
        err?.message || err
      );

      return respondError(
        res,
        500,
        "Unable to update KYC request."
      );

    }

  }
);

  router.get(
    "/markup/config",
    requireAdminVerified,
    async (req, res) => {
      try {
        const [rulesResult, serviceConfigs] = await Promise.all([
          pool.query(
            `SELECT rule_key, service_type, wallet_provider, product_provider,
                    band_key, min_amount, max_amount, max_amount_exclusive,
                    markup_percent, is_active, updated_at
             FROM service_markup_rules
             ORDER BY service_type, wallet_provider, product_provider, min_amount`
          ),
          Promise.resolve(getServiceMarkupUiConfig()),
        ]);

        return respondOk(
          res,
          {
            apiVersion: "service-markup-db-v3",
            services: serviceConfigs,
            rules: rulesResult.rows,
          },
          "Markup configuration loaded."
        );
      } catch (err) {
        console.error("ADMIN MARKUP CONFIG LOAD ERROR:", err?.message || err);
        if (err?.code === "42P01") {
          return respondError(res, 503, "Markup database table is not initialized. Redeploy the Render backend and check its startup logs.");
        }
        return respondError(res, 500, "Unable to load markup configuration. Check the Render backend logs and database connection.");
      }
    }
  );

  router.put(
    "/markup/rule",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      try {
        const rule = validateMarkupRule(req.body?.rule || req.body || {});
        const result = await pool.query(
          `INSERT INTO service_markup_rules
             (rule_key, service_type, wallet_provider, product_provider, band_key,
              min_amount, max_amount, max_amount_exclusive, markup_percent,
              is_active, updated_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),NOW())
           ON CONFLICT (rule_key) DO UPDATE SET
             min_amount = EXCLUDED.min_amount,
             max_amount = EXCLUDED.max_amount,
             max_amount_exclusive = EXCLUDED.max_amount_exclusive,
             markup_percent = EXCLUDED.markup_percent,
             is_active = EXCLUDED.is_active,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
           RETURNING *`,
          [
            rule.ruleKey, rule.serviceType, rule.walletProvider,
            rule.productProvider, rule.bandKey, rule.minAmount,
            rule.maxAmount, rule.maxAmountExclusive, rule.markupPercent,
            rule.isActive, req.admin.id,
          ]
        );

        await writeAdminLog(req.admin.id, "service_markup_rule_changed", {
          ruleKey: rule.ruleKey,
          serviceType: rule.serviceType,
          walletProvider: rule.walletProvider,
          productProvider: rule.productProvider,
          bandKey: rule.bandKey,
          markupPercent: rule.markupPercent,
          isActive: rule.isActive,
          saveMode: "single",
        }, req);

        return respondOk(res, { rule: result.rows[0] }, "Markup rule saved successfully.");
      } catch (err) {
        const validationError = /unsupported|must be between|not available|invalid|required/i.test(String(err?.message || ""));
        console.error("ADMIN MARKUP RULE SAVE ERROR:", err?.message || err);
        return respondError(res, validationError ? 400 : 500,
          validationError ? err.message : "Unable to save markup rule.");
      }
    }
  );

  router.put(
    "/markup/rules",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      const suppliedRules = req.body?.rules;
      if (!Array.isArray(suppliedRules) || suppliedRules.length < 2 || suppliedRules.length > 250) {
        return respondError(res, 400, "Save All requires between 2 and 250 markup changes.");
      }

      let rules;
      try {
        rules = suppliedRules.map(validateMarkupRule);
        const keys = new Set(rules.map((rule) => rule.ruleKey));
        if (keys.size !== rules.length) {
          return respondError(res, 400, "Save All contains duplicate markup settings.");
        }
      } catch (err) {
        return respondError(res, 400, err.message || "Invalid markup setting.");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const saved = [];
        for (const rule of rules) {
          const result = await client.query(
            `INSERT INTO service_markup_rules
               (rule_key, service_type, wallet_provider, product_provider, band_key,
                min_amount, max_amount, max_amount_exclusive, markup_percent,
                is_active, updated_by, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),NOW())
             ON CONFLICT (rule_key) DO UPDATE SET
               min_amount = EXCLUDED.min_amount,
               max_amount = EXCLUDED.max_amount,
               max_amount_exclusive = EXCLUDED.max_amount_exclusive,
               markup_percent = EXCLUDED.markup_percent,
               is_active = EXCLUDED.is_active,
               updated_by = EXCLUDED.updated_by,
               updated_at = NOW()
             RETURNING *`,
            [
              rule.ruleKey, rule.serviceType, rule.walletProvider,
              rule.productProvider, rule.bandKey, rule.minAmount,
              rule.maxAmount, rule.maxAmountExclusive, rule.markupPercent,
              rule.isActive, req.admin.id,
            ]
          );
          saved.push(result.rows[0]);
        }
        await client.query("COMMIT");

        await writeAdminLog(req.admin.id, "service_markup_rules_bulk_changed", {
          count: saved.length,
          ruleKeys: rules.map((rule) => rule.ruleKey),
          changes: rules.map((rule) => ({
            serviceType: rule.serviceType,
            walletProvider: rule.walletProvider,
            productProvider: rule.productProvider,
            bandKey: rule.bandKey,
            markupPercent: rule.markupPercent,
          })),
          saveMode: "all",
        }, req);

        return respondOk(res, { rules: saved, savedCount: saved.length }, "All markup changes saved successfully.");
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch (_) {}
        console.error("ADMIN MARKUP BULK SAVE ERROR:", err?.message || err);
        return respondError(res, 500, "Unable to save all markup changes. No changes were applied.");
      } finally {
        client.release();
      }
    }
  );

  router.get(
    "/pricing",
    requireAdminVerified,
    async (req, res) => {
      try {
        const result =
          await pool.query(
            `SELECT *
             FROM pricing_rules
             ORDER BY service_type ASC`
          );

        return respondOk(
          res,
          {
            pricingRules:
              result.rows
          },
          "Pricing rules loaded."
        );
      } catch (err) {
        console.error(
          "ADMIN PRICING ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to load pricing rules."
        );
      }
    }
  );

  router.put(
    "/pricing/:serviceType",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      try {
        const serviceType =
          cleanText(
            req.params.serviceType
          ).toLowerCase();

        const markup =
          Number(
            req.body?.markup_percent
          );

        const isActive =
          req.body?.is_active !== false;

        if (!serviceType) {
          return respondError(
            res,
            400,
            "serviceType is required."
          );
        }

        if (
          !Number.isFinite(markup) ||
          markup < 0 ||
          markup > 100
        ) {
          return respondError(
            res,
            400,
            "Markup percentage must be between 0 and 100."
          );
        }

        const result =
          await pool.query(
            `
            INSERT INTO pricing_rules
              (
                id,
                service_type,
                markup_percent,
                is_active,
                created_at,
                updated_at
              )
            VALUES
              (
                $1,
                $2,
                $3,
                $4,
                NOW(),
                NOW()
              )
            ON CONFLICT (service_type)
            DO UPDATE SET
              markup_percent =
                EXCLUDED.markup_percent,
              is_active =
                EXCLUDED.is_active,
              updated_at =
                NOW()
            RETURNING *
            `,
            [
              uid("prc_"),
              serviceType,
              Number(
                markup.toFixed(2)
              ),
              isActive
            ]
          );

        await writeAdminLog(
          req.admin.id,
          "pricing_rule_changed",
          {
            serviceType,
            markup_percent:
              Number(
                markup.toFixed(2)
              ),
            isActive
          },
          req
        );

        return respondOk(
          res,
          {
            pricingRule:
              result.rows[0]
          },
          "Pricing rule updated."
        );
      } catch (err) {
        console.error(
          "ADMIN PRICING UPDATE ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to update pricing rule."
        );
      }
    }
  );

  router.get(
    "/logs",
    requireAdminVerified,
    async (req, res) => {
      try {
        const limit = Math.min(
          Math.max(
            number(
              req.query.limit,
              100
            ),
            1
          ),
          300
        );

        const result =
          await pool.query(
            `
            SELECT
              l.*,
              u.full_name AS admin_name,
              u.email AS admin_email
            FROM admin_logs l

            LEFT JOIN users u
              ON u.id = l.admin_id

            ORDER BY
              l.created_at DESC

            LIMIT $1
            `,
            [limit]
          );

        return respondOk(
          res,
          {
            logs:
              result.rows
          },
          "Admin logs loaded."
        );
      } catch (err) {
        console.error(
          "ADMIN LOGS ERROR:",
          err?.message || err
        );

        return respondError(
          res,
          500,
          "Unable to load admin logs."
        );
      }
    }
  );

  router.get(
    "/health",
    requireAdminVerified,
    async (req, res) => {
      try {
        const dbStart =
          Date.now();

        await pool.query(
          "SELECT 1"
        );

        const dbMs =
          Date.now() -
          dbStart;

        const providerConfig = {
          iacafeConfigured:
            Boolean(
              process.env.IACAFE_BASE_URL &&
              process.env.IACAFE_API_KEY
            ),

          flutterwaveConfigured:
            Boolean(
              process.env.FLW_SECRET_KEY
            ),

          adminApiKeyConfigured:
            Boolean(
              ADMIN_API_KEY
            )
        };

        return respondOk(
          res,
          {
            health: {
              database:
                "healthy",

              databaseLatencyMs:
                dbMs,

              providerConfig,

              serverTime:
                new Date().toISOString()
            }
          },
          "Admin system health loaded."
        );
      } catch (err) {
        return respondError(
          res,
          503,
          "Database health check failed."
        );
      }
    }
  );

  router.post(
    "/logout",
    requireAdminVerified,
    async (req, res) => {
      await writeAdminLog(
        req.admin.id,
        "admin_logout",
        {},
        req
      );

      return respondOk(
        res,
        {},
        "Admin session ended. Clear the admin token on the frontend."
      );
    }
  );


  // Provider selection is service-specific. Changing one service never changes another.
  router.get(
    "/vtu/providers",
    requireAdminVerified,
    async (_req, res) => {
      try {
        if (!vtuProviderManager) {
          return respondError(res, 503, "VTU provider manager is unavailable.");
        }
        const services = await vtuProviderManager.getProviderSettings();
        providerDebugLogger?.log("admin.provider_settings.loaded", {
          serviceCount: services.length,
        });
        return respondOk(res, {
          services,
          providerStatus: {
            iacafe: Boolean(providerStatus.iacafe),
            mysubwallet: Boolean(providerStatus.mysubwallet),
            staging: Boolean(providerStatus.staging),
          },
        }, "VTU provider settings loaded.");
      } catch (err) {
        console.error("ADMIN VTU PROVIDER SETTINGS ERROR:", err?.message || err);
        return respondError(res, 500, "Unable to load VTU provider settings.");
      }
    }
  );

  router.patch(
    "/vtu/providers/:service",
    requireAdminVerified,
    requireAdminActionPin,
    async (req, res) => {
      try {
        if (!vtuProviderManager) {
          return respondError(res, 503, "VTU provider manager is unavailable.");
        }
        const service = cleanText(req.params.service).toLowerCase();
        const providerName = cleanText(
          req.body?.provider || req.body?.provider_name
        ).toLowerCase();
        if (!service || !providerName) {
          return respondError(res, 400, "Service and provider are required.");
        }
        providerDebugLogger?.log("admin.provider_switch.requested", {
          service,
          provider: providerName,
        });
        const updated = await vtuProviderManager.setProvider(
          service,
          providerName,
          req.admin?.id || req.admin?.user_id || null
        );
        providerDebugLogger?.log("admin.provider_switch.completed", {
          service: updated.service,
          provider: updated.provider,
        });
        await writeAdminLog(
          req.admin.id,
          "vtu_service_provider_changed",
          { service: updated.service, provider: updated.provider },
          req
        );
        return respondOk(res, updated, `${updated.service} provider changed to ${updated.provider}.`);
      } catch (err) {
        providerDebugLogger?.logError("admin.provider_switch.failed", err, {
          service: cleanText(req.params.service).toLowerCase(),
          provider: cleanText(req.body?.provider || req.body?.provider_name).toLowerCase(),
        });
        const message = String(err?.message || "Unable to update VTU provider.");
        const clientError = /unsupported|not available|not allowed/i.test(message);
        return respondError(res, clientError ? 400 : 500, message);
      }
    }
  );

  return {
    router,
    ensureAdminSchema
  };
}

module.exports = {
  createAdminRouter
};