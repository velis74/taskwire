import velis from 'eslint-config-velis';

export default [
  ...velis,
  {
    rules: {
      'no-redeclare': 'off',
      '@typescript-eslint/no-redeclare': 'error',
    },
  },
  {
    files: ['demo/e2e/**/*.ts', 'playwright.config.ts'],
    languageOptions: { parserOptions: { project: './demo/e2e/tsconfig.json' } },
  },
  {
    ignores: [
      '.venv/*',
      'dist/*',
      'coverage/*',
      'node_modules/*',
      'docs/*',
      'vite.config.ts',
      'test-results/*',
      'playwright-report/*',
    ],
  },
];
