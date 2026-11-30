"use strict";

/*
 * FunSub Admin Session Manager
 *
 * Purpose:
 * - Detect genuine admin activity.
 * - Refresh the Admin JWT before it expires.
 * - Do NOT refresh while the admin is inactive.
 * - Keep working across all admin pages.
 * - Redirect to admin-login.html when the session
 *   is genuinely expired or rejected.
 *
 * Backend endpoint required:
 *
 * POST /api/admin/session/refresh
 *
 * Authorization:
 * Bearer <current admin JWT>
 */

(function () {

  /*
   * ================================
   * CONFIGURATION
   * ================================
   */

  const ADMIN_API_BASE =
    (window.FUNSUB_API_BASE + '/api/admin');

  const ADMIN_TOKEN_KEY =
    "funsup_admin_token";

  const ADMIN_LOGIN_PAGE =
    "admin-login.html";


  /*
   * How often a refresh may happen.
   *
   * Example:
   * If the admin scrolls continuously,
   * we do NOT send hundreds of requests.
   *
   * One refresh is allowed only after
   * this amount of time has passed.
   */
  const MIN_REFRESH_INTERVAL =
    60 * 1000;


  /*
   * Refresh when the current JWT has
   * this much time remaining.
   *
   * Example:
   *
   * Token expires in 30 seconds.
   * Admin is active.
   * Refresh the token.
   */
  const REFRESH_BEFORE_EXPIRY =
    60 * 1000;


  /*
   * Activity debounce window.
   *
   * We use this so a burst of:
   *
   * scroll
   * touch
   * mouse movement
   *
   * does not create multiple refreshes.
   */
  const ACTIVITY_DEBOUNCE =
    1500;


  /*
   * If the browser is hidden, we don't
   * refresh the token from activity.
   */
  let pageHidden =
    document.hidden;


  /*
   * Last time we detected meaningful
   * admin activity.
   */
  let lastActivityAt =
    Date.now();


  /*
   * Last time a token refresh request
   * was successfully completed.
   */
  let lastRefreshAt =
    0;


  /*
   * Prevent several simultaneous
   * refresh requests.
   */
  let refreshInProgress =
    false;


  /*
   * Activity debounce timer.
   */
  let activityTimer =
    null;


  /*
   * ================================
   * TOKEN HELPERS
   * ================================
   */

  function getAdminToken() {

    return (
      localStorage.getItem(
        ADMIN_TOKEN_KEY
      ) || ""
    );

  }


  function saveAdminToken(
    token
  ) {

    if (!token) {
      return false;
    }

    localStorage.setItem(
      ADMIN_TOKEN_KEY,
      token
    );

    return (
      localStorage.getItem(
        ADMIN_TOKEN_KEY
      ) === token
    );

  }


  function removeAdminToken() {

    localStorage.removeItem(
      ADMIN_TOKEN_KEY
    );

  }


  /*
   * ================================
   * JWT DECODER
   * ================================
   *
   * This is only used by the browser
   * to determine approximately when the
   * token is approaching expiration.
   *
   * The backend remains the final
   * authority.
   */

  function decodeJwt(
    token
  ) {

    try {

      const parts =
        String(
          token || ""
        ).split(".");

      if (
        parts.length !== 3
      ) {

        return null;
      }

      let base64 =
        parts[1]
          .replace(
            /-/g,
            "+"
          )
          .replace(
            /_/g,
            "/"
          );

      while (
        base64.length % 4
      ) {

        base64 += "=";

      }

      return JSON.parse(
        atob(base64)
      );

    } catch (_) {

      return null;

    }

  }


  function getTokenExpiryMs(
    token
  ) {

    const payload =
      decodeJwt(
        token
      );

    if (
      !payload ||
      payload.exp ===
        undefined ||
      payload.exp ===
        null
    ) {

      return null;

    }

    const exp =
      Number(
        payload.exp
      );

    if (
      !Number.isFinite(exp) ||
      exp <= 0
    ) {

      return null;

    }

    return (
      exp * 1000
    );

  }


  function getTokenRemainingMs(
    token
  ) {

    const expiry =
      getTokenExpiryMs(
        token
      );

    if (
      expiry === null
    ) {

      return null;

    }

    return (
      expiry -
      Date.now()
    );

  }


  /*
   * ================================
   * LOGOUT
   * ================================
   */

  function logoutAdmin() {

    removeAdminToken();

    localStorage.removeItem(
      "funsup_admin_challenge"
    );

    localStorage.removeItem(
      "funsup_admin_pin"
    );

    localStorage.removeItem(
      "funsup_admin_email"
    );

    sessionStorage.removeItem(
      "funsup_verified_page_pin"
    );

    sessionStorage.removeItem(
      "funsup_action_admin_pin"
    );

    window.location.replace(
      ADMIN_LOGIN_PAGE
    );

  }


  /*
   * ================================
   * REFRESH REQUEST
   * ================================
   */

  async function refreshAdminSession() {

    if (
      refreshInProgress
    ) {

      return false;

    }


    if (
      pageHidden
    ) {

      return false;

    }


    const token =
      getAdminToken();


    if (!token) {

      logoutAdmin();

      return false;

    }


    /*
     * Never keep refreshing forever
     * after an expired token.
     *
     * The backend is authoritative.
     */
    const remaining =
      getTokenRemainingMs(
        token
      );


    /*
     * If the browser can decode the JWT
     * and it is already expired, don't
     * attempt to refresh it.
     */
    if (
      remaining !== null &&
      remaining <= 0
    ) {

      logoutAdmin();

      return false;

    }


    const now =
      Date.now();


    /*
     * Don't refresh too frequently.
     */
    if (
      now -
      lastRefreshAt <
      MIN_REFRESH_INTERVAL
    ) {

      return false;

    }


    /*
     * Don't refresh unless token is
     * getting close to expiration.
     *
     * This prevents unnecessary
     * requests while the token still
     * has plenty of time left.
     */
    if (
      remaining !== null &&
      remaining >
      REFRESH_BEFORE_EXPIRY
    ) {

      return false;

    }


    refreshInProgress =
      true;


    try {

      const response =
        await fetch(
          `${ADMIN_API_BASE}/session/refresh`,
          {
            method:
              "POST",

            headers: {
              Accept:
                "application/json",

              Authorization:
                `Bearer ${token}`
            },

            cache:
              "no-store"
          }
        );


      const data =
        await response
          .json()
          .catch(
            () => ({})
          );


      /*
       * If the backend says the admin
       * session is no longer valid,
       * send the admin to login.
       */
      if (
        response.status === 401 ||
        response.status === 403
      ) {

        logoutAdmin();

        return false;

      }


      if (
        !response.ok ||
        data?.success === false
      ) {

        /*
         * Do not immediately delete a
         * still-valid token because of a
         * temporary network/server error.
         *
         * It can be retried after another
         * genuine activity event.
         */
        return false;

      }


      const newToken =
        data?.token ||
        data?.data?.token ||
        data?.result?.token ||
        data?.data?.data?.token ||
        data?.authentication?.token;


      if (!newToken) {

        return false;

      }


      const saved =
        saveAdminToken(
          newToken
        );


      if (!saved) {

        return false;

      }


      lastRefreshAt =
        Date.now();


      return true;

    } catch (error) {

      /*
       * Network failure should not
       * automatically destroy a valid
       * session.
       */
      console.error(
        "ADMIN SESSION REFRESH ERROR:",
        error
      );

      return false;

    } finally {

      refreshInProgress =
        false;

    }

  }


  /*
   * ================================
   * ACTIVITY HANDLER
   * ================================
   */

  function registerActivity() {

    lastActivityAt =
      Date.now();


    /*
     * Debounce the actual refresh check.
     */
    if (
      activityTimer
    ) {

      clearTimeout(
        activityTimer
      );

    }


    activityTimer =
      setTimeout(
        () => {

          activityTimer =
            null;

          evaluateActivityRefresh();

        },
        ACTIVITY_DEBOUNCE
      );

  }


  /*
   * ================================
   * ACTIVITY → REFRESH DECISION
   * ================================
   */

  function evaluateActivityRefresh() {

    if (
      pageHidden
    ) {

      return;

    }


    const token =
      getAdminToken();


    if (!token) {

      logoutAdmin();

      return;

    }


    /*
     * Require genuine recent activity.
     */
    const inactiveFor =
      Date.now() -
      lastActivityAt;


    /*
     * If there has actually been no
     * recent activity, do nothing.
     */
    if (
      inactiveFor >
      ACTIVITY_DEBOUNCE +
      1000
    ) {

      return;

    }


    const remaining =
      getTokenRemainingMs(
        token
      );


    /*
     * If browser-side JWT parsing shows
     * that the token is already expired,
     * redirect to login.
     */
    if (
      remaining !== null &&
      remaining <= 0
    ) {

      logoutAdmin();

      return;

    }


    /*
     * If the token is approaching expiry,
     * refresh it because the admin is active.
     */
    if (
      remaining === null ||
      remaining <=
        REFRESH_BEFORE_EXPIRY
    ) {

      refreshAdminSession();

    }

  }


  /*
   * ================================
   * ACTIVITY EVENTS
   * ================================
   *
   * These are intentionally broad
   * enough for phone + desktop use.
   */

  const ACTIVITY_EVENTS = [

    "click",

    "scroll",

    "touchstart",

    "touchmove",

    "mousedown",

    "keydown",

    "input",

    "change"

  ];


  ACTIVITY_EVENTS.forEach(
    eventName => {

      document.addEventListener(
        eventName,
        registerActivity,
        {
          passive:
            eventName ===
              "scroll" ||
            eventName ===
              "touchstart" ||
            eventName ===
              "touchmove"
        }
      );

    }
  );


  /*
   * ================================
   * VISIBILITY
   * ================================
   */

  document.addEventListener(
    "visibilitychange",
    () => {

      pageHidden =
        document.hidden;


      if (
        pageHidden
      ) {

        return;

      }


      /*
       * Page became visible again.
       *
       * Treat interaction with the
       * visible page as activity only
       * when the user actually interacts.
       *
       * We do NOT automatically refresh
       * merely because the tab became
       * visible.
       */

      const token =
        getAdminToken();


      if (!token) {

        logoutAdmin();

        return;

      }


      const remaining =
        getTokenRemainingMs(
          token
        );


      if (
        remaining !== null &&
        remaining <= 0
      ) {

        logoutAdmin();

      }

    }
  );


  /*
   * ================================
   * INITIAL SESSION CHECK
   * ================================
   */

  function initialSessionCheck() {

    const token =
      getAdminToken();


    if (!token) {

      logoutAdmin();

      return;

    }


    const remaining =
      getTokenRemainingMs(
        token
      );


    if (
      remaining !== null &&
      remaining <= 0
    ) {

      logoutAdmin();

      return;

    }

  }


  /*
   * ================================
   * EXPORT OPTIONAL GLOBAL API
   * ================================
   *
   * Useful if one of your admin pages
   * wants to manually tell the session
   * manager that an authenticated
   * action just happened.
   */

  window.FunSubAdminSession = {

    getToken:
      getAdminToken,

    refresh:
      refreshAdminSession,

    activity:
      registerActivity,

    logout:
      logoutAdmin

  };


  /*
   * Start.
   */

  initialSessionCheck();


})();