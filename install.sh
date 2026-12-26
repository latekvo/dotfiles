#!/usr/bin/env bash
#
# install.sh — link every tracked dotfile into $HOME.
#
# Symlinks, not copies. A copy-based install is what let this repo rot: files
# were edited in $HOME and in the repo independently, and by the time anyone
# looked, 14 of 16 tracked files had diverged in both directions and one
# committed file (.tmux.conf) had never been deployed at all. A symlink makes
# the repo and the live config the same bytes, so committing is the only way to
# save a change and there is nothing left to forget.
#
#   ./install.sh              link everything; refuse to touch conflicts
#   ./install.sh --dry-run    print the plan, change nothing
#   ./install.sh --force      back conflicts up, then link them
#   ./install.sh --status     report only; exit 1 if anything is unlinked
#
# What counts as a dotfile: every git-tracked path starting with a dot. That
# keeps repo-only files (this script, README.md) out of $HOME automatically and
# means `git add` is the whole of "start managing this file".
#
# A folder holding .claude-plugin/plugin.json is linked whole: Claude Code
# refuses a plugin whose hooks module resolves outside the plugin's folder.
#
# Conflicts (a real file in $HOME whose bytes differ from the repo's) are never
# overwritten silently. Without --force they are skipped and the script exits 1;
# with --force the existing file is moved under ~/.dotfiles-backup/<stamp>/
# first. A file that is already byte-identical is adopted without a backup,
# since there is nothing to lose.
#
# plugins.sh lists plugins kept in repos of their own. Those are cloned into
# ~/dev/personal, or updated where they are, and linked the same way.
#
# Each Claude Code account below is a ~/.claude-<name>, made into ~/.claude under
# another login. With --force, sessions it already holds move into ~/.claude.

set -uo pipefail

CLAUDE_ACCOUNTS=(argent gmail swm)

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_ROOT="$HOME/.dotfiles-backup"

DRY=0 FORCE=0 STATUS=0
for arg in "$@"; do
	case "$arg" in
	--dry-run) DRY=1 ;;
	--force) FORCE=1 ;;
	--status) STATUS=1 DRY=1 ;;
	-h | --help)
		sed -n '3,35p' "${BASH_SOURCE[0]}" | sed -e 's/^#$//' -e 's/^# //'
		exit 0
		;;
	*)
		echo "install.sh: unknown option '$arg'" >&2
		exit 2
		;;
	esac
done

cd "$REPO" || exit 1
command -v git >/dev/null || {
	echo "install.sh: git is required" >&2
	exit 2
}

# One backup directory per run, created only if something actually needs one.
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$BACKUP_ROOT/$STAMP"
backup() {
	mkdir -p "$BACKUP/$(dirname "$1")"
	mv "$HOME/$1" "$BACKUP/$1"
}

linked=0 adopted=0 already=0 conflict=0 restored=0 last=

# A link this script made to a file that is gone since.
stale() {
	[[ -L "$1" && ! -e "$1" ]] || return
	case "$(readlink "$1")" in "$REPO"/* | "$HOME/dev"/*) ;; *) return 1 ;; esac
}

# place <source> <path under $HOME>
place() {
	local src="$1" f="$2" dst="$HOME/$2" verb

	# Plain readlink, compared against the absolute path this script links to.
	# `readlink -f` is GNU-only — BSD/macOS readlink rejects it, and the error
	# leaves both sides of the comparison empty, so every symlink would compare
	# equal and a link pointing somewhere else would be reported as correct.
	if [[ -L "$dst" ]] && [[ "$(readlink "$dst")" == "$src" ]]; then
		((already++))
		[[ $STATUS -eq 1 ]] && printf '  ok        %s\n' "$f"
		return
	fi

	if [[ -e "$dst" || -L "$dst" ]] && ! stale "$dst"; then
		if [[ ! -L "$dst" ]] && cmp -s "$src" "$dst" 2>/dev/null; then
			verb="adopt " # identical bytes: relinking loses nothing
			((adopted++))
		elif [[ $FORCE -eq 1 ]]; then
			verb="replace"
			((restored++))
		else
			printf '  CONFLICT  %s  (differs from %s; --force to back up and link)\n' "$f" "${src#"$HOME/"}"
			((conflict++))
			return
		fi
	else
		verb="link  "
		((linked++))
	fi

	printf '  %s    %s\n' "$verb" "$f"
	[[ $DRY -eq 1 ]] && return

	[[ "$verb" == "replace" ]] && backup "$f"
	mkdir -p "$(dirname "$dst")"
	rm -rf "$dst"
	ln -s "$src" "$dst"
}

while IFS= read -r f; do
	case "$f" in .*) ;; *) continue ;; esac # tracked, and a dotfile
	d="$f"
	while [[ "$d" == */* ]]; do # up to the plugin folder holding it, if any
		d="${d%/*}"
		[[ -f "$d/.claude-plugin/plugin.json" ]] && f="$d"
	done
	[[ "$f" == "$last" ]] && continue # a folder's files are listed together
	last="$f"
	place "$REPO/$f" "$f"
done < <(git ls-files)

# Links to files since deleted from this repo.
while IFS= read -r f; do
	stale "$HOME/$f" || continue
	printf '  unlink    %s  (gone from the repo)\n' "$f"
	((linked++))
	[[ $DRY -eq 1 ]] || rm "$HOME/$f"
done < <(git log --diff-filter=D --name-only --format= -- '.*' | sort -u)

# of_repo <folder> <repo>: whether it is in a checkout of latekvo/<repo>
of_repo() {
	local url
	url="$(git -C "$1" remote get-url origin 2>/dev/null)" || return
	url="${url%/}"
	[[ "${url%.git}" == *[:/]latekvo/"$2" ]]
}

# Never asks for a password: a private repo needs `gh auth login` first.
github() {
	if command -v gh >/dev/null; then
		GIT_TERMINAL_PROMPT=0 git -c credential.helper='!gh auth git-credential' "$@"
	else
		GIT_TERMINAL_PROMPT=0 git "$@"
	fi
}

have_bun() {
	PATH="$PATH:$HOME/.bun/bin" # where .zshrc has it
	command -v bun >/dev/null && return
	printf '  install   bun\n'
	# For a zsh user its installer appends to .zshrc, which is a link into this repo.
	curl -fsSL https://bun.com/install | SHELL=/bin/sh bash >/dev/null && command -v bun >/dev/null
}

# checkout <repo>: sets DIR to a checkout of latekvo/<repo>, for plugin and tracked
checkout() {
	local d
	NAME="$1" DIR=
	for d in "$HOME/dev/personal/$1" "$HOME/dev/$1" "$HOME"/dev/*/"$1"; do
		[[ -d "$d/.git" ]] && of_repo "$d" "$1" && DIR="$d" && break
	done

	if [[ -z "$DIR" ]]; then
		DIR="$HOME/dev/personal/$1"
		printf '  clone     %s\n' "${DIR#"$HOME/"}"
		((linked++))
		[[ $DRY -eq 1 ]] && return 1
		if ! github clone -q "https://github.com/latekvo/$1.git" "$DIR"; then
			printf '  FAILED    %s  (if the repo is private: gh auth login, then re-run)\n' "$1"
			((linked--, conflict++))
			return 1
		fi
	elif [[ $DRY -eq 0 ]] && ! github -C "$DIR" pull -q --ff-only 2>/dev/null; then
		printf '  as is     %s  (could not be fast-forwarded)\n' "${DIR#"$HOME/"}"
	fi

	[[ $DRY -eq 0 && -f "$DIR/bun.lock" ]] || return 0
	if ! have_bun || ! (cd "$DIR" && bun install --frozen-lockfile --silent); then
		printf '  FAILED    %s  (bun install)\n' "$1"
		((conflict++))
	fi
	return 0
}

tracked() { git -C "$DIR" ls-files -- "${@/#/:(glob)}"; }

# plugin <file or folder in DIR> <path under $HOME>
plugin() {
	local dst="$HOME/$2" to
	to="$(readlink "$dst")"
	# A link into another checkout, such as a worktree being developed in, stays.
	if [[ -n "$to" && "$to" != "$DIR/$1" && -e "$dst" ]] && of_repo "$(dirname "$to")" "$NAME"; then
		((already++))
		[[ $STATUS -eq 1 ]] && printf '  ok        %s  (from %s)\n' "$2" "${to#"$HOME/"}"
		return
	fi
	# A copied folder holding nothing the checkout lacks.
	if [[ -d "$dst" && ! -L "$dst" &&
		-z "$(LC_ALL=C diff -rq "$DIR/$1" "$dst" | grep -vF "Only in $DIR/$1")" ]]; then
		printf '  adopt     %s\n' "$2"
		((adopted++))
		[[ $DRY -eq 1 ]] || { rm -rf "$dst" && ln -s "$DIR/$1" "$dst"; }
		return
	fi
	place "$DIR/$1" "$2"
}

# shellcheck source=plugins.sh
. "$REPO/plugins.sh"

# Entries of a Claude Code config dir that hold a login or run on one.
claude_private() {
	case "$1" in
	.credentials.json | .claude.json* | backups) ;; # backups are of .claude.json
	daemon | jobs) ;;                               # one daemon per config dir
	rm-guard) ;;                                    # generated with the dir's own path in it
	remote-settings.json | policy-limits.json*) ;;  # the organization's
	mcp-needs-auth-cache.json | telemetry | *.lock | *.tmp*) ;;
	*) return 1 ;;
	esac
}

# merge <account's entry> <the same entry in ~/.claude>
# Hard links: a running session appending to its transcript reaches both paths.
merge() {
	local p to
	while IFS= read -r -d '' p; do
		to="$2${p#"$1"}"
		if [[ ! -e "$to" ]]; then
			(umask 077 && mkdir -p "$(dirname "$to")")
			ln "$p" "$to" 2>/dev/null || cp -p "$p" "$to"
		elif ! cmp -s "$p" "$to"; then
			case "$to" in
			*/MEMORY.md | */history.jsonl)
				[[ -n "$(tail -c1 "$to")" ]] && echo >>"$to"
				grep -Fxvf "$to" "$p" >>"$to"
				;;
			*) printf '  backup    %s  (~/.claude has its own)\n' "${p#"$HOME/"}" ;;
			esac
		fi
	done < <(find "$1" ! -type d -print0)
}

# .claude.json holds the login, so its shareable half is copied, not linked.
with_shared_state() {
	jq -S --slurpfile main "$HOME/.claude.json" '
		$main[0] as $m
		| .mcpServers = ($m.mcpServers // {})
		| reduce ($m.projects // {} | to_entries[]) as {$key, $value} (.;
			.projects[$key] |= (. // {}
				| .hasTrustDialogAccepted = (.hasTrustDialogAccepted or $value.hasTrustDialogAccepted)
				| . + ($value | with_entries(select(.key | IN(
					"allowedTools", "mcpServers", "disabledMcpServers",
					"enabledMcpjsonServers", "disabledMcpjsonServers"))))))
	' "$1"
}

sync_claude_json() {
	local f="$1/.claude.json" own="$HOME/$1/.claude.json" new tries=0
	[[ -f "$HOME/.claude.json" ]] || return
	[[ -e "$own" || $DRY -eq 1 ]] || (umask 077 && echo '{}' >"$own")

	if new="$(with_shared_state "$own" 2>/dev/null)" && [[ "$new" == "$(jq -S . "$own")" ]]; then
		((already++))
		[[ $STATUS -eq 1 ]] && printf '  ok        %s\n' "$f"
		return
	fi
	printf '  sync      %s\n' "$f"
	((linked++))
	[[ $DRY -eq 1 ]] && return

	# The lock Claude Code itself takes to rewrite this file.
	until mkdir "$own.lock" 2>/dev/null; do
		((tries++ < 50)) || break
		sleep 0.1
	done
	if [[ $tries -le 50 ]] && (umask 077 && with_shared_state "$own" >"$own.tmp"); then
		mv "$own.tmp" "$own"
	else
		printf '  CONFLICT  %s  (locked, not JSON, or no jq)\n' "$f"
		((linked--, conflict++))
		rm -f "$own.tmp"
	fi
	[[ $tries -le 50 ]] && rmdir "$own.lock"
}

# Gather what the accounts hold into ~/.claude, then link it into every account.
for account in "${CLAUDE_ACCOUNTS[@]}"; do
	while IFS= read -r e; do
		claude_private "$e" && continue
		f=".claude-$account/$e" main="$HOME/.claude/$e" own="$HOME/.claude-$account/$e"
		if [[ ! -e "$own" && "$(readlink "$own")" == "$HOME/.claude/"* ]]; then
			printf '  unlink    %s  (gone from ~/.claude)\n' "$f"
			((linked++))
			[[ $DRY -eq 1 ]] || rm "$own"
		elif [[ ! -e "$main" ]]; then
			printf '  move      %s  (into ~/.claude)\n' "$f"
			((linked++))
			[[ $DRY -eq 1 ]] || mv "$own" "$main"
		elif [[ ! -L "$own" && $FORCE -eq 1 && $DRY -eq 0 ]]; then
			case "$e" in
			projects | file-history | history.jsonl | paste-cache | image-cache | uploads | plans | \
				tasks | sessions | session-env | shell-snapshots | debug) merge "$own" "$main" ;;
			esac
		fi
	done < <(ls -A "$HOME/.claude-$account" 2>/dev/null)
done

for account in "${CLAUDE_ACCOUNTS[@]}"; do
	while IFS= read -r e; do
		claude_private "$e" && continue
		main="$HOME/.claude/$e"
		# Claude Code follows one link when it saves settings, then replaces what is there.
		[[ "$(readlink "$main")" == /* ]] && main="$(readlink "$main")"
		place "$main" ".claude-$account/$e"
	done < <(ls -A "$HOME/.claude")
	sync_claude_json ".claude-$account"
done

echo
printf 'linked %d · adopted %d · replaced %d · already linked %d · conflicts %d\n' \
	"$linked" "$adopted" "$restored" "$already" "$conflict"
[[ $restored -gt 0 && $DRY -eq 0 ]] && echo "backups: $BACKUP"
[[ $DRY -eq 1 ]] && echo "(dry run — nothing changed)"

# Non-zero on unresolved conflicts, and on --status if anything is not linked,
# so this is usable as a check rather than only as an installer.
if [[ $conflict -gt 0 ]]; then exit 1; fi
if [[ $STATUS -eq 1 && $((linked + adopted + restored)) -gt 0 ]]; then exit 1; fi
exit 0
