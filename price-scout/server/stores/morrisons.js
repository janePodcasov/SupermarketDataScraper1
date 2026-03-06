/**
 * Morrisons scraper.
 * Morrisons search results are rendered as normal HTML on the server (at least for the parts needed for this scraper):
 *  - fetch the search page HTML;
 *  - parse it with cheerio;
 *  - extract product links, names, prices, sizes, and unit prices;
 */
const cheerio = require("cheerio");

/**
 * Base domain for Morrisons groceries site.
 * Used to build full absolute URLs from relative links.
 */
const BASE = "https://groceries.morrisons.com";

/**
 * Convert the URL into an absolute URL, so it can work anywhere (Electron, browser, etc).
 */
function absUrl(href) {
  if (!href) return "";                     // if missing href;
  if (href.startsWith("http")) return href; // if already absolute;
  return BASE + href;                       // convert relative to absolute;
}

/**
 * Extract the retail price from text on a product card.
 * Morrisons card text often contains strings like "Price£1.65" or "Price£1.40 Previous price£2.00".
 * Look specifically for "Price £<number>" and return it as a number.
 */
function parsePriceFromText(text) {
  // Price\s*£\s* → the literal word "Price" followed by optional spaces, then the £ symbol and optional spaces;
  // ([0-9]+(...)) → capture the numeric portion, allowing optional decimals;
  const m = text.match(/Price\s*£\s*([0-9]+(?:\.[0-9]{1,2})?)/i);
  //if match found, return numeric value, else null meaning "not found";
  return m ? Number(m[1]) : null;
}

/**
 * Extract:
 *  - size string ("2.272L", "6 x 1L", "4 per pack");
 *  - unit price (0.73);
 *  - unit label ("per litre", "per item");
 * Morrisons frequently formats this like "2.272L(£0.73 per litre)", or "6 x 1L(£1.03 per litre)", or "4 per pack(£0.58 per item)".
 * "<SIZE>(£<UNIT_PRICE> per <UNIT_LABEL>)"
 */
function parseSizeUnitFromText(text) {
  // ([0-9][^()]*) → capture the size starting with a digit and continuing until parentheses are hit (so "(£.. per ..)" is not included);
  // \( ... \) → match the parentheses part;
  // £([0-9]+(\.[0-9]{1,2})?) → capture unit price number;
  // per\s*([^)]+) → capture everything after "per" up until ")";
  const m = text.match(/([0-9][^()]*)\(\s*£\s*([0-9]+(?:\.[0-9]{1,2})?)\s*per\s*([^)]+)\)/i);
  //if no match, return empty fields;
  if (!m) return { size: "", unitPrice: null, unitLabel: "" };
  //if match found:
  //m[1] = size string;
  //m[2] = unit price number;
  //m[3] = unit label text (like "litre");
  return {
    size: m[1].trim(),
    unitPrice: Number(m[2]),
    unitLabel: `per ${m[3].trim()}`
  };
}

/**
 * A SCRAPING TRICK: "walking up the DOM".
 * Start from a product <a> element, but price/unit-size are usually not on the <a>.
 * They're in some parent container element representing the whole product "card".
 * So, climb upward (parent, parent, parent...) until an element is found whose
 * text contains "Price£", which is the clue that "this node contains the price".
 * This makes the scraper more effective than using CSS selectors.
 */
function findCardContainer($, $a) {
  //start at the <a> element;
  let $node = $a;
  //try up to 8 parents (enough to reach the card container in typical layouts);
  for (let i = 0; i < 8; i++) {
    //normalize whitespace so text comparisons behave consistently;
    const t = $node.text().replace(/\s+/g, " ").trim();
    //if this node contains the price marker, treat it as the card;
    if (t.includes("Price£") || /Price\s*£/i.test(t)) return $node;
    //otherwise, go one level up the DOM tree;
    $node = $node.parent();
    //if code runs out of parents, stop early;
    if (!$node || !$node.length) break;
  }
  //fallback: if the above didn't find a card, choose a reasonable container - closest() searches upward for the nearest matching parent among common container types;
  return $a.closest("li, article, div");
}

/**
 * Main function the server calls.
 * Returns up to 50 results matching the query.
 */
async function searchMorrisons(query) {
  //construct the Morrisons search URL;
  //encodeURIComponent prevents breaking the URL when query contains spaces/symbols;
  const url = `${BASE}/search?q=${encodeURIComponent(query)}`;
  //fetch the HTML for the search results page;
  //include a User-Agent and language header to look like a real browser;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "PriceScout/0.1 (learning project)",
      "Accept-Language": "en-GB,en;q=0.9"
    }
  });
  //if Morrisons returns non-200 (blocked, error), throw - the server will catch this and report storeErrors, without breaking the whole app;
  if (!res.ok) throw new Error(`Morrisons fetch failed ${res.status}`);
  //get the raw HTML body;
  const html = await res.text();
  //load it into cheerio so it can query like jQuery: $('selector');
  const $ = cheerio.load(html);
  const results = [];
  const seen = new Set();
  /**
   * Morrisons product links usually look like: /products/<slug>/<id>
   * Select all anchors where href starts with "/products/".
   */
  const productLinks = $('a[href^="/products/"]');
  //iterate every matching link;
  productLinks.each((_, a) => {
    const $a = $(a);
    const href = $a.attr("href");
    //the text inside the <a> is often the product name;
    const name = $a.text().replace(/\s+/g, " ").trim();
    //skip broken entries;
    if (!href || !name) return;
    //many product cards contain multiple links pointing to the same product;
    if (seen.has(href)) return;
    seen.add(href);
    //find the parent "card" containing price and unit info;
    const $card = findCardContainer($, $a);
    //extract the full visible text of the card;
    //then normalize whitespace to simplify parsing;
    const cardText = $card.text().replace(/\s+/g, " ").trim();
    //parse retail price from the card text;
    const price = parsePriceFromText(cardText);
    //parse size and unit price from the card text;
    const { size, unitPrice, unitLabel } = parseSizeUnitFromText(cardText);
    //push into the common result format expected by the UI;
    results.push({
      storeId: "morrisons",                 //stable internal ID;
      store: "Morrisons",                   //display name;
      productName: name,                    //product title;
      size,                                 //like "2L", "800g", "6x1L";
      price,                                //retail price (number or null);
      unitPrice,                            //unit price (number or null);
      unitLabel,                            //like "per litre";
      url: absUrl(href),                    //absolute URL to product page;
      lastChecked: new Date().toISOString() //timestamp so UI can show freshness;
    });
  });

  /**
   * Filter only products whose name includes query (case-insensitive) because
   * (sometimes pages include unrelated links or sponsored content).
   * Sort by cheapest retail price and return only top 50 results.
   */
  const q = query.toLowerCase();
  const filtered = results
    .filter(r => r.productName.toLowerCase().includes(q))
    .sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  return filtered.slice(0, 50);
}

/**
 * Export the function for the server to call.
 */
module.exports = { searchMorrisons };