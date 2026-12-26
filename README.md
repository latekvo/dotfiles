# dotfiles

Config for zsh, tmux, vim, Claude Code, OpenCode, alacritty, awesome and qt6ct, shared
between a macOS machine and an Arch/XFCE one.

## Install

```sh
./install.sh              # link everything; refuse to touch conflicts
./install.sh --dry-run    # print the plan, change nothing
./install.sh --force      # back conflicts up under ~/.dotfiles-backup/, then link
./install.sh --status     # report only; exit 1 if anything is unlinked
```

Every git-tracked path starting with a dot is symlinked into `$HOME`. `git add`
is therefore the whole of "start managing this file", and repo-only files
(`install.sh`, this README) stay out of `$HOME` on their own. A folder holding
`.claude-plugin/plugin.json` is linked whole: Claude Code refuses a plugin whose
hooks module resolves outside the plugin's folder.

Symlinks rather than copies, deliberately: a copy-based install is what let this
repo rot. Files were edited in `$HOME` and in the repo independently until 14 of
16 tracked files had diverged **in both directions**, and `.tmux.conf` — committed
in `f39820a` — turned out never to have been deployed at all, so the tmux session
hooks it defines had never once run on the Linux box.

Run `./install.sh --status` if config starts behaving oddly. An application that
replaces a file rather than writing it in place (rather than editing through the
link) leaves a real file where a symlink should be; re-running the installer
restores it.

## Plugins from other repos

`plugins.sh` lists the plugins I keep in repos of their own. The installer clones those
into `~/dev/personal`, or fast-forwards the checkout already under `~/dev`, and links
the plugins like the dotfiles, so an edit in the checkout is live.

| Repo | Installs |
| --- | --- |
| [oc-plugins](https://github.com/latekvo/oc-plugins) | OpenCode server and desktop (Rune) plugins, including ones added to it later |
| [socialmedia-mcp](https://github.com/latekvo/socialmedia-mcp) | `msgr` and `lnkd`, which `opencode.json` runs as the `messenger` and `linkedin` MCP servers |
| [tec-ops-ui](https://github.com/latekvo/tec-ops-ui) | the `instrument-ui` skill |
| [Retile](https://github.com/latekvo/Retile) | window tiling for Hammerspoon (macOS) |

[agent-visuals](https://github.com/latekvo/agent-visuals) is not listed: Claude Code
installs it from `.claude/settings.json`.

Left to do by hand on a new machine:

1. `gh auth login` before `./install.sh`, for the private repos. Bun is installed if missing (needs `unzip`).
2. In OpenCode, `/mcps` to sign in to Figma, Linear and Slack; in its desktop app, **Enable** for each plugin it asks about.
3. `lnkd auth`, and a Facebook login for `msgr`: see the socialmedia-mcp README.

## Claude Code accounts

`claude-argent`, `claude-gmail` and `claude-swm` each run on `~/.claude-<name>`. The
installer links every entry of `~/.claude` into them - instructions, settings, skills,
plugins, sessions, memory, history - and leaves only these per account:

- the login: `.credentials.json`, `.claude.json` and its `backups/`
- what is tied to it or to the directory: `daemon/`, `jobs/`, `rm-guard/`, `telemetry/`,
  the organization's policy files

`.claude.json` mixes the login with MCP servers and per-project trust, so those are
copied from `~/.claude.json`. Re-run `./install.sh` after changing them, or after
`~/.claude` gains a new entry. To add an account, extend `CLAUDE_ACCOUNTS` in
`install.sh` and add its launcher to `.zshrc`.

## Cross-machine notes

- `.zshrc` guards its Homebrew and Android/Java `PATH` blocks behind
  `uname == Darwin`; the `xed` and CocoaPods aliases are macOS-only but inert
  elsewhere.
- `.tmux.conf` keys extended-key support off the `xterm*` pattern. Both terminals
  in use report `xterm-256color` — iTerm2 on macOS, xfce4-terminal (VTE) on Linux
  — so the pattern matches in both places, but only the iTerm2 half is confirmed
  to honour the request.

## `.claude/hooks/limit-subagents.sh` is not wired up

The script is tracked and deployed, but `.claude/settings.json` does **not**
reference it, because with `jq` installed the hook denies every subagent spawn:

```
$ echo '{"tool_name":"Agent","agent_id":"","agent_type":"",
         "tool_input":{"subagent_type":"Explore"},"session_id":"t"}' \
    | .claude/hooks/limit-subagents.sh
{"...","permissionDecision":"deny",
 "permissionDecisionReason":"Root may only spawn 'orchestrator' subagents (requested 'Explore')."}
```

It restricts the root conversation to spawning one agent type, `CHILD_TIER`,
which still holds its placeholder value of `orchestrator`; no agent by that name
(or by `worker`, the leaf tier) is defined in this repo or in either `$HOME`. Its
own header says to rename the tiers to match your agents, and that was never
done. The hook fails open only where `jq` is missing, which is what hid this.

To turn it on: define the two tiers as real agents under `.claude/agents/`, or
point `CHILD_TIER`/`LEAF_TIER` at existing ones, then add back to
`.claude/settings.json`:

```json
"hooks": {
  "PreToolUse": [
    { "matcher": "Agent|Task",
      "hooks": [ { "type": "command",
                   "command": "$HOME/.claude/hooks/limit-subagents.sh" } ] } ]
}
```
