import "@knurl/ui/styles.css";
import "./app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { installErrorReporting } from "./errors";
import { takeKeyFrom } from "./matchKey";

installErrorReporting();
// Not in the address any more, where somebody could copy it along.
if (takeKeyFrom(location)) history.replaceState(null, "", location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
