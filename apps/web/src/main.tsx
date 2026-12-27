import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { initStorage } from "./lib/storage.js";
import { sync } from "./sync/switch.js";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");

// Tournaments are read synchronously during render, so the database is loaded first.
// Whatever happens to it, the page is drawn.
void initStorage()
  .catch(() => undefined)
  .then(() => {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    // Offline before it was ever kept: the next change, or its panel, tries again.
    if (sync.isSetUp()) sync.load().catch(() => undefined);
  });

/**
 * Tournaments are often run in halls with no usable signal, so the app caches
 * itself for offline use. Registered after paint so it never delays the first
 * render, and failure is silent — offline support is a bonus, not a requirement.
 */
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
  });
}
