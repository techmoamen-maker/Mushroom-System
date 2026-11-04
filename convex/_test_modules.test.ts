/// <reference types="vite/client" />
// TEST SUPPORT — this is not a Convex function and nothing under `convex/` imports it.
//
// `convex-test` needs the module map of the `convex/` directory, and `import.meta.glob` resolves its
// pattern relative to the file that *declares* it, so the map has to be declared inside `convex/`.
// The only consumer is `src/test/backend/p10/convex-farm-harness.ts`.
//
// The `.test.ts` suffix is not a naming preference: the deployment bundle refuses to load a module that
// uses `import.meta` ("Failed to analyze _test_modules.js: import.meta unsupported"), and `npx convex dev
// --once` skips test files. Keep this filename out of the deployment.
//
// Patterns (line comments, because a block comment cannot contain a glob):
// - the `*.*s` shape is Convex codegen's own: it matches every `.js` and `.ts` under this directory,
//   including `_generated/api.js` and `_generated/server.js`. Those two keys are what let `convex-test`
//   find the module root — it searches the keys for `_generated` — and what resolve a function
//   reference like `internal.seed.seedDev` to the module path `./seed`.
// - declaration files are excluded: `api.d.ts` and `api.js` collapse to the same extension-free key
//   once `convex-test` strips the suffix, so a `.d.ts` in the map shadows the loadable module.
// - every test file, this one included: each key must be a loadable Convex module.
export const modules = import.meta.glob([
  './**/*.*s',
  '!./**/*.d.ts',
  '!./**/*.test.ts',
  '!./**/*.test.tsx',
])
