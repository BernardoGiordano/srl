/**
 * Tests run in a real browser against the real source files, through the preset the
 * CLI publishes for every srl project. ADR-0126.
 *
 * Three suites share one origin.
 *
 * source/lib/test/  tests the framework, and nothing in it may import from an
 *                   application.
 * source/components/test/
 *                   tests the shared component collection, under the same rule.
 * <APP>/test/       tests one application end to end, including the real manifest
 *                   fetch, the real router and the real remotes.
 *
 * APP chooses the application under test, as in `APP=poc-xyz npm test`.
 */

import { testRunnerConfig } from './cli/testing/web-test-runner.mjs';

export default testRunnerConfig({
  app: process.env.APP ?? 'example',
  files: ['source/lib/test/**/*.test.js', 'source/components/test/**/*.test.js'],
});
