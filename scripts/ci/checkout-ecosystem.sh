#!/usr/bin/env bash
# Check out the sibling repositories that the Composer path repositories point at
# (`../vaulter`, `../packman`), beside this checkout, at the refs this repository is tested against.
#
# Usage: scripts/ci/checkout-ecosystem.sh [sibling ...]   (default: vaulter packman)
set -euo pipefail

root=$(git rev-parse --show-toplevel)
workspace=$(dirname "$root")
packman_ref=909b7472e57af20eb65e85bbc7434a2c912655bb

auth=()
if [ -n "${VAULTER_READ_TOKEN:-}" ]; then
    auth=(-c "http.https://github.com/.extraheader=Authorization: Basic $(printf 'x-access-token:%s' "$VAULTER_READ_TOKEN" | base64 -w0)")
fi

fetch_dependency() {
    local directory=$1 url=$2 ref=$3
    local dest="$workspace/$directory"
    if [ -e "$dest" ]; then
        echo "sibling present: $dest"
        return 0
    fi
    git init -q "$dest"
    GIT_TERMINAL_PROMPT=0 git "${auth[@]}" -C "$dest" fetch --quiet --depth=1 "$url" "$ref"
    git -C "$dest" checkout -q -b main FETCH_HEAD
    echo "$directory: $ref @ $(git -C "$dest" rev-parse --short HEAD)"
}

siblings=("$@")
if [ ${#siblings[@]} -eq 0 ]; then
    siblings=(vaulter packman)
fi

for sibling in "${siblings[@]}"; do
    case "$sibling" in
        vaulter)
            fetch_dependency vaulter "https://github.com/axiomasoft/vaulter.git" refs/heads/main
            ;;
        packman)
            fetch_dependency packman "https://github.com/axiomasoft/packman.git" "$packman_ref"
            ;;
        *)
            echo "unknown sibling: $sibling" >&2
            exit 2
            ;;
    esac
done
