# shellcheck shell=bash
# Plugins that live in repos of their own. install.sh sources this and links them like the dotfiles.
#
#   checkout <repo>                          find or clone latekvo/<repo>, and update it
#   tracked <pathspec>...                    its files matching these
#   plugin <path in it> <path under $HOME>   link a file or folder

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

	# As folders: the app skips a plugin.toml or script that is itself a link, without a word.
	while IFS= read -r f; do
		p="${f%/plugin.toml}"
		plugin "$p" "$rune/plugins/${p##*/}"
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
	plugin skill .config/opencode/skills/instrument-ui
fi

# Window tiling for Hammerspoon.
if [[ "$(uname -s)" == Darwin ]] && checkout Retile; then
	plugin Retile.spoon .hammerspoon/Spoons/Retile.spoon
fi
