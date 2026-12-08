import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/**/*.dom.test.{ts,tsx}',
        'src/main.tsx',
        'src/components/RichTextEditor.tsx',
        'src/components/FloatingImage.tsx',
        'src/editorExtensions.ts',
        'src/components/EditorFindReplace.tsx',
        'src/components/EditorToolbar.tsx',
        'src/components/EditorToolbarControls.tsx',
        'src/components/EditorContextMenu.tsx',
        'src/components/editor/**',
        'src/components/ArchivePage.tsx',
        'src/components/archive/**',
        'src/components/EditorFullPage.tsx',
      ],
      // About 2 points under the measured totals (2026-12-08: lines 94.0, statements 91.0,
      // functions 90.3, branches 84.4). Raise as coverage grows; never lower to land a change.
      thresholds: {
        lines: 92,
        branches: 82,
        functions: 88,
        statements: 89,
      },
    },
    projects: [
      {
        test: {
          name: 'node',
          globals: true,
          environment: 'node',
          include: ['src/**/*.test.{ts,tsx}', 'bench/**/*.test.ts'],
          exclude: ['src/**/*.dom.test.{ts,tsx}'],
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'jsdom',
          globals: true,
          environment: 'jsdom',
          include: ['src/**/*.dom.test.{ts,tsx}'],
          setupFiles: ['src/test-setup.ts'],
        },
      },
    ],
  },
});
