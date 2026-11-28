# read-aloud

Keeps the normal Claude Code interface and adds a reader that speaks any part of it aloud (macOS `say`).

## Option+~

Press **Option+~** anywhere in the prompt: it stops speech if something is being read, otherwise reads your mouse selection if there is one, otherwise the last reply. Nothing is read automatically unless you turn it on in `/config`.

Setup: see **Setting up Option+~** below.

## What it can read

- **Replies**: on Option+~ or the reply button; optionally read automatically when a turn finishes (`auto`).
- **Permission prompts** (opt-in): says which tool and command needs your approval.
- **Questions** (opt-in): reads AskUserQuestion questions and their numbered options.
- **Any transcript row**: your prompts, replies, tool calls, tool results, command output and notices, through a review cursor (prev / next).
- **What's on screen**: every row in view right now.
- **Your mouse selection**: select any text, then press Option+~ (needs the fullscreen layout).
- **The status line.**

## The bar

A one-line bar above the prompt has clickable buttons: `opt+~ read`, reply, prev, next, screen, selection, auto, stop, and **speed − / +**, which steps the speaking rate by 0.25× (0.5× to 3×) relative to the macOS Spoken Content rate. The speed is kept across sessions. Option+~ is the only key binding.

## Command

`/read [reply|prev|next|first|last|again|selection|screen|prompt|tool|status|auto|stop]`

## Settings

By default the voice and speaking rate are whatever macOS uses for Spoken Content (System Settings → Accessibility → Spoken Content), read fresh each time. Overrides: voice, speech rate, auto-read, permission/question/tool announcements, and whether code blocks are read verbatim. All appear in `/config`.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install read-aloud --marketplace sujitv19196/claude-code-read-aloud-mod
```

Answer `y` to add the marketplace, then pick a scope (user is first). From a shell:

```
claude plugin install read-aloud --marketplace sujitv19196/claude-code-read-aloud-mod
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `sujitv19196/claude-code-read-aloud-mod`, then Add plugin.

## Option+~ setup

Nothing to set up on macOS with Xcode or its command line tools (`xcode-select --install`). On first use the mod builds a small helper (`helper/hotkey.swift`, with `swiftc`) into `~/.claude/read-aloud/bin/` and runs it for the session's life. It holds Option+~ (and Option+`) as a global macOS hotkey, so macOS takes the key before the terminal sees it: no keystroke reaches the terminal and macOS Zoom does not jump to the prompt. It needs no Accessibility permission. The same helper also does the speaking, with the Spoken Content voice kept loaded, so speech starts in milliseconds rather than the ~0.6 s the `say` command takes to start; the voice and rate are read once when the session starts. With several sessions open, the one you used last reads. Turn it off with the "Global Option+~ hotkey" setting in `/config`.

## License

MIT
