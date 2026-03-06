/**
 * This file defines and starts the Express backend for PriceScout.
 * Use:
 *  - expose a single HTTP API endpoint: /api/search;
 *  - call each supermarket scraper;
 *  - merge results into one response;
 *  - isolate failures so one store cannot break the whole app;
 * IMPORTANT DESIGN CHOICE:
 * This file does NOT automatically start the server on import.
 * Instead, it exports startServer(), allowing Electron to control the server lifecycle cleanly.
 */
const express = require("express");
const cors = require("cors");

/**
 * Each store implements its own scraping / API logic internally.
 * All functions follow the same = async function searchStore(query) → array of result objects.
 */
const { searchMorrisons } = require("./stores/morrisons");
const { searchTesco } = require("./stores/tesco");
const { searchSainsburys } = require("./stores/sainsburys");

/**
 * Create and configure an Express application instance.
 * This is separated from startServer() so:
 *  - the app can be tested independently;
 *  - the server can be started/stopped by Electron;
 *  - to avoid side effects on import;
 */
function createApp() {
  const app = express();
  /**
   * Enable CORS.
   * Even though this runs locally inside Electron, index.html still behaves like a browser and enforces CORS rules.
   */
  app.use(cors());
  /**
   * Enable JSON body parsing.
   * Not strictly needed for GET requests, but useful if later needed to add POST endpoints.
   */
  app.use(express.json());
  /**
   * GET /api/search?q=milk
   * This is the single public API endpoint used by the UI.
   * It:
   *  - reads the search query;
   *  - runs all store searches in parallel;
   *  - combines results;
   *  - returns structured JSON;
   */
  app.get("/api/search", async (req, res) => {
    /**
     * Read and sanitize the query string.
     * If missing or empty, it fails fast with HTTP 400.
     */
    const query = (req.query.q || "").trim();
    if (!query) {
      return res.status(400).json({ error: "Missing query parameter ?q=" });
    }
    /**
     * Run all store searches in parallel.
     * Promise.allSettled() is important:
     *  - if one store fails (network issue, blocked), the others still succeed;
     *  - the app never fully breaks due to one bad store;
     */
    const settled = await Promise.allSettled([
      searchMorrisons(query),
      searchTesco(query),
      searchSainsburys(query),
    ]);
    /**
     * Destructure the settled results so each store can be handled independently.
     */
    const [mRes, tRes, sRes] = settled;
    /**
     * For each store:
     *  - if fulfilled, use returned data;
     *  - if rejected, return an empty array;
     * This guarantees results are always an array.
     */
    const morrisons = mRes.status === "fulfilled" ? mRes.value : [];
    const tesco     = tRes.status === "fulfilled" ? tRes.value : [];
    const sains     = sRes.status === "fulfilled" ? sRes.value : [];
    /**
     * Send combined response to the UI.
     * index.html:
     *  - groups results by store;
     *  - picks the best per-unit deal;
     *  - displays expandable details;
     */
    res.json({
      query,
      /**
       * Flatten all store results into one array.
       * The UI will regroup them by store name.
       */
      results: [...morrisons, ...tesco, ...sains],
      /**
       * Provide explicit error info for stores that failed.
       */
      storeErrors: [
        ...(mRes.status === "rejected"
          ? [{ store: "Morrisons", error: String(mRes.reason) }]
          : []),

        ...(tRes.status === "rejected"
          ? [{ store: "Tesco", error: String(tRes.reason) }]
          : []),

        ...(sRes.status === "rejected"
          ? [{ store: "Sainsbury’s", error: String(sRes.reason) }]
          : []),
      ],
    });
  });
  return app;
}

/**
 * Start the Express server and return the Node HTTP server instance.
 * Returning the server object allows Electron to:
 *  - call server.close() on shutdown;
 *  - avoid orphaned processes;
 *  - avoid "EADDRINUSE" errors on restart;
 */
function startServer(port = 5179) {
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
  });
  return server;
}

/**
 * If this file is run directly vi a node server/index.js, start the server immediately.
 * This allows:
 *  - local debugging without Electron;
 *  - reuse of the same code in multiple contexts;
 */
if (require.main === module) {
  startServer(process.env.PORT ? Number(process.env.PORT) : 5179);
}

/**
 * Export startServer so Electron can control when the backend starts and stops.
 */
module.exports = { startServer };