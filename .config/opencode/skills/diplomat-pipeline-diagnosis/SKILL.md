---
name: diplomat-pipeline-diagnosis
description: Diagnose why Diplomat's Pipeline isn't working on items - empty queue, idle Fast lane, items stuck as "Candidate", PRs not fast-tracked or not reviewed. Use when the user asks why Diplomat isn't picking something up.
---

# Diplomat pipeline diagnosis

Known causes and past cases: /Users/latekvo/.local/share/opencode/files/memory/projects/diplomat/pipeline.md. Read it first; most questions are a repeat.

## Where to look (read-only)
- `~/.diplomat/pipeline/last.json`: stage, lane and rating per item from the last sync.
- `~/.diplomat/pipeline/state.json`: `asked` stamps (a "fix" stamp = its one fix run already happened), `holds`.
- `~/.diplomat/pipeline/ratings.json`: kept ratings (+ floor).
- `~/.diplomat/pipeline/log.jsonl`: held/cleared/labelled/merged history per PR.
- `~/.diplomat/pr-monitor/audit.jsonl`: dispatches; gaps between them show idle periods.
- `~/.diplomat/pr-monitor/telemetry.jsonl`: weekLeft per account (budget holds).
- Fix-run transcripts: `~/.claude-*/projects/-Users-latekvo-dev-engineering-<Repo>/`, grep "Take issue #N ".
- macOS log: use `/usr/bin/log` (plain `log` is shadowed in zsh).

## Checklist
1. Supply: is anything eligible? Issues rated over the repo's limit sit in Human; kept ratings only rise (old labels keep items high).
2. Candidates that never move: a fix is asked once; a run ending without a PR leaves the item "Candidate" forever.
3. PRs: fast-tracked only if they close a candidate issue and pass rating + diff check (>20k chars -> high risk).
4. Agents stuck: a new Claude account's trust prompt or first-run screen (no transcript written).
5. Budget: every account near 0% weekly left.
6. CI: macOS jobs "not acquired by Runner" are capacity, not failures; re-run.

Changing labels or ratings on many public issues needs the user's go.
