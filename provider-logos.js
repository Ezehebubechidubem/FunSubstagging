/* FunSub shared provider logo and transaction-direction map.
 * Keep filenames in this file synchronized with images/ and images/providers/.
 * This file is intentionally dependency-free for GitHub Pages.
 */
(function (window) {
  "use strict";

  const ASSET_VERSION = "20261211-direct-provider-assets-3";
  const asset = (path) => `${path}?v=${ASSET_VERSION}`;
  const ASSETS = Object.freeze({
    mtn: asset("images/mtn.jpeg"),
    airtel: asset("images/airtel.png"),
    glo: asset("images/glo.png"),
    "9mobile": asset("images/9mobile.png"),
    opay: asset("images/opay.png"),
    palmpay: asset("images/palmpay.png"),
    flutterwave: asset("images/providers/flutterwave.png"),
    manualfunding: asset("images/providers/manual.svg"),
    banktransfer: asset("images/providers/manual.svg"),
    wallet: asset("images/providers/wallet.svg"),
    referral: asset("images/providers/wallet.svg"),
    airtime: asset("images/providers/airtime.svg"),
    data: asset("images/providers/data.svg"),
    electricity: asset("images/providers/electricity.svg"),
    cabletv: asset("images/providers/cable.svg"),
    betting: asset("images/providers/betting.svg"),
    rechargepin: asset("images/providers/manual.svg"),
    transaction: asset("images/providers/transaction.svg"),

    dstv: asset("images/providers/dstv.png"),
    gotv: asset("images/providers/gotv.png"),
    startimes: asset("images/providers/startimes.png"),
    showmax: asset("images/providers/showmax.png"),

    "1xbet": "images/providers/1xbet.png",
    bangbet: asset("images/providers/bangbet.png"),
    bet9ja: asset("images/providers/bet9ja.png"),
    betking: asset("images/providers/betking.png"),
    // These provider names are recognized, but the original repository did not
    // contain authentic artwork for them. Use the neutral betting category mark
    // instead of showing a fabricated provider logo.
    betland: "images/providers/betting.svg",
    betlion: "images/providers/betting.svg",
    betway: asset("images/providers/betway.png"),
    cloudbet: asset("images/providers/cloudbet.png"),
    livescorebet: asset("images/providers/livescorebet.png"),
    merrybet: asset("images/providers/merrybet.png"),
    naijabet: "images/providers/betting.svg",
    nairabet: asset("images/providers/nairabet.png"),
    supabet: "images/providers/betting.svg",
    sportybet: asset("images/providers/sportybet.png"),
    msport: asset("images/providers/msport.png"),

    aba: "images/providers/aba.svg",
    aedc: asset("images/providers/aedc.png"),
    bedc: asset("images/providers/bedc.png"),
    eedc: asset("images/providers/eedc.png"),
    ekedc: asset("images/providers/ekedc.png"),
    ibedc: asset("images/providers/ibedc.png"),
    ikedc: asset("images/providers/ikedc.png"),
    jedc: asset("images/providers/jedc.png"),
    kaedco: asset("images/providers/kaedco.png"),
    kedco: asset("images/providers/kedco.png"),
    phedc: asset("images/providers/phedc.png"),
    yedc: asset("images/providers/yedc.png")
  });

  const LABELS = Object.freeze({
    mtn: "MTN", airtel: "Airtel", glo: "Glo", "9mobile": "9mobile",
    opay: "OPay", palmpay: "PalmPay", flutterwave: "Flutterwave",
    manualfunding: "Manual Funding", banktransfer: "Bank Transfer",
    wallet: "Wallet", referral: "Referral Reward", airtime: "Airtime",
    data: "Data", electricity: "Electricity", cabletv: "Cable TV",
    betting: "Betting", rechargepin: "Recharge PIN", transaction: "Transaction",
    dstv: "DStv", gotv: "GOtv", startimes: "StarTimes", showmax: "Showmax",
    "1xbet": "1xBet", bangbet: "BangBet", bet9ja: "Bet9ja", betking: "BetKing",
    betland: "BetLand", betlion: "BetLion", betway: "BetWay", cloudbet: "CloudBet",
    livescorebet: "LiveScoreBet", merrybet: "MerryBet", naijabet: "NaijaBet",
    nairabet: "NairaBet", supabet: "SupaBet", sportybet: "SportyBet", msport: "M SPORT",
    aba: "Aba Power", aedc: "AEDC", bedc: "BEDC", eedc: "EEDC", ekedc: "EKEDC",
    ibedc: "IBEDC", ikedc: "Ikeja Electric", jedc: "JED", kaedco: "KAEDCO",
    kedco: "KEDCO", phedc: "PHED", yedc: "YEDC"
  });

  const ALIASES = Object.freeze({
    etisalat: "9mobile",
    ninemobile: "9mobile",
    flutterwavev3: "flutterwave",
    flutterwavev4: "flutterwave",
    flutterwavegateway: "flutterwave",
    flutterwavevirtualaccount: "flutterwave",
    flutterwavevirtualaccountfunding: "flutterwave",
    flutterwavewalletfunding: "flutterwave",
    flutterwavefunding: "flutterwave",
    flw: "flutterwave",
    flwv3: "flutterwave",
    flwv4: "flutterwave",
    manual: "manualfunding",
    manualfund: "manualfunding",
    fundingmanual: "manualfunding",
    transfer: "banktransfer",
    walletfunding: "flutterwave",
    walletfund: "flutterwave",
    walletdeposit: "flutterwave",
    msport: "msport",
    mobilesport: "msport",
    msports: "msport",
    mobilesport: "msport",
    msports: "msport",
    virtualaccount: "flutterwave",
    dstvng: "dstv",
    gotvng: "gotv",
    ikeja: "ikedc",
    ikejaelectric: "ikedc",
    ikejaelectricity: "ikedc",
    lagosikeja: "ikedc",
    eko: "ekedc",
    ekoelectric: "ekedc",
    ekoelectricity: "ekedc",
    abuja: "aedc",
    abujaelectric: "aedc",
    abujaelectricity: "aedc",
    kano: "kedco",
    kanoelectric: "kedco",
    kanoelectricity: "kedco",
    phed: "phedc",
    ph: "phedc",
    portharcourt: "phedc",
    portharcourtelectric: "phedc",
    portharcourtelectricity: "phedc",
    enugu: "eedc",
    enuguelectric: "eedc",
    enuguelectricity: "eedc",
    benin: "bedc",
    beninelectric: "bedc",
    beninelectricity: "bedc",
    ibadan: "ibedc",
    ibadanelectric: "ibedc",
    ibadanelectricity: "ibedc",
    kaduna: "kaedco",
    kadunaelectric: "kaedco",
    kadunaelectricity: "kaedco",
    jos: "jedc",
    jed: "jedc",
    joselectric: "jedc",
    yola: "yedc",
    yolaelectric: "yedc",
    yolaelectricity: "yedc",
    abapower: "aba",
    abaelectric: "aba",
    "aba-electric": "aba"
  });

  const BETTING_BRANDS = Object.freeze([
    "livescorebet", "sportybet", "merrybet", "cloudbet", "nairabet",
    "naijabet", "betking", "betland", "betlion", "bet9ja", "bangbet",
    "betway", "supabet", "msport", "1xbet"
  ]);

  const ELECTRICITY_BRANDS = Object.freeze([
    "ikedc", "ekedc", "aedc", "bedc", "eedc", "ibedc", "jedc",
    "kaedco", "kedco", "phedc", "yedc", "aba"
  ]);

  function normalize(value) {
    const key = String(value == null ? "" : value)
      .normalize("NFKD")
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]/g, "");

    if (!key) return "";
    if (ALIASES[key]) return ALIASES[key];

    if (key.includes("flutterwave") || key === "flwva" || key.startsWith("flw")) return "flutterwave";
    if (key.includes("ninemobile") || key.includes("9mobile") || key.includes("etisalat")) return "9mobile";
    if (key.includes("airtel")) return "airtel";
    if (key.includes("mtn")) return "mtn";
    if (key.includes("glo")) return "glo";

    if (key.includes("dstv")) return "dstv";
    if (key.includes("gotv")) return "gotv";
    if (key.includes("startimes")) return "startimes";
    if (key.includes("showmax")) return "showmax";

    if (key.startsWith("opay")) return "opay";
    if (key.startsWith("palmpay")) return "palmpay";

    const bettingBrand = BETTING_BRANDS.find((brand) => key.includes(brand));
    if (bettingBrand) return bettingBrand;

    const electricityBrand = ELECTRICITY_BRANDS.find((brand) => key.includes(brand));
    if (electricityBrand) return electricityBrand;

    if (key.includes("ikeja")) return "ikedc";
    if (key.includes("eko")) return "ekedc";
    if (key.includes("abuja")) return "aedc";
    if (key.includes("portharcourt") || key === "ph") return "phedc";
    if (key.includes("enugu")) return "eedc";
    if (key.includes("benin")) return "bedc";
    if (key.includes("ibadan")) return "ibedc";
    if (key.includes("kaduna")) return "kaedco";
    if (key.includes("kano")) return "kedco";
    if (key.includes("jos")) return "jedc";
    if (key.includes("yola")) return "yedc";
    if (key.includes("aba")) return "aba";

    return key;
  }

  function resolve(value, fallbackCategory) {
    const key = normalize(value);
    if (ASSETS[key]) {
      return { key, label: LABELS[key] || String(value || key), logo: ASSETS[key] };
    }
    const fallbackKey = normalize(fallbackCategory);
    if (ASSETS[fallbackKey]) {
      return { key: fallbackKey, label: LABELS[fallbackKey] || String(fallbackCategory), logo: ASSETS[fallbackKey] };
    }
    return { key: "transaction", label: String(value || "Transaction"), logo: ASSETS.transaction };
  }

  function parseMeta(value) {
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
    if (typeof value !== "string") return {};
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function nested(obj, path) {
    return path.split(".").reduce((current, key) => current && current[key], obj) || "";
  }

  function textValues(values) {
    return values.flat(Infinity).filter((value) => value !== undefined && value !== null && value !== "");
  }

  function isNetworkTransaction(tx) {
    const meta = parseMeta(tx && tx.meta);
    const text = [
      tx && tx.category, tx && tx.type, tx && tx.description,
      meta.serviceType, meta.service_type, meta.category, meta.serviceName
    ].filter(Boolean).join(" ").toLowerCase().replace(/[^a-z0-9]/g, "");
    return /airtime|data|rechargepin|datapin/.test(text);
  }

  function forTransaction(tx) {
    const meta = parseMeta(tx && tx.meta);
    const selectedPlan = meta.selectedPlan && typeof meta.selectedPlan === "object" ? meta.selectedPlan : {};
    const selectedPlanMeta = selectedPlan.meta && typeof selectedPlan.meta === "object" ? selectedPlan.meta : {};
    const providerResponse = meta.providerResponse && typeof meta.providerResponse === "object" ? meta.providerResponse : {};
    const providerData = providerResponse.data && typeof providerResponse.data === "object" ? providerResponse.data : {};

    const categoryRaw = tx && (tx.category || meta.serviceType || meta.service_type || meta.category) || "";
    const typeRaw = tx && tx.type || "";
    const description = tx && tx.description || "";
    const combinedRaw = [categoryRaw, typeRaw, description, meta.serviceName, meta.service_name].filter(Boolean).join(" ");
    // Keep service/category detection separate from provider-name normalization.
    // normalize("Airtime purchase MTN") correctly resolves MTN as a provider,
    // but must not erase the Airtime service context.
    const contextKey = combinedRaw.toLowerCase().replace(/[^a-z0-9]/g, "");
    const combined = normalize(combinedRaw);

    if (contextKey.includes("referralreward") || normalize(categoryRaw) === "referral") {
      return resolve("referral");
    }

    const networkMode = /airtime|data|rechargepin|datapin/.test(contextKey);
    const walletOutflow = /withdraw|cashout|payout|wallettransfer/.test(contextKey);
    const walletFunding = !walletOutflow && (
      /wallet|deposit|virtualaccount/.test(contextKey) || (/funding/.test(contextKey) && !/bet/.test(contextKey))
    );

    const networkCandidates = [
      meta.network, meta.networkName, meta.network_name, meta.networkProvider, meta.network_provider,
      meta.service_id, meta.serviceId, meta.network_id, meta.networkId,
      selectedPlan.network, selectedPlan.service_id, selectedPlanMeta.network, selectedPlanMeta.service_id,
      providerData.network, providerData.service_name, providerData.service_id,
      meta.providerLabel, meta.provider_label, meta.provider_name, meta.providerName,
      description
    ];

    const fundingCandidates = [
      meta.gateway, meta.gatewayName, meta.gateway_name, meta.payment_gateway, meta.paymentGateway,
      meta.payment_gateway_name, meta.payment_provider, meta.provider, meta.providerName,
      tx && tx.provider, meta.providerLabel, description
    ];

    const serviceCandidates = [
      meta.providerLabel, meta.provider_label, meta.providerName, meta.provider_name,
      meta.disco, meta.discoName, meta.disco_name, meta.cable_provider, meta.cableProvider,
      meta.betting_provider, meta.bettingProvider, meta.platform, meta.platformName,
      meta.platform_name, meta.biller, meta.billerName, meta.biller_name,
      meta.productProvider, meta.product_provider, meta.service_id, meta.serviceId,
      selectedPlan.provider, selectedPlan.service_id, selectedPlan.name,
      selectedPlanMeta.service_id, selectedPlanMeta.provider,
      providerData.service_name, providerData.service_id, tx && tx.provider,
      description
    ];

    const candidates = networkMode ? networkCandidates : (walletFunding ? fundingCandidates : serviceCandidates);

    for (const candidate of textValues(candidates)) {
      const candidateKey = normalize(candidate);
      if (!candidateKey || ["iacafe", "aicafe", "mysubwallet"].includes(candidateKey)) continue;
      if (ASSETS[candidateKey]) return resolve(candidate);
    }

    // Provider names sometimes live only in the description on older records.
    // Search the combined transaction text as a final recovery path.
    const combinedCandidates = networkMode
      ? ["mtn", "glo", "airtel", "9mobile"]
      : (walletFunding ? ["flutterwave", "manualfunding", "banktransfer"] : [
          ...BETTING_BRANDS, "dstv", "gotv", "startimes", "showmax", ...ELECTRICITY_BRANDS
        ]);
    const matched = combinedCandidates.find((key) => contextKey.includes(key));
    if (matched && ASSETS[matched]) return resolve(matched);

    if (walletFunding) {
      if (/manual/.test(combined)) return resolve("manualfunding");
      if (/banktransfer/.test(combined)) return resolve("banktransfer");
      return resolve("flutterwave");
    }

    if (/electric/.test(contextKey)) return resolve("electricity");
    if (/cable|dstv|gotv|startimes|showmax/.test(contextKey)) return resolve("cabletv");
    if (/bet/.test(contextKey)) return resolve("betting");
    if (/airtime/.test(contextKey)) return resolve("airtime");
    if (/data/.test(contextKey)) return resolve("data");
    if (/wallet/.test(contextKey)) return resolve("wallet");
    return resolve("transaction");
  }

  function isCreditTransaction(tx) {
    const meta = parseMeta(tx && tx.meta);
    const category = normalize(tx && (tx.category || meta.category || meta.serviceType) || "");
    const type = normalize(tx && tx.type || "");
    const status = normalize(tx && tx.status || meta.status || "");
    const combined = category + " " + type;
    const amount = Number(tx && tx.amount);

    if (["reversed", "reverse", "refunded", "refund"].includes(status) || status.includes("revers") || status.includes("refund")) return true;
    if (/referralreward|walletfunding|walletfund|walletdeposit|wallettopup|deposit|topup|funding|credit|cashback|refund|reversal|reward/.test(combined)) return true;
    if (/airtime|data|cable|betting|electricity|purchase|withdraw|wallettransfer|cashout|payout|debit|rechargepin/.test(combined)) return false;
    if (Number.isFinite(amount) && amount < 0) return false;
    if (category === "wallet" || category === "walletfunding") return true;
    return false;
  }

  window.FUNSUB_PROVIDER_LOGOS = Object.freeze({
    assets: ASSETS,
    labels: LABELS,
    normalize,
    resolve,
    forTransaction,
    isCreditTransaction,
    isNetworkTransaction
  });
})(window);
