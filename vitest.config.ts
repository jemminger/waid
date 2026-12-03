import { defineConfig } from 'vitest/config';

// #lib/* resolves through the "imports" field in package.json.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
