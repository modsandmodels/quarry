#!/bin/sh
# Put the AppImage, its menu entry and its icon in place for the current user.
# Usage: scripts/install-linux.sh [Quarry-VERSION-linux-x86_64.AppImage]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
image=${1:-$(ls -t "$here"/release/Quarry-*.AppImage 2>/dev/null | head -n 1)}
[ -f "$image" ] || { echo "AppImage not found: run npm run dist:linux first" >&2; exit 1; }
data=${XDG_DATA_HOME:-$HOME/.local/share}
app="$HOME/Applications/Quarry/Quarry.AppImage"

mkdir -p "$(dirname "$app")" "$data/applications"
cp "$image" "$app.new" && chmod +x "$app.new" && mv -f "$app.new" "$app" # works while Quarry is open
# Standard sizes, not only an SVG: a running desktop does not notice a new "scalable" folder.
for size in 16 32 48 64 128 256 512; do
  mkdir -p "$data/icons/hicolor/${size}x$size/apps"
  cp "$here/assets/icons/${size}x$size.png" "$data/icons/hicolor/${size}x$size/apps/quarry.png"
done
cat > "$data/applications/quarry.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Quarry
Comment=Local models, one address
Comment[it]=Modelli locali, un solo indirizzo
Exec="$app"
Icon=quarry
StartupWMClass=quarry
Terminal=false
Categories=Development;
EOF
# Ask the desktop to read them again; harmless where these are missing.
touch "$data/icons/hicolor"
update-desktop-database "$data/applications" 2>/dev/null || true
dbus-send --session --type=signal /KIconLoader org.kde.KIconLoader.iconChanged int32:0 2>/dev/null || true
echo "Quarry installed in $app"
