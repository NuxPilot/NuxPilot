import js from "@eslint/js";
import pluginVue from "eslint-plugin-vue";
import globals from "globals";
import tseslint from "typescript-eslint";

// Finds likely mistakes only. Layout and line length are left to the author: there is no formatter.
export default tseslint.config(
  {
    ignores: [
      "**/node_modules/", "**/.nuxt/", "**/.output/", "**/.wrangler/", "**/worker-configuration.d.ts",
      "**/test-results/", "**/playwright-report/", "workers/engine/types/", "workers/engine/src/vendor/", "packages/db/migrations/", "MYSTUFF/", "spikes/", "selfhost/app/",
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  js.configs.recommended,
  tseslint.configs.recommended,
  pluginVue.configs["flat/essential"],
  // `catch {}` is used where failing is fine (a closed socket, optional JSON).
  { rules: { "no-empty": ["error", { allowEmptyCatch: true }] } },
  {
    files: ["**/*.vue"],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    files: ["**/*.{ts,vue}"],
    rules: {
      // TypeScript checks names itself, including Nuxt's auto-imports.
      "no-undef": "off",
      // Tagged templates are how the hub runs SQL: this.sql`UPDATE ...`.
      "@typescript-eslint/no-unused-expressions": ["error", { allowTaggedTemplates: true }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
      // A page or component is named after what it is; Nuxt pages are often one word.
      "vue/multi-word-component-names": "off",
      // Every use must say why its HTML is safe.
      "vue/no-v-html": "error",
    },
  },
  {
    // In a Worker, a promise nobody waits for can be cut off when the request ends.
    files: ["workers/engine/src/**/*.ts", "packages/*/src/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
    },
  },
  { files: ["**/*.{js,mjs}"], languageOptions: { globals: { ...globals.node, ...globals.serviceworker } } },
);
