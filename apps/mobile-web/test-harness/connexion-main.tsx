// Harnais navigateur réel de l'écran de connexion (avertissement des
// saisies en attente d'envoi sur le téléphone) — jamais construit en
// production (voir connexion.html).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "../src/auth/AuthContext";
import { LoginPage } from "../src/pages/LoginPage";
import "../src/index.css";

const racine = document.getElementById("root");
if (!racine) {
  throw new Error("#root introuvable dans connexion.html");
}
createRoot(racine).render(
  <StrictMode>
    <AuthProvider>
      <LoginPage />
    </AuthProvider>
  </StrictMode>
);
