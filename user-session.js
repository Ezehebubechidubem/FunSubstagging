"use strict";

/*
 * FunSub User Session Manager
 *
 * Uses:
 *   funsub_token
 *   funsub_user
 *   funsub_logged_in
 *   funsub_wallet
 *
 * Backend:
 *   POST /api/auth/session/refresh
 */

(function () {

  const API_BASE_URL =
    (window.FUNSUB_API_BASE);

  const USER_TOKEN_KEY =
    "funsub_token";

  const USER_STORAGE_KEY =
    "funsub_user";

  const USER_LOGGED_KEY =
    "funsub_logged_in";

  const USER_WALLET_KEY =
    "funsub_wallet";

  /*
   * Change this to the real filename/path
   * of your user login page.
   */
  const USER_LOGIN_PAGE =
    "login.html";

  /*
   * Refresh only when the token is
   * approaching expiration.
   */
  const REFRESH_BEFORE_EXPIRY =
    60 * 1000;

  /*
   * Never send refresh requests too
   * frequently.
   */
  const MIN_REFRESH_INTERVAL =
    60 * 1000;

  /*
   * Activity debounce.
   */
  const ACTIVITY_DEBOUNCE =
    1500;

  let pageHidden =
    document.hidden;

  let lastActivityAt =
    Date.now();

  let lastRefreshAt =
    0;

  let refreshInProgress =
    false;

  let activityTimer =
    null;


  function getToken() {
    return (
      localStorage.getItem(
        USER_TOKEN_KEY
      ) || ""
    );
  }


  function saveToken(token) {

    if (!token) {
      return false;
    }

    localStorage.setItem(
      USER_TOKEN_KEY,
      token
    );

    return (
      localStorage.getItem(
        USER_TOKEN_KEY
      ) === token
    );
  }


  function decodeJwt(token) {

    try {

      const parts =
        String(token || "").split(".");

      if (
        parts.length !== 3
      ) {
        return null;
      }

      let base64 =
        parts[1]
          .replace(/-/g, "+")
          .replace(/_/g, "/");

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


  function getTokenRemainingMs(token) {

    const payload =
      decodeJwt(token);

    if (
      !payload ||
      payload.exp === undefined ||
      payload.exp === null
    ) {
      return null;
    }

    const exp =
      Number(payload.exp);

    if (
      !Number.isFinite(exp) ||
      exp <= 0
    ) {
      return null;
    }

    return (
      exp * 1000 -
      Date.now()
    );
  }


  function clearUserSession() {

    localStorage.removeItem(
      USER_TOKEN_KEY
    );

    localStorage.removeItem(
      USER_STORAGE_KEY
    );

    localStorage.removeItem(
      USER_LOGGED_KEY
    );

    localStorage.removeItem(
      USER_WALLET_KEY
    );

  }


  function redirectToLogin() {

    clearUserSession();

    window.location.replace(
      USER_LOGIN_PAGE
    );

  }


  async function refreshUserSession() {

    if (
      refreshInProgress ||
      pageHidden
    ) {
      return false;
    }

    const token =
      getToken();

    if (!token) {
      redirectToLogin();
      return false;
    }

    const remaining =
      getTokenRemainingMs(token);

    /*
     * If the browser can see that the
     * token is already expired, login
     * again instead of trying to refresh.
     */
    if (
      remaining !== null &&
      remaining <= 0
    ) {
      redirectToLogin();
      return false;
    }

    /*
     * Do not refresh too often.
     */
    if (
      Date.now() -
      lastRefreshAt <
      MIN_REFRESH_INTERVAL
    ) {
      return false;
    }

    /*
     * Only refresh when the token is
     * getting close to expiry.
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
          `${API_BASE_URL}/api/auth/session/refresh`,
          {
            method: "POST",
            headers: {
              Accept:
                "application/json",
              Authorization:
                `Bearer ${token}`
            },
            cache: "no-store"
          }
        );

      const data =
        await response
          .json()
          .catch(() => ({}));

      /*
       * Current JWT is no longer valid,
       * so the user must log in again.
       */
      if (
        response.status === 401 ||
        response.status === 403
      ) {
        redirectToLogin();
        return false;
      }

      if (
        !response.ok ||
        data?.success === false
      ) {
        /*
         * Temporary server/network problem:
         * don't destroy an otherwise valid
         * session immediately.
         */
        return false;
      }

      const newToken =
        data?.token ||
        data?.data?.token ||
        data?.result?.token ||
        data?.data?.data?.token;

      if (!newToken) {
        return false;
      }

      if (
        !saveToken(newToken)
      ) {
        return false;
      }

      lastRefreshAt =
        Date.now();

      return true;

    } catch (error) {

      console.error(
        "USER SESSION REFRESH ERROR:",
        error
      );

      return false;

    } finally {

      refreshInProgress =
        false;
    }
  }


  function registerActivity() {

    lastActivityAt =
      Date.now();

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

          evaluateActivity();

        },
        ACTIVITY_DEBOUNCE
      );
  }


  function evaluateActivity() {

    if (
      pageHidden
    ) {
      return;
    }

    const token =
      getToken();

    if (!token) {
      redirectToLogin();
      return;
    }

    const inactiveFor =
      Date.now() -
      lastActivityAt;

    if (
      inactiveFor >
      ACTIVITY_DEBOUNCE +
      1000
    ) {
      return;
    }

    const remaining =
      getTokenRemainingMs(token);

    if (
      remaining !== null &&
      remaining <= 0
    ) {
      redirectToLogin();
      return;
    }

    if (
      remaining === null ||
      remaining <=
        REFRESH_BEFORE_EXPIRY
    ) {
      refreshUserSession();
    }
  }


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
            eventName === "scroll" ||
            eventName === "touchstart" ||
            eventName === "touchmove"
        }
      );

    }
  );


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

      const token =
        getToken();

      if (!token) {
        redirectToLogin();
        return;
      }

      const remaining =
        getTokenRemainingMs(token);

      if (
        remaining !== null &&
        remaining <= 0
      ) {
        redirectToLogin();
      }

    }
  );


  /*
   * Initial session check.
   */
  const initialToken =
    getToken();

  if (!initialToken) {
    redirectToLogin();
    return;
  }

  const initialRemaining =
    getTokenRemainingMs(
      initialToken
    );

  if (
    initialRemaining !== null &&
    initialRemaining <= 0
  ) {
    redirectToLogin();
    return;
  }


  /*
   * Optional global API for pages that
   * perform an important authenticated
   * action.
   */
  window.FunSubUserSession = {

    getToken,

    refresh:
      refreshUserSession,

    activity:
      registerActivity,

    logout:
      redirectToLogin
  };

})();