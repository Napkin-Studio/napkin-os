// The Set engine's own lint (features/set-engine.clan, done_when): the engine never imports React, the document
// store or the web app; they call it. `three` (pinned exactly) is its only runtime dependency.

import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'node_modules', 'test/fuzz/out', 'acceptance/rounds', 'acceptance/page', 'acceptance/out', 'harness/dist']),
  {
    files: ['**/*.{ts,js,mjs}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: [
          { name: 'react', message: 'The Set engine is React-free (features/set-engine.clan).' },
          { name: 'react-dom', message: 'The Set engine is React-free (features/set-engine.clan).' },
        ],
        patterns: [
          { group: ['react/*', 'react-dom/*'], message: 'The Set engine is React-free (features/set-engine.clan).' },
          { group: ['**/clan-store', '**/clan-store/**', '**/web/src', '**/web/src/**', '@napkin/production-tool-clan-store'], message: 'The Set engine does not reach the document store or the web app; they call it (features/set-engine.clan).' },
        ],
      }],
    },
  },
])
