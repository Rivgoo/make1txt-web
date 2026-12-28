import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const alias = {
  '@': path.resolve(import.meta.dirname, './src'),
};

const domSetupPath = path.resolve(
  import.meta.dirname,
  './src/features/ai-filter/__tests__/setupDom.ts',
);

export default defineConfig({
  resolve: { alias },
  test: {
    coverage: {
      provider: 'v8',
      include: [
        'src/core/ai/**/*.ts',
        'src/core/services/csharp/CSharpMetaIndexEngine.ts',
        'src/store/slices/ai-filter.slice.ts',
        'src/store/helpers/node.helper.ts',
      ],
      exclude: ['**/__tests__/**', '**/*.types.ts', '**/manual/**'],
      thresholds: {
        lines: 90,
        branches: 85,
        functions: 90,
      },
    },
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'core-node',
          environment: 'node',
          include: ['src/core/**/*.test.ts', 'src/store/**/*.test.ts'],
          exclude: ['**/manual/**'],
          setupFiles: ['./src/core/services/csharp/__tests__/setupTreeSitter.ts'],
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'ui-dom',
          environment: 'happy-dom',
          passWithNoTests: true,
          include: ['src/features/**/*.test.tsx', 'src/shared/**/*.test.tsx'],
          ...(existsSync(domSetupPath)
            ? { setupFiles: ['./src/features/ai-filter/__tests__/setupDom.ts'] }
            : {}),
        },
      },
    ],
  },
});