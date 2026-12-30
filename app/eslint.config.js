import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // Allow intentionally-unused identifiers prefixed with `_`.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  // The tour module (src/tour) is built by Production from a copied subset of src: it imports react, react-dom
  // and its own files, nothing else (features/guided-tours.clan).
  {
    files: ['src/tour/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{ regex: '^(?!react$|react-dom(/|$)|\\./)', message: 'src/tour may import only react, react-dom and its own files.' }],
      }],
    },
  },
  {
    files: ['src/tour/content/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{ regex: '^(?!\\./|\\.\\./(types|hooks)$)', message: 'src/tour/content may import only its own files and ../types, ../hooks.' }],
      }],
    },
  },
  // The scripts the host puts in an app frame (napkin-host frame.rs). Plain
  // browser scripts, not modules; their bytes are held by the frame golden, so
  // a rule they break is turned off here rather than fixed in place.
  {
    files: ['src/shell/bridge/*.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      sourceType: 'script',
      globals: globals.browser,
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      // getByPath: the structured bridge's helper, kept beside setByPath.
      'no-unused-vars': ['error', { caughtErrorsIgnorePattern: '^_', varsIgnorePattern: '^getByPath$' }],
    },
  },
])
