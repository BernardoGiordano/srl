import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Type-aware linting over plain JavaScript.
 *
 * `projectService: true` hands each file to the TypeScript program described by
 * tsconfig.json, so rules that need types, such as no-unsafe-*, no-floating-promises and
 * await-thenable, work on .js exactly as they would on .ts. That is the half of full
 * compatibility with typecheck and linters people assume you give up along with the
 * build step. You do not.
 *
 * Backed by typescript@6.0.3 rather than tsgo. typescript-eslint requires the compiler
 * API, whose peer range is `>=4.8.4 <6.1.0`, and TypeScript 7.0 ships no public API
 * until 7.1. See package.json.
 *
 * Config blocks are scoped by `files` with per-block `extends`, rather than
 * spreading the shared configs at top level. A top-level spread applies the
 * type-checked rules to every file including .d.ts, which then fails to lint
 * because the parser options only reach the .js block.
 */
export default tseslint.config(
  {
    // source/lib/vendor holds third-party bytes verbatim. Linting them says
    // nothing about this codebase, and they are excluded from tsconfig, so the
    // type-aware rules cannot parse them anyway. Their integrity is checked by
    // tools/delivery/vendor.mjs and enforced by the browser.
    ignores: [
      'node_modules/**',
      // Both spellings, an application's build output at the root and the package
      // bundles `npm run package` writes into source/dist. A flat-config pattern is
      // anchored at the config file, so `dist/**` alone misses the second.
      'dist/**',
      '**/dist/**',
      'source/lib/vendor/**',
      '**/app.css',
      '**/templates.json',
      'coverage/**',
      // Fixture projects for the project model's tests, holding deliberately
      // unreadable declarations, which is what they are for.
      'cli/test/fixtures/**',
      // Coding-assistant scratch space, gitignored, and the place a git worktree
      // gets checked out. A worktree is a second copy of this repository sitting
      // inside it. `eslint .` walks one, typechecks it against the root tsconfig it
      // does not belong to, and reports hundreds of errors about a revision nobody was
      // editing.
      '.claude/**',
    ],
  },

  {
    files: ['**/*.js', '**/*.mjs'],
    extends: [js.configs.recommended, ...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.browser },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Browser-native ESM does no extension resolution. A specifier without an
      // extension is a 404, discovered at runtime, on whichever route happens to
      // import it. Catch it at lint time instead.
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportDeclaration[source.value=/^[./]/]:not([source.value=/\\.(js|mjs|css|json)$/])',
          message:
            'Relative imports must carry an explicit .js extension. The browser does not guess.',
        },
      ],

      eqeqeq: ['error', 'always'],

      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  {
    // Declaration files need the TypeScript parser but not type information:
    // there is no runtime behaviour in them for the type-aware rules to reason
    // about.
    files: ['**/*.d.ts'],
    extends: [...tseslint.configs.recommended],
  },

  {
    // Node-side code, meaning the tools, the config files and any application's own
    // backend, all plain Node with no dependencies. `*/server/**/*.mjs` rather than a
    // list of them, because an application is discovered rather than configured
    // everywhere else and a named list here is the one place that would go stale when
    // the next one lands. The extension is the declaration, because `.mjs` under an
    // application means nothing in it ever reaches a browser, which is what makes the
    // Node globals correct here and wrong in that application's `src/`.
    files: [
      'cli/**/*.mjs',
      'tools/**/*.mjs',
      '*/server/**/*.mjs',
      '*.config.js',
      '*.config.mjs',
    ],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-console': 'off',
      // Tooling reads JSON whose shape it validates by hand, so `any` from JSON.parse
      // is deliberate rather than an oversight.
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
    },
  },

  {
    // One module reads a command line, so a flag nobody declared is refused and
    // `--help` names every flag there is. ADR-0168.
    files: ['cli/**/*.mjs', 'tools/**/*.mjs'],
    ignores: ['cli/commands/index.mjs', 'cli/bin/srl.mjs', '**/test/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'argv',
          message: 'Declare what the command takes, and read it with commandLine() in cli/commands/index.mjs.',
        },
      ],
    },
  },

  {
    // Both suites, source/lib/test for the framework and <app>/test for one
    // application.
    files: ['**/test/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.mocha } },
  },

  {
    // tools/benchmark/browser holds the workload modules Chrome imports over the
    // benchmark origin, which is browser code that is neither library nor application.
    //
    // The unsafe-* rules are off for the same reason they are off for tools/*.mjs, one
    // level further in. The sample loop is generic over fixtures it cannot know the
    // type of, so a workload's `state` is `any` by construction. A generic typedef per
    // workload buys nothing, because these files build DOM and read it back and the
    // source they measure is type-checked either way.
    files: ['tools/benchmark/browser/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
);
