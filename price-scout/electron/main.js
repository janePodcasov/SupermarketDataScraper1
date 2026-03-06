/**
 * Electron main process file.
 * This runs in Node.js context (NOT in the browser window).
 * It controls:
 *  - app lifecycle (start, quit);
 *  - window creation;
 *  - IPC (communication between renderer and main);
 *  - starting/stopping the Express server;
 */
const { app, BrowserWindow, ipcMain, shell } = require("electron");
const path = require("path");

/**
 * The Express server instance is stored here once it starts.
 * This allows to properly shut it down when the app closes.
 */
let server;

/**
 * Creates the main application window.
 * This is the "renderer process" (HTML (index.html) runs inside this).
 */
function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 750,
    /**
     * webPreferences controls how secure and how integrated the renderer is.
     * preload:
     *  - a special script that runs before the renderer loads;
     *  - it allows to safely expose specific APIs without giving full Node access to the page;
     * This is important for security.
     */
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
    },
  });
  /**
   * Load the UI file (the HTML file that contains your entire frontend).
   */
  win.loadFile(path.join(__dirname, "index.html"));
}

/**
 * IPC (Inter-Process Communication).
 * index.html cannot directly use Node APIs like shell.openExternal.
 * Instead, it calls window.priceScout.openExternal(...)
 * That call goes Renderer → preload.js → ipcMain (this file).
 * This listener receives the request and opens the link in the user's default browser.
 */
ipcMain.on("open-external", async (_event, url) => {
  //basic safety check to prevent weird input or injection;
  if (typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"))) {
    await shell.openExternal(url);
  }
});


/**
 * Electron waits until everything is initialized.
 * Only then:
 * - start the Express backend server;
 * - create the application window;
 */
app.whenReady().then(() => {
  /**
   * Import the server starter function.
   * Express was separated into a startServer() function so it doesn't auto-start.
   */
  const { startServer } = require("../server/index");
  /**
   * Start Express on port 5179.
   * Store the returned server instance so it can be closed later.
   */
  server = startServer(5179);
  /**
   * Create the UI window.
   */
  createWindow();
});


/**
 * Triggered when all application windows are closed:
 *   - cleanly shut down the Express server;
 *   - quit the Electron app;
 */
app.on("window-all-closed", () => {
  /**
   * If server exists, close it.
   * server.close() stops listening on port 5179.
   * This prevents:
   *   - "EADDRINUSE" errors next launch;
   *   - Zombie background servers;
   */
  if (server) {
    try {
      server.close();
    } catch {
      //ignore errors because shutdowns should not crash the app;
    }
  }
  /**
   * On macOS (darwin), apps traditionally stay active even when all windows are closed.
   * On Windows/Linux, apps typically quit immediately.
   */
  if (process.platform !== "darwin") app.quit();
});