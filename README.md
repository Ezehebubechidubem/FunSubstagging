# FunSub — Single Backend, Two VTU Providers

This package keeps the original FunSub Main backend and PostgreSQL wallet/account system, with MySubWallet added alongside the existing AICAF gateway. The admin provider selector saves a separate selection per service.

## Provider routing

- AICAF and MySubWallet are selected independently for Airtime, Data, Cable TV, Electricity and Betting.
- Plans/options, verification, purchases and requery/status handling use the selected provider.
- Recharge PIN / Data PIN / Exam PIN remain AICAF-only because the supplied MySubWallet adapter does not implement FunSub's existing recharge/ePIN purchase payload.
- The existing `Backend/markup.js` is retained unchanged.

The dashboard announcement slider remains visible when no promo is active. Admin promos can reference either an image URL or a video URL (one media type per promo); the user dashboard renders images or muted looping videos.

## Environment variables

Copy `Backend/.env.example` into your hosting environment. Important values:

- `DATABASE_URL`: the single PostgreSQL database used by all user, wallet, referral and transaction logic.
- `JWT_SECRET`: the one FunSub authentication secret.
- `FUNSUB_BACKEND_URL`: optional public backend URL used when this backend also serves the frontend; for GitHub Pages, configure the same public URL as the GitHub Actions variable described below.
- `IACAFE_BASE_URL`, `IACAFE_API_KEY`, `IACAFE_AUTH_TYPE`: existing AICAF configuration.
- `MYSUBWALLET_BASE_URL`, `MYSUBWALLET_API_KEY`, `MYSUBWALLET_TIMEOUT_MS`: MySubWallet configuration.

All user pages and admin pages read one shared `window.FUNSUB_API_BASE`; neither side has its own backend address. The source `api-config.js` contains no backend host and deliberately fails closed until deployment configuration is supplied.

**For this project when the frontend is hosted on GitHub Pages:** GitHub Pages is a static host and cannot read environment variables stored privately inside a separate Render service. Set the public backend base URL once as the GitHub repository Actions variable `FUNSUB_BACKEND_URL` (Settings → Secrets and variables → Actions → Variables). The included `.github/workflows/deploy-pages.yml` injects that value into the generated `api-config.js` at deployment time; the URL is not hardcoded in the source HTML or JavaScript. Set GitHub Pages to use **GitHub Actions** as its build/deployment source. When the backend URL changes, update that one Actions variable and rerun the workflow.

On the Render backend, set `FRONTEND_URL` to the GitHub Pages origin (or `*` while testing). `FUNSUB_BACKEND_URL` in Render is used only if the backend itself also serves the frontend; it cannot be read directly by a separate GitHub Pages website. This is a browser/static-host limitation, not a FunSub-specific setting. The same backend URL must be used for every frontend page, including admin and user pages.

Do not put AICAF or MySubWallet API keys in frontend files, GitHub, Postman or browser storage.

## Run

From `Backend/`:

```bash
npm install
npm start
```

Node.js 18 or later is required. The provider adapter tests can be run with `npm test`.


## Login page notes

Google, Facebook and X remain visible as presentation placeholders on the login page. They do not start an OAuth flow yet. Tapping one shows an inline note explaining that provider authorization must be configured before that sign-in method can be used.

The user login page, registration page, admin login page and all protected user/admin pages consume the same `window.FUNSUB_API_BASE` value from `api-config.js`. No individual page contains a separate backend URL.
