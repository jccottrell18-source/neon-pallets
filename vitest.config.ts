import fs from 'node:fs';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const optionalSetupFiles = fs.existsSync('./tests/setup.ts') ? ['./tests/setup.ts'] : [];

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: optionalSetupFiles,
    include: [
      'tests/unit/**/*.test.{ts,tsx}',
      'tests/services/**/*.test.{ts,tsx}',
      'src/**/*.test.{ts,tsx}',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      reportsDirectory: './coverage',
    },
  },
});
