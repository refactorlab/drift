# =============================================================================
# drift — repo-level orchestration
#
# === The handful you'll actually use ===
#   make help                # this menu (auto-generated)
#   make install             # bootstrap Docker Model Runner + pull MODEL
#   make drift-lab-export    # one-shot production build → dist/drift-lab/<v>/
#
# Sub-projects keep their own Makefiles with deeper targets:
#   - drift-lab/Makefile             (desktop app: dev, compile, ship)
#   - drift-static-profiler/Makefile (CLI analyzer + viewer)
#
# Help is auto-generated: add `## doc string` after any target ':' and it shows
# up in `make help`. `### Section name` lines start a new help section.
# =============================================================================

# --- Config -------------------------------------------------------------------

MODEL        ?= ai/gemma4:latest
CONTEXT_SIZE ?= 40192
DMR_PORT     ?= 12434

# Tauri updater signing keys (gitignored, generated locally by `cargo tauri
# signer generate`). tauri.conf.json's `plugins.updater.pubkey` is set, so
# `cargo tauri build` errors with "A public key has been found, but no
# private key" when these aren't exported. The `.pwd` companion file is
# optional — keys generated with `-w ''` (empty password) don't need it.
TAURI_SIGNING_KEY_FILE      ?= .tauri-keys/drift-lab.key
TAURI_SIGNING_KEY_PWD_FILE  ?= .tauri-keys/drift-lab.key.pwd

BLUE   := \033[1;34m
GREEN  := \033[1;32m
YELLOW := \033[1;33m
CYAN   := \033[1;36m
RED    := \033[1;31m
RESET  := \033[0m

.DEFAULT_GOAL := help
.PHONY: help \
        collect-pr-reviews \
        install check run-llm \
        kill-port kill-port-test kill-bun-sock kill-dev \
        dev setup \
        test test-fast test-all test-profiler test-lab test-clean test-clean-target \
        drift-lab-viewer-bundle \
        drift-lab-build drift-lab-build-release drift-lab-verify \
        drift-lab-export drift-lab-export-clean \
        drift-lab-ci-preflight \
        action-scan-demo action-scan-demo-kotlin-exposed action-scan-demo-self \
        action-scan-demo-self-current-branch \
        action-test action-build \
        audio-deps audio-tts audio-verify audio-voices \
        audio-local audio-local-300 audio-local-500 audio-local-clean \
        action-render-comment action-render-comment-kotlin action-render-comments \
        action-render-comment-self action-render-card-self \
        hello-test hello-test-clean

# Internal: assert the Tauri signing key exists before invoking cargo. Cheaper
# to fail here than wait for the bundle stage to hit the same wall. The key
# file is base64-wrapped — decode the first line and look for "encrypted" to
# detect when a passphrase is required (rsign/minisign tags encrypted keys as
# "rsign encrypted secret key" vs plain "rsign secret key").
define require_tauri_key
	@test -f $(TAURI_SIGNING_KEY_FILE) || { \
	  printf "$(RED)✗$(RESET) Missing $(TAURI_SIGNING_KEY_FILE) — generate with:\n"; \
	  printf "   cd drift-lab/src-tauri && cargo tauri signer generate -w ''\n"; \
	  printf "   (then move the .key / .key.pub files into .tauri-keys/)\n"; \
	  exit 1; \
	}
endef

# Internal: resolve the Tauri signing-key passphrase into $$PASS. Precedence:
#   1. $$TAURI_SIGNING_PRIVATE_KEY_PASSWORD already exported (CI, scripted use)
#   2. .tauri-keys/drift-lab.key.pwd file (gitignored convenience cache —
#      create with `echo -n "yourpass" > .tauri-keys/drift-lab.key.pwd`)
#   3. interactive prompt (default for fresh shells; only happens when the
#      key looks encrypted, so plain-text keys generated with `-w ''` skip it)
#
# Must be invoked inline with the cargo command (single shell line, joined by
# `&& \`) so $$PASS stays in scope — Make spawns a fresh /bin/sh for each
# recipe line, which would otherwise lose the variable.
#
# The `stty -echo` dance hides keystrokes during the prompt without relying
# on `read -s` (a bashism not honoured by /bin/sh on Debian where dash is
# default).
define resolve_tauri_pwd
	if [ -n "$$TAURI_SIGNING_PRIVATE_KEY_PASSWORD" ]; then \
	  PASS="$$TAURI_SIGNING_PRIVATE_KEY_PASSWORD"; \
	elif [ -f "$(TAURI_SIGNING_KEY_PWD_FILE)" ]; then \
	  PASS="$$(cat $(TAURI_SIGNING_KEY_PWD_FILE))"; \
	elif openssl base64 -d -A < $(TAURI_SIGNING_KEY_FILE) 2>/dev/null \
	     | head -c 80 | grep -qi "encrypted"; then \
	  printf "$(BLUE)?$(RESET) Updater key passphrase (input hidden): " >&2; \
	  stty -echo 2>/dev/null; \
	  IFS= read -r PASS; rc=$$?; \
	  stty echo 2>/dev/null; \
	  echo >&2; \
	  [ $$rc -eq 0 ] || { printf "$(RED)✗$(RESET) read aborted\n"; exit 1; }; \
	  [ -n "$$PASS" ] || { printf "$(RED)✗$(RESET) empty passphrase\n"; exit 1; }; \
	else \
	  PASS=""; \
	fi
endef

### Tier 1 (the ones you'll use)

help: ## Show this help (auto-generated from inline doc strings)
	@printf "\n$(BLUE)drift — make targets$(RESET)\n"
	@awk 'BEGIN { FS = ":.*## " } \
		/^### / { printf "\n  $(GREEN)%s$(RESET)\n", substr($$0, 5); next } \
		/^[a-zA-Z0-9_.-]+:.*## / { printf "    $(BLUE)%-26s$(RESET) %s\n", $$1, $$2 }' \
		$(MAKEFILE_LIST)
	@printf "\n  $(GREEN)Sub-project Makefiles$(RESET)\n"
	@printf "    $(BLUE)%-26s$(RESET) %s\n" "make -C drift-lab help"             "desktop app targets (dev, compile, ship)"
	@printf "    $(BLUE)%-26s$(RESET) %s\n" "make -C drift-static-profiler help" "CLI analyzer + viewer targets"
	@printf "    $(BLUE)%-26s$(RESET) %s\n" "make -C drift-chrome-extension help" "Chrome side-panel app targets"
	@printf "\n"

### Whole-repo bootstrap

# `make setup` is the single command a fresh clone runs to become buildable:
# every subproject's deps + the viewer dist that `drift-lab` embeds.
#
# Order is deliberate:
#   1. drift-lab/setup        → rustup, cargo-tauri, icons, npm deps for desktop-ui
#   2. drift-static-profiler/setup → npm deps for viewer/ (rust is a no-op after #1)
#   3. drift-lab-viewer-bundle    → vite build, so cargo doesn't embed the build.rs stub
#   4. action/ npm ci            → GitHub Action source (best-effort)
#
# Idempotent — re-running after a `git pull` is the recommended way to re-sync deps.
setup: ## Install everything across all subprojects (rust + tauri-cli + npm deps + viewer dist + action). Idempotent — run after fresh clone or git pull
	@printf "$(BLUE)═══════════════════════════════════════════════════════════════$(RESET)\n"
	@printf "$(BLUE)drift / setup$(RESET) — bootstrapping the entire repo\n"
	@printf "$(BLUE)═══════════════════════════════════════════════════════════════$(RESET)\n"

	@printf "\n$(CYAN)[1/4] drift-lab — rust + tauri-cli + icons + desktop-ui npm deps$(RESET)\n"
	@$(MAKE) --no-print-directory -C drift-lab setup

	@printf "\n$(CYAN)[2/4] drift-static-profiler — viewer npm deps$(RESET)\n"
	@$(MAKE) --no-print-directory -C drift-static-profiler setup

	@printf "\n$(CYAN)[3/4] viewer dist (so cargo embeds the real viewer, not the build.rs stub)$(RESET)\n"
	@$(MAKE) --no-print-directory drift-lab-viewer-bundle

	@printf "\n$(CYAN)[4/4] action — npm ci$(RESET)\n"
	@if command -v npm >/dev/null 2>&1; then \
	  cd action && npm ci && printf "$(GREEN)✓$(RESET) action deps installed\n"; \
	else \
	  printf "$(YELLOW)!$(RESET) npm not on PATH — skipping action/ (install Node 22+ and re-run if you need it)\n"; \
	fi

	@printf "\n$(GREEN)═══════════════════════════════════════════════════════════════$(RESET)\n"
	@printf "$(GREEN)✓$(RESET) setup complete\n"
	@printf "  Next: $(CYAN)make dev$(RESET) (launches the desktop app + localhost:5151 HTTP server)\n"
	@printf "        $(CYAN)make help$(RESET) (full target list)\n"
	@printf "$(GREEN)═══════════════════════════════════════════════════════════════$(RESET)\n"

### Docker Model Runner

install: ## Enable Model Runner, pull MODEL=..., set CONTEXT_SIZE=... (override on CLI)
	@docker version >/dev/null || { printf "$(RED)✗$(RESET) Docker not running\n"; exit 1; }
	@docker model version >/dev/null 2>&1 || { \
	  printf "$(RED)✗$(RESET) docker model plugin missing — update Docker Desktop to 4.41+\n"; exit 1; }
	@printf "$(BLUE)▶$(RESET) enabling Model Runner on tcp:$(DMR_PORT)\n"
	@docker desktop enable model-runner --tcp $(DMR_PORT) || true
	@printf "$(BLUE)▶$(RESET) pulling $(CYAN)$(MODEL)$(RESET)\n"
	@docker model pull $(MODEL)
	@printf "$(BLUE)▶$(RESET) setting context size to $(CONTEXT_SIZE)\n"
	@docker model configure --context-size $(CONTEXT_SIZE) $(MODEL)
	@printf "$(GREEN)✓$(RESET) ready — try: make check\n"

check: ## Show runner status, loaded models, and current config
	@printf "$(CYAN)── docker model status ──$(RESET)\n"
	@docker model status
	@printf "\n$(CYAN)── docker model list ──$(RESET)\n"
	@docker model list
	@printf "\n$(CYAN)── docker model inspect $(MODEL) ──$(RESET)\n"
	@docker model inspect $(MODEL)

run-llm: ## Reconfigure context-size on a secondary model (ai/gemma4:E4B)
	@docker model configure --context-size 40960 ai/gemma4:E4B

### Dev hygiene

kill-port: ## Kill processes on PORT (default 8000)
	@PORT=$${PORT:-8000}; \
	PIDS=$$(lsof -ti tcp:$$PORT); \
	if [ -z "$$PIDS" ]; then \
	  printf "$(GREEN)✓$(RESET) nothing on port $$PORT\n"; \
	else \
	  printf "$(BLUE)▶$(RESET) killing PIDs on port $$PORT: $$PIDS\n"; \
	  kill -9 $$PIDS; \
	fi

kill-port-test: ## Kill processes on PORT (default 8000) — test-suite variant
	@PORT=$${PORT:-8000}; \
	PIDS=$$(lsof -ti tcp:$$PORT); \
	if [ -z "$$PIDS" ]; then \
	  printf "$(GREEN)✓$(RESET) nothing on port $$PORT\n"; \
	else \
	  printf "$(BLUE)▶$(RESET) killing PIDs on port $$PORT: $$PIDS\n"; \
	  kill -9 $$PIDS; \
	fi

kill-bun-sock: ## Remove stale Bun debugger unix sockets in TMPDIR
	@DIR="$${TMPDIR:-/tmp}"; \
	find "$$DIR" -maxdepth 1 -type s -name '*.sock' \
	  ! -name '*-*' ! -name '*_*' ! -name '*.*.sock' 2>/dev/null \
	  | while read -r s; do \
	    base=$$(basename "$$s" .sock); \
	    case "$$base" in *[!a-z0-9]*) continue;; esac; \
	    [ $${#base} -gt 13 ] && continue; \
	    if ! lsof "$$s" >/dev/null 2>&1; then \
	      printf "$(BLUE)▶$(RESET) removing stale Bun socket: $$s\n"; \
	      rm -f "$$s"; \
	    fi; \
	  done

kill-dev: kill-port kill-port-test kill-bun-sock ## kill-port + kill-port-test + kill-bun-sock (one shot)

### Testing
#
# `make test` is the fast green gate (drift-static-profiler ONLY): the
# 380-ish unit + integration tests for the ORM analyzer. Every test runs
# against the tiny synthetic fixtures in `drift-static-profiler/tests/
# fixtures/` — never against any real / large external codebase.
# Typical wall time on a clean target/: < 5s after the initial build.
#
# `make test-all` adds drift-lab/src-tauri tests. Those include heavy
# live integration tests (openai_live.rs hits Docker Model Runner; the
# repo carries a 469MB GGUF model in tests/.gguf-cache/) — slow and
# environment-dependent. Run when you actually need them, not by default.

test: test-profiler test-lab test-clean ## Run every cargo test suite (drift-static-profiler + drift-lab) and tidy up scan artifacts. ≈5s warm, ≈45s cold

test-fast: test-profiler test-clean ## Fast subset: drift-static-profiler only — skips drift-lab's slow live-LLM tests (≈5s warm)

test-all: test ## Alias for `make test` (kept for backwards compatibility)

test-profiler: ## drift-static-profiler tests (380+ tests, all on small synthetic fixtures, ≈5s total)
	@printf "$(BLUE)▶$(RESET) cargo test — drift-static-profiler\n"
	@cd drift-static-profiler && cargo test --quiet 2>&1 | tee /tmp/.drift-profiler-test.log | \
	  grep -E "^test result|FAILED|error\[" || true
	@if grep -q "FAILED" /tmp/.drift-profiler-test.log 2>/dev/null; then \
	  printf "$(RED)✗$(RESET) drift-static-profiler tests failed\n"; \
	  rm -f /tmp/.drift-profiler-test.log; exit 1; \
	fi
	@rm -f /tmp/.drift-profiler-test.log
	@printf "$(GREEN)✓$(RESET) drift-static-profiler tests passed\n"

test-lab: drift-lab-viewer-bundle ## drift-lab/src-tauri tests (depends on viewer bundle for RustEmbed; includes openai_live.rs)
	@if [ -f drift-lab/src-tauri/Cargo.toml ]; then \
	  printf "$(BLUE)▶$(RESET) cargo test — drift-lab/src-tauri\n"; \
	  cd drift-lab/src-tauri && cargo test --quiet 2>&1 | tee /tmp/.drift-lab-test.log | \
	    grep -E "^test result|FAILED|error\[" || true; \
	  if grep -q "FAILED" /tmp/.drift-lab-test.log 2>/dev/null; then \
	    printf "$(RED)✗$(RESET) drift-lab tests failed\n"; \
	    rm -f /tmp/.drift-lab-test.log; exit 1; \
	  fi; \
	  rm -f /tmp/.drift-lab-test.log; \
	  printf "$(GREEN)✓$(RESET) drift-lab tests passed\n"; \
	else \
	  printf "$(YELLOW)!$(RESET) drift-lab/src-tauri/Cargo.toml not found — skipping\n"; \
	fi

test-clean: ## Remove test scan artifacts (/tmp scans + temp files from older test runs)
	@DIR="$${TMPDIR:-/tmp}"; \
	REMOVED=$$( \
	  find "$$DIR" -maxdepth 2 -name "drift-mg-*" -delete -print 2>/dev/null; \
	  find /tmp -maxdepth 2 -name "drift-mg-*" -delete -print 2>/dev/null; \
	  find "$$DIR" -maxdepth 2 -name "drift-walker-*" -delete -print 2>/dev/null; \
	  find "$$DIR" -maxdepth 2 -name "drift-analyze-*" -delete -print 2>/dev/null; \
	  rm -rf /tmp/orm-out 2>/dev/null && echo "/tmp/orm-out"; \
	); \
	if [ -n "$$REMOVED" ]; then \
	  printf "$(BLUE)▶$(RESET) cleaned test artifacts:\n"; \
	  echo "$$REMOVED" | sed 's/^/    /'; \
	else \
	  printf "$(GREEN)✓$(RESET) no leftover test artifacts\n"; \
	fi

test-clean-target: ## Wipe cargo's target/ dirs (frees the ~1.5 GB of test/dep binaries cargo accumulates). Next build will rebuild from scratch
	@printf "$(BLUE)▶$(RESET) cargo clean (drift-static-profiler)\n"
	@cd drift-static-profiler && cargo clean 2>&1 | tail -1
	@if [ -d drift-lab/src-tauri/target ]; then \
	  printf "$(BLUE)▶$(RESET) cargo clean (drift-lab/src-tauri)\n"; \
	  cd drift-lab/src-tauri && cargo clean 2>&1 | tail -1; \
	fi
	@printf "$(GREEN)✓$(RESET) target/ directories cleaned — next build re-compiles\n"

### Drift Lab — desktop app
# These mirror what .github/workflows/{ci,drift-lab-desktop-build}.yml run,
# so passing locally is strong evidence CI will too. `cargo tauri build`
# internally runs the frontend build via tauri.conf.json's
# beforeBuildCommand, so one target covers the *desktop UI* pipeline — but
# the static-profiler viewer is a SEPARATE frontend that the Rust crate
# embeds at compile time via rust-embed. Every build target below depends
# on `drift-lab-viewer-bundle` so the embedded viewer reflects the live
# `drift-static-profiler/viewer/` sources, not the stub `build.rs` creates
# for fresh clones.

drift-lab-viewer-bundle: ## Build the embedded static-profiler viewer (drift-static-profiler/viewer → dist/). Required before every drift-lab build
	@printf "$(BLUE)▶$(RESET) building static-profiler viewer (npm ci + vite build)\n"
	@cd drift-static-profiler/viewer && \
	  if [ -f package-lock.json ]; then npm ci; else npm install; fi && \
	  npm run build
	@test -f drift-static-profiler/viewer/dist/index.html || { \
	  printf "$(RED)✗$(RESET) viewer build did not produce dist/index.html\n"; exit 1; }
	@printf "$(GREEN)✓$(RESET) viewer dist ready → drift-static-profiler/viewer/dist/\n"

dev: drift-lab-viewer-bundle ## Run the entire desktop app in dev mode (viewer bundled + hot-reload desktop-ui + Rust backend + localhost:5151 HTTP server)
	@printf "$(BLUE)▶$(RESET) launching drift-lab in dev mode — Ctrl+C to stop\n"
	@printf "    Desktop window: opens automatically (Tauri dev)\n"
	@printf "    HTTP server:    $(CYAN)http://127.0.0.1:5151$(RESET) (viewer at /, Swagger at /docs)\n"
	@$(MAKE) --no-print-directory -C drift-lab dev

drift-lab-build: drift-lab-viewer-bundle ## Debug-profile desktop build (~30s, no LTO). Prompts for the updater key passphrase if not cached
	$(require_tauri_key)
	@printf "$(BLUE)▶$(RESET) cargo tauri build --debug\n"
	@$(resolve_tauri_pwd) && cd drift-lab && \
	  TAURI_SIGNING_PRIVATE_KEY="$$(cat ../$(TAURI_SIGNING_KEY_FILE))" \
	  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$$PASS" \
	  cargo tauri build --debug
	@printf "$(GREEN)✓$(RESET) bundles → $(CYAN)drift-lab/src-tauri/target/debug/bundle/$(RESET)\n"

drift-lab-build-release: drift-lab-viewer-bundle ## Release-profile desktop build (matches CI, full LTO, ~5-10min). Prompts for passphrase if not cached
	$(require_tauri_key)
	@printf "$(BLUE)▶$(RESET) cargo tauri build (release)\n"
	@$(resolve_tauri_pwd) && cd drift-lab && \
	  TAURI_SIGNING_PRIVATE_KEY="$$(cat ../$(TAURI_SIGNING_KEY_FILE))" \
	  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$$PASS" \
	  cargo tauri build
	@printf "$(GREEN)✓$(RESET) bundles → $(CYAN)drift-lab/src-tauri/target/release/bundle/$(RESET)\n"

drift-lab-verify: drift-lab-viewer-bundle ## Pre-flight: viewer build + cargo check --release + unit tests + desktop-ui prod build (~30s sanity gate)
	@printf "$(BLUE)▶$(RESET) [1/3] cargo check --release\n"
	@cd drift-lab/src-tauri && cargo check --release
	@printf "$(BLUE)▶$(RESET) [2/3] cargo test --lib\n"
	@cd drift-lab/src-tauri && cargo test --lib
	@printf "$(BLUE)▶$(RESET) [3/3] npm run build (desktop-ui)\n"
	@cd drift-lab/desktop-ui && npm run build
	@printf "$(GREEN)✓$(RESET) verify passed — safe to push\n"

# drift-lab-export — one-shot production export
#
# Runs the release-profile build and copies every distributable artifact
# (.app bundle, .dmg installer, updater tarball + signature, Linux .deb /
# AppImage if present) into dist/drift-lab/<version>/. Produces a clean,
# versioned drop folder you can hand off to QA, attach to a GitHub release,
# or sync to a download bucket — no hunting through target/.
#
# Output layout:
#   dist/drift-lab/<version>/
#     Drift Lab.app/                        # macOS bundle (recursive copy)
#     Drift Lab_<v>_<arch>.dmg              # installer image
#     Drift Lab_<v>_<arch>.app.tar.gz       # updater payload (if signed)
#     Drift Lab_<v>_<arch>.app.tar.gz.sig   # updater signature
#     drift-lab_<v>_amd64.deb               # linux (if compile-linux ran)
#     drift-lab_<v>_amd64.AppImage          # linux (if compile-linux ran)
#     SHA256SUMS                            # checksum manifest
drift-lab-export: ## Production export: release build + copy every artifact → dist/drift-lab/<version>/ + SHA256SUMS
	@VERSION=$$(awk -F\" '/^version *= */ {print $$2; exit}' drift-lab/src-tauri/Cargo.toml); \
	if [ -z "$$VERSION" ]; then \
	  printf "$(RED)✗$(RESET) couldn't read version from drift-lab/src-tauri/Cargo.toml\n"; exit 1; \
	fi; \
	OUT="dist/drift-lab/$$VERSION"; \
	printf "$(BLUE)▶$(RESET) exporting Drift Lab v$$VERSION → $(CYAN)$$OUT$(RESET)\n"; \
	$(MAKE) --no-print-directory drift-lab-build-release; \
	rm -rf "$$OUT"; mkdir -p "$$OUT"; \
	SRC_REL="drift-lab/src-tauri/target/release/bundle"; \
	SRC_LINUX="drift-lab/src-tauri/target-linux/release/bundle"; \
	if [ -d "$$SRC_REL/macos/Drift Lab.app" ]; then \
	  printf "  $(BLUE)•$(RESET) copying macOS .app\n"; \
	  cp -R "$$SRC_REL/macos/Drift Lab.app" "$$OUT/"; \
	fi; \
	find "$$SRC_REL" -maxdepth 3 -type f \
	  \( -name '*.dmg' -o -name '*.app.tar.gz' -o -name '*.app.tar.gz.sig' \) \
	  -exec cp {} "$$OUT/" \; 2>/dev/null || true; \
	if [ -d "$$SRC_LINUX" ]; then \
	  printf "  $(BLUE)•$(RESET) copying Linux bundles\n"; \
	  find "$$SRC_LINUX" -maxdepth 3 -type f \
	    \( -name '*.deb' -o -name '*.AppImage' -o -name '*.rpm' \) \
	    -exec cp {} "$$OUT/" \; 2>/dev/null || true; \
	fi; \
	printf "  $(BLUE)•$(RESET) computing SHA256SUMS\n"; \
	( cd "$$OUT" && find . -maxdepth 1 -type f ! -name SHA256SUMS \
	    -exec shasum -a 256 {} + | sed 's|  \./|  |' > SHA256SUMS ) || true; \
	printf "$(GREEN)✓$(RESET) exported to $(CYAN)$$OUT$(RESET)\n"; \
	ls -1 "$$OUT" | sed 's/^/    /'

drift-lab-export-clean: ## Wipe dist/drift-lab/ so the next drift-lab-export starts clean
	@printf "$(BLUE)▶$(RESET) rm -rf dist/drift-lab\n"
	@rm -rf dist/drift-lab
	@printf "$(GREEN)✓$(RESET) cleaned\n"

# drift-lab-ci-preflight — cheap local mirror of the PR-build workflow
#
# Runs everything the CI workflow runs that's host-independent:
#   1. Build the embedded static-profiler viewer (required for the desktop
#      crate's RustEmbed to pick up the real dist/, not the build.rs stub).
#   2. Read the drift-lab version via the same script CI uses.
#   3. Run the CI helper-script self-tests (compute-shasums, read-version)
#      against synthetic fixtures — so logic bugs surface here, not on the
#      ~10-minute matrix runners.
#
# Skipped on purpose: `cargo tauri build` (5-10min, needs a signing key)
# and `cargo test --lib` — those live in `drift-lab-verify` / `drift-lab-
# build-release`. Run those first if you want the full mirror.
drift-lab-ci-preflight: drift-lab-viewer-bundle ## CI parity check — viewer + helper-script tests + version sanity (skips cargo build/test; cheap)
	@printf "$(BLUE)▶$(RESET) reading drift-lab version\n"
	@v=$$(bash drift-lab/scripts/ci/read-version.sh); \
	  printf "    drift-lab v$(CYAN)%s$(RESET)\n" "$$v"
	@printf "$(BLUE)▶$(RESET) running CI helper-script self-tests\n"
	@bash drift-lab/scripts/ci/test.sh
	@printf "$(GREEN)✓$(RESET) preflight passed\n"
	@printf "    (run $(CYAN)make drift-lab-verify$(RESET) for the heavier mirror: cargo check + lib tests)\n"

### Drift Action — GitHub Action (action/) + scan-pr integration
# Targets that exercise the end-to-end scanner → action JSON contract,
# simulating EXACTLY what the GitHub Action wrapper has access to at
# runtime. Per
#   - actions/checkout@v4 docs (https://github.com/actions/checkout)
#   - tj-actions/changed-files docs (https://github.com/tj-actions/changed-files)
#   - github.event.pull_request context
# the Action can compute:
#   - changed files list      → `git diff --name-only --diff-filter=ACMRT $BASE $HEAD`
#   - diff stats              → `git diff --numstat $BASE $HEAD`
#   - commit messages         → `git log $BASE..$HEAD --format=%B%x00`
#   - PR title/body/labels    → from `$GITHUB_EVENT_PATH` JSON
# These four artifacts are everything the algorithms need. The make
# targets below SIMULATE all four with realistic fixture data so the
# downstream renderer (action/dist/index.js) sees the SAME JSON shape
# it will see in production.

# Config — override on CLI to point at a different fixture:
#   make action-scan-demo FIXTURE=java-spring
DRIFT_ACTION_FIXTURE        ?= python-fastapi
DRIFT_ACTION_CHANGED        ?= app/services.py app/repositories.py app/db.py
DRIFT_ACTION_OUTPUT         ?= tmp/scan-pr-output.json
DRIFT_ACTION_TMPDIR         ?= tmp/action-inputs
# Rendered PR-comment markdown (what `octokit.rest.issues.createComment` would
# upload as the `body` field). Same string the action posts in CI — handy for
# eyeballing the comment before pushing.
DRIFT_ACTION_COMMENT        ?= tmp/pr-comment-python-fastapi.md
DRIFT_ACTION_COMMENT_KOTLIN ?= tmp/pr-comment-kotlin-ktor.md
# The "no code to analyze" notice posted on a docs/config-only PR (no scan).
DRIFT_ACTION_COMMENT_NOSRC  ?= tmp/pr-comment-no-source.md

# Realistic synthesized inputs that mirror what the Action wrapper
# pipes into scan-pr on a real PR. Override any of these with custom
# files if you want to test edge cases.
#   commits:      4 conventional-commit messages (feat / fix / perf / docs)
#   diff stats:   git numstat format (additions TAB deletions TAB path)
#   pr-context:   JSON matching the OpenAPI PrContext component shape
### Drift Action — local CI parity test (act)
# Runs the action's own self-test workflow inside a Docker-based GitHub
# runner (via `nektos/act`) — the closest you can get to a real GitHub
# Actions run without pushing to a remote.
#
# `--bind` mounts the local repo into the container (vs. the default
# copy), so `uses: ./` in the workflow resolves to OUR action.yml.
# This is the canonical self-test pattern used by actions/checkout,
# actions/setup-node, etc. — checkout the workspace, then `uses: ./`
# the local action.
#
# Required tools (installed via `brew install act` and Docker Desktop):
#   - act    ≥ 0.2.88
#   - docker daemon running
#
# Event payload: action/.dev/event.json (mock pull_request webhook).

# Cross-compile drift-static-profiler to linux/amd64 inside a Linux Docker
# container so it runs in the act-emulated GitHub runner. The host (macOS,
# Windows) produces a binary that wouldn't otherwise be executable in the
# Linux container.
#
# Why a separate target dir? `target/` on the host holds the host-arch
# build artifacts (macOS .dylib paths, .rmeta, etc.); reusing it for a
# Linux cross-build corrupts both. `tmp/drift-profiler-linux/target` is
# entirely owned by the docker build, gitignored, and dropped by
# `hello-test-clean` below.
DRIFT_PROFILER_LINUX_TARGET := $(PWD)/tmp/drift-profiler-linux/target
DRIFT_PROFILER_LINUX_BIN    := $(DRIFT_PROFILER_LINUX_TARGET)/release/drift-static-profiler

$(DRIFT_PROFILER_LINUX_BIN): drift-static-profiler/Cargo.toml drift-static-profiler/Cargo.lock
	@docker info >/dev/null 2>&1 || { \
	  printf "$(RED)✗$(RESET) Docker daemon not running — start Docker Desktop and retry\n"; exit 1; }
	@mkdir -p $(DRIFT_PROFILER_LINUX_TARGET)
	@printf "$(BLUE)▶$(RESET) cross-building drift-static-profiler for linux/amd64 via docker\n"
	@printf "    (one-time pull + first build ~3-5 min; rebuilds are incremental ~10s)\n"
	@docker run --rm \
	  --platform linux/amd64 \
	  -v $(PWD)/drift-static-profiler:/src \
	  -v $(DRIFT_PROFILER_LINUX_TARGET):/src/target \
	  -w /src \
	  rust:bookworm \
	  cargo build --release --quiet
	@test -x $(DRIFT_PROFILER_LINUX_BIN) || { printf "$(RED)✗$(RESET) cross-build produced no binary\n"; exit 1; }
	@printf "$(GREEN)✓$(RESET) linux binary at $(CYAN)$(DRIFT_PROFILER_LINUX_BIN)$(RESET)\n"

hello-test: $(DRIFT_PROFILER_LINUX_BIN) ## Run hello+scan action locally via `act` (uses cross-built linux binary)
	@command -v act >/dev/null 2>&1 || { \
	  printf "$(RED)✗$(RESET) act not installed — run: $(CYAN)brew install act$(RESET)\n"; exit 1; }
	@printf "$(BLUE)▶$(RESET) running .github/workflows/drift-hello-test.yml under act\n"
	@# DRIFT_PROFILER_LOCAL_BIN inside the container points at the SAME
	@# path the host sees (because --bind mounts the workspace), so the
	@# install-profiler.sh local-fast-path triggers and skips the
	@# GitHub-Release download. The cross-built linux/amd64 binary
	@# matches the runner-container arch so it executes cleanly.
	@act pull_request \
	  -W .github/workflows/drift-hello-test.yml \
	  -e action/.dev/event.json \
	  -P ubuntu-latest=catthehacker/ubuntu:act-latest \
	  --container-architecture linux/amd64 \
	  --bind \
	  --env DRIFT_PROFILER_LOCAL_BIN=$(DRIFT_PROFILER_LINUX_BIN) \
	  2>&1 | grep -E "(👋|🛠|📂|🌿|🔁|🔖|📦|🔬|📊|^  (schema|mode|tool|changed|roots|unreachable|pr_review|suggestions):|Success|Failure|error)" | head -40
	@printf "$(GREEN)✓$(RESET) hello-test complete — see output above\n"

hello-test-clean: ## Drop the cross-built linux binary + its target dir (forces a fresh build next time)
	@rm -rf $(PWD)/tmp/drift-profiler-linux
	@printf "$(GREEN)✓$(RESET) cleaned tmp/drift-profiler-linux\n"

action-scan-demo: ## scan-pr on fastapi WITH realistic Action inputs (commits + diff-stats + pr-context)
	@mkdir -p $$(dirname $(DRIFT_ACTION_OUTPUT)) $(DRIFT_ACTION_TMPDIR)
	@if [ ! -x drift-static-profiler/target/debug/drift-static-profiler ]; then \
	  printf "$(BLUE)▶$(RESET) building drift-static-profiler (debug)\n"; \
	  cd drift-static-profiler && cargo build --quiet; \
	fi
	@printf "$(BLUE)▶$(RESET) synthesizing realistic Action-context inputs (commits, diff-stats, pr-context)\n"
	@# Realistic Conventional-Commits stream — what `git log --format=%B%x00 $$BASE..$$HEAD` emits
	@printf 'feat(orders): introduce OrderService layer\0fix: handle empty payload\n\nFixes #42\0perf: batch validation pass\0docs(README): document the new endpoint\0' \
	  > $(DRIFT_ACTION_TMPDIR)/commits.txt
	@# Realistic `git diff --numstat` output — additions TAB deletions TAB path
	@printf '32\t5\tapp/services.py\n18\t2\tapp/repositories.py\n4\t8\tapp/db.py\n' \
	  > $(DRIFT_ACTION_TMPDIR)/diff-stats.tsv
	@# Realistic PR-context JSON — mirrors $$GITHUB_EVENT_PATH .pull_request shape
	@printf '%s\n' \
	    '{' \
	    '  "title": "feat(orders): introduce OrderService layer",' \
	    '  "body": "Splits order creation into a dedicated service. Fixes #42. Resolves #58. Replaces inline DB writes with a thin repository.",' \
	    '  "number": 36,' \
	    '  "base": { "sha": "deadbeef" }, "head": { "sha": "cafebabe" }' \
	    '}' \
	  > $(DRIFT_ACTION_TMPDIR)/pr-context.json
	@printf "$(BLUE)▶$(RESET) scan-pr (fastapi · $(words $(DRIFT_ACTION_CHANGED)) changed files · with FULL Action context)\n"
	@printf '%s\n' $(DRIFT_ACTION_CHANGED) | \
	  drift-static-profiler/target/debug/drift-static-profiler scan-pr \
	    drift-static-profiler/tests/fixtures/$(DRIFT_ACTION_FIXTURE) \
	    --changed-files-stdin \
	    --commits $(DRIFT_ACTION_TMPDIR)/commits.txt \
	    --diff-stats $(DRIFT_ACTION_TMPDIR)/diff-stats.tsv \
	    --pr-context-file $(DRIFT_ACTION_TMPDIR)/pr-context.json \
	    --pretty \
	    --output $(DRIFT_ACTION_OUTPUT) \
	  2>&1 | grep -E "^(✓|✗|note:) " || true
	@SIZE=$$(wc -c < $(DRIFT_ACTION_OUTPUT) | tr -d ' '); \
	  printf "$(GREEN)✓$(RESET) wrote $(CYAN)$(DRIFT_ACTION_OUTPUT)$(RESET) ($$SIZE bytes)\n"
	@if command -v jq >/dev/null 2>&1; then \
	  printf "    pr_scope changed:        "; jq -r '.pr_scope.changed_files | length' $(DRIFT_ACTION_OUTPUT); \
	  printf "    pr_review present?       "; jq -r 'has("pr_review")' $(DRIFT_ACTION_OUTPUT); \
	  printf "    counts: feat / fix / issues / new_tests: "; \
	    jq -r '[.pr_review.counts.features.value, .pr_review.counts.bug_fixes.value, .pr_review.counts.issues_resolved.value, .pr_review.counts.new_test_files.value] | @csv' $(DRIFT_ACTION_OUTPUT); \
	  printf "    business_logic.summary:  "; jq -r '.pr_review.business_logic.summary | tostring | .[0:80]' $(DRIFT_ACTION_OUTPUT); \
	  printf "    value_money loc_added:   "; jq -r '.pr_review.value_card.axes[0].inputs.loc_added' $(DRIFT_ACTION_OUTPUT); \
	  printf "    bottom_line:             "; jq -r '.pr_review.value_card.bottom_line' $(DRIFT_ACTION_OUTPUT); \
	  printf "    risks count:             "; jq -r '.pr_review.visual_summary.risks.items | length' $(DRIFT_ACTION_OUTPUT); \
	  printf "    code_suggestions:        "; jq -r '.pr_review.code_suggestions | length' $(DRIFT_ACTION_OUTPUT); \
	fi
	@printf "    Open $(CYAN)$(DRIFT_ACTION_OUTPUT)$(RESET) to inspect the full JSON.\n"
	@# Render the exact PR-comment markdown the action would post for this scan,
	@# so reviewers can preview the comment body next to the raw JSON.
	@$(MAKE) --no-print-directory action-render-comment

# Per-fixture demo for the Kotlin / Ktor + Exposed-ORM fixture.
# Same realistic-Action-context plumbing as action-scan-demo but pinned
# to the kotlin-ktor fixture's actual file layout
# (`src/main/kotlin/com/example/...`). The pr_review block then
# surfaces Kotlin-specific signals (kotlin schema-validation libs,
# kotlin test discovery patterns, kotlin file-language detection).
DRIFT_ACTION_KOTLIN_OUTPUT ?= tmp/scan-pr-output-kotlin-ktor.json
DRIFT_ACTION_KOTLIN_TMPDIR ?= tmp/action-inputs-kotlin
action-scan-demo-kotlin-exposed: ## scan-pr on kotlin-ktor WITH realistic Action inputs
	@mkdir -p $$(dirname $(DRIFT_ACTION_KOTLIN_OUTPUT)) $(DRIFT_ACTION_KOTLIN_TMPDIR)
	@if [ ! -x drift-static-profiler/target/debug/drift-static-profiler ]; then \
	  printf "$(BLUE)▶$(RESET) building drift-static-profiler (debug)\n"; \
	  cd drift-static-profiler && cargo build --quiet; \
	fi
	@printf "$(BLUE)▶$(RESET) synthesizing realistic Action-context inputs (commits, diff-stats, pr-context)\n"
	@printf 'feat(orders): introduce OrdersService\0fix: handle null order ids\n\nFixes #11\0perf: batch query loop in OrdersRepository\0refactor: thin OrdersHandler\0' \
	  > $(DRIFT_ACTION_KOTLIN_TMPDIR)/commits.txt
	@printf '24\t3\tsrc/main/kotlin/com/example/handlers/OrdersHandler.kt\n18\t1\tsrc/main/kotlin/com/example/services/OrdersService.kt\n12\t4\tsrc/main/kotlin/com/example/repos/OrdersRepository.kt\n' \
	  > $(DRIFT_ACTION_KOTLIN_TMPDIR)/diff-stats.tsv
	@printf '%s\n' \
	    '{' \
	    '  "title": "feat(orders): introduce OrdersService layer",' \
	    '  "body": "Split orders into Handler/Service/Repository. Resolves #11.",' \
	    '  "number": 7,' \
	    '  "base": { "sha": "00000000" }, "head": { "sha": "11111111" }' \
	    '}' \
	  > $(DRIFT_ACTION_KOTLIN_TMPDIR)/pr-context.json
	@printf "$(BLUE)▶$(RESET) scan-pr (kotlin-ktor · 3 changed files · with FULL Action context)\n"
	@printf '%s\n' \
	    "src/main/kotlin/com/example/handlers/OrdersHandler.kt" \
	    "src/main/kotlin/com/example/services/OrdersService.kt" \
	    "src/main/kotlin/com/example/repos/OrdersRepository.kt" \
	  | drift-static-profiler/target/debug/drift-static-profiler scan-pr \
	      drift-static-profiler/tests/fixtures/kotlin-ktor \
	      --changed-files-stdin \
	      --commits $(DRIFT_ACTION_KOTLIN_TMPDIR)/commits.txt \
	      --diff-stats $(DRIFT_ACTION_KOTLIN_TMPDIR)/diff-stats.tsv \
	      --pr-context-file $(DRIFT_ACTION_KOTLIN_TMPDIR)/pr-context.json \
	      --pretty \
	      --output $(DRIFT_ACTION_KOTLIN_OUTPUT) \
	  2>&1 | grep -E "^(✓|✗|note:) " || true
	@SIZE=$$(wc -c < $(DRIFT_ACTION_KOTLIN_OUTPUT) | tr -d ' '); \
	  printf "$(GREEN)✓$(RESET) wrote $(CYAN)$(DRIFT_ACTION_KOTLIN_OUTPUT)$(RESET) ($$SIZE bytes)\n"
	@if command -v jq >/dev/null 2>&1; then \
	  printf "    pr_scope changed:        "; jq -r '.pr_scope.changed_files | length' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	  printf "    counts: feat / fix / issues / new_tests: "; \
	    jq -r '[.pr_review.counts.features.value, .pr_review.counts.bug_fixes.value, .pr_review.counts.issues_resolved.value, .pr_review.counts.new_test_files.value] | @csv' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	  printf "    business_logic.summary:  "; jq -r '.pr_review.business_logic.summary | tostring | .[0:80]' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	  printf "    value_money loc_added:   "; jq -r '.pr_review.value_card.axes[0].inputs.loc_added' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	  printf "    bottom_line:             "; jq -r '.pr_review.value_card.bottom_line' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	  printf "    risks count:             "; jq -r '.pr_review.visual_summary.risks.items | length' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	  printf "    data_structures:         "; jq -r '.pr_review.architecture_flow.data_structures | length' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	  printf "    kotlin schema-val libs:  "; jq -r '.pr_review_ext.tech_debt.schema_validation.per_language_known_libraries.kotlin | length' $(DRIFT_ACTION_KOTLIN_OUTPUT); \
	fi
	@printf "    Open $(CYAN)$(DRIFT_ACTION_KOTLIN_OUTPUT)$(RESET) to inspect the full JSON.\n"
	@$(MAKE) --no-print-directory action-render-comment-kotlin

# ── Self-scan demo: profile THIS repo's own branch as a PR (dogfood) ─────
# action-scan-demo[-kotlin-exposed] feed SYNTHETIC fixture inputs. This one
# sources the four Action inputs from THIS repo's REAL diff vs main — the exact
# shapes action.yml derives in CI (see its "Build diff stats + commits" step).
# For the CURRENT branch it diffs the WORKING TREE (so uncommitted edits count);
# for any other branch it diffs that branch's committed tip. Base is always the
# merge-base with main:
#   changed.txt      git diff --name-only   --diff-filter=ACMRT  <base> [branch]
#   diff-stats.tsv   git diff --numstat                          <base> [branch]  (adds⇥dels⇥path)
#   diff-status.tsv  git diff --name-status --diff-filter=ACMRTD <base> [branch]
#   commits.txt      git log  --format=%B%x00 <base>..<branch|HEAD>               (NUL-separated)
# then runs scan-pr over the repo root (.) so Drift profiles ITSELF. The walker
# hard-skips node_modules/target/build, so the polyglot monorepo scans cleanly.
#
#   make action-scan-demo-self                            # default branch
#   make action-scan-demo-self DRIFT_SELF_BRANCH=my-feat  # any local branch
#
# DRIFT_SELF_BRANCH defaults to the CURRENT branch whenever it has ANYTHING to
# show vs main — either uncommitted working-tree edits OR commits ahead — so a
# bare `make action-scan-demo-self` profiles whatever you're working on right
# now. Falls back to desktop-fullpipelile only when the tree is clean AND level
# with main (e.g. a fresh checkout), so the demo still has a diff to render.
DRIFT_SELF_BASE    ?= main
DRIFT_SELF_BRANCH  ?= $(shell b=$$(git rev-parse --abbrev-ref HEAD 2>/dev/null); base=$$(git merge-base $(DRIFT_SELF_BASE) HEAD 2>/dev/null); d=$$( { git diff --name-only --diff-filter=ACMRT "$$base" 2>/dev/null; git diff --name-only --diff-filter=ACMRT "$$base" HEAD 2>/dev/null; } ); if [ -n "$$b" ] && [ -n "$$base" ] && [ -n "$$d" ]; then echo "$$b"; else echo desktop-fullpipelile; fi)
DRIFT_SELF_TMPDIR  ?= tmp/action-inputs-self
DRIFT_SELF_OUTPUT  ?= tmp/scan-pr-output-self.json
DRIFT_SELF_COMMENT ?= tmp/pr-comment-self.md
DRIFT_SELF_CARD    ?= tmp/pr-card-self.svg
DRIFT_SELF_CARD_MD ?= tmp/pr-card-inline.md
action-scan-demo-self: ## scan-pr over THIS repo from a real branch diff vs main (dogfood)
	@command -v jq >/dev/null 2>&1 || { printf "$(RED)✗$(RESET) jq required for this target — $(CYAN)brew install jq$(RESET)\n"; exit 1; }
	@mkdir -p $$(dirname $(DRIFT_SELF_OUTPUT)) $(DRIFT_SELF_TMPDIR)
	@if ! drift-static-profiler/target/debug/drift-static-profiler scan-pr --help >/dev/null 2>&1; then \
	  printf "$(BLUE)▶$(RESET) building drift-static-profiler (debug — binary missing or pre-scan-pr)\n"; \
	  cd drift-static-profiler && cargo build --quiet; \
	fi
	@set -e; \
	branch="$(DRIFT_SELF_BRANCH)"; base_ref="$(DRIFT_SELF_BASE)"; \
	current=$$(git rev-parse --abbrev-ref HEAD 2>/dev/null); \
	git rev-parse --verify "$$branch" >/dev/null 2>&1 || { \
	  printf "$(RED)✗$(RESET) branch $(CYAN)%s$(RESET) not found — set $(CYAN)DRIFT_SELF_BRANCH=<name>$(RESET)\n" "$$branch"; exit 1; }; \
	if [ "$$branch" = "$$current" ] || [ "$$branch" = HEAD ]; then \
	  ref=HEAD; range_end=""; mode="working tree"; \
	else \
	  ref="$$branch"; range_end="$$branch"; mode="committed tip"; \
	fi; \
	head_sha=$$(git rev-parse "$$ref"); \
	base=$$(git merge-base "$$base_ref" "$$ref" 2>/dev/null || git rev-parse "$$base_ref^{commit}"); \
	git diff --name-only   --find-renames --diff-filter=ACMRT  "$$base" $$range_end > $(DRIFT_SELF_TMPDIR)/changed.txt; \
	nfiles=$$(wc -l < $(DRIFT_SELF_TMPDIR)/changed.txt | tr -d ' '); \
	if [ "$$nfiles" -eq 0 ]; then \
	  printf "$(RED)✗$(RESET) no changed files for %s [%s] vs %s — tree clean and no commits ahead. Edit a file or set $(CYAN)DRIFT_SELF_BRANCH=<branch>$(RESET)\n" "$$branch" "$$mode" "$$base_ref"; exit 1; fi; \
	git diff --numstat     --find-renames                      "$$base" $$range_end > $(DRIFT_SELF_TMPDIR)/diff-stats.tsv; \
	git diff --name-status --find-renames --diff-filter=ACMRTD "$$base" $$range_end > $(DRIFT_SELF_TMPDIR)/diff-status.tsv; \
	git log  --format=%B%x00                                   "$$base..$${range_end:-HEAD}" > $(DRIFT_SELF_TMPDIR)/commits.txt; \
	ncommits=$$(git rev-list --count "$$base..$${range_end:-HEAD}"); \
	base_short=$$(git rev-parse --short=12 "$$base"); \
	title=$$(git log -1 --format=%s "$$ref" 2>/dev/null); [ -n "$$title" ] || title="WIP on $$branch"; \
	slug=$$(git remote get-url origin 2>/dev/null | sed -E 's#^git@[^:]+:##; s#^https?://[^/]+/##; s#\.git$$##'); \
	[ -n "$$slug" ] || slug="local/drift"; \
	author=$$(git config user.name 2>/dev/null || echo drift); \
	body=$$(printf 'Self-scan of `%s` (%s) — %s commit(s), %s file(s) vs `%s`. Synthesized by `make action-scan-demo-self` for local Drift dogfooding.' "$$branch" "$$mode" "$$ncommits" "$$nfiles" "$$base_ref"); \
	jq -n --arg t "$$title" --arg b "$$body" --arg base "$$base" --arg head "$$head_sha" \
	  '{title:$$t, body:$$b, number:0, base:{sha:$$base}, head:{sha:$$head}}' > $(DRIFT_SELF_TMPDIR)/pr-context.json; \
	jq -n --arg t "$$title" --arg url "https://github.com/$$slug/pull/0" --arg ref "$$branch" \
	  --arg head "$$head_sha" --arg base "$$base_ref" --arg login "$$author" \
	  --arg owner "$${slug%%/*}" --arg repo "$${slug##*/}" \
	  '{pull_request:{number:0,title:$$t,html_url:$$url,head:{ref:$$ref,sha:$$head},base:{ref:$$base},user:{login:$$login}},repository:{owner:{login:$$owner},name:$$repo}}' > $(DRIFT_SELF_TMPDIR)/event.json; \
	printf "$(BLUE)▶$(RESET) self-scan $(CYAN)%s$(RESET) [%s] vs $(CYAN)%s$(RESET) — merge-base %s · %s file(s) · %s commit(s)\n" "$$branch" "$$mode" "$$base_ref" "$$base_short" "$$nfiles" "$$ncommits"; \
	drift-static-profiler/target/debug/drift-static-profiler scan-pr . \
	    --changed-files $(DRIFT_SELF_TMPDIR)/changed.txt \
	    --commits $(DRIFT_SELF_TMPDIR)/commits.txt \
	    --diff-stats $(DRIFT_SELF_TMPDIR)/diff-stats.tsv \
	    --diff-status $(DRIFT_SELF_TMPDIR)/diff-status.tsv \
	    --pr-context-file $(DRIFT_SELF_TMPDIR)/pr-context.json \
	    --base-sha "$$base" \
	    --pretty --output $(DRIFT_SELF_OUTPUT) \
	  2>&1 | grep -E "^(✓|✗|note:) " || true
	@SIZE=$$(wc -c < $(DRIFT_SELF_OUTPUT) | tr -d ' '); \
	  printf "$(GREEN)✓$(RESET) wrote $(CYAN)$(DRIFT_SELF_OUTPUT)$(RESET) ($$SIZE bytes)\n"
	@if command -v jq >/dev/null 2>&1; then \
	  printf "    pr_scope changed:        "; jq -r '.pr_scope.changed_files | length' $(DRIFT_SELF_OUTPUT); \
	  printf "    pr_review present?       "; jq -r 'has("pr_review")' $(DRIFT_SELF_OUTPUT); \
	  printf "    counts: feat / fix / issues / new_tests: "; \
	    jq -r '[.pr_review.counts.features.value, .pr_review.counts.bug_fixes.value, .pr_review.counts.issues_resolved.value, .pr_review.counts.new_test_files.value] | @csv' $(DRIFT_SELF_OUTPUT); \
	  printf "    bottom_line:             "; jq -r '.pr_review.value_card.bottom_line' $(DRIFT_SELF_OUTPUT); \
	  printf "    code_suggestions:        "; jq -r '.pr_review.code_suggestions | length' $(DRIFT_SELF_OUTPUT); \
	fi
	@printf "    Open $(CYAN)$(DRIFT_SELF_OUTPUT)$(RESET) to inspect the full JSON.\n"
	@$(MAKE) --no-print-directory action-render-comment-self

# ── Self-scan, pinned to the current branch (no demo fallback) ──────────
# action-scan-demo-self AUTO-DETECTS what to scan: it profiles the current
# branch only when that branch has something to show vs main, and otherwise
# silently falls back to the `desktop-fullpipelile` demo branch so the canned
# demo always renders SOMETHING. That fallback is the wrong default when you
# specifically want "profile exactly what I have checked out RIGHT NOW".
#
# This target removes the guesswork: it pins DRIFT_SELF_BRANCH to the CURRENT
# branch unconditionally, then delegates to action-scan-demo-self — which, for
# the current branch, diffs the WORKING TREE (staged + unstaged) plus every
# commit ahead against the merge-base with main. So it captures your full
# uncommitted-and-committed state vs main into the four Action inputs in
# $(DRIFT_SELF_TMPDIR) (changed.txt / diff-stats.tsv / diff-status.tsv /
# commits.txt + the synthesized pr-context.json & event.json) and scans the
# repo. If the branch is clean AND level with main it errors ("nothing to
# scan") instead of inventing a demo diff.
#
#   make action-scan-demo-self-current-branch
#
# Implemented as a thin override so the (subtle) git plumbing and scan
# invocation stay in ONE place: the command-line `DRIFT_SELF_BRANCH=` beats the
# `?=` auto-detect default in the sub-make, which is exactly what disables the
# fallback — and beats any DRIFT_SELF_BRANCH inherited from the environment too.
action-scan-demo-self-current-branch: ## scan-pr over THIS repo's CURRENT branch + working tree vs main (no demo fallback)
	@cur=$$(git rev-parse --abbrev-ref HEAD 2>/dev/null); \
	if [ -z "$$cur" ]; then \
	  printf "$(RED)✗$(RESET) not inside a git work tree — cannot resolve current branch\n"; exit 1; \
	fi; \
	if [ "$$cur" = HEAD ]; then \
	  printf "$(YELLOW)!$(RESET) detached HEAD — scanning detached commit(s) + working tree vs $(CYAN)$(DRIFT_SELF_BASE)$(RESET)\n"; \
	fi; \
	$(MAKE) --no-print-directory action-scan-demo-self DRIFT_SELF_BRANCH="$$cur"

# ── PR-comment renderers ────────────────────────────────────────────────
# Render the scan-pr JSON into the exact GitHub-Flavored Markdown body the
# action would POST as `issues.createComment.body`. Useful for:
#   - eyeballing the comment before opening a PR
#   - diffing rendered output across fixtures
#   - feeding the .md into a markdown previewer (VS Code, GitHub gist) to
#     confirm mermaid / quadrantChart / mindmap / <details> render the way
#     the spec mockup at action/pr36-github-ui-example.html expects.
#
# Inputs: tmp/scan-pr-output*.json (produced by action-scan-demo[-kotlin-exposed])
# Outputs: tmp/pr-comment-*.md
action-render-comment: ## Render tmp/scan-pr-output.json → tmp/pr-comment-python-fastapi.md (markdown the action would post)
	@test -s $(DRIFT_ACTION_OUTPUT) || { \
	  printf "$(RED)✗$(RESET) $(DRIFT_ACTION_OUTPUT) missing or empty — run $(CYAN)make action-scan-demo$(RESET) first\n"; \
	  exit 1; }
	@printf "$(BLUE)▶$(RESET) rendering PR-comment markdown ($(DRIFT_ACTION_OUTPUT) → $(DRIFT_ACTION_COMMENT))\n"
	@node --experimental-strip-types --no-warnings \
	  action/scripts/render-comment.ts $(DRIFT_ACTION_OUTPUT) $(DRIFT_ACTION_COMMENT) action/.dev/event.json \
	  | sed 's/^/    /'

action-render-comment-kotlin: ## Render tmp/scan-pr-output-kotlin-ktor.json → tmp/pr-comment-kotlin-ktor.md
	@test -s $(DRIFT_ACTION_KOTLIN_OUTPUT) || { \
	  printf "$(RED)✗$(RESET) $(DRIFT_ACTION_KOTLIN_OUTPUT) missing or empty — run $(CYAN)make action-scan-demo-kotlin-exposed$(RESET) first\n"; \
	  exit 1; }
	@printf "$(BLUE)▶$(RESET) rendering PR-comment markdown ($(DRIFT_ACTION_KOTLIN_OUTPUT) → $(DRIFT_ACTION_COMMENT_KOTLIN))\n"
	@node --experimental-strip-types --no-warnings \
	  action/scripts/render-comment.ts $(DRIFT_ACTION_KOTLIN_OUTPUT) $(DRIFT_ACTION_COMMENT_KOTLIN) action/.dev/event.json \
	  | sed 's/^/    /'

action-render-comments: action-render-comment action-render-comment-kotlin ## Render BOTH fixtures' PR-comment markdown

action-render-no-source: ## Render the docs/config-only "no code to analyze" notice → tmp/pr-comment-no-source.md (needs NO scan output)
	@printf "$(BLUE)▶$(RESET) rendering no-source PR notice (→ $(DRIFT_ACTION_COMMENT_NOSRC))\n"
	@node --experimental-strip-types --no-warnings \
	  action/scripts/render-no-source.ts $(DRIFT_ACTION_COMMENT_NOSRC) action/.dev/event.json \
	  | sed 's/^/    /'
	@printf "    preview MD: $(CYAN)code $(DRIFT_ACTION_COMMENT_NOSRC)$(RESET) (⇧⌘V)\n"

action-test-no-source: ## Run ONLY the no-source renderer test suite (fast, no scan needed)
	@printf "$(BLUE)▶$(RESET) node --test (render-no-source)\n"
	@cd action && node --test --experimental-strip-types --no-warnings src/__tests__/render-no-source.test.ts 2>&1 \
	  | grep -E "^(✔|✖|ℹ tests|ℹ pass|ℹ fail) "

action-render-comment-self: ## Render tmp/scan-pr-output-self.json → tmp/pr-comment-self.md (uses the self-scan's synthesized event.json)
	@test -s $(DRIFT_SELF_OUTPUT) || { \
	  printf "$(RED)✗$(RESET) $(DRIFT_SELF_OUTPUT) missing or empty — run $(CYAN)make action-scan-demo-self$(RESET) first\n"; \
	  exit 1; }
	@printf "$(BLUE)▶$(RESET) rendering PR-comment markdown ($(DRIFT_SELF_OUTPUT) → $(DRIFT_SELF_COMMENT))\n"
	@node --experimental-strip-types --no-warnings \
	  action/scripts/render-comment.ts $(DRIFT_SELF_OUTPUT) $(DRIFT_SELF_COMMENT) $(DRIFT_SELF_TMPDIR)/event.json \
	  | sed 's/^/    /'

# Render the merge-confidence CARD from the self-scan, two artifacts:
#   1. $(DRIFT_SELF_CARD)    — the standalone SVG asset (open in a browser).
#   2. $(DRIFT_SELF_CARD_MD) — an inline-SVG markdown TEST HARNESS that embeds
#      the card three ways (inline <svg>, <img>→file, <img>→base64 data URI) so
#      you can see where each renders.
# NOTE: the SVG cannot be INLINED into a PR comment — GitHub strips <svg> (and
# data: URIs). To USE it in a comment, host the SVG at a public image/svg+xml
# URL and reference it as ![card](URL); the inline approaches are local-preview
# only (VS Code renders them, github.com does not).
action-render-card-self: ## Render self-scan → tmp/pr-card-self.svg + tmp/pr-card-inline.md (card SVG + inline-embed test harness)
	@test -s $(DRIFT_SELF_OUTPUT) || { \
	  printf "$(RED)✗$(RESET) $(DRIFT_SELF_OUTPUT) missing or empty — run $(CYAN)make action-scan-demo-self$(RESET) first\n"; \
	  exit 1; }
	@printf "$(BLUE)▶$(RESET) rendering merge-confidence card SVG ($(DRIFT_SELF_OUTPUT) → $(DRIFT_SELF_CARD))\n"
	@node --experimental-strip-types --no-warnings \
	  action/scripts/render-card-svg.ts $(DRIFT_SELF_OUTPUT) $(DRIFT_SELF_CARD) $(DRIFT_SELF_TMPDIR)/event.json \
	  | sed 's/^/    /'
	@printf "$(BLUE)▶$(RESET) rendering inline-SVG markdown harness ($(DRIFT_SELF_OUTPUT) → $(DRIFT_SELF_CARD_MD))\n"
	@node --experimental-strip-types --no-warnings \
	  action/scripts/render-card-md.ts $(DRIFT_SELF_OUTPUT) $(DRIFT_SELF_CARD_MD) $(DRIFT_SELF_TMPDIR)/event.json \
	  | sed 's/^/    /'
	@printf "    open SVG: $(CYAN)open $(DRIFT_SELF_CARD)$(RESET)   ·   preview MD: $(CYAN)code $(DRIFT_SELF_CARD_MD)$(RESET) (⇧⌘V)\n"

action-build: ## Build the Drift Action bundle (action/src/* → dist/index.js via esbuild)
	@printf "$(BLUE)▶$(RESET) npm run build (Drift Action)\n"
	@cd action && npm run build
	@printf "$(GREEN)✓$(RESET) bundled → $(CYAN)dist/index.js$(RESET)\n"

action-test: ## Run the Drift Action test suite (contract + render + e2e — uses tmp scan output if present)
	@printf "$(BLUE)▶$(RESET) npm test (Drift Action)\n"
	@cd action && npm test 2>&1 | grep -E "^(✔|✖|ℹ tests|ℹ pass|ℹ fail) "

### Audio (local Kokoro TTS preview)

# Let `make audio-tts "hello there"` work: capture the trailing goal words as
# the text and swallow them with a match-anything rule so Make doesn't try to
# build them (handles both `make audio-tts hello there` → multiple word-goals
# AND `make audio-tts "hello there"` → one spaced goal). SCOPED with ifneq so
# the catch-all only exists when audio-tts is a goal — it never masks typos
# for any other target. (For text with ':' or other Make-meta chars, use the
# robust TEXT="..." form, which doesn't go through goal parsing at all.)
ifneq (,$(filter audio-tts,$(MAKECMDGOALS)))
AUDIO_TTS_WORDS := $(filter-out audio-tts,$(MAKECMDGOALS))
%:
	@:
endif

audio-deps: ## Install/pre-fetch everything needed to preview TTS locally (sherpa-onnx binary + Kokoro model, SHA256-verified + cached). Idempotent.
	@printf "$(BLUE)▶$(RESET) checking host tools (curl, tar, node)\n"
	@for t in curl tar node; do command -v $$t >/dev/null 2>&1 || { printf "$(RED)✗$(RESET) missing required tool: %s\n" "$$t"; exit 1; }; done
	@command -v ffmpeg >/dev/null 2>&1 || printf "$(YELLOW)ℹ$(RESET) ffmpeg not found — optional (the action's wav content-probe is skipped without it; synthesis is unaffected)\n"
	@FETCH_ONLY=1 bash action/scripts/tts-local.sh
	@printf "$(GREEN)✓$(RESET) audio deps installed + cached\n"

audio-tts: audio-deps ## Speak arbitrary text locally + open a browser player. Usage: make audio-tts "your text here" [VOICE=am_michael]
	@printf "$(BLUE)▶$(RESET) local Kokoro TTS (VOICE=$(or $(VOICE),af_heart))\n"
	@TEXT="$(if $(AUDIO_TTS_WORDS),$(AUDIO_TTS_WORDS),$(TEXT))" VOICE="$(VOICE)" OUT_DIR="$(or $(OUT_DIR),tmp/tts)" bash action/scripts/tts-local.sh

audio-local: audio-deps ## Synthesize a spoken-summary WAV locally (same Kokoro/sherpa-onnx engine as the action) + open a browser player. TEXT="..." | TEXT_FILE=path | WORDS=N ; VOICE=af_heart
	@printf "$(BLUE)▶$(RESET) local Kokoro TTS preview (VOICE=$(or $(VOICE),af_heart))\n"
	@TEXT="$(TEXT)" TEXT_FILE="$(TEXT_FILE)" WORDS="$(WORDS)" VOICE="$(VOICE)" OUT_DIR="$(or $(OUT_DIR),tmp/tts)" bash action/scripts/tts-local.sh

audio-verify: audio-deps ## Verify the audio flow end-to-end: action.yml cache/synth logic tests + a real one-sentence synthesis smoke
	@printf "$(BLUE)▶$(RESET) action.yml audio logic tests (sanitize + cache + synth contract + integration)\n"
	@cd action && node --test --experimental-strip-types --no-warnings \
	  'src/__tests__/audio-sanitize.test.ts' \
	  'src/__tests__/audio-piper-integration.test.ts' \
	  'src/__tests__/action-bash-shellcheck.test.ts' 2>&1 | grep -E "^(✖|ℹ (tests|pass|fail)) "
	@printf "$(BLUE)▶$(RESET) real synthesis smoke (sherpa-onnx + Kokoro → WAV)\n"
	@NO_OPEN=1 TEXT="Audio verify smoke test. The drift summary speaks." OUT_DIR=tmp/tts bash action/scripts/tts-local.sh >/dev/null
	@test -s tmp/tts/drift-summary-af_heart.wav && printf "$(GREEN)✓$(RESET) end-to-end verified: tests pass + real WAV produced (tmp/tts/drift-summary-af_heart.wav)\n" || { printf "$(RED)✗$(RESET) smoke WAV missing\n"; exit 1; }

audio-local-300: ## Generate a ~300-word briefing, synthesize it, and play in the browser (≈80s synth on a 2-core box)
	@$(MAKE) audio-local WORDS=300 VOICE=$(or $(VOICE),af_heart)

audio-local-500: ## Generate a ~500-word briefing, synthesize it, and play in the browser (≈140s synth on a 2-core box)
	@$(MAKE) audio-local WORDS=500 VOICE=$(or $(VOICE),af_heart)

audio-voices: ## List the Kokoro voices you can pass as VOICE=… (audio-tts) or tts-voice: (action). Parsed from action.yml so it never drifts.
	@printf "$(BLUE)▶$(RESET) Kokoro voices — default $(GREEN)af_heart$(RESET). Use $(CYAN)VOICE=<name>$(RESET) locally or $(CYAN)tts-voice:$(RESET) in the action.\n"
	@grep -oE '[a-z]{2}_[a-z]+\) SID=[0-9]+' action.yml \
	  | sed -E 's/\) SID=/ /' | sort -t' ' -k2 -n \
	  | awk '{printf "  %-14s sid %s\n", $$1, $$2}'
	@printf "  $(YELLOW)try one:$(RESET) make audio-tts \"your text\" VOICE=am_michael\n"

audio-local-clean: ## Remove the local TTS output (tmp/tts) and the cached binary+model ($$TMPDIR/drift-tts-cache)
	@rm -rf tmp/tts "$${TMPDIR:-/tmp}/drift-tts-cache"
	@printf "$(GREEN)✓$(RESET) cleared tmp/tts + drift-tts-cache\n"

### LLM smoke tests

.PHONY: llm-ollama
llm-ollama:                             ## curl-test local Ollama (http://localhost:11434) with gemma4:e4b
	@echo "→ ollama /api/tags"; curl -sf http://localhost:11434/api/tags | jq '.models[].name' || { echo "ollama not reachable on :11434"; exit 1; }
	@echo "→ ollama /api/generate (gemma4:e4b)"
	@curl -sf http://localhost:11434/api/generate \
	  -H 'Content-Type: application/json' \
	  -d '{"model":"gemma4:e4b","prompt":"Reply with the single word: pong","stream":false}' \
	  | jq '{model, response, done, total_duration}'

.PHONY: llm-docker
llm-docker:                             ## curl-test Docker Model Runner (http://localhost:12434) with ai/gemma4:E4B
	@docker model configure --context-size 40960 ai/gemma4:E4B
	@echo "→ docker model runner /engines/v1/models"; curl -sf http://localhost:12434/engines/v1/models | jq '.data[].id' || { echo "docker model runner not reachable on :12434 — enable it in Docker Desktop"; exit 1; }
	@echo "→ docker model runner /engines/v1/chat/completions (ai/gemma4:E4B)"
	@curl -sf http://localhost:12434/engines/v1/chat/completions \
	  -H 'Content-Type: application/json' \
	  -d '{"model":"ai/gemma4:E4B","messages":[{"role":"user","content":"Reply with the single word: pong"}]}' \
	  | jq '{model, choices: .choices[0].message.content, usage}'

### Drift Chrome extension — side-panel app (drift-chrome-extension/)

.PHONY: extension-dev extension-build extension-prod extension-test extension-ci-test extension-ci-test-fast extension-install extension-kill extension-release extension-share extension-cws-exchange extension-wasm extension-tts extension-doctor

extension-dev: ## Run the Chrome extension in dev with HOT-RELOAD (Vite + CRXJS) — stages the scanner wasm first, then load drift-chrome-extension/dist unpacked
	@printf "$(BLUE)▶$(RESET) Chrome extension dev server (HMR)\n"
	@$(MAKE) --no-print-directory -C drift-chrome-extension dev

extension-kill: ## Stop any running Chrome-extension dev servers (frees Vite ports 5181+)
	@$(MAKE) --no-print-directory -C drift-chrome-extension kill

extension-doctor: ## Diagnose live-scan prerequisites (node, rust wasm target, wasi-sdk, staged engines)
	@$(MAKE) --no-print-directory -C drift-chrome-extension doctor

extension-wasm: ## Force-rebuild the scanner WASM → drift-chrome-extension/public/
	@$(MAKE) --no-print-directory -C drift-chrome-extension wasm

extension-tts: ## Stage the Kokoro voice engine (set SHERPA_WASM_TARBALL + KOKORO_MODEL_TARBALL)
	@$(MAKE) --no-print-directory -C drift-chrome-extension tts

extension-build: ## Production build of the Chrome extension → drift-chrome-extension/dist
	@$(MAKE) --no-print-directory -C drift-chrome-extension build

extension-prod: ## Standalone PRODUCTION deploy of the Chrome extension (no dev server, verified dev-free) → drift-chrome-extension/dist
	@printf "$(BLUE)▶$(RESET) Chrome extension production deploy (no HMR / no dev server)\n"
	@$(MAKE) --no-print-directory -C drift-chrome-extension prod

extension-test: ## Run the Chrome extension test suite (vitest)
	@$(MAKE) --no-print-directory -C drift-chrome-extension test

# The distinction between this and `extension-test` is the whole reason it exists:
# `extension-test` runs vitest, which is ONE of the six gates in the chrome-ext job. The
# other five — lockfile agreement, the scanner wasm, the store-profile build (and its
# tsc --noEmit), the packaged-asset check, and the MV3-clean check — are the ones that
# actually turn CI red while `npm test` is still green locally.
extension-ci-test: ## Run EVERY gate the chrome-ext CI job runs (lockfile + wasm + store build + verify:assets + verify:store + full e2e). `--fast` reuses the wasm
	@./extension-ci-test $(ARGS)

extension-ci-test-fast: ## extension-ci-test, reusing the already-built scanner wasm (~50s instead of a cold wasm build)
	@./extension-ci-test --fast

extension-install: ## Install the Chrome extension npm deps
	@$(MAKE) --no-print-directory -C drift-chrome-extension install

extension-release: ## Build the Chrome Web Store release bundle → drift-chrome-extension/release/ (zip + store images)
	@printf "$(BLUE)▶$(RESET) Chrome extension Web Store release\n"
	@$(MAKE) --no-print-directory -C drift-chrome-extension release

extension-share: ## Package the Chrome extension into ONE file to hand a friend → drift-chrome-extension/release/drift-lens.zip (+ load-unpacked instructions)
	@printf "$(BLUE)▶$(RESET) packaging Chrome extension → single zip for sideloading\n"
	@$(MAKE) --no-print-directory -C drift-chrome-extension zip
	@printf "\n$(GREEN)✓ Send this ONE file:$(RESET) $(CYAN)$(CURDIR)/drift-chrome-extension/release/drift-lens.zip$(RESET)\n"
	@printf "\n$(GREEN)Tell your friend:$(RESET)\n"
	@printf "  1. Unzip drift-lens.zip into a folder.\n"
	@printf "  2. Open $(CYAN)chrome://extensions$(RESET) in Chrome.\n"
	@printf "  3. Turn on $(YELLOW)Developer mode$(RESET) (top-right toggle).\n"
	@printf "  4. Click $(YELLOW)Load unpacked$(RESET) and select the unzipped folder.\n"
	@printf "  5. Open a GitHub pull request, then click the extension's toolbar icon.\n\n"

extension-cws-exchange: ## Exchange an OAuth CODE → CWS refresh token (writes .env). Usage: make extension-cws-exchange CODE='4/0...' [CWS_REDIRECT_URI=http://localhost]
	@printf "$(BLUE)▶$(RESET) Chrome Web Store: exchanging OAuth code for a refresh token\n"
	@CODE='$(CODE)' CWS_REDIRECT_URI='$(CWS_REDIRECT_URI)' bash drift-chrome-extension/scripts/cws-exchange.sh

### Markdown → JSON sections (RAG chunker)

# `make generate-markdown-sections "path/to/file.md" [TOKENS=500]` — split a large
# markdown file into a JSON array of ≤TOKENS-token sections (heading breadcrumbs +
# source lines), written next to the input as `<name>.sections.json`. The trailing
# path is captured as a goal and swallowed by a scoped catch-all (same trick as
# audio-tts) so a path WITH SPACES works. For a path containing ':' or other
# Make-meta chars, use the MD="path" form instead, which skips goal parsing.
ifneq (,$(filter generate-markdown-sections,$(MAKECMDGOALS)))
GENERATE_MD_SECTIONS_WORDS := $(filter-out generate-markdown-sections,$(MAKECMDGOALS))
%:
	@:
endif

.PHONY: generate-markdown-sections
generate-markdown-sections: ## Split a markdown file into ≤500-token JSON sections. Usage: make generate-markdown-sections "path/to/file.md" [TOKENS=500]
	@printf "$(BLUE)▶$(RESET) markdown → JSON sections (≤$(or $(TOKENS),500) tokens each)\n"
	@bun run drift-chrome-extension/scripts/sectionize.ts "$(or $(MD),$(GENERATE_MD_SECTIONS_WORDS))" $(or $(TOKENS),500)
	@printf "$(GREEN)✓$(RESET) sections JSON written next to the input\n"

collect-pr-reviews: ## Collect valuable PR review comments → research/pr-review-research/prs (no token, rate-limit-aware, UNLIMITED importance-ranked repo discovery). Usage: make collect-pr-reviews [LIMIT=50000] [MAX_REPOS=50000] [RUNTIME=0] [MIN_STARS=2000] [MIN_FORKS=200] [REPO_LANG=rust] [MIN_COMMENTS=15] [MIN_REACTIONS=0] [REPOS=a/b,c/d]
	@printf "$(BLUE)▶$(RESET) Collecting valuable PR review comments (no token; waits out rate limits; LIMIT=$(or $(LIMIT),∞) MAX_REPOS=$(or $(MAX_REPOS),∞) RUNTIME=$(or $(RUNTIME),60)m)\n"
	@MAX_PRS='$(LIMIT)' MAX_REPOS='$(MAX_REPOS)' RUNTIME_MIN='$(RUNTIME)' MIN_STARS='$(MIN_STARS)' MIN_FORKS='$(MIN_FORKS)' REPO_LANG='$(REPO_LANG)' PER_REPO='$(PER_REPO)' MIN_COMMENTS='$(MIN_COMMENTS)' MIN_REACTIONS='$(MIN_REACTIONS)' TOP_COMMENTS='$(TOP_COMMENTS)' SINCE='$(SINCE)' ACTIVE_SINCE='$(ACTIVE_SINCE)' REPOS='$(REPOS)' bun run research/pr-review-research/collect.ts
