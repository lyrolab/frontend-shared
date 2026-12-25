import { defineConfig } from "oxlint"

import { lyrolabFrontend } from "./src/oxlint/index.js"

export default defineConfig({
  ...lyrolabFrontend({
    ignores: ["docs/**", "**/.screens/**"],
    overrides: [
      // ESLint parsed every file as a module, where octals are errors. Oxlint parses a file with
      // no import or export as a script, except .mjs and .mts.
      {
        files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
        rules: {
          "lyrolab/restricted-syntax": [
            "error",
            {
              selector: "Literal[raw=/^0[0-9]/]",
              message: "Octal literals should not be used.",
            },
            {
              selector:
                ":not(JSXAttribute) > Literal[raw=/^[\"'](?:[^\\\\]|\\\\[^0-7]|\\\\0(?![0-9]))*\\\\(?:[1-7]|0[0-9])/]",
              message: "Octal escape sequences should not be used.",
            },
          ],
        },
      },
      // The preset's options, plus what typescript-eslint always reports: values used only as types.
      {
        files: ["**/*.{ts,tsx,mts,cts}"],
        rules: {
          "no-unused-vars": [
            "error",
            {
              argsIgnorePattern: "^_",
              varsIgnorePattern: "^_",
              caughtErrors: "none",
              reportVarsOnlyUsedAsTypes: true,
            },
          ],
        },
      },
      // TypeScript reports undefined names in its own files; nothing else does in plain JavaScript.
      {
        files: ["**/*.{js,jsx,mjs,cjs}"],
        rules: { "no-undef": "error" },
      },
      {
        files: ["test/**", "src/playwright/**"],
        env: { node: true },
      },
      // The ref creates one user manager even in StrictMode, which runs a state initializer
      // twice: the discarded manager would keep renewing the session.
      {
        files: ["src/auth/AuthProvider.tsx"],
        rules: { "react/refs": "off" },
      },
    ],
  }),
  options: { reportUnusedDisableDirectives: "warn" },
})
