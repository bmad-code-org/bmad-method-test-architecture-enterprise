import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier/flat';
import nodePlugin from 'eslint-plugin-n';
import unicorn from 'eslint-plugin-unicorn';
import yml from 'eslint-plugin-yml';

export default [
  // Global ignores for files/folders that should not be linted
  {
    ignores: [
      'dist/**',
      'coverage/**',
      '**/*.min.js',
      'test/fixtures/**',
      'test/.tea-*/**', // Disposable evaluation workspaces can disappear during checks.
      'test/fixtures/**/*.yaml',
      // Stored GitHub Actions workflow files the ci eval replay corpus scores.
      // Their extension is `.yml` because GitHub requires it at
      // `.github/workflows/*.yml`, which this repository's own yml/file-extension
      // rule would otherwise flag, and several are deliberately malformed YAML
      // that a real run could produce, which no linter here should try to fix.
      'test/replay/ci/**',
      // The BMAD runtime install directory: generated per project, never
      // committed. _bmad-output/ is a sibling, not a match of this pattern:
      // it holds this repository's own tracked planning artifacts.
      '_bmad/**',
      // Build output
      'build/**',
      // Website uses ESM/Astro - separate linting ecosystem
      'website/**',
      // Gitignored patterns
      'z*/**', // z-samples, z1, z2, etc.
      'experiment-output/**', // configuration experiment reports the how-to guide writes
      '.agents/**',
      '.eval-results/**',
      '.claude/**',
      '.codex/**',
      '.github/chatmodes/**',
      '.agent/**',
      '.agentvibes/**',
      '.kiro/**',
      '.roo/**',
    ],
  },

  // Base JavaScript recommended rules
  js.configs.recommended,

  // Node.js rules
  ...nodePlugin.configs['flat/mixed-esm-and-cjs'],

  // Unicorn rules (modern best practices)
  unicorn.configs.recommended,

  // YAML linting
  ...yml.configs['flat/recommended'],

  // Place Prettier last to disable conflicting stylistic rules
  eslintConfigPrettier,

  // Project-specific tweaks
  {
    rules: {
      // Allow console for CLI tools in this repo
      'no-console': 'off',
      // Enforce .yaml file extension for consistency
      'yml/file-extension': [
        'error',
        {
          extension: 'yaml',
          caseSensitive: true,
        },
      ],
      // Prefer double quotes in YAML wherever quoting is used, but allow the other to avoid escapes
      'yml/quotes': [
        'error',
        {
          prefer: 'double',
          avoidEscape: true,
        },
      ],
      // Relax some Unicorn rules that are too opinionated for this codebase
      'unicorn/prevent-abbreviations': 'off',
      'unicorn/no-null': 'off',
      // `const { key, ...rest } = value` to drop one key from an object is a
      // real pattern here (see test/lib/probe-scoring.js's stripComment and
      // test/eval-contract-strength.js's requestKey), not an unused binding.
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },

  // CLI scripts under cli/**, tools/** and test/**, plus the hook scripts the
  // framework workflow copies verbatim into a user's project. Those must stay
  // plain, dependency-free CommonJS that runs on whatever Node the project has,
  // so the same relaxations apply.
  //
  // no-undef and no-unreachable used to be suppressed here too. Both are
  // correctness rules, not style, and this tree had zero violations of
  // either the moment they were turned on: eslint-plugin-n's flat config
  // already declares the Node globals these scripts use, so nothing here
  // actually relied on the suppression. Reviewed and reactivated rather
  // than left off (TEA Story 4.8).
  {
    files: ['cli/**/*.js', 'tools/**/*.js', 'tools/**/*.mjs', 'test/**/*.js', 'skills/**/resources/hooks/*.cjs'],
    rules: {
      // Allow CommonJS patterns for Node CLI scripts
      'unicorn/prefer-module': 'off',
      'unicorn/import-style': 'off',
      'unicorn/no-process-exit': 'off',
      'n/no-process-exit': 'off',
      'unicorn/no-await-expression-member': 'off',
      'unicorn/prefer-top-level-await': 'off',
      // Reduce style-only churn in internal tools
      'unicorn/prefer-ternary': 'off',
      'unicorn/filename-case': 'off',
      'unicorn/no-array-reduce': 'off',
      'unicorn/no-array-callback-reference': 'off',
      'unicorn/consistent-function-scoping': 'off',
      'n/no-extraneous-require': 'off',
      'n/no-extraneous-import': 'off',
      'n/no-unpublished-require': 'off',
      'n/no-unpublished-import': 'off',
      // Additional relaxed rules for legacy/internal scripts
      'no-useless-catch': 'off',
      'unicorn/prefer-number-properties': 'off',
      'unicorn/text-encoding-identifier-case': 'off',
    },
  },

  // The Evaluate runtime's modules run in strict mode: the directive opens each
  // file, so a formatter or an edit that moves it below the requires, where it
  // is an inert expression and the module runs sloppy, fails lint (TEA Story
  // 1.11).
  {
    files: ['cli/lib/evaluate/**/*.js'],
    rules: {
      strict: ['error', 'global'],
    },
  },

  // The Evaluate skill's HTTP port templates are adopter code: rendered into an
  // evaluation folder's adapter/, they resolve eval-quality and this package
  // against that folder's own install (AD-20). The port's last lines import
  // TeA's host by this package's name, which this repository cannot resolve by
  // name, since a package is not installed inside itself; test:evaluate-api
  // runs both templates from a folder whose install provides it. Every other
  // import is still held to resolve.
  {
    files: ['skills/bmad-tea-evaluate/assets/*.mjs'],
    rules: {
      'n/no-missing-import': ['error', { allowModules: ['bmad-method-test-architecture-enterprise'] }],
    },
  },

  // Evaluator starters become executable files in the adopter's evaluation
  // folder, where their framework dependencies are installed.
  {
    files: ['skills/bmad-tea-evaluate/assets/evaluators/*.mjs'],
    rules: {
      'n/hashbang': 'off',
      'n/no-unpublished-import': 'off',
    },
  },

  // ESLint config file should not be checked for publish-related Node rules
  {
    files: ['eslint.config.mjs'],
    rules: {
      'n/no-unpublished-import': 'off',
    },
  },

  // GitHub workflow files in this repo may use empty mapping values
  {
    files: ['.github/workflows/**/*.yaml'],
    rules: {
      'yml/no-empty-mapping-value': 'off',
    },
  },

  // Other GitHub YAML files may intentionally use empty values and reserved filenames
  {
    files: ['.github/**/*.yaml'],
    rules: {
      'yml/no-empty-mapping-value': 'off',
      'unicorn/filename-case': 'off',
    },
  },

  // Copy-paste GitHub Actions example for consuming repos: .yml extension and
  // empty mapping values (e.g. `pull_request:`) are idiomatic there
  {
    files: ['cli/examples/**/*.yml'],
    rules: {
      'yml/file-extension': 'off',
      'yml/no-empty-mapping-value': 'off',
    },
  },
];
