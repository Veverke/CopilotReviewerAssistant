import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/test/unit/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // Only measure coverage for the production source modules.
      include: ['src/**/*.ts'],
      exclude: [
        // Test files themselves
        'src/test/**',
        // VS Code extension entry-point: the activate() function is pure
        // VS Code orchestration glue (command registrations, progress UI,
        // auth retry logic). It is tested end-to-end by the integration
        // suite (@vscode/test-electron) and cannot be meaningfully unit-tested
        // without replicating the entire VS Code ExtensionContext contract.
        'src/extension.ts',
        // Interface/type-only files — no executable statements to measure.
        'src/fixApplier.ts',
        'src/workPlanGenerator.ts',
        // Test infrastructure, not production code. The mock is imported by the
        // unit tests, so V8 instruments it, and `coverage.include` is matched
        // against absolute paths with picomatch's `contains: true` — a workspace
        // checked out under a directory named `src` (e.g. `C:\src\...`) makes
        // `<root>/__mocks__/vscode.ts` match `src/**/*.ts` too. Left in, its
        // never-covered functions drag the global functions metric far below
        // the threshold even though every production module is well covered.
        '__mocks__/**',
      ],
      reporter: ['text', 'lcov', 'html'],
      // CI enforces these thresholds; the build fails if any drops below 90%.
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});

