// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config';

const host = process.env.TEST_DB_HOST ?? 'localhost:5433';
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
    globalSetup: './test/global-setup.ts',
    // integration tests run against a separate database so dev data stays clean
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? `postgres://fourpillars:fourpillars@${host}/fourpillars_test`,
      APP_DATABASE_URL: process.env.TEST_APP_DATABASE_URL ?? `postgres://fourpillars_app:fourpillars_app@${host}/fourpillars_test`,
    },
  },
});
