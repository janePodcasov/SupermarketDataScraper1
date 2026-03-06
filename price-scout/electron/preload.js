/**
 * This file runs in a special context:
 *  - it has access to Node.js APIs;
 *  - it runs BEFORE any web content;
 * Its job is to act as a secure bridge between:
 *   - the renderer;
 *   - the Electron main process;
 */
const { contextBridge, ipcRenderer } = require("electron");

/**
 * Safely expose a limited API to the browser environment.
 * IMPORTANT:
 * - without this, the renderer would need full Node.js access (which is dangerous and discouraged);
 * - with contextBridge, explicitly choose what is allowed;
 * For this app, a single object is exposed: window.priceScout .
 */
contextBridge.exposeInMainWorld("priceScout", {
  /**
   * This function is callable from index.html:  window.priceScout.openExternal("https://example.com").
   * It does NOT open the link directly.
   * Instead, it sends a message to the main process via IPC.
   * index.html → preload.js → ipcRenderer.send(...) → ipcMain.on("open-external") in main.js → shell.openExternal(...)
   */
  openExternal: (url) => ipcRenderer.send("open-external", url),
});