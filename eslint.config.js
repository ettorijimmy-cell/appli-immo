// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/dist-e2e/**",
      "**/out/**",
      "**/build-e2e-electron/**",
      "**/.turbo/**",
      "**/node_modules/**"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: {
        ...globals.node
      }
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error"
    }
  },
  {
    // Service worker de l'appli mobile : JavaScript exécuté dans le
    // navigateur (self, caches, clients), jamais dans Node.
    files: ["apps/mobile-web/service-worker/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.serviceworker
      }
    }
  },
  {
    files: ["apps/mobile-web/test-harness/**/*.spec.ts", "apps/desktop/e2e/**/*.spec.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@playwright/test",
              importNames: ["test"],
              message: "Importer test depuis ./fixtures : il fait échouer le test sur toute erreur console."
            }
          ]
        }
      ]
    }
  }
);
