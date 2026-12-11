#!/bin/sh
# Put the pairpage sidebar into a Google Doc: sh google-docs/install.sh DOC_LINK_OR_ID
# Once: turn on "Google Apps Script API" at https://script.google.com/home/usersettings,
# and sign in with `npx -y @google/clasp@3 login`.
set -e
[ -n "$1" ] || { echo "usage: sh google-docs/install.sh DOC_LINK_OR_ID" >&2; exit 2; }
doc=$(printf '%s' "$1" | sed -E 's#.*/d/([^/?#]+).*#\1#')
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
npx -y @google/clasp@3 create-script --parentId "$doc" --title pairpage --rootDir . >/dev/null
cp "$here/Code.js" "$here/Sidebar.html" "$here/appsscript.json" .   # create-script wrote a default manifest
npx -y @google/clasp@3 push -f >/dev/null
echo "pairpage: reload the doc, then pairpage > Open sidebar (Google asks to authorize it once)"
