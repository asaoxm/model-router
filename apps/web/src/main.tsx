import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root");

const app = (
  <StrictMode>
    <App />
  </StrictMode>
);

// A production build is prerendered; a dev server is not.
if (container.childElementCount > 0) hydrateRoot(container, app);
else createRoot(container).render(app);
