const fs = require("fs");
const path = require("path");

const BASE = "https://groceries.asda.com";
const API = `${BASE}/api/items/search`;

function pickFirst(...vals) {
  for (const v of vals) {
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return "";
}

function pickMoney(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[£,\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  if (v && typeof v === "object") {
    return pickMoney(v.price ?? v.amount ?? v.value ?? v.val);
  }
  return null;
}

function normalizeUrl(u) {
  if (!u || typeof u !== "string") return "";
  if (u.startsWith("http://") || u.startsWith("https://")) return u;
  if (u.startsWith("/")) return BASE + u;
  return `${BASE}/${u}`;
}

function guessSizeFromName(name) {
  if (!name) return "";
  const m =
    name.match(/(\d+(?:\.\d+)?\s*(?:ml|l|litre|litres|g|kg))\b/i) ||
    name.match(/(\d+\s*x\s*\d+(?:\.\d+)?\s*(?:ml|l|g|kg))\b/i) ||
    name.match(/(\d+\s*pack|\d+\s*pk)\b/i);
  return m ? m[1].replace(/\s+/g, "") : "";
}

function buildUnitLabel(item) {
  const uomAmount = pickFirst(
    item?.pricePerUom?.uomAmount,
    item?.price_per_uom?.uomAmount,
    item?.unitPrice?.measure_amount,
    item?.unit_price?.measure_amount,
    ""
  );
  const uom = pickFirst(
    item?.pricePerUom?.uom,
    item?.price_per_uom?.uom,
    item?.unitPrice?.measure,
    item?.unit_price?.measure,
    item?.uom,
    item?.uom_name,
    ""
  );
  const ready = pickFirst(item?.pricePerUnit, item?.price_per_unit, item?.ppu, "");
  if (ready) { }
  if (uomAmount && uom) return `per ${uomAmount}${uom}`;
  if (uom) return `per ${uom}`;
  return "";
}

async function searchAsda(query) {
  const url = `${API}?keyword=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (PriceScout learning project)",
      "Accept": "application/json",
      "Accept-Language": "en-GB,en;q=0.9",
      "Referer": `${BASE}/search/${encodeURIComponent(query)}`,
      "Origin": BASE,
    },
  });
  const text = await res.text();
  if (!res.ok) {
    const dbg = path.join(__dirname, `asda-debug-${Date.now()}.txt`);
    fs.writeFileSync(dbg, `STATUS:${res.status}\nURL:${url}\n\n${text.slice(0, 5000)}`, "utf8");
    throw new Error(`ASDA API failed ${res.status} (saved ${path.basename(dbg)})`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const dbg = path.join(__dirname, `asda-debug-${Date.now()}.html`);
    fs.writeFileSync(dbg, text, "utf8");
    throw new Error(`ASDA returned non-JSON (saved ${path.basename(dbg)})`);
  }
  const items =
    data?.items ||
    data?.results ||
    data?.searchResults ||
    data?.data?.items ||
    data?.data?.results ||
    [];
  if (Array.isArray(items) && items[0]) {
    const samplePath = path.join(__dirname, "asda-item-sample.json");
    if (!fs.existsSync(samplePath)) {
      fs.writeFileSync(samplePath, JSON.stringify(items[0], null, 2), "utf8");
      console.log("Wrote server/stores/asda-item-sample.json (first ASDA item)");
    }
  }
  const mapped = (Array.isArray(items) ? items : []).map((item) => {
    const name = pickFirst(item?.name, item?.title, item?.productName);
    const price = pickMoney(
      item?.price,
      item?.retail_price,
      item?.retailPrice,
      item?.pricing?.price,
      item?.price?.price
    );
    const unitPrice = pickMoney(
      item?.pricePerUom?.price,
      item?.price_per_uom?.price,
      item?.unitPrice?.price,
      item?.unit_price?.price
    );
    const unitLabel = buildUnitLabel(item);
    const size = pickFirst(
      item?.size,
      item?.packSize,
      item?.unitDescription,
      item?.unit_description,
      ""
    ) || guessSizeFromName(name);
    const productUrl = normalizeUrl(
      item?.url ||
      item?.productUrl ||
      item?.product_url ||
      item?.full_url ||
      item?.link ||
      item?.href ||
      item?.seoUrl ||
      item?.seo_url ||
      ""
    );
    return {
      storeId: "asda",
      store: "ASDA",
      productName: name,
      size,
      price,
      unitPrice,
      unitLabel,
      url: productUrl,
      lastChecked: new Date().toISOString(),
    };
  });
  const q = query.toLowerCase();
  const filtered = mapped.filter((r) => (r.productName || "").toLowerCase().includes(q));
  filtered.sort((a, b) => {
    const aScore = (typeof a.unitPrice === "number") ? a.unitPrice : (a.price ?? Infinity);
    const bScore = (typeof b.unitPrice === "number") ? b.unitPrice : (b.price ?? Infinity);
    return aScore - bScore;
  });
  return filtered;
}

module.exports = { searchAsda };