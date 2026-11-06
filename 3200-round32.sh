#!/usr/bin/env bash
# Kuro OS round 32 — smooth & crisp: no-sudo speed pass + Kuro Turbo (F7) + Smoothness meter + Kuro Quick Look.
#   bash 3200-round32.sh            install (safe to run again)
#   bash 3200-round32.sh restore    put everything back the way it was before round 32
#
# Speed: the shell froze ~100 ms every 10 s (its JavaScript memory clean-up, longer with every extension loaded)
#   → 12 extensions the user doesn't use switched off; Kuro Guardian + Doctor ask the shell for all extension
#   states in ONE D-Bus call (they ran `gnome-extensions info` 49× a minute); Smooth Guard's frame timing fixed
#   (it measured idle gaps as 500 ms "frames" and flipped Lite on/off, pausing the live wallpaper for nothing).
#   + gtk-readable: GTK 4 apps stay readable when something switches the system to light mode.
# Features:
#   Kuro Turbo   F7 (plain, no Fn — the MSI Pulse sends XF86Tools; Fn+F7 sends F7, both bound) → bin/kuro-turbo:
#                performance profile held, banners held, effects + live wallpaper paused; F7 again restores
#                (incl. the exact power profile). bapirlo-mode turbo on|off|toggle.
#   Smoothness   Kuro Cosmos meter.js: top-bar dot + fps, click → last hitches + likely cause (cosmos key "meter")
#   Quick Look   apps/quicklook/kuro-quicklook takes Files' Space-bar previewer slot from sushi (user D-Bus service)
# Cosmos changes need a log out / in; Turbo, Quick Look, Guardian and the trim work straight away.
set -euo pipefail
OS=$(cd "$(dirname "$0")" && pwd)
BK=~/theme-backups/LATEST-ROUND32
EXT=~/.local/share/gnome-shell/extensions
COSMOS=$EXT/bapirlo-cosmos@bapirlo-os
MK=org.gnome.settings-daemon.plugins.media-keys
CK=/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings
DBUS_SVC=~/.local/share/dbus-1/services/org.gnome.NautilusPreviewer.service
TRIM=(bapirlo-physics@bapirlo-os bapirlo-canvas@bapirlo-os bapirlo-game@bapirlo-os bapirlo-lens@bapirlo-os
      bapirlo-phone@bapirlo-os bapirlo-gestures@bapirlo-os logomenu@aryan_k
      places-menu@gnome-shell-extensions.gcampax.github.com drive-menu@gnome-shell-extensions.gcampax.github.com
      CoverflowAltTab@palatis.blogspot.com ddterm@amezin.github.com emoji-copy@felipeftn)

reload_dbus() { busctl --user call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus ReloadConfig >/dev/null 2>&1 || true; }
regrab_keys() { systemctl --user restart org.gnome.SettingsDaemon.MediaKeys.target 2>/dev/null || true; }

if [[ ${1:-} == restore ]]; then
  "$OS/bin/bapirlo-mode" turbo off >/dev/null 2>&1 || true
  [[ -f $BK/enabled-extensions.txt ]] && gsettings set org.gnome.shell enabled-extensions "$(cat "$BK/enabled-extensions.txt")"
  [[ -d $BK/cosmos-installed ]] && { rm -rf "$COSMOS"; cp -a "$BK/cosmos-installed" "$COSMOS"; }
  [[ -f $BK/custom-keybindings.txt ]] && gsettings set $MK custom-keybindings "$(cat "$BK/custom-keybindings.txt")"
  for n in kuro-turbo kuro-turbo-tools; do dconf reset -f "$CK/$n/"; done
  gsettings set $MK control-center-static "['XF86Tools']"
  rm -f ~/.config/autostart/kuro-turbo-reset.desktop "$DBUS_SVC"
  [[ -f $BK/bapirlo-mode ]] && cp "$BK/bapirlo-mode" "$OS/bin/bapirlo-mode"
  bash "$OS/gtk-readable/install.sh" restore || true
  reload_dbus; regrab_keys
  echo "round 32 restored — log out and in for Kuro Cosmos; Guardian/Doctor keep the one-call check (it's only faster)"
  exit 0
fi

mkdir -p "$BK"
# first run keeps the true "before" copies
[[ -f $BK/enabled-extensions.txt ]] || gsettings get org.gnome.shell enabled-extensions > "$BK/enabled-extensions.txt"
[[ -f $BK/custom-keybindings.txt ]] || gsettings get $MK custom-keybindings > "$BK/custom-keybindings.txt"
[[ -d $BK/cosmos-installed ]] || cp -a "$COSMOS" "$BK/cosmos-installed"

# 1. speed: switch off what isn't used
python3 - "${TRIM[@]}" <<'EOF'
import ast, subprocess, sys
off = set(sys.argv[1:])
cur = ast.literal_eval(subprocess.run(["gsettings", "get", "org.gnome.shell", "enabled-extensions"],
                                      capture_output=True, text=True).stdout.replace("@as ", ""))
new = [u for u in cur if u not in off]
if new != cur:
    subprocess.run(["gsettings", "set", "org.gnome.shell", "enabled-extensions", str(new)], check=True)
print(f"extensions: {len(cur)} → {len(new)}")
EOF

# 2. Kuro Cosmos: meter + fixed Smooth Guard + Turbo hold (loads at the next log in)
for f in meter.js smooth.js extension.js stylesheet.css; do cp "$OS/round22/bapirlo-cosmos@bapirlo-os/$f" "$COSMOS/$f"; done
cp "$OS/round22/bapirlo-cosmos@bapirlo-os/schemas/"*.xml "$COSMOS/schemas/"
glib-compile-schemas "$COSMOS/schemas"

# 3. Kuro Turbo on F7 (plain F7 = XF86Tools on this MSI, Fn+F7 = F7) — Tools no longer opens Settings
python3 - <<'EOF'
import ast, subprocess
MK = "org.gnome.settings-daemon.plugins.media-keys"
base = "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/"
cur = subprocess.run(["gsettings", "get", MK, "custom-keybindings"], capture_output=True, text=True).stdout.strip()
lst = [] if cur.startswith("@as") else ast.literal_eval(cur)
for name, key in [("kuro-turbo", "F7"), ("kuro-turbo-tools", "XF86Tools")]:
    path = f"{base}{name}/"
    if path not in lst:
        lst.append(path)
    schema = f"{MK}.custom-keybinding:{path}"
    for k, v in [("name", "Kuro Turbo"), ("command", __import__("os").path.expanduser("~/bapirlo-os/bin/kuro-turbo") + " toggle"), ("binding", key)]:
        subprocess.run(["gsettings", "set", schema, k, v], check=True)
subprocess.run(["gsettings", "set", MK, "custom-keybindings", str(lst)], check=True)
EOF
gsettings set $MK control-center-static "['']"
regrab_keys
cat > ~/.config/autostart/kuro-turbo-reset.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Kuro Turbo reset
Comment=Clears a Turbo left on by the last logout
Exec=$OS/bin/kuro-turbo reset
NoDisplay=true
X-GNOME-Autostart-Phase=Applications
EOF

# 4. Kuro Quick Look takes Files' Space-bar previewer (sushi stays installed, just unused)
mkdir -p "$(dirname "$DBUS_SVC")"
printf '[D-BUS Service]\nName=org.gnome.NautilusPreviewer\nExec=%s/apps/quicklook/kuro-quicklook\n' "$OS" > "$DBUS_SVC"
reload_dbus

# 5. readable GTK 4 apps in light mode, Guardian's one-call check, What's New once at the next log in
bash "$OS/gtk-readable/install.sh" >/dev/null
systemctl --user restart kuro-guardian.service 2>/dev/null || true
rm -f ~/.local/state/bapirlo/whats-new-seen
echo "round 32 installed — log out and in once for the Smoothness meter and the Smooth Guard fix"
