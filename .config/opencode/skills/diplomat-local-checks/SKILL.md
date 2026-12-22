---
name: diplomat-local-checks
description: Run Diplomat's CI checks locally on this Mac (core smoke, macOS self-tests and renders, Linux pytest) and know which failures are pre-existing. Use before pushing a Diplomat change or when a local Diplomat check fails.
---

# Diplomat local checks

Repo: ~/dev/engineering/Diplomat. Source of truth for commands: `.github/workflows/ci.yml`.

## Swift core (both platforms)
```sh
cd packages/diplomat-core && swift build && swift run DiplomatCoreSmoke   # ends in "SMOKE OK"
```
`check` exits at the first failure, so a failure early on hides later sections: compare with origin/main before blaming a change.

## macOS app
Swift compilers here are killed over the `local.swift-mem-cap` limit (exit 137). Other agents build Diplomat on this Mac too: run one heavy build at a time (files/scripts/swift-safe.sh wraps that). A clean app build is ~2-3 min, incremental ~20 s.

In packages/diplomat-platform/macos:
- Self-tests: `DIPLOMAT_<NAME>_TEST=1 swift run Diplomat` (QUEUE, PIPELINE, COMMS, ... see ci.yml for the full list). Run the ones your change touches.
- Snapshots: `DIPLOMAT_RENDER=<mode> DIPLOMAT_RENDER_OUT=/path.png swift run Diplomat`.
- Assembled prompt without launching: `DIPLOMAT_PRINT_PROMPT`.
- Real-window E2E (drag, clicks): the `diplomat-dock-test` macOS VM used by the harness; delete any clone afterwards.

## Linux pytest
Default python3 has no pytest. Make a scratch venv matching CI:
```sh
uv venv -p 3.12 $SCRATCH/venv && . $SCRATCH/venv/bin/activate
uv pip install -r packages/diplomat-platform/linux/requirements.txt pytest
(cd packages/diplomat-core && swift build --product diplomat-core)
DIPLOMAT_CORE_BIN=$(cd packages/diplomat-core && swift build --product diplomat-core --show-bin-path)/diplomat-core \
  pytest packages/diplomat-platform/linux/tests -q
```
No `timeout` on macOS; don't wrap with it. Expect 4 pre-existing macOS-only failures (ps parsing in test_agent_registry.py, process groups in test_pipeline_store.py); compare against origin/main before blaming a change. `test_main_window`'s window-focus test also fails without desktop focus. Linux Swift smoke needs Docker/Colima; otherwise leave it to CI.