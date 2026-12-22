import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./pages/jobs/view/tokens.css";
import "./pages/jobs/view/app.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
