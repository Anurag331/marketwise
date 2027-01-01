#!/usr/bin/env node
// market-live.mjs
// Pulls market quotes and Nifty 50 constituents, converts gold and silver to
// rupees, and alerts when BOTH are at or below your low levels.
//
// Needs Node 18 or newer. No packages to install.
//
//   node market-live.mjs                 one check, prints a table, writes data.json
//   node market-live.mjs --watch         check every 15 minutes until you stop it
//   node market-live.mjs --watch --interval=5
//
// Settings are read from environment variables (all optional):
//   GOLD_LOW=127000          gold buy zone, rupees per 10 g
//   SILVER_LOW=155000        silver buy zone, rupees per kg
//   GOLD_PREMIUM_PCT=12       estimated India premium for gold
//   SILVER_PREMIUM_PCT=6      estimated India premium for silver
//   NTFY_TOPIC=your-random-topic       push alert through ntfy.sh (free)
//   TELEGRAM_BOT_TOKEN=...  TELEGRAM_CHAT_ID=...   push alert through Telegram
//
// Data source: Yahoo Finance's unofficial chart endpoint. It has no key and no
// promise of staying up. Gold and silver come from COMEX futures in US dollars,
// converted with the USD/INR rate. Values are India estimates, not live
// MCX or jewellery-shop quotes, and the premium must be calibrated for the
// applicable import duty, GST and local dealer premium.

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const OUNCE_G = 31.1034768;

export const SYMBOLS = {
  nifty: "^NSEI",
  sensex: "^BSESN",
  goldUsd: "GC=F",
  silverUsd: "SI=F",
  brent: "BZ=F",
  usdinr: "USDINR=X",
};

export const NIFTY50_CONSTITUENTS_URL = "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv";

export const NSE_IPO_URLS = {
  current: "https://www.nseindia.com/api/ipo-current-issue",
  upcoming: "https://www.nseindia.com/api/all-upcoming-issues?category=ipo",
};

export function num(v, fallback) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

export function readConfig(env = process.env) {
  return {
    goldLow: num(env.GOLD_LOW, 127000),
    silverLow: num(env.SILVER_LOW, 155000),
    goldPremiumPct: num(env.GOLD_PREMIUM_PCT, 12),
    silverPremiumPct: num(env.SILVER_PREMIUM_PCT, 6),
    ntfyTopic: env.NTFY_TOPIC || "",
    tgToken: env.TELEGRAM_BOT_TOKEN || "",
    tgChat: env.TELEGRAM_CHAT_ID || "",
  };
}

// Pull price, previous close and time out of one Yahoo chart response.
export function parseQuote(json) {
  const r = json?.chart?.result?.[0];
  if (!r || !r.meta) throw new Error("no data in response");
  const price = r.meta.regularMarketPrice;
  if (!Number.isFinite(price)) throw new Error("no price in response");
  const rawCloses = r.indicators?.quote?.[0]?.close || [];
  const closes = rawCloses.filter((x) => Number.isFinite(x));
  const prev = closes.length >= 2 ? closes[closes.length - 2] : r.meta.chartPreviousClose;
  const changePct = Number.isFinite(prev) && prev !== 0 ? ((price - prev) / prev) * 100 : null;
  const timestamps = r.timestamp || [];
  const history = timestamps.flatMap((time, index) => {
    const close = rawCloses[index];
    return Number.isFinite(close) ? [{ time: time * 1000, close }] : [];
  });
  return { price, prev: Number.isFinite(prev) ? prev : null, changePct, time: r.meta.regularMarketTime || null, history };
}

async function fetchQuote(symbol) {
  const url =
    "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(symbol) +
    "?interval=1d&range=1y";
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (market-live script)", Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return parseQuote(await res.json());
}

export function parseConstituentsCsv(csv) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (quoted && char === '"' && csv[i + 1] === '"') { field += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(field.trim()); field = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      row.push(field.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; field = "";
      if (char === "\r" && csv[i + 1] === "\n") i++;
    } else field += char;
  }
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new Error("Nifty constituent CSV is empty");
  const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").toLowerCase());
  const symbolIndex = headers.indexOf("symbol");
  const nameIndex = headers.indexOf("company name");
  const industryIndex = headers.indexOf("industry");
  const seriesIndex = headers.indexOf("series");
  if (symbolIndex < 0 || nameIndex < 0 || industryIndex < 0) throw new Error("Nifty constituent CSV has unexpected columns");
  return rows.slice(1).flatMap((values) => {
    const symbol = values[symbolIndex]?.trim();
    const companyName = values[nameIndex]?.trim();
    const industry = values[industryIndex]?.trim();
    const series = seriesIndex < 0 ? "EQ" : values[seriesIndex]?.trim();
    return symbol && companyName && industry && series === "EQ" ? [{ symbol, companyName, industry }] : [];
  });
}

export async function fetchConstituents(fetchFn = fetch) {
  const res = await fetchFn(NIFTY50_CONSTITUENTS_URL, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; Marketwise/1.0)", Accept: "text/csv,*/*" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error("Nifty constituent feed HTTP " + res.status);
  return parseConstituentsCsv(await res.text());
}

export async function fetchStockQuotes(constituents, quoteFn = fetchQuote, concurrency = 5) {
  const stocks = [];
  const errors = {};
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, constituents.length) }, async () => {
    while (next < constituents.length) {
      const constituent = constituents[next++];
      try {
        const quote = await quoteFn(constituent.symbol + ".NS");
        stocks.push({ ...constituent, quote });
      } catch (error) {
        errors["stock_" + constituent.symbol] = String(error.message || error);
      }
    }
  }));
  return { stocks, errors };
}

export async function fetchIpoIssues(url, fetchFn = fetch) {
  const res = await fetchFn(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
      Accept: "application/json, text/plain, */*",
      Referer: "https://www.nseindia.com/market-data/all-upcoming-issues-ipo",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error("NSE IPO feed HTTP " + res.status);
  const records = await res.json();
  if (!Array.isArray(records)) throw new Error("NSE IPO feed returned an unexpected response");
  return records.flatMap((item) => {
    if (!item || typeof item.companyName !== "string" || !item.companyName.trim()) return [];
    const subscription = Number.parseFloat(item.noOfTime);
    return [{
      companyName: item.companyName.trim(),
      symbol: typeof item.symbol === "string" ? item.symbol : null,
      status: typeof item.status === "string" ? item.status : "Current",
      segment: typeof item.segment === "string" ? item.segment : null,
      issueType: typeof item.issueType === "string" ? item.issueType : null,
      issueStartDate: typeof item.issueStartDate === "string" ? item.issueStartDate : null,
      issueEndDate: typeof item.issueEndDate === "string" ? item.issueEndDate : null,
      issuePrice: typeof item.issuePrice === "string" ? item.issuePrice : null,
      subscription: Number.isFinite(subscription) ? subscription : null,
    }];
  });
}

// Convert a dollar-per-ounce price into rupees per 10 g (gold) or per kg (silver).
export function toInr(usdPerOz, usdinr, premiumPct, grams) {
  return (usdPerOz * usdinr * (grams / OUNCE_G)) * (1 + premiumPct / 100);
}

export function evaluate(gold, silver, cfg) {
  const gIn = gold <= cfg.goldLow;
  const sIn = silver <= cfg.silverLow;
  if (gIn && sIn) return "buy";
  if (gIn || sIn) return "wait";
  return "none";
}

export async function collect(cfg, quoteFn = fetchQuote, constituentFn = fetchConstituents) {
  const out = { fetchedAt: new Date().toISOString(), quotes: {}, ipoIssues: [], errors: {} };
  await Promise.all(
    Object.entries(SYMBOLS).map(async ([key, sym]) => {
      try {
        out.quotes[key] = await quoteFn(sym);
      } catch (e) {
        out.errors[key] = String(e.message || e);
      }
    })
  );
  try {
    const constituents = await constituentFn();
    out.stockUniverse = "NIFTY 50";
    out.stockUniverseFetchedAt = new Date().toISOString();
    const stockResults = await fetchStockQuotes(constituents, quoteFn);
    out.stocks = stockResults.stocks;
    Object.assign(out.errors, stockResults.errors);
  } catch (error) {
    out.stocks = [];
    out.errors.stock_universe = String(error.message || error);
  }
  const ipoResults = await Promise.all(
    Object.entries(NSE_IPO_URLS).map(async ([kind, url]) => {
      try {
        return { kind, issues: await fetchIpoIssues(url) };
      } catch (e) {
        out.errors[`ipo_${kind}`] = String(e.message || e);
        return { kind, issues: [] };
      }
    })
  );
  const seenIpos = new Set();
  out.ipoIssues = ipoResults.flatMap(({ kind, issues }) =>
    issues
      .filter((item) => kind === "upcoming" ? item.status.toLowerCase() === "forthcoming" : item.status.toLowerCase() === "active")
      .filter((item) => {
        const key = `${item.symbol || item.companyName}|${item.issueStartDate || ""}`;
        if (seenIpos.has(key)) return false;
        seenIpos.add(key);
        return true;
      })
  );
  out.ipoFetchedAt = new Date().toISOString();
  const q = out.quotes;
  if (q.goldUsd && q.usdinr) {
    out.goldInrPer10g = toInr(q.goldUsd.price, q.usdinr.price, cfg.goldPremiumPct, 10);
  }
  if (q.silverUsd && q.usdinr) {
    out.silverInrPerKg = toInr(q.silverUsd.price, q.usdinr.price, cfg.silverPremiumPct, 1000);
  }
  if (q.usdinr?.history) {
    const fxByDay = new Map(q.usdinr.history.map((point) => [new Date(point.time).toISOString().slice(0, 10), point.close]));
    for (const [sourceKey, targetKey, grams, premium] of [
      ["goldUsd", "goldHistory", 10, cfg.goldPremiumPct],
      ["silverUsd", "silverHistory", 1000, cfg.silverPremiumPct],
    ]) {
      out[targetKey] = (q[sourceKey]?.history || []).flatMap((point) => {
        const day = new Date(point.time).toISOString().slice(0, 10);
        const fx = fxByDay.get(day);
        return Number.isFinite(fx) ? [{ time: point.time, price: toInr(point.close, fx, premium, grams) }] : [];
      });
    }
  }
  if (out.goldInrPer10g != null && out.silverInrPerKg != null) {
    out.alertState = evaluate(out.goldInrPer10g, out.silverInrPerKg, cfg);
  } else {
    out.alertState = "unknown";
  }
  return out;
}

const fmt = (n, d = 2) =>
  n == null ? "n/a" : Number(n).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (n) => (n == null ? "" : (n >= 0 ? "+" : "") + n.toFixed(2) + "%");

export function render(d, cfg) {
  const q = d.quotes;
  const row = (name, x, unit = "") =>
    name.padEnd(26) + (x ? (fmt(x.price) + unit).padEnd(20) + pct(x.changePct) : "unavailable");
  const lines = [];
  lines.push("Checked " + new Date(d.fetchedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST");
  lines.push(row("Nifty 50", q.nifty));
  lines.push(row("Sensex", q.sensex));
  lines.push(row("Brent crude (USD)", q.brent));
  lines.push(row("USD/INR", q.usdinr));
  lines.push(row("Gold COMEX (USD/oz)", q.goldUsd));
  lines.push(row("Silver COMEX (USD/oz)", q.silverUsd));
  lines.push(
    "Gold in rupees".padEnd(26) +
      (d.goldInrPer10g != null ? "Rs " + fmt(d.goldInrPer10g, 0) + " per 10 g (alert at or below " + fmt(cfg.goldLow, 0) + ")" : "n/a")
  );
  lines.push(
    "Silver in rupees".padEnd(26) +
      (d.silverInrPerKg != null ? "Rs " + fmt(d.silverInrPerKg, 0) + " per kg (alert at or below " + fmt(cfg.silverLow, 0) + ")" : "n/a")
  );
  const label = { buy: "BUY ZONE: gold and silver are both at or below your low levels.", wait: "WAIT: only one metal is at its low level.", none: "NO ALERT: neither metal is at its low level.", unknown: "Could not work out the alert (a price is missing)." };
  lines.push("");
  lines.push(label[d.alertState]);
  const errs = Object.entries(d.errors);
  if (errs.length) lines.push("Errors: " + errs.map(([k, v]) => k + " (" + v + ")").join(", "));
  lines.push("Gold and silver are India estimates: COMEX prices converted to rupees with an import-duty/GST/dealer premium, not live MCX or shop prices.");
  return lines.join("\n");
}

async function notify(text, cfg) {
  const jobs = [];
  if (cfg.ntfyTopic) {
    jobs.push(
      fetch("https://ntfy.sh/" + encodeURIComponent(cfg.ntfyTopic), {
        method: "POST",
        body: text,
        headers: { Title: "Gold and silver buy zone" },
        signal: AbortSignal.timeout(10000),
      })
    );
  }
  if (cfg.tgToken && cfg.tgChat) {
    jobs.push(
      fetch("https://api.telegram.org/bot" + cfg.tgToken + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: cfg.tgChat, text }),
        signal: AbortSignal.timeout(10000),
      })
    );
  }
  const results = await Promise.allSettled(jobs);
  results.forEach((r) => {
    if (r.status === "rejected") console.error("Notification failed:", String(r.reason?.message || r.reason));
    else if (!r.value.ok) console.error("Notification failed: HTTP " + r.value.status);
  });
  if (!jobs.length) process.stdout.write("\x07"); // terminal bell when no push service is set
}

const STATE_FILE = ".alert-state.json";

async function runOnce(cfg) {
  const d = await collect(cfg);
  console.log(render(d, cfg));
  await writeFile("data.json", JSON.stringify(d, null, 2));
  let prev = "";
  try {
    prev = JSON.parse(await readFile(STATE_FILE, "utf8")).state;
  } catch {}
  if (d.alertState === "buy" && prev !== "buy") {
    await notify(
      "Gold Rs " + fmt(d.goldInrPer10g, 0) + " per 10 g and silver Rs " + fmt(d.silverInrPerKg, 0) + " per kg are both at or below your low levels. Buy in parts, not all at once.",
      cfg
    );
  }
  if (d.alertState !== "unknown") await writeFile(STATE_FILE, JSON.stringify({ state: d.alertState }));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log("Usage: node market-live.mjs [--watch] [--interval=MINUTES]\nSee the comments at the top of this file for settings.");
    return;
  }
  const cfg = readConfig();
  const watch = args.includes("--watch");
  const iv = args.find((a) => a.startsWith("--interval="));
  const minutes = Math.max(1, num(iv?.split("=")[1], 15));
  do {
    try {
      await runOnce(cfg);
    } catch (e) {
      console.error("Check failed:", String(e.message || e));
    }
    if (watch) await new Promise((r) => setTimeout(r, minutes * 60000));
  } while (watch);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
