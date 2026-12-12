// Identifiant de l'utilisateur connecté, lu dans la charge du JWT
// (`sub`, posé par AuthService côté backend). Lecture seule, SANS
// vérification de signature : le téléphone ne s'en sert que pour ranger
// le brouillon local sous le bon compte (jamais envoyé sous un autre
// compte, décision 10 du chantier hors connexion). Le serveur reste seul
// juge de l'authentification à chaque requête.
export function utilisateurDepuisJeton(jeton: string | null): string | null {
  if (!jeton) {
    return null;
  }
  const parties = jeton.split(".");
  if (parties.length !== 3 || !parties[1]) {
    return null;
  }
  try {
    const base64 = parties[1].replace(/-/g, "+").replace(/_/g, "/");
    const binaire = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const octets = Uint8Array.from(binaire, (c) => c.charCodeAt(0));
    const charge: unknown = JSON.parse(new TextDecoder().decode(octets));
    if (charge && typeof charge === "object" && "sub" in charge) {
      const { sub } = charge as { sub: unknown };
      return typeof sub === "string" && sub !== "" ? sub : null;
    }
    return null;
  } catch {
    return null;
  }
}
