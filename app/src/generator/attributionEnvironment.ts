import { join } from 'node:path'

// ⚑ Where the vendored attribution code finds its config — and why this line cannot be removed.
// Both ARES renderers read ATTRIBUTION_YAML at module load: the plan generator's `vendor/lib/attribution.js`
// and the deck builder's copy under `decks/vendor`, which reads the same variable. The plan generator's
// default is `<its own dir>/../../config/attribution.yaml`. Inside the Next.js production bundle that
// `__dirname` becomes the BUILD-TIME placeholder `/ROOT/src/generator/vendor/lib`, which is never
// rewritten in the standalone image, so every plan export died with
// `ENOENT '/ROOT/src/generator/config/attribution.yaml'`. Dev, unit tests and the fidelity scripts all
// resolve the real directory, so only the production image shows it. `tests/http/teacherKey` is the test
// that catches it for plans: it runs the export against the production-mode image, where the file has
// shipped but the bundled renderer would look for it at the placeholder path.
// The file is shipped into the image by `outputFileTracingIncludes` (next.config.ts): the tracer cannot
// follow the computed path. That is a separate failure with its own guard: the Dockerfile checks during
// the image build that the YAML is present and carries a `license:`, so a lost tracing entry fails the
// build rather than the first export. The process always starts from the app root (`node server.js` in /app; `next dev`, vitest and
// tsx from app/), which is why `process.cwd()` is the anchor.
// Order matters: this must run BEFORE the vendored module is first required. `generator/index.ts` and
// `decks/index.ts` both import it first, and `generator/companionDocuments.ts` requires `attribution.js`
// lazily, so this side-effect import has to stay ahead of anything that loads the vendored code.
// An explicit ATTRIBUTION_YAML still wins (`??=`).
process.env.ATTRIBUTION_YAML ??= join(process.cwd(), 'src/generator/config/attribution.yaml')
