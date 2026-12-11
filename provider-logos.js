/* FunSub shared provider logo and transaction-direction map.
 * Keep filenames in this file synchronized with images/ and images/providers/.
 * This file is intentionally dependency-free for GitHub Pages.
 */
(function (window) {
  "use strict";

  const ASSETS = Object.freeze({
    mtn: "images/mtn.jpeg",
    airtel: "images/airtel.png",
    glo: "images/glo.png",
    "9mobile": "images/9mobile.png",
    opay: "images/opay.png",
    palmpay: "images/palmpay.png",
    flutterwave: "images/providers/flutterwave.svg",
    manualfunding: "images/providers/manual.svg",
    banktransfer: "images/providers/manual.svg",
    wallet: "images/providers/wallet.svg",
    referral: "images/providers/wallet.svg",
    airtime: "images/providers/airtime.svg",
    data: "images/providers/data.svg",
    electricity: "images/providers/electricity.svg",
    cabletv: "images/providers/cable.svg",
    betting: "images/providers/betting.svg",
    rechargepin: "images/providers/manual.svg",
    transaction: "images/providers/transaction.svg",

    dstv: "images/providers/dstv.svg",
    gotv: "images/providers/gotv.svg",
    startimes: "images/providers/startimes.svg",
    showmax: "images/providers/showmax.svg",

    "1xbet": "images/providers/1xbet.svg",
    bangbet: "images/providers/bangbet.svg",
    bet9ja: "images/providers/bet9ja.svg",
    betking: "images/providers/betking.svg",
    betland: "images/providers/betland.svg",
    betlion: "images/providers/betlion.svg",
    betway: "images/providers/betway.svg",
    cloudbet: "images/providers/cloudbet.svg",
    livescorebet: "images/providers/livescorebet.svg",
    merrybet: "images/providers/merrybet.svg",
    naijabet: "images/providers/naijabet.svg",
    nairabet: "images/providers/nairabet.svg",
    supabet: "images/providers/supabet.svg",
    sportybet: "images/providers/sportybet.svg",

    aba: "images/providers/aba.svg",
    aedc: "images/providers/aedc.png",
    bedc: "images/providers/bedc.png",
    eedc: "images/providers/eedc.png",
    ekedc: "images/providers/ekedc.png",
    ibedc: "images/providers/ibedc.png",
    ikedc: "images/providers/ikedc.png",
    jedc: "images/providers/jedc.png",
    kaedco: "images/providers/kaedco.png",
    kedco: "images/providers/kedco.png",
    phedc: "images/providers/phedc.png",
    yedc: "images/providers/yedc.png"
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
    nairabet: "NairaBet", supabet: "SupaBet", sportybet: "SportyBet",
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
    phedisco: "phedc",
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
    kadunadistribution: "kaedco",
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

  function normalize(value) {
    const key = String(value == null ? "" : value)
      .normalize("NFKD")
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]/g, "");
    if (ALIASES[key]) return ALIASES[key];
    if (key.includes("flutterwave") || key === "flwva" || key.startsWith("flw")) return "flutterwave";
    if (key.startsWith("mtn")) return "mtn";
    if (key.startsWith("airtel")) return "airtel";
    if (key.startsWith("glo")) return "glo";
    if (key.includes("9mobile") || key.includes("ninemobile") || key.includes("etisalat")) return "9mobile";
    if (key.includes("ikeja")) return "ikedc";
    if (key.includes("eko")) return "ekedc";
    if (key.includes("abuja")) return "aedc";
    if (key.includes("portharcourt")) return "phedc";
    if (key.includes("enugu")) return "eedc";
    if (key.includes("benin")) return "bedc";
    if (key.includes("ibadan")) return "ibedc";
    if (key.includes("kaduna")) return "kaedco";
    if (key.includes("kano")) return "kedco";
    if (key.includes("jos")) return "jedc";
    if (key.includes("yola")) return "yedc";
    if (key.includes("aba")) return "aba";
    if (key.includes("dstv")) return "dstv";
    if (key.includes("gotv")) return "gotv";
    if (key.includes("startimes")) return "startimes";
    if (key.includes("showmax")) return "showmax";
    if (key.startsWith("opay")) return "opay";
    if (key.startsWith("palmpay")) return "palmpay";
    const bettingBrands = [
      "1xbet", "bangbet", "bet9ja", "betking", "betland", "betlion", "betway",
      "cloudbet", "livescorebet", "merrybet", "naijabet", "nairabet", "supabet", "sportybet"
    ];
    const bettingBrand = bettingBrands.find(brand => key === brand || key.startsWith(brand));
    if (bettingBrand) return bettingBrand;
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

  function forTransaction(tx) {
    const meta = parseMeta(tx && tx.meta);
    const categoryRaw = tx && (tx.category || meta.serviceType || meta.category) || "";
    const typeRaw = tx && tx.type || "";
    const category = normalize(categoryRaw);
    const type = normalize(typeRaw);
    const combined = category + " " + type;

    if (combined.includes("referralreward") || category === "referral") {
      return resolve("referral");
    }

    const networkMode = /airtime|data|rechargepin|datapin/.test(combined);
    const walletOutflow = /withdraw|cashout|payout|wallettransfer/.test(combined);
    const walletFunding = !walletOutflow && (
      /wallet|deposit|virtualaccount/.test(combined) || (/funding/.test(combined) && !/bet/.test(combined))
    );

    const candidates = networkMode
      ? [
          meta.network, meta.networkName, meta.network_name, meta.networkProvider, meta.network_provider,
          nested(meta, "selectedPlan.meta.network"), nested(meta, "selectedPlan.meta.service_id"),
          nested(meta, "providerResponse.data.network"), nested(meta, "providerResponse.data.service_name"),
          meta.service_id, meta.serviceId, meta.providerLabel, meta.provider_name, meta.providerName
        ]
      : walletFunding
        ? [meta.gateway, meta.gatewayName, meta.gateway_name, meta.payment_gateway, meta.paymentGateway,
           meta.payment_gateway_name, meta.payment_provider, meta.provider, meta.providerName,
           meta.payment_method, meta.paymentMethod, tx && tx.provider, meta.providerLabel]
        : [meta.providerLabel, meta.providerName, meta.provider_name, meta.disco, meta.discoName,
           meta.disco_name, meta.cable_provider, meta.cableProvider, meta.betting_provider,
           meta.bettingProvider, meta.service_id, meta.serviceId, meta.provider, tx && tx.provider,
           nested(meta, "selectedPlan.meta.service_id")];

    let found = null;
    for (const candidate of candidates) {
      if (!candidate) continue;
      const candidateKey = normalize(candidate);
      if (["iacafe", "aicafe", "mysubwallet"].includes(candidateKey)) continue;
      if (ASSETS[candidateKey]) {
        found = resolve(candidate);
        break;
      }
    }

    if (found) return found;

    if (walletFunding && /manual/.test(combined)) return resolve("manualfunding");
    if (walletFunding && /banktransfer/.test(combined)) return resolve("banktransfer");

    if (walletOutflow) return resolve("wallet");

    if (walletFunding) {
      // Wallet funding through the live app defaults to Flutterwave when the
      // transaction record does not explicitly identify another method.
      return resolve("flutterwave");
    }

    if (/electric/.test(combined)) return resolve("electricity");
    if (/cable|dstv|gotv|startimes|showmax/.test(combined)) {
      const cable = candidates.find(value => ASSETS[normalize(value)]);
      return cable ? resolve(cable) : resolve("cabletv");
    }
    if (/bet/.test(combined)) return resolve("betting");
    if (/airtime/.test(combined)) return resolve("airtime");
    if (/data/.test(combined)) return resolve("data");
    if (/wallet/.test(combined)) return resolve("wallet");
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
    isCreditTransaction
  });
})(window);
