import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./project/styles/tokens.css";
import "./project/styles/app.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
