# shellcheck shell=bash
# Plugins that live in repos of their own. install.sh sources this and links them like the dotfiles.
#
#   checkout <repo>                    find or clone latekvo/<repo>, and update it
#   tracked <pathspec>...              its files matching these
#   plugin <file> <path under $HOME>   link one of them

case "$(uname -s)" in
Darwin) rune="Library/Application Support/rune-opencode" ;;
*) rune=".local/share/rune-opencode" ;;
esac

# OpenCode: server plugins, and plugins for its desktop app (Rune). New ones need no change here.
if checkout oc-plugins; then
	while IFS= read -r f; do
		p="${f%/index.ts}"
		plugin "$f" ".config/opencode/plugins/${p##*/}.ts"
	done < <(tracked 'rune/*/index.ts')

	# File by file, without the development files: the app loads every script and .json in the
	# folder, node_modules included, and asks to enable the plugin again when one changes.
	while IFS= read -r f; do
		p="${f%/plugin.toml}"
		while IFS= read -r f; do
			case "$f" in */package.json | */tsconfig.json | */bun.lock) continue ;; esac
			plugin "$f" "$rune/plugins/${f#rune/}"
		done < <(tracked "$p/**")
	done < <(tracked 'rune/*/plugin.toml')
fi

# Messenger and LinkedIn archives; opencode.json runs both as MCP servers.
if checkout socialmedia-mcp; then
	while IFS= read -r f; do
		p="${f##*/}"
		plugin "$f" ".local/bin/${p%.ts}"
	done < <(tracked '**/msgr.ts' '**/lnkd.ts')
fi

# The instrument-ui skill.
if checkout tec-ops-ui; then
	while IFS= read -r f; do
		plugin "$f" ".config/opencode/skills/instrument-ui/${f#skill/}"
	done < <(tracked 'skill/**')
fi

# Window tiling for Hammerspoon.
if [[ "$(uname -s)" == Darwin ]] && checkout Retile; then
	plugin Retile.spoon .hammerspoon/Spoons/Retile.spoon
fi
