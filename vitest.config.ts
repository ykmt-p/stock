import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            ENVIRONMENT: 'test',
            // 開発用の .dev.vars があっても、テストではローカル用の成り済ましを使わない
            DEV_AUTH_EMAIL: '',
            ACCESS_TEAM_DOMAIN: 'https://test-team.cloudflareaccess.com',
            ACCESS_AUD: 'test-aud',
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/setup.ts'],
    },
  };
});
