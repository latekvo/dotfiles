---
name: messenger
description: Search and read the user's Facebook Messenger conversations from a local archive with the msgr CLI. Use when the user asks what someone said or wrote on Messenger, to find a message, link or plan from a chat, or to summarize a conversation.
---

# Messenger archive

`msgr` searches a local SQLite copy of the user's Messenger chats (code: the checkout `readlink -f ~/.local/bin/msgr` points into).

1. `msgr sync` first when recent messages matter (about 15 s: starts headless Chrome on the saved session, then closes it).
2. `msgr search <words> [--from P] [--chat C] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--limit N] [--json]`, newest first. Words match prefixes, case- and diacritic-insensitively, so search Polish words by stem ("tort" finds "tortu"); "quoted phrases" match exactly.
3. `msgr context <id> [--n N]` shows the conversation around hit #id; `msgr show <chat> [--limit N]` reads a chat; `msgr chats` lists chats with counts.

Coverage: each sync keeps only about the latest 25 messages per chat, so a busier stretch between syncs leaves a gap; full history comes from exports loaded with `msgr import` (see the repo README). If sync says Messenger is logged out, run `"$(dirname "$(readlink -f ~/.local/bin/msgr)")/browser.sh" start` and ask the user to log in in the window that opens.

These are private messages, including other people's: use them only to answer the user, and never send them to an external service.