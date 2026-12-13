import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { enregistrerServiceWorker } from "./lib/service-worker";

enregistrerServiceWorker();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
