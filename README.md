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

## Setting up Option+~

**Recommended: a global macOS shortcut.** macOS handles the key itself, so the terminal never sees a keystroke and macOS Zoom does not jump to the prompt.

From a clone of this repository, run:

```sh
./setup-macos.sh
```

It builds and signs the shortcut on your Mac, opens it so you can click **Add Shortcut**, and binds Option+` to it (`HOTKEY='^~r' ./setup-macos.sh` picks another key). Then turn on Shortcuts → Settings → Advanced → **Allow Running Scripts**.

To set it up by hand instead:

1. Shortcuts app → Settings → Advanced → turn on **Allow Running Scripts**.
2. New shortcut named "Claude Read Aloud" with one **Run Shell Script** action:
   ```sh
   mkdir -p "$HOME/.claude/read-aloud" && date +%s > "$HOME/.claude/read-aloud/trigger"
   ```
3. Shortcut details (ⓘ) → **Add Keyboard Shortcut** → press Option+` (the ~ key).

The mod watches that file and reads aloud in the Claude Code session you used last.

**Alternative: a terminal key.** Bind `"meta+r": "app:cycleDiffBase"` in the `Global` context of `~/.claude/keybindings.json`, and in iTerm2 (Settings → Profiles → Keys → Key Mappings) map Option+` and Option+~ to "Send Hex Code" `0x1b 0x72`. This works without the Shortcuts app, but the keystroke reaches the terminal, so Zoom follows the cursor.

## License

MIT
