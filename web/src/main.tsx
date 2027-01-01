import { GoogleOAuthProvider } from "@react-oauth/google";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./app";
import { AppContext } from "./appContext";
import { ErrorBoundary } from "./errorBoundary";
import "./styles.css";

// A page opened before a release asks for parts that are no longer on the server: get the new page, once.
window.addEventListener("vite:preloadError", (e) => {
  const last = Number(sessionStorage.getItem("reloadedAt") ?? 0);
  if (Date.now() - last < 60_000) return;
  e.preventDefault();
  sessionStorage.setItem("reloadedAt", String(Date.now()));
  window.location.reload();
});

const appContext = new AppContext();
appContext.start();
appContext.authCtrl.authData.setLocation(window.location.pathname);

window.addEventListener("popstate", () => {
  appContext.authCtrl.authData.setLocation(window.location.pathname);
});

if ("serviceWorker" in navigator && window.location.hostname !== "localhost") {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => console.log("ServiceWorker registered:", reg.scope))
      .catch((err) => console.error("ServiceWorker registration failed:", err));
  });
}

function RootApp() {
  // The server knows the client id, so the same build works on every address.
  const [clientId, setClientId] = useState("");

  useEffect(() => {
    fetch("/api/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => setClientId(cfg?.googleClientId ?? ""))
      .catch(() => {});
  }, []);

  return (
    <ErrorBoundary>
      <div className="App">
        <div className="bg-aurora" />
        <div className="bg-terrain" />
        <GoogleOAuthProvider clientId={clientId}>
          <App appContext={appContext} />
        </GoogleOAuthProvider>
      </div>
    </ErrorBoundary>
  );
}

createRoot(document.getElementById("app")!).render(<RootApp />);
