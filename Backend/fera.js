"use strict";

function createReferralModule({
  pool,
  requireAuth,
  respondOk,
  respondError
}) {

  const express = require("express");
  const crypto = require("crypto");

  const router = express.Router();

  const REFERRAL_CODE_LENGTH = 12;
  const REFERRAL_QUALIFICATION_AMOUNT = 5000;
  const REFERRAL_REWARD_AMOUNT = 100;

  /*
   * Referral watcher:
   *
   * The referral system does NOT depend on Flutterwave,
   * admin funding, or any specific funding endpoint.
   *
   * It simply checks the referred user's wallet balance.
   */
  const REFERRAL_WATCH_INTERVAL_MS = Math.max(
    1000,
    Number(
      process.env.REFERRAL_WATCH_INTERVAL_MS
    ) || 5000
  );

  const REFERRAL_CHARACTERS =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

  const REFERRAL_BASE_URL =
    String(
      process.env.REFERRAL_BASE_URL ||
      process.env.FRONTEND_URL ||
      ""
    ).trim();

  let referralWatcherTimer = null;
  let referralWatcherStarted = false;
  let referralWatcherRunning = false;
  let referralSchemaReady = false;

  function cleanString(value) {
    return String(value ?? "").trim();
  }

  function normalizeReferralCode(value) {
    return cleanString(value).toUpperCase();
  }

  function safeNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function generateId(prefix) {
    return `${prefix}_${crypto.randomUUID()}`;
  }

  function generateRewardReference() {
    return (
      "REFERRAL_" +
      Date.now() +
      "_" +
      crypto.randomBytes(5).toString("hex").toUpperCase()
    );
  }

  function buildReferralLink(referralCode) {
    const code = normalizeReferralCode(referralCode);

    if (!code || !REFERRAL_BASE_URL) {
      return "";
    }

    const separator =
      REFERRAL_BASE_URL.includes("?")
        ? "&"
        : "?";

    return (
      REFERRAL_BASE_URL +
      separator +
      "ref=" +
      encodeURIComponent(code)
    );
  }

  async function ensureReferralSchema() {

    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS referral_code TEXT;
    `);

    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS referred_by_user_id TEXT;
    `);

    const foreignKeyCheck =
      await pool.query(`
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_referred_by_user_id_fkey'
        LIMIT 1
      `);

    if (!foreignKeyCheck.rows.length) {
      try {
        await pool.query(`
          ALTER TABLE users
          ADD CONSTRAINT users_referred_by_user_id_fkey
          FOREIGN KEY (referred_by_user_id)
          REFERENCES users(id)
          ON DELETE SET NULL
        `);
      } catch (error) {
        if (error?.code !== "42710") {
          throw error;
        }
      }
    }

    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS
        idx_users_referral_code_unique
      ON users(referral_code)
      WHERE referral_code IS NOT NULL;
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS
        idx_users_referred_by_user_id
      ON users(referred_by_user_id);
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS referrals (

        id TEXT PRIMARY KEY,

        referrer_user_id TEXT NOT NULL
          REFERENCES users(id)
          ON DELETE CASCADE,

        referred_user_id TEXT NOT NULL UNIQUE
          REFERENCES users(id)
          ON DELETE CASCADE,

        referral_code TEXT NOT NULL,

        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (
            status IN (
              'pending',
              'qualified',
              'rewarded'
            )
          ),

        qualification_amount NUMERIC(14,2)
          NOT NULL DEFAULT 0,

        required_amount NUMERIC(14,2)
          NOT NULL DEFAULT 5000,

        reward_amount NUMERIC(14,2)
          NOT NULL DEFAULT 100,

        qualified_at TIMESTAMPTZ,

        rewarded_at TIMESTAMPTZ,

        reward_transaction_id TEXT,

        created_at TIMESTAMPTZ
          NOT NULL DEFAULT NOW(),

        updated_at TIMESTAMPTZ
          NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS
        idx_referrals_referrer_user_id
      ON referrals(referrer_user_id);
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS
        idx_referrals_status
      ON referrals(status);
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS
        idx_referrals_created_at
      ON referrals(created_at);
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS
        idx_referrals_reward_transaction_id
      ON referrals(reward_transaction_id);
    `);

    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS
        idx_referrals_reward_transaction_unique
      ON referrals(reward_transaction_id)
      WHERE reward_transaction_id IS NOT NULL;
    `);

    await pool.query(`
      UPDATE referrals
      SET required_amount = $1
      WHERE status <> 'rewarded'
        AND (
          required_amount IS NULL
          OR required_amount = 8000
          OR required_amount = 10000
        )
    `, [
      REFERRAL_QUALIFICATION_AMOUNT
    ]);
  }

  async function generateUniqueReferralCode(
    client = pool
  ) {

    for (
      let attempt = 0;
      attempt < 30;
      attempt++
    ) {

      let code = "";

      while (
        code.length <
        REFERRAL_CODE_LENGTH
      ) {

        const randomByte =
          crypto.randomBytes(1)[0];

        const count =
          REFERRAL_CHARACTERS.length;

        const maxValid =
          Math.floor(256 / count) * count;

        if (randomByte >= maxValid) {
          continue;
        }

        code +=
          REFERRAL_CHARACTERS[
            randomByte % count
          ];
      }

      const result =
        await client.query(
          `
            SELECT 1
            FROM users
            WHERE referral_code = $1
            LIMIT 1
          `,
          [code]
        );

      if (!result.rows.length) {
        return code;
      }
    }

    throw new Error(
      "Unable to generate a unique referral code."
    );
  }

  async function ensureUserReferralCode(
    userId,
    client = pool
  ) {

    const id =
      cleanString(userId);

    if (!id) {
      throw new Error(
        "User ID is required."
      );
    }

    const existing =
      await client.query(
        `
          SELECT
            id,
            referral_code
          FROM users
          WHERE id = $1
          LIMIT 1
        `,
        [id]
      );

    if (!existing.rows.length) {
      throw new Error(
        "User not found."
      );
    }

    const currentCode =
      normalizeReferralCode(
        existing.rows[0].referral_code
      );

    if (
      currentCode &&
      currentCode.length === REFERRAL_CODE_LENGTH
    ) {
      return currentCode;
    }

    for (
      let attempt = 0;
      attempt < 30;
      attempt++
    ) {

      const code =
        await generateUniqueReferralCode(
          client
        );

      try {

        const result =
          await client.query(
            `
              UPDATE users

              SET
                referral_code = $1,
                updated_at = NOW()

              WHERE
                id = $2

                AND (
                  referral_code IS NULL
                  OR referral_code = ''
                )

              RETURNING referral_code
            `,
            [code, id]
          );

        if (result.rows.length) {
          return normalizeReferralCode(
            result.rows[0].referral_code
          );
        }

        const retry =
          await client.query(
            `
              SELECT referral_code
              FROM users
              WHERE id = $1
              LIMIT 1
            `,
            [id]
          );

        const retryCode =
          normalizeReferralCode(
            retry.rows[0]?.referral_code
          );

        if (
          retryCode &&
          retryCode.length === REFERRAL_CODE_LENGTH
        ) {
          return retryCode;
        }

      } catch (error) {

        if (error?.code === "23505") {
          continue;
        }

        throw error;
      }
    }

    throw new Error(
      "Unable to assign referral code."
    );
  }
  async function backfillReferralCodes() {

    await ensureReferralSchema();

    const result =
      await pool.query(`
        SELECT id
        FROM users
        WHERE referral_code IS NULL
           OR referral_code = ''
        ORDER BY created_at ASC
      `);

    let count = 0;

    for (
      const user of result.rows
    ) {

      try {
        await ensureUserReferralCode(
          user.id
        );

        count++;

      } catch (error) {
        console.error(
          "REFERRAL CODE ERROR:",
          user.id,
          error?.message || error
        );
      }
    }

    console.log(
      `Referral codes processed: ${count}`
    );

    return count;
  }

  async function findReferrerByCode(
    referralCode,
    client = pool
  ) {

    const code =
      normalizeReferralCode(
        referralCode
      );

    if (
      !code ||
      code.length !== REFERRAL_CODE_LENGTH
    ) {
      return null;
    }

    const result =
      await client.query(
        `
          SELECT
            id,
            full_name,
            email,
            referral_code

          FROM users

          WHERE referral_code = $1

          LIMIT 1
        `,
        [code]
      );

    return result.rows[0] || null;
  }

  async function verifyReferralCode(
    referralCode,
    userId = null
  ) {

    const code =
      normalizeReferralCode(
        referralCode
      );

    if (!code) {
      return {
        valid: false,
        message:
          "Referral code is required."
      };
    }

    if (
      code.length !==
      REFERRAL_CODE_LENGTH
    ) {
      return {
        valid: false,
        message:
          "Invalid referral code."
      };
    }

    const referrer =
      await findReferrerByCode(
        code
      );

    if (!referrer) {
      return {
        valid: false,
        message:
          "Referral code does not exist."
      };
    }

    if (
      userId &&
      String(referrer.id) ===
      String(userId)
    ) {
      return {
        valid: false,
        message:
          "You cannot use your own referral code."
      };
    }

    return {
      valid: true,
      referral_code:
        normalizeReferralCode(
          referrer.referral_code
        )
    };
  }

  async function attachReferralToNewUser(
    userId,
    referralCode,
    client = pool
  ) {

    const id =
      cleanString(userId);

    const code =
      normalizeReferralCode(
        referralCode
      );

    await ensureUserReferralCode(
      id,
      client
    );

    if (!code) {
      return {
        attached: false,
        reason:
          "No referral code supplied."
      };
    }

    const referrer =
      await findReferrerByCode(
        code,
        client
      );

    if (!referrer) {
      return {
        attached: false,
        reason:
          "Referral code does not exist."
      };
    }

    if (
      String(referrer.id) ===
      String(id)
    ) {
      return {
        attached: false,
        reason:
          "Self-referral is not allowed."
      };
    }

    const userResult =
      await client.query(
        `
          SELECT
            id,
            referred_by_user_id

          FROM users

          WHERE id = $1

          FOR UPDATE
        `,
        [id]
      );

    if (!userResult.rows.length) {
      throw new Error(
        "New user not found."
      );
    }

    if (
      userResult.rows[0]
        .referred_by_user_id
    ) {
      return {
        attached: false,
        reason:
          "This user already has a referrer."
      };
    }

    const existing =
      await client.query(
        `
          SELECT id
          FROM referrals
          WHERE referred_user_id = $1
          LIMIT 1
        `,
        [id]
      );

    if (existing.rows.length) {
      return {
        attached: false,
        reason:
          "This user already has a referral relationship."
      };
    }

    const referralId =
      generateId("ref");

    await client.query(
      `
        UPDATE users

        SET
          referred_by_user_id = $1,
          updated_at = NOW()

        WHERE id = $2
      `,
      [
        referrer.id,
        id
      ]
    );

    const result =
      await client.query(
        `
          INSERT INTO referrals (

            id,
            referrer_user_id,
            referred_user_id,
            referral_code,
            status,
            qualification_amount,
            required_amount,
            reward_amount

          )

          VALUES (

            $1,
            $2,
            $3,
            $4,
            'pending',
            0,
            $5,
            $6

          )

          RETURNING *
        `,
        [
          referralId,
          referrer.id,
          id,
          code,
          REFERRAL_QUALIFICATION_AMOUNT,
          REFERRAL_REWARD_AMOUNT
        ]
      );

    return {
      attached: true,
      referral: result.rows[0]
    };
  }

  /*
   * ============================================================
   * REFERRAL REWARD PROCESSOR
   * ============================================================
   *
   * IMPORTANT CHANGE:
   *
   * Qualification is based ONLY on the referred user's
   * CURRENT wallet balance.
   *
   * It does NOT care whether the money came from:
   * - Admin funding
   * - Flutterwave
   * - Any future funding method
   *
   * Once balance >= ₦5,000:
   * - referrer gets ₦100
   * - reward transaction is created
   * - referral becomes rewarded
   * - same referral can never receive another reward
   */
  async function processReferralFunding(userId) {

    const id = cleanString(userId);

    console.log(
      `[REFERRAL] START user=${id}`
    );

    if (!id) {
      console.log(
        `[REFERRAL] STOP: missing user ID`
      );

      return {
        processed: false,
        reason: "User ID is required."
      };
    }

    const client = await pool.connect();

    try {

      await client.query("BEGIN");

      /*
       * 1. Find referred user
       */
      const userResult = await client.query(
        `
          SELECT
            id,
            referred_by_user_id
          FROM users
          WHERE id = $1
          FOR UPDATE
        `,
        [id]
      );

      if (!userResult.rows.length) {

        await client.query("ROLLBACK");

        console.log(
          `[REFERRAL] STOP: user not found user=${id}`
        );

        return {
          processed: false,
          reason: "User not found."
        };
      }

      const referrerId =
        cleanString(
          userResult.rows[0].referred_by_user_id
        );

      console.log(
        `[REFERRAL] USER user=${id} referrer=${referrerId || "NONE"}`
      );

      if (!referrerId) {

        await client.query("COMMIT");

        console.log(
          `[REFERRAL] STOP: no referrer user=${id}`
        );

        return {
          processed: false,
          reason: "User has no referrer."
        };
      }

      /*
       * 2. Find referral
       */
      const referralResult =
        await client.query(
          `
            SELECT
              id,
              referrer_user_id,
              referred_user_id,
              status,
              qualification_amount,
              required_amount,
              reward_amount,
              qualified_at,
              rewarded_at,
              reward_transaction_id

            FROM referrals

            WHERE
              referred_user_id = $1
              AND referrer_user_id = $2

            LIMIT 1

            FOR UPDATE
          `,
          [
            id,
            referrerId
          ]
        );

      if (!referralResult.rows.length) {

        await client.query("COMMIT");

        console.log(
          `[REFERRAL] STOP: relationship not found user=${id}`
        );

        return {
          processed: false,
          reason:
            "Referral relationship not found."
        };
      }

      const referral =
        referralResult.rows[0];

      console.log(
        `[REFERRAL] RELATION referral=${referral.id} status=${referral.status} progress=${referral.qualification_amount}/${referral.required_amount}`
      );

      /*
       * 3. Already rewarded?
       */
      if (
        referral.status === "rewarded" ||
        referral.rewarded_at ||
        referral.reward_transaction_id
      ) {

        await client.query("COMMIT");

        console.log(
          `[REFERRAL] STOP: already rewarded referral=${referral.id}`
        );

        return {
          processed: true,
          qualified: true,
          rewarded: false,
          already_rewarded: true
        };
      }

      /*
       * 4. CHECK CURRENT WALLET BALANCE
       *
       * This is the main change.
       *
       * We no longer calculate qualification by adding
       * funding transactions.
       *
       * We only check the current wallet balance.
       */
      const walletBalanceResult =
        await client.query(
          `
            SELECT
              id,
              user_id,
              balance,
              currency
            FROM wallets
            WHERE user_id = $1
            LIMIT 1
            FOR UPDATE
          `,
          [id]
        );

      const currentWalletBalance =
        walletBalanceResult.rows.length
          ? Number(
              safeNumber(
                walletBalanceResult.rows[0].balance
              ).toFixed(2)
            )
          : 0;

      const requiredAmount =
        Number(
          safeNumber(
            referral.required_amount ||
            REFERRAL_QUALIFICATION_AMOUNT
          ).toFixed(2)
        );

      const rewardAmount =
        Number(
          safeNumber(
            referral.reward_amount ||
            REFERRAL_REWARD_AMOUNT
          ).toFixed(2)
        );

      console.log(
        `[REFERRAL] WALLET BALANCE user=${id} balance=${currentWalletBalance} required=${requiredAmount}`
      );

      /*
       * 5. Not qualified yet
       */
      if (
        currentWalletBalance <
        requiredAmount
      ) {

        await client.query(
          `
            UPDATE referrals
            SET
              qualification_amount = $1,
              status = 'pending',
              updated_at = NOW()
            WHERE id = $2
          `,
          [
            currentWalletBalance,
            referral.id
          ]
        );

        await client.query("COMMIT");

        console.log(
          `[REFERRAL] PENDING referral=${referral.id} balance=${currentWalletBalance}/${requiredAmount}`
        );

        return {
          processed: true,
          qualified: false,
          rewarded: false,

          cumulative_funding:
            currentWalletBalance,

          current_wallet_balance:
            currentWalletBalance,

          required_amount:
            requiredAmount,

          remaining_amount:
            Number(
              Math.max(
                0,
                requiredAmount -
                currentWalletBalance
              ).toFixed(2)
            )
        };
      }

      /*
       * 6. Qualification reached
       */
      console.log(
        `[REFERRAL] QUALIFIED referral=${referral.id} balance=${currentWalletBalance}`
      );

      await client.query(
        `
          UPDATE referrals
          SET
            qualification_amount = $1,
            status = 'qualified',
            qualified_at =
              COALESCE(
                qualified_at,
                NOW()
              ),
            updated_at = NOW()
          WHERE id = $2
        `,
        [
          currentWalletBalance,
          referral.id
        ]
      );

      /*
       * 7. Find referrer wallet
       */
      const walletResult =
        await client.query(
          `
            SELECT
              id,
              user_id,
              balance,
              currency
            FROM wallets
            WHERE user_id = $1
            FOR UPDATE
          `,
          [referrerId]
        );

      if (!walletResult.rows.length) {

        console.log(
          `[REFERRAL] WALLET missing referrer=${referrerId}; creating`
        );

        await client.query(
          `
            INSERT INTO wallets (
              id,
              user_id,
              balance,
              currency,
              created_at,
              updated_at
            )
            VALUES (
              $1,
              $2,
              0,
              'NGN',
              NOW(),
              NOW()
            )
            ON CONFLICT (user_id)
            DO NOTHING
          `,
          [
            generateId("wal"),
            referrerId
          ]
        );
      }

      /*
       * Re-lock / fetch wallet
       */
      const lockedWalletResult =
        await client.query(
          `
            SELECT
              id,
              user_id,
              balance,
              currency
            FROM wallets
            WHERE user_id = $1
            FOR UPDATE
          `,
          [referrerId]
        );

      if (
        !lockedWalletResult.rows.length
      ) {

        throw new Error(
          "Referrer wallet not found."
        );
      }

      const wallet =
        lockedWalletResult.rows[0];

      const oldBalance =
        Number(
          safeNumber(
            wallet.balance
          ).toFixed(2)
        );

      const newBalance =
        Number(
          (
            oldBalance +
            rewardAmount
          ).toFixed(2)
        );

      console.log(
        `[REFERRAL] WALLET referrer=${referrerId} old=${oldBalance} reward=${rewardAmount} new=${newBalance}`
      );
      /*
       * 8. Check whether reward transaction
       * already exists.
       */
      const existingReward =
        await client.query(
          `
            SELECT
              id,
              amount,
              reference

            FROM transactions

            WHERE
              user_id = $1
              AND type = 'referral_reward'
              AND category = 'referral'

              AND status IN (
                'success',
                'funded'
              )

              AND meta->>'referral_id' = $2

            LIMIT 1

            FOR UPDATE
          `,
          [
            referrerId,
            String(referral.id)
          ]
        );

      if (
        existingReward.rows.length
      ) {

        const existing =
          existingReward.rows[0];

        console.log(
          `[REFERRAL] REPAIR existing reward referral=${referral.id} tx=${existing.id} amount=${existing.amount}`
        );

        await client.query(
          `
            UPDATE referrals
            SET
              status = 'rewarded',
              qualification_amount = $1,
              qualified_at =
                COALESCE(
                  qualified_at,
                  NOW()
                ),
              rewarded_at =
                COALESCE(
                  rewarded_at,
                  NOW()
                ),
              reward_transaction_id = $2,
              updated_at = NOW()
            WHERE id = $3
          `,
          [
            currentWalletBalance,
            existing.id,
            referral.id
          ]
        );

        await client.query("COMMIT");

        return {
          processed: true,
          qualified: true,
          rewarded: true,
          already_rewarded: true,
          repaired: true,

          cumulative_funding:
            currentWalletBalance,

          current_wallet_balance:
            currentWalletBalance,

          reward_amount:
            Number(
              safeNumber(
                existing.amount
              ).toFixed(2)
            )
        };
      }

      /*
       * 9. Credit referrer wallet
       */
      const walletUpdate =
        await client.query(
          `
            UPDATE wallets

            SET
              balance = balance + $1,
              updated_at = NOW()

            WHERE user_id = $2

            RETURNING
              id,
              user_id,
              balance,
              currency
          `,
          [
            rewardAmount,
            referrerId
          ]
        );

      if (
        walletUpdate.rowCount !== 1
      ) {

        throw new Error(
          "Referrer wallet update failed."
        );
      }

      console.log(
        `[REFERRAL] CREDITED referrer=${referrerId} amount=${rewardAmount} balance=${walletUpdate.rows[0].balance}`
      );

      /*
       * 10. Create transaction history
       */
      const transactionId =
        generateId("tx");

      const rewardReference =
        generateRewardReference();

      const transactionResult =
        await client.query(
          `
            INSERT INTO transactions (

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
              created_at,
              updated_at

            )

            VALUES (

              $1,
              $2,
              'referral_reward',
              'referral',
              $3,
              'NGN',
              'success',
              $4,
              $5,
              $6::jsonb,
              NOW(),
              NOW()

            )

            RETURNING
              id,
              user_id,
              type,
              category,
              amount,
              currency,
              status,
              reference,
              description,
              created_at
          `,
          [

            transactionId,

            referrerId,

            rewardAmount,

            rewardReference,

            "Referral reward received",

            JSON.stringify({
              source:
                "referral_program",

              referral_id:
                referral.id,

              referred_user_id:
                id,

              referrer_user_id:
                referrerId,

              cumulative_funding:
                currentWalletBalance,

              current_wallet_balance:
                currentWalletBalance,

              required_amount:
                requiredAmount,

              reward_amount:
                rewardAmount
            })
          ]
        );

      console.log(
        `[REFERRAL] TRANSACTION created tx=${transactionId} ref=${rewardReference} amount=${rewardAmount}`
      );

      /*
       * 11. Mark referral rewarded
       */
      const referralUpdate =
        await client.query(
          `
            UPDATE referrals

            SET
              status = 'rewarded',

              qualification_amount = $1,

              qualified_at =
                COALESCE(
                  qualified_at,
                  NOW()
                ),

              rewarded_at = NOW(),

              reward_transaction_id = $2,

              updated_at = NOW()

            WHERE
              id = $3

              AND status <> 'rewarded'

              AND reward_transaction_id IS NULL

            RETURNING
              id,
              status,
              qualification_amount,
              reward_amount,
              reward_transaction_id
          `,
          [
            currentWalletBalance,
            transactionId,
            referral.id
          ]
        );

      console.log(
        `[REFERRAL] STATUS UPDATE referral=${referral.id} rows=${referralUpdate.rowCount}`
      );

      if (
        referralUpdate.rowCount !== 1
      ) {

        throw new Error(
          "Referral status update failed."
        );
      }

      /*
       * 12. Commit
       */
      await client.query("COMMIT");

      console.log(
        `[REFERRAL] SUCCESS referral=${referral.id} user=${id} referrer=${referrerId} balance=${currentWalletBalance} reward=${rewardAmount} tx=${transactionId}`
      );

      return {

        processed: true,

        qualified: true,

        rewarded: true,

        already_rewarded: false,

        cumulative_funding:
          currentWalletBalance,

        current_wallet_balance:
          currentWalletBalance,

        required_amount:
          requiredAmount,

        reward_amount:
          rewardAmount,

        remaining_amount:
          0,

        transaction:
          transactionResult.rows[0]

      };

    } catch (error) {

      try {
        await client.query(
          "ROLLBACK"
        );
      } catch (_) {}

      console.error(
        `[REFERRAL] ERROR user=${id} message=${error?.message || error} code=${error?.code || "none"}`
      );

      throw error;

    } finally {

      /*
       * Always release the PostgreSQL client.
       */
      client.release();
    }
  }

  /*
   * ============================================================
   * AUTOMATIC REFERRAL WATCHER
   * ============================================================
   *
   * This is independent of the funding method.
   *
   * It checks all referrals that are not yet rewarded.
   *
   * Example:
   *
   * User B wallet = ₦4,000
   * -> nothing happens
   *
   * User B wallet = ₦4,900
   * -> nothing happens
   *
   * User B wallet = ₦5,000
   * -> User A gets ₦100
   *
   * User B wallet = ₦7,000 later
   * -> no second reward
   */

  async function checkPendingReferrals() {

    if (referralWatcherRunning) {
      return;
    }

    referralWatcherRunning = true;

    try {

      if (!referralSchemaReady) {

        try {

          await ensureReferralSchema();

          referralSchemaReady = true;

          console.log(
            "[REFERRAL WATCHER] Referral schema ready."
          );

        } catch (error) {

          console.error(
            "[REFERRAL WATCHER] Schema check failed:",
            error?.message || error
          );

          return;
        }
      }

      const pendingResult =
        await pool.query(
          `
            SELECT
              id,
              referred_user_id

            FROM referrals

            WHERE status <> 'rewarded'

            ORDER BY created_at ASC
          `
        );

      if (
        !pendingResult.rows.length
      ) {
        return;
      }

      console.log(
        `[REFERRAL WATCHER] Checking ${pendingResult.rows.length} unrewarded referral(s).`
      );

      for (
        const referral of pendingResult.rows
      ) {

        try {

          const result =
            await processReferralFunding(
              referral.referred_user_id
            );

          if (
            result?.rewarded &&
            !result?.already_rewarded
          ) {

            console.log(
              `[REFERRAL WATCHER] REWARD COMPLETED referral=${referral.id} user=${referral.referred_user_id}`
            );
          }

        } catch (error) {

          console.error(
            `[REFERRAL WATCHER] ERROR referral=${referral.id} user=${referral.referred_user_id}:`,
            error?.message || error
          );
        }
      }

    } catch (error) {

      console.error(
        "[REFERRAL WATCHER] GENERAL ERROR:",
        error?.message || error
      );

    } finally {

      referralWatcherRunning = false;
    }
  }

  function startReferralWatcher() {

    if (referralWatcherStarted) {
      return;
    }

    referralWatcherStarted = true;

    console.log(
      `[REFERRAL WATCHER] Starting. Interval=${REFERRAL_WATCH_INTERVAL_MS}ms`
    );

    /*
     * First check shortly after server starts.
     */
    setTimeout(() => {

      checkPendingReferrals()
        .catch(error => {
          console.error(
            "[REFERRAL WATCHER] INITIAL CHECK ERROR:",
            error?.message || error
          );
        });

    }, 1000);

    /*
     * Continue checking automatically.
     */
    referralWatcherTimer =
      setInterval(() => {

        checkPendingReferrals()
          .catch(error => {
            console.error(
              "[REFERRAL WATCHER] INTERVAL CHECK ERROR:",
              error?.message || error
            );
          });

      }, REFERRAL_WATCH_INTERVAL_MS);

    /*
     * Do not prevent Node from shutting down.
     */
    if (
      referralWatcherTimer &&
      typeof referralWatcherTimer.unref === "function"
    ) {
      referralWatcherTimer.unref();
    }
  }

  function stopReferralWatcher() {

    if (referralWatcherTimer) {

      clearInterval(
        referralWatcherTimer
      );

      referralWatcherTimer = null;
    }

    referralWatcherStarted = false;

    console.log(
      "[REFERRAL WATCHER] Stopped."
    );
  }
  function maskEmail(
    email
  ) {

    const value =
      cleanString(email);

    if (!value) {
      return "";
    }

    const parts =
      value.split("@");

    if (
      parts.length !== 2
    ) {
      return value;
    }

    const username =
      parts[0];

    const domain =
      parts[1];

    if (
      username.length <= 2
    ) {

      return (
        username.charAt(0) +
        "*" +
        "@" +
        domain
      );
    }

    return (
      username.slice(0, 2) +
      "***@" +
      domain
    );
  }

  async function getReferralForUser(userId) {

    const id =
      cleanString(userId);

    const referralCode =
      await ensureUserReferralCode(id);

    const statsResult =
      await pool.query(
        `
          SELECT

            COUNT(*)::int AS total_referrals,

            COUNT(*) FILTER (
              WHERE r.status = 'pending'
            )::int AS pending_referrals,

            COUNT(*) FILTER (
              WHERE r.status IN ('qualified', 'rewarded')
            )::int AS qualified_referrals,

            COUNT(*) FILTER (
              WHERE r.status = 'rewarded'
            )::int AS rewarded_referrals

          FROM referrals r

          WHERE r.referrer_user_id = $1
        `,
        [id]
      );

    /*
     * Calculate actual referral earnings from successful
     * referral reward transactions.
     */
    const earningsResult =
      await pool.query(
        `
          SELECT
            COALESCE(
              SUM(amount),
              0
            ) AS rewards_earned

          FROM transactions

          WHERE
            user_id = $1

            AND type = 'referral_reward'

            AND category = 'referral'

            AND status IN (
              'success',
              'funded'
            )
        `,
        [id]
      );

    const stats =
      statsResult.rows[0] || {};

    const rewardsEarned =
      Number(
        safeNumber(
          earningsResult.rows[0]
            ?.rewards_earned
        ).toFixed(2)
      );

    /*
     * Load referrals.
     *
     * IMPORTANT CHANGE:
     *
     * Progress is now read from the referred user's
     * CURRENT wallet balance.
     */
    const referralsResult =
      await pool.query(
        `
          SELECT

            r.id,
            r.referred_user_id,

            u.full_name,
            u.email,

            r.status,
            r.required_amount,
            r.reward_amount,
            r.qualified_at,
            r.rewarded_at,
            r.reward_transaction_id,
            r.created_at,

            COALESCE(
              (
                SELECT w.balance
                FROM wallets w
                WHERE w.user_id = r.referred_user_id
                LIMIT 1
              ),
              0
            ) AS current_wallet_balance

          FROM referrals r

          JOIN users u
            ON u.id = r.referred_user_id

          WHERE
            r.referrer_user_id = $1

          ORDER BY
            r.created_at DESC
        `,
        [id]
      );

    /*
     * IMPORTANT:
     * Derive displayed status from the referral record
     * and current wallet balance.
     */
    const referrals =
      referralsResult.rows.map(row => {

        const current =
          Number(
            safeNumber(
              row.current_wallet_balance
            ).toFixed(2)
          );

        const required =
          Number(
            safeNumber(
              row.required_amount ||
              REFERRAL_QUALIFICATION_AMOUNT
            ).toFixed(2)
          );

        const reward =
          Number(
            safeNumber(
              row.reward_amount ||
              REFERRAL_REWARD_AMOUNT
            ).toFixed(2)
          );

        const rewarded =
          row.status === "rewarded" &&
          !!row.reward_transaction_id;

        const qualified =
          rewarded ||
          row.status === "qualified" ||
          current >= required;

        let displayStatus;

        if (rewarded) {
          displayStatus = "rewarded";
        } else if (qualified) {
          displayStatus = "qualified";
        } else {
          displayStatus = "pending";
        }

        return {

          id:
            row.id,

          user_id:
            row.referred_user_id,

          name:
            row.full_name,

          email:
            maskEmail(row.email),

          status:
            displayStatus,

          qualification_amount:
            current,

          current_wallet_balance:
            current,

          required_amount:
            required,

          remaining_amount:
            Number(
              Math.max(
                0,
                required - current
              ).toFixed(2)
            ),

          reward_amount:
            reward,

          qualified:
            qualified,

          rewarded:
            rewarded,

          qualified_at:
            row.qualified_at,

          rewarded_at:
            row.rewarded_at,

          reward_transaction_id:
            row.reward_transaction_id,

          created_at:
            row.created_at
        };
      });

    /*
     * IMPORTANT:
     * Build summary from the SAME calculated referral list.
     */
    const totalReferrals =
      referrals.length;

    const pendingReferrals =
      referrals.filter(
        r => r.status === "pending"
      ).length;

    const qualifiedReferrals =
      referrals.filter(
        r =>
          r.status === "qualified" ||
          r.status === "rewarded"
      ).length;

    const rewardedReferrals =
      referrals.filter(
        r => r.status === "rewarded"
      ).length;

    return {

      referral_code:
        referralCode,

      referral_link:
        buildReferralLink(
          referralCode
        ),

      qualification_amount:
        REFERRAL_QUALIFICATION_AMOUNT,

      reward_amount:
        REFERRAL_REWARD_AMOUNT,

      total_referrals:
        totalReferrals,

      pending_referrals:
        pendingReferrals,

      qualified_referrals:
        qualifiedReferrals,

      rewarded_referrals:
        rewardedReferrals,

      rewards_earned:
        rewardsEarned,

      referrals
    };
  }

  /*
   * GET referral information
   */
  router.get(
    "/api/referral",
    requireAuth,
    async (
      req,
      res
    ) => {

      try {

        const referral =
          await getReferralForUser(
            req.user.id
          );

        return respondOk(
          res,
          {
            referral
          },
          "Referral information loaded."
        );

      } catch (error) {

        console.error(
          "GET REFERRAL ERROR:",
          error?.message ||
          error
        );

        return respondError(
          res,
          500,
          "Unable to load referral information."
        );
      }
    }
  );

  /*
   * Verify referral code
   */
  router.post(
    "/api/referral/verify",
    async (
      req,
      res
    ) => {

      try {

        const result =
          await verifyReferralCode(
            req.body?.referralCode ||
            req.body?.referral_code,

            req.body?.userId ||
            req.body?.user_id ||
            null
          );

        if (!result.valid) {

          return respondError(
            res,
            400,
            result.message
          );
        }

        return respondOk(
          res,
          {
            valid: true,

            referral_code:
              result.referral_code
          },
          "Referral code is valid."
        );

      } catch (error) {

        console.error(
          "VERIFY REFERRAL ERROR:",
          error?.message ||
          error
        );

        return respondError(
          res,
          500,
          "Unable to verify referral code."
        );
      }
    }
  );
  /*
   * Referral status for the referred user
   */
  router.get(
    "/api/referral/status",
    requireAuth,
    async (
      req,
      res
    ) => {

      try {

        const result =
          await pool.query(
            `
              SELECT

                r.id,

                r.status,

                r.qualification_amount,

                r.required_amount,

                r.reward_amount,

                r.qualified_at,

                r.rewarded_at,

                r.created_at,

                COALESCE(
                  (
                    SELECT w.balance
                    FROM wallets w
                    WHERE w.user_id = r.referred_user_id
                    LIMIT 1
                  ),
                  0
                ) AS current_wallet_balance

              FROM referrals r

              WHERE
                r.referred_user_id = $1

              LIMIT 1
            `,
            [req.user.id]
          );

        if (
          !result.rows.length
        ) {

          return respondOk(
            res,
            {
              referred: false
            },
            "No referral relationship found."
          );
        }

        const row =
          result.rows[0];

        /*
         * Use live wallet balance.
         */
        const current =
          Number(
            safeNumber(
              row.current_wallet_balance
            ).toFixed(2)
          );

        const required =
          Number(
            safeNumber(
              row.required_amount ||
              REFERRAL_QUALIFICATION_AMOUNT
            ).toFixed(2)
          );

        const qualified =
          row.status === "qualified" ||
          row.status === "rewarded" ||
          current >= required;

        return respondOk(
          res,
          {

            referred: true,

            status:
              row.status === "rewarded"
                ? "rewarded"
                : qualified
                  ? "qualified"
                  : "pending",

            current_funding:
              current,

            current_wallet_balance:
              current,

            required_amount:
              required,

            remaining_amount:
              Number(
                Math.max(
                  0,
                  required -
                  current
                ).toFixed(2)
              ),

            reward_amount:
              Number(
                safeNumber(
                  row.reward_amount ||
                  REFERRAL_REWARD_AMOUNT
                ).toFixed(2)
              ),

            qualified:
              qualified,

            rewarded:
              row.status ===
              "rewarded",

            qualified_at:
              row.qualified_at,

            rewarded_at:
              row.rewarded_at,

            created_at:
              row.created_at

          },
          "Referral status loaded."
        );

      } catch (error) {

        console.error(
          "REFERRAL STATUS ERROR:",
          error?.message ||
          error
        );

        return respondError(
          res,
          500,
          "Unable to load referral status."
        );
      }
    }
  );

  /*
   * Get my downlines
   */
  router.get(
    "/api/referral/my-downlines",
    requireAuth,
    async (
      req,
      res
    ) => {

      try {

        const result =
          await pool.query(
            `
              SELECT

                r.id,

                u.id AS user_id,

                u.full_name,

                u.email,

                r.status,

                r.qualification_amount,

                r.required_amount,

                r.reward_amount,

                r.qualified_at,

                r.rewarded_at,

                r.created_at,

                COALESCE(
                  (
                    SELECT w.balance
                    FROM wallets w
                    WHERE w.user_id = r.referred_user_id
                    LIMIT 1
                  ),
                  0
                ) AS current_wallet_balance

              FROM referrals r

              JOIN users u
                ON u.id = r.referred_user_id

              WHERE
                r.referrer_user_id = $1

              ORDER BY
                r.created_at DESC
            `,
            [req.user.id]
          );

        return respondOk(
          res,
          {

            referrals:
              result.rows.map(
                row => {

                  const current =
                    Number(
                      safeNumber(
                        row.current_wallet_balance
                      ).toFixed(2)
                    );

                  const required =
                    Number(
                      safeNumber(
                        row.required_amount ||
                        REFERRAL_QUALIFICATION_AMOUNT
                      ).toFixed(2)
                    );

                  const qualified =
                    row.status === "qualified" ||
                    row.status === "rewarded" ||
                    current >= required;

                  return {

                    id:
                      row.id,

                    user_id:
                      row.user_id,

                    full_name:
                      row.full_name,

                    email:
                      maskEmail(
                        row.email
                      ),

                    status:
                      row.status === "rewarded"
                        ? "rewarded"
                        : qualified
                          ? "qualified"
                          : "pending",

                    qualification_amount:
                      current,

                    current_wallet_balance:
                      current,

                    required_amount:
                      required,

                    remaining_amount:
                      Number(
                        Math.max(
                          0,
                          required -
                          current
                        ).toFixed(2)
                      ),

                    reward_amount:
                      Number(
                        safeNumber(
                          row.reward_amount ||
                          REFERRAL_REWARD_AMOUNT
                        ).toFixed(2)
                      ),

                    qualified:
                      qualified,

                    rewarded:
                      row.status ===
                      "rewarded",

                    qualified_at:
                      row.qualified_at,

                    rewarded_at:
                      row.rewarded_at,

                    created_at:
                      row.created_at

                  };

                }
              )

          },
          "Referral list loaded."
        );

      } catch (error) {

        console.error(
          "REFERRAL DOWNLINES ERROR:",
          error?.message ||
          error
        );

        return respondError(
          res,
          500,
          "Unable to load referral list."
        );
      }
    }
  );

  /*
   * Start the automatic referral checker.
   *
   * This happens inside referral.js itself.
   * server.js does NOT need to know whether funding
   * came from admin, Flutterwave, or another method.
   */
  startReferralWatcher();

  return {

    router,

    backfillReferralCodes,

    ensureReferralSchema,

    ensureUserReferralCode,

    generateUniqueReferralCode,

    verifyReferralCode,

    attachReferralToNewUser,

    processReferralFunding,

    getReferralForUser,

    buildReferralLink,

    /*
     * Exported so server.js can manually trigger a check
     * if ever needed, while the automatic watcher still
     * operates independently.
     */
    checkPendingReferrals,

    startReferralWatcher,

    stopReferralWatcher,

    REFERRAL_CODE_LENGTH,

    REFERRAL_QUALIFICATION_AMOUNT,

    REFERRAL_REWARD_AMOUNT

  };
}

module.exports =
  createReferralModule;
