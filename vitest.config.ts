import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    // Node 25+ defines its own `localStorage` (undefined without --localstorage-file),
    // which hides jsdom's and breaks every test that touches storage.
    execArgv: ['--no-experimental-webstorage'],
  },
});
