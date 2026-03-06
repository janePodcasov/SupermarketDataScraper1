/**
 * Sainsbury's scraper (Private JSON API).
 * Unlike Morrisons (HTML scraping) and Tesco (Apollo cache extraction),
 * Sainsbury's provides a JSON API endpoint that returns structured product data.
 * This script:
 *  - calls the Sainsbury's product search endpoint with a keyword query;
 *  - parses returned JSON { products: [...] } ;
 *  - maps each product into the app;
 *  - filters and sorts results by "best unit deal";
 */
const BASE = "https://www.sainsburys.co.uk";

/**
 * Normalise "price-like" values into a number (or null if not parseable).
 * This is helpful, because different APIs represent prices differently.
 * Supported formats:
 *  - 1.25 (number);
 *  - "£1.25" (string);
 *  - { price: 1.25 } (object);
 *  - { amount: 1.25 } (object);
 *  - { value: 1.25 };
 * This matters because each store returns slightly different shapes, so this can be standardised.
 */
function pickMoney(v) {
  //slready a number - accept it if it's finite;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  //if it's a string like "£1.25", strip £ and commas and parse to number;
  if (typeof v === "string") {
    const n = Number(v.replace(/[£,\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  //if it's an object, try common money-like fields and recurse (recursion allows nested shapes like { retail_price: { price: 1.25 } });
  if (v && typeof v === "object") {
    return pickMoney(v.price ?? v.amount ?? v.value ?? v.val);
  }
  //unknown type/missing value;
  return null;
}

/**
 * Convert Sainsbury's URLs into absolute URLs.
 * Some APIs return full absolute URLs: "https://..."
 * Some return relative paths: "/shop/gb/groceries/..."
 * This function ensures the final output is always a clickable full URL.
 */
function normalizeUrl(u) {
  if (!u || typeof u !== "string") return "";
  //slready absolute;
  if (u.startsWith("http://") || u.startsWith("https://")) return u;
  //relative path;
  if (u.startsWith("/")) return BASE + u;
  //weird case - partial path without leading slash;
  return `${BASE}/${u}`;
}

/**
 * Sainsbury's often does not provide a clean pack-size field in this endpoint, or the field may be inconsistent.
 * So derive a size string from the product name as a practical fallback:
 *  - "500g", "2L", "1.5l", "750ml";
 *  - "6x1L", "4 x 250ml";
 *  - "6 pack", "12 pk";
 * This is not perfect, but it gives useful info and avoids empty UI cells.
 */
function guessSizeFromName(name) {
  if (!name) return "";
  //try several regex patterns that match common grocery pack formats.
  //pattern 1: "500g", "750ml", "1.5l", "2 litre";
  const m =
    name.match(/(\d+(?:\.\d+)?\s*(?:ml|l|litre|litres|g|kg))\b/i) ||
    //pattern 2: "6x1L", "4 x 250ml";
    name.match(/(\d+\s*x\s*\d+(?:\.\d+)?\s*(?:ml|l|g|kg))\b/i) ||
    //pattern 3: "6 pack", "12 pk";
    name.match(/(\d+\s*pack|\d+\s*pk)\b/i);
  //return a compact form (remove spaces) ("2 litre" → "2litre");
  return m ? m[1].replace(/\s+/g, "") : "";
}

/**
 * Builds the "per 100g" / "per 100ml" style label from the unit price info.
 * In the product object, Sainsbury's often gives unit price as an object - unit_price: { price: 0.75, measure: "g", measure_amount: 100 }.
 * The wanted label should be - "per 100g".
 * If measure_amount is missing, fall back to "per g".
 */
function buildUnitLabel(p) {
  //prefer explicit unit_price.measure_amount and unit_price.measure;
  const amt = p?.unit_price?.measure_amount ?? p?.unit_price?.measureAmount ?? "";
  const unit = p?.unit_price?.measure ?? p?.unit_price?.unit ?? "";
  //best case - both amount and unit is available;
  if (amt && unit) return `per ${amt}${unit}`;
  //fallback - unit exists but amount is missing;
  if (unit) return `per ${unit}`;
  //no unit price label available;
  return "";
}

/**
 * Main entry point called by the server.
 * It calls Sainsbury's internal product API with filter[keyword]=<query>,
 * then maps results into the app.
 */
async function searchSainsburys(query) {
  //Sainsbury's product endpoint;
  const url = `${BASE}/groceries-api/gol-services/product/v1/product`;
  //query string parameters;
  const params = new URLSearchParams({
    "filter[keyword]": query,  //keyword search parameter used by this endpoint;
    "page_number": "1",        //first page;
    "page_size": "50",         //fetch up to 50 results;
  });
  /**
   * Perform the request.
   *  - User-Agent: helps look like a normal browser request;
   *  - Accept: request JSON;
   *  - Accept-Language: consistent UK format;
   *  - Referer and Origin: some endpoints behave better if these are present;
   */
  const res = await fetch(`${url}?${params.toString()}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (PriceScout learning project)",
      "Accept": "application/json",
      "Accept-Language": "en-GB,en;q=0.9",
      "Referer": `${BASE}/`,
      "Origin": BASE,
    },
  });
  //if the API responds with an error status, capture a short portion of the response body to help debugging;
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Sainsbury’s API failed ${res.status}: ${text.slice(0, 200)}`);
  }
  //parse JSON response;
  const data = await res.json();
  //the endpoint returns products under data.products;
  const products = Array.isArray(data?.products) ? data.products : [];
  //map Sainsbury's product objects to the standard PriceScout format;
  const mapped = products.map((p) => {
    //product name/title fields;
    const name = p?.name || p?.title || "";
    /**
     * Retail price which Sainsburys sometimes provides this as:
     *  - retail_price: { price: 1.25, measure: "unit" };
     *  - other;
     * pickMoney is used to handle all common shapes.
     */
    const price = pickMoney(
      p?.retail_price,
      p?.retailPrice,
      p?.retail_price?.price,
      p?.retailPrice?.price,
      p?.price
    );
    /**
     * unit_price: { price: 0.75, measure: "g", measure_amount: 100 }
     * pickMoney allows object/number formats.
     */
    const unitPrice = pickMoney(
      p?.unit_price,
      p?.unitPrice,
      p?.unit_price?.price,
      p?.unitPrice?.price
    );
    //construct "per 100g";
    const unitLabel = buildUnitLabel(p);
    //pack size fallback derived from the product name;
    const size = guessSizeFromName(name);
    //using full_url avoids broken guessed URLs and ensures the link works;
    const productUrl = normalizeUrl(
      p?.full_url || ""
    );
    //return in a format for this app;
    return {
      storeId: "sainsburys",
      store: "Sainsbury’s",
      productName: name,
      size,
      price,
      unitPrice,
      unitLabel,
      url: productUrl,
      lastChecked: new Date().toISOString(),
    };
  });
  /**
   * - filter to only items whose name contains the query (case-insensitive);
   * - sort by best unit deal (fallback to retail price);
   * Best per unit is a fair comparison.
   */
  const q = query.toLowerCase();
  const filtered = mapped.filter((r) => (r.productName || "").toLowerCase().includes(q));
  filtered.sort((a, b) => {
    const aScore = (typeof a.unitPrice === "number") ? a.unitPrice : (a.price ?? Infinity);
    const bScore = (typeof b.unitPrice === "number") ? b.unitPrice : (b.price ?? Infinity);
    return aScore - bScore;
  });
  return filtered;
}

/**
 * Export the function for the server to call.
 */
module.exports = { searchSainsburys };