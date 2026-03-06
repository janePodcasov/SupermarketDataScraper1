/**
 * Tesco scraper (Apollo cache extraction).
 * Tesco's grocery search page often does not embed all product data in plain HTML.
 * However, it does embed a large JSON.
 * Inside that JSON, Tesco includes data used by their frontend MFEs ("micro frontends"), including an Apollo GraphQL cache.
 * This script:
 *  - fetches the HTML;
 *  - locates the JSON;
 *  - finds apolloCache inside it;
 *  - finds the "search(query=...)" results inside ROOT_QUERY;
 *  - resolves product references ("__ref") into actual product objects;
 */
const cheerio = require("cheerio");

/**
 * Base domain for Tesco product links.
 */
const BASE = "https://www.tesco.com";

/**
 * Parse JSON safely:
 *  - return object if valid;
 *  - return null if invalid (instead of throwing);
 * This keeps the scraper from crashing if Tesco changes format slightly.
 */
function safeJsonParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

/**
 * Tesco sometimes provides numeric values.
 * This helper ensures only finite numbers are accepted, otherwise - return null.
 */
function moneyToNumber(n) {
  return (typeof n === "number" && Number.isFinite(n)) ? n : null;
}

/**
 * Tesco's Apollo data usually includes title but may not include a clean pack size field.
 * So "guess" size by extracting typical patterns from the title - "750ml", "2 Litre", "400g", "1.13L", etc.
 * This is a useful fallback for display and comparisons.
 */
function guessSizeFromTitle(title) {
  if (!title) return "";
  //number + optional decimals + unit words;
  const m = title.match(/(\d+(?:\.\d+)?\s*(?:ml|l|litre|litres|g|kg))\b/i);
  //remove spaces for clean "750ml" style output;
  if (m) return m[1].replace(/\s+/g, "");
  return "";
}

/**
 * Tesco embeds a JSON in <script type="application/discover+json"> ... </script>
 * It contains many nested objects.
 * Somewhere inside, there is usually props.apolloCache = { ... }
 * Don't assume an exact path. Instead, do a generic deep scan of the object tree until cur.props.apolloCache is found.
 * This makes the app resilient to changes in Tesco's page structure.
 */
function findApolloCacheFromDiscoverJson(discoverJsonText) {
  const obj = safeJsonParse(discoverJsonText);
  if (!obj) return null;
  const stack = [obj];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    //Tesco MFE objects commonly store the Apollo cache here;
    if (cur.props && cur.props.apolloCache && typeof cur.props.apolloCache === "object") {
      return cur.props.apolloCache;
    }
    //continue scanning all nested objects/arrays;
    for (const v of Object.values(cur)) {
      if (v && typeof v === "object") stack.push(v);
    }
  }
  //not found;
  return null;
}

/**
 * apolloCache.ROOT_QUERY contains entries for queries that have run.
 * Keys look like: search({...,"query":"milk",...})
 *  - find which ROOT_QUERY key matches the current query string;
 *  - extract results array;
 *  - map results → node.__ref strings;
 * The __ref strings are Apollo's way of referencing objects by ID (like "ProductType:254656399").
 */
function extractSearchRefs(apolloCache, query) {
  const root = apolloCache.ROOT_QUERY;
  if (!root || typeof root !== "object") return [];
  //search for the key containing the exact query string;
  const needle = `"query":"${query}"`;
  //find a ROOT_QUERY key that starts with "search(" and contains the needle `"query":"milk"` ;
  const searchKey = Object.keys(root).find(
    k => k.startsWith("search(") && k.includes(needle)
  );
  if (!searchKey) return [];
  const searchObj = root[searchKey];
  //searchObj.results = [ { node: { __ref: "ProductType:..." } }, ... ] ;
  const results = searchObj?.results;
  if (!Array.isArray(results)) return [];
  //return only the __ref strings;
  return results
    .map(r => r?.node?.__ref)
    .filter(Boolean);
}

/**
 * Convert an Apollo reference (like "ProductType:123") into this app's standard result object.
 * Apollo cache stores objects in a flat map: apolloCache["ProductType:123"] = { title, price, tpnc, ... } ;
 */
function productFromRef(apolloCache, ref) {
  const p = apolloCache[ref];
  if (!p) return null;
  //product title/name;
  const title = p.title || "";
  /**
   * Price fields are nested like:
   * - p.price.actual;
   * - p.price.unitPrice;
   * - p.price.unitOfMeasure ("100g", "litre", "each");
   */
  const price = moneyToNumber(p?.price?.actual);
  const unitPrice = moneyToNumber(p?.price?.unitPrice);
  const unitOfMeasure = p?.price?.unitOfMeasure || "";
  /**
   * Tesco product page URL: https://www.tesco.com/groceries/en-GB/products/<tpnc>
   * tpnc is Tesco's product number used in their groceries URLs.
   * If tpnc is missing, try p.id as a backup.
   */
  const id = p.tpnc || p.id;
  const url = id ? `${BASE}/groceries/en-GB/products/${id}` : "";
  //convert into the common result schema used by the UI;
  return {
    storeId: "tesco",
    store: "Tesco",
    productName: title,
    size: guessSizeFromTitle(title),
    price,
    unitPrice,
    //if there is a unitPrice and a unitOfMeasure, show "per litre"/"per 100g";
    unitLabel: unitPrice != null && unitOfMeasure ? `per ${unitOfMeasure}` : "",
    url,
    lastChecked: new Date().toISOString(),
  };
}

/**
 * Main entry point called by the server.
 *  - fetch Tesco search page HTML;
 *  - extract JSON;
 *  - extract Apollo cache from that JSON;
 *  - find product refs for the query;
 *  - resolve refs into product objects;
 *  - sort by best unit price (fallback to price);
 */
async function searchTesco(query) {
  //Tesco search URL;
  const url =
    `${BASE}/groceries/en-GB/search?query=${encodeURIComponent(query)}&inputType=free%20text`;
  const res = await fetch(url, {
    headers: {
      //use a browser-like UA so Tesco is less likely to block;
      "User-Agent": "Mozilla/5.0 (PriceScout learning project)",
      "Accept-Language": "en-GB,en;q=0.9",
    }
  });
  if (!res.ok) throw new Error(`Tesco fetch failed ${res.status}`);
  const html = await res.text();
  const $ = cheerio.load(html);
  /**
   * Tesco embed bit: <script type="application/discover+json"> ... </script>
   * Grab the first one. If Tesco adds multiple, might need scanning logic, but in practice the first is enough.
   */
  const discover = $('script[type="application/discover+json"]').first().text();
  if (!discover) return [];
  //find the Apollo cache object inside the JSON;
  const apolloCache = findApolloCacheFromDiscoverJson(discover);
  if (!apolloCache) return [];
  //extract product refs for this query string;
  const refs = extractSearchRefs(apolloCache, query);
  //convert refs into the product objects;
  const products = refs
    .map(ref => productFromRef(apolloCache, ref))
    .filter(Boolean);
  /**
   * Sort by best "deal score".
   * Prefer unit price for fair comparisons across different sizes.
   * Fall back to retail price if unit price missing.
   */
  products.sort((a, b) => {
    const aScore = (typeof a.unitPrice === "number") ? a.unitPrice : (a.price ?? Infinity);
    const bScore = (typeof b.unitPrice === "number") ? b.unitPrice : (b.price ?? Infinity);
    return aScore - bScore;
  });
  //return top 50;
  return products.slice(0, 50);
}

/**
 * Export the function for the server to call.
 */
module.exports = { searchTesco };