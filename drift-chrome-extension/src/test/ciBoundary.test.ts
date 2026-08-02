import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

// ── WHAT CI IS ALLOWED TO RUN ────────────────────────────────────────────────
//
// The gate is UNIT TESTS ONLY: `npm test`, vitest, jsdom, hermetic, no browser. The
// browser suite under `e2e/` reads pixels out of a real canvas — the one thing the
// fake 2D context in `measuringCanvas.ts` structurally cannot do — and it is a LOCAL
// check you run when you have changed the renderer, not a merge gate.
//
// That boundary is easy to state and easy to erode by accident: a `- run: npx
// playwright test` added to a workflow "just to be safe", a vitest include widened to
// `**/*.spec.ts`, or a Playwright upgrade that reintroduces the browser-downloading
// postinstall its 1.62 line dropped. Any of those turns a two-second install into a
// ~95MB download on every push, and the person who did it would have no reason to
// suspect it.
//
// So the boundary is a test. It is a unit test, it runs in CI, and it is the only
// thing in the repo that knows the rule.

const here = dirname(fileURLToPath(import.meta.url));
/** The extension package root (…/drift-chrome-extension). */
const pkgRoot = resolve(here, '..', '..');
/** The workflows live at the REPO root, one level above the package. */
const workflows = resolve(pkgRoot, '..', '.github', 'workflows');

const read = (p: string) => readFileSync(p, 'utf8');

describe('CI runs unit tests only', () => {
  // Guarded rather than assumed: the package is also consumed from a tarball/worktree
  // where .github is not present, and a test that silently passes on an empty list
  // would be worse than one that says why it did nothing.
  const files = existsSync(workflows)
    ? readdirSync(workflows).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    : [];

  it('finds the workflows to check', () => {
    if (!files.length) {
      // Not a failure — just say so, so a vacuous pass is never mistaken for a real one.
      console.warn(`no workflows at ${workflows}; the CI-boundary assertions below are inert`);
      return;
    }
    expect(files).toContain('ci.yml');
  });

  it('never invokes Playwright, or any browser suite, from a workflow', () => {
    for (const f of files) {
      const yml = read(join(workflows, f));
      expect(yml, `${f} invokes Playwright — the browser suite is local-only`).not.toMatch(/playwright/i);
      expect(yml, `${f} runs the browser suite`).not.toMatch(/test:browser/);
      // `e2e/` here means the Playwright directory. The vitest render battery is
      // `DRIFT_E2E_FULL`, which is a flag rather than a path, so it is unaffected.
      expect(yml, `${f} points a step at the e2e/ directory`).not.toMatch(/\be2e\//);
    }
  });

  it('gates on `npm test`, which is vitest', () => {
    const pkg = JSON.parse(read(join(pkgRoot, 'package.json'))) as { scripts: Record<string, string> };
    expect(pkg.scripts.test).toBe('vitest run');
    // The browser suite exists and is reachable — by its own name, never by `test`.
    expect(pkg.scripts['test:browser']).toMatch(/playwright/);
  });
});

describe('the two suites cannot collect each other', () => {
  it('vitest only collects src/**/*.test.ts — never a .spec.ts under e2e/', () => {
    const cfg = read(join(pkgRoot, 'vitest.config.ts'));
    const include = /include:\s*\[([^\]]+)\]/.exec(cfg)?.[1] ?? '';
    expect(include).toBeTruthy();
    const globs = [...include.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(globs.length).toBeGreaterThan(0);
    for (const g of globs) {
      // Rooted in src/ and named *.test.*: an `e2e/foo.spec.ts` matches neither half.
      expect(g, `vitest include "${g}" could reach outside src/`).toMatch(/^src\//);
      expect(g, `vitest include "${g}" could collect a .spec file`).toMatch(/\.test\.[a-z]+$/);
    }
  });

  it('playwright only collects e2e/, and its specs are .spec.ts', () => {
    const cfg = read(join(pkgRoot, 'e2e', 'playwright.config.ts'));
    expect(cfg).toMatch(/testDir:\s*'\.'/);
    for (const f of readdirSync(join(pkgRoot, 'e2e'))) {
      if (f.endsWith('.config.ts')) continue;
      expect(f, 'a browser spec named *.test.ts would be collected by BOTH runners').toMatch(/\.spec\.ts$/);
    }
  });
});

describe('installing the dependencies never downloads a browser', () => {
  // The quiet one. `npm ci` runs every package's install script, and the `playwright`
  // package HAS historically shipped a postinstall that fetches ~95MB of Chromium.
  // The 1.62 line does not, which is the only reason the browser suite can be a plain
  // devDependency without CI paying for it. If an upgrade brings that script back,
  // fail HERE — the alternative is discovering it as a minute added to every build.
  it('no Playwright package has an install script', () => {
    const lock = JSON.parse(read(join(pkgRoot, 'package-lock.json'))) as {
      packages: Record<string, { hasInstallScript?: boolean }>;
    };
    const offenders = Object.entries(lock.packages)
      .filter(([name, meta]) => /(^|\/)(@playwright\/test|playwright|playwright-core)$/.test(name) && meta.hasInstallScript)
      .map(([name]) => name);
    expect(
      offenders,
      `${offenders.join(', ')} would download a browser during \`npm ci\`. Set ` +
        'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 on the CI install step, or keep the suite off the lockfile.',
    ).toEqual([]);
  });

  it('keeps the browser suite out of the shipped bundle', () => {
    // e2e/ imports @playwright/test; nothing under src/ may, or the extension would
    // try to bundle a test runner.
    const cfg = read(join(pkgRoot, 'vite.config.ts'));
    expect(cfg).not.toMatch(/playwright/i);
  });
});

// ── THE LOCAL MIRROR MUST STAY A MIRROR ──────────────────────────────────────
//
// `extension-ci-test` at the repo root exists so you can run the merge gate before you
// push. Its entire value is the claim "if this passes, chrome-ext passes" — and that
// claim decays silently. Someone adds a seventh step to the workflow, the script keeps
// exiting 0, and it now certifies less than it says while reading exactly the same.
//
// So the sync is a test. Every `run:` in the chrome-ext job must appear in the script,
// and so must the two environment flags that change what the gates actually cover.
describe('extension-ci-test mirrors the chrome-ext CI job', () => {
  const scriptPath = resolve(pkgRoot, '..', 'extension-ci-test');
  const ciPath = join(workflows, 'ci.yml');
  const present = existsSync(scriptPath) && existsSync(ciPath);

  /** The `chrome-ext:` job block — from its header to the next job at the same indent. */
  function chromeExtJob(yml: string): string {
    const lines = yml.split('\n');
    const start = lines.findIndex((l) => /^ {2}chrome-ext:\s*$/.test(l));
    if (start === -1) return '';
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^ {2}[A-Za-z][\w-]*:\s*$/.test(lines[i])) { end = i; break; }
    }
    return lines.slice(start, end).join('\n');
  }

  it('finds both the workflow job and the script', () => {
    if (!present) {
      console.warn(`no ${scriptPath} or ${ciPath}; the mirror assertions below are inert`);
      return;
    }
    expect(chromeExtJob(read(ciPath)), 'ci.yml has no chrome-ext job').not.toBe('');
  });

  it('runs every command the job runs', () => {
    if (!present) return;
    const job = chromeExtJob(read(ciPath));
    const script = read(scriptPath);
    // Single-line `run:` steps only. The `defaults: run:` block has no value on its own
    // line, so it is skipped by construction rather than by a special case.
    const commands = [...job.matchAll(/^\s*run: (.+)$/gm)].map((m) => m[1].trim());
    expect(commands.length, 'no run: steps found — the job parser is broken').toBeGreaterThan(3);
    for (const cmd of commands) {
      expect(
        script,
        `the chrome-ext job runs \`${cmd}\` but extension-ci-test does not. Add the gate ` +
          'to the script (and to NAMES/WHYS so --list stays honest), or the local mirror ' +
          'certifies less than it claims.',
      ).toContain(cmd);
    }
  });

  it('carries the environment flags that widen what the gates cover', () => {
    if (!present) return;
    const job = chromeExtJob(read(ciPath));
    const script = read(scriptPath);
    // Both change what is actually verified, not merely how: without STORE_BUILD the
    // MV3-clean check inspects the wrong bundle, and without E2E_FULL the render battery
    // runs on the gentle fixtures that never produced an overflow.
    for (const flag of ['DRIFT_STORE_BUILD', 'DRIFT_E2E_FULL']) {
      if (!job.includes(flag)) continue;
      expect(script, `the job sets ${flag} but extension-ci-test does not`).toContain(flag);
    }
  });
});
