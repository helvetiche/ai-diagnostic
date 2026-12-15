import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/manrope";
import "./index.css";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { hydrateApiKeys, apiKeysHydrated } from "./lib/aiKeys";
import { refreshAiConfig } from "./lib/aiConfig";
import { ThemeProvider } from "./theme/ThemeProvider";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <ThemeProvider>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </ThemeProvider>
  </StrictMode>,
);

// Never block the first paint on IPC. In a browser preview, or while the Rust
// side is rebuilding, the credential command may not answer.
void hydrateApiKeys().then(() => {
  if (apiKeysHydrated()) {
    refreshAiConfig();
  }
});
