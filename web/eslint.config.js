// AI contribution: 50% or more AI-generated
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import checkFile from 'eslint-plugin-check-file'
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
  },
  {
    // eslint only reads js/ts files by default, so this processor makes it
    // look at the css files too (just their names, not what's inside)
    files: ['src/**/*.css'],
    processor: 'check-file/eslint-processor-check-file',
  },
  {
    // naming rule from the wiki's naming conventions page: every front-end
    // file and folder is kebab-case, so ci fails if someone adds fooBar.ts
    files: ['src/**/*.{ts,tsx,css}', 'tests/**/*.{ts,tsx}'],
    plugins: {
      'check-file': checkFile,
    },
    rules: {
      'check-file/filename-naming-convention': [
        'error',
        // only the part before the first dot has to be kebab-case
        { '**/*.{ts,tsx,css}': 'KEBAB_CASE' },
        // so .test.tsx and .generated.ts don't count as part of the name
        { ignoreMiddleExtensions: true },
      ],
      'check-file/folder-naming-convention': [
        'error',
        { 'src/**/': 'KEBAB_CASE', 'tests/**/': 'KEBAB_CASE' },
      ],
    },
  },
])
