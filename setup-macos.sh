#!/bin/zsh
# Sets up the global Option+` hotkey for the read-aloud Claude Code mod on macOS.
#
# 1. Builds the "Claude Read Aloud" shortcut and signs it on this Mac.
# 2. Opens it so you can click "Add Shortcut" (macOS always asks for that click).
# 3. Binds the shortcut's keyboard shortcut (default Option+`), the same way
#    Shortcuts → ⓘ → Add Keyboard Shortcut stores it.
#
# The hotkey is handled by macOS before the terminal sees it, so macOS Zoom does
# not jump to the prompt. Pressing it writes ~/.claude/read-aloud/trigger, which
# the mod watches.
#
# Usage:  ./setup-macos.sh                 # Option+`
#         HOTKEY='^~r' ./setup-macos.sh    # another key: ^ ctrl, ~ option, $ shift, @ command
set -euo pipefail

NAME="Claude Read Aloud"
HOTKEY="${HOTKEY:-~\`}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [[ "$(uname)" != Darwin ]]; then
  echo "This script is for macOS." >&2
  exit 1
fi
command -v shortcuts >/dev/null || { echo "The shortcuts command needs macOS 12 or later." >&2; exit 1; }

find_id() {
  shortcuts list --show-identifiers 2>/dev/null | sed -n "s/^${NAME} (\([0-9A-F-]*\))\$/\1/p" | head -1
}

mkdir -p "$HOME/.claude/read-aloud"

id="$(find_id)"
if [[ -z "$id" ]]; then
  cat > "$WORK/unsigned.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>WFWorkflowActions</key>
  <array>
    <dict>
      <key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.runshellscript</string>
      <key>WFWorkflowActionParameters</key>
      <dict>
        <key>Script</key><string>mkdir -p "$HOME/.claude/read-aloud" &amp;&amp; date +%s &gt; "$HOME/.claude/read-aloud/trigger"</string>
        <key>Shell</key><string>/bin/zsh</string>
        <key>InputMode</key><string>to stdin</string>
      </dict>
    </dict>
  </array>
  <key>WFWorkflowClientVersion</key><string>2302.0.4</string>
  <key>WFWorkflowMinimumClientVersion</key><integer>900</integer>
  <key>WFWorkflowMinimumClientVersionString</key><string>900</string>
  <key>WFWorkflowIcon</key>
  <dict>
    <key>WFWorkflowIconStartColor</key><integer>4282601983</integer>
    <key>WFWorkflowIconGlyphNumber</key><integer>59511</integer>
  </dict>
  <key>WFWorkflowImportQuestions</key><array/>
  <key>WFWorkflowTypes</key><array/>
  <key>WFWorkflowInputContentItemClasses</key><array/>
  <key>WFWorkflowOutputContentItemClasses</key><array/>
  <key>WFWorkflowHasShortcutInputVariables</key><false/>
  <key>WFQuickActionSurfaces</key><array/>
</dict>
</plist>
PLIST
  plutil -convert binary1 -o "$WORK/unsigned.shortcut" "$WORK/unsigned.plist"
  shortcuts sign --mode anyone --input "$WORK/unsigned.shortcut" --output "$WORK/$NAME.shortcut"
  open "$WORK/$NAME.shortcut"
  echo "In the Shortcuts window, click \"Add Shortcut\". Waiting up to 3 minutes..."
  for _ in {1..180}; do
    id="$(find_id)"
    [[ -n "$id" ]] && break
    sleep 1
  done
  [[ -n "$id" ]] || { echo "\"$NAME\" was not added. Run this script again." >&2; exit 1; }
else
  echo "\"$NAME\" is already installed ($id)."
fi

defaults write pbs NSServicesStatus -dict-add "\"(null) - $id - runShortcutAsService\"" "{ key_equivalent = \"$HOTKEY\"; }"
/System/Library/CoreServices/pbs -update >/dev/null 2>&1 || true
echo "Bound \"$NAME\" to $HOTKEY (~ = Option)."

cat <<'EOF'

One step a script cannot do: Shortcuts → Settings → Advanced → turn on "Allow Running Scripts".
Then press Option+` in a Claude Code session with the read-aloud mod. If the key does nothing,
log out and back in once so macOS reloads its keyboard shortcuts.
EOF
