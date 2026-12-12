import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../auth/AuthContext";
import { BrouillonLocal } from "../brouillon/brouillon-local";
import { stockageIndexedDb } from "../brouillon/stockage-indexeddb";
import type { Attente } from "../brouillon/brouillon";
import { libelleAttente } from "../etat-des-lieux/BandeauEnvoi";

export function LoginPage(): React.JSX.Element {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Étapes gardées sur ce téléphone et pas encore envoyées (décision 10 :
  // jamais effacées à la déconnexion, mais signalées). Le compte n'est
  // pas connu avant la connexion : tous comptes confondus.
  const [attente, setAttente] = useState<Attente>({ etapes: 0, photos: 0 });

  useEffect(() => {
    let actif = true;
    BrouillonLocal.compterEnvoisEnAttente(stockageIndexedDb)
      .then((enAttente) => {
        if (actif) {
          setAttente(enAttente);
        }
      })
      .catch(() => undefined);
    return () => {
      actif = false;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await login(email, password);
    } catch (error) {
      // Message porté par l'erreur elle-même (voir auth/api.ts,
      // loginRequest) — jamais un texte générique fixe : un 401, un 429
      // (trop de tentatives) et une panne serveur/réseau sont trois
      // causes différentes, à ne pas confondre à l'affichage (même
      // principe que apps/desktop/src/renderer/src/pages/LoginPage.tsx).
      setError(error instanceof Error ? error.message : "Identifiants invalides");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-white p-4">
      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="w-full max-w-sm space-y-5"
      >
        <h1 className="text-center text-xl font-semibold text-slate-900">État des lieux</h1>

        {attente.etapes + attente.photos > 0 && (
          <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
            Des saisies d'état des lieux attendent d'être envoyées depuis ce téléphone ({libelleAttente(attente)}).
            Reconnectez-vous avec le même compte : elles partiront à l'ouverture de l'état des lieux.
          </p>
        )}

        <div className="space-y-1">
          <label htmlFor="email" className="text-sm font-medium text-slate-700">
            Email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-3 text-base"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="password" className="text-sm font-medium text-slate-700">
            Mot de passe
          </label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-3 text-base"
          />
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-md bg-indigo-700 px-3 py-3 text-base font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
        >
          {isSubmitting ? "Connexion…" : "Se connecter"}
        </button>
      </form>
    </div>
  );
}
