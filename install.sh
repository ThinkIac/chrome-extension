#!/bin/sh
# Install / update ThinkIac for Chrome from GitHub.
# Usage: sh install.sh [dest-dir]
# Downloads the chrome-extension zip from ThinkIac/chrome-extension,
# extracts it, and prints the Load unpacked steps. Chrome cannot
# self-install an extension from a zip, so the last step is manual
# in chrome://extensions (Developer mode > Load unpacked).
set -eu
DEST="${1:-$HOME/Downloads/thinkiac-chrome-extension}"
URL="https://github.com/ThinkIac/chrome-extension/archive/refs/heads/main.zip"
TMP="$(mktemp -d)"
echo "A baixar $URL"
curl -L -o "$TMP/ext.zip" "$URL"
mkdir -p "$DEST"
# unzip if available, otherwise python
if command -v unzip >/dev/null 2>&1; then
  unzip -o -q "$TMP/ext.zip" -d "$TMP"
else
  python3 -c "import zipfile; zipfile.ZipFile('$TMP/ext.zip').extractall('$TMP')"
fi
cp -r "$TMP"/chrome-extension-main/* "$DEST"/
echo "Extraído para: $DEST"
echo "No Chrome: chrome://extensions > Modo do desenvolvedor > Carregar sem compactação > escolha $DEST"
echo "Pacote do servidor: https://github.com/ThinkIac/browser-extension"
