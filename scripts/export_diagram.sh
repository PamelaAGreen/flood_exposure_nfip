#!/usr/bin/env bash
# export_diagram.sh
# ==================
# Draw docs/architecture.mmd, the one place to edit the architecture
# diagram: export it as SVG, PDF and PNG, and copy it into the mermaid
# block under "How the data flows" in README.md.
#
# Usage (run from the repo root):
#   scripts/export_diagram.sh
#
# Needs the Mermaid command-line tool (brew install mermaid-cli, made
# with 12.2.0) and python3. A different version may draw the files
# differently. The PDF records when it was made, so it shows as changed
# after every run.

set -euo pipefail
cd "$(dirname "$0")/.."

SOURCE="docs/architecture.mmd"
# Width of the PDF and PNG: the diagram's natural width, so the text is
# readable at 100%. Raise it if the diagram grows wider.
SIZE=6621

command -v mmdc >/dev/null || { echo "mmdc not found: brew install mermaid-cli" >&2; exit 1; }
[[ -f "$SOURCE" ]] || { echo "Diagram not found: $SOURCE" >&2; exit 1; }

# Draw everything first, so a failure leaves the files in docs/ as they were.
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP:?}"' EXIT

mmdc -q -i "$SOURCE" -o "$TMP/architecture.svg" -b white
mmdc -q -i "$SOURCE" -o "$TMP/architecture.pdf" --size "$SIZE"
mmdc -q -i "$SOURCE" -o "$TMP/architecture.png" -b white --size "$SIZE"

python3 - "$SOURCE" README.md <<'PY'
import sys

source, readme = sys.argv[1:]
diagram = open(source, encoding="utf-8").read().rstrip("\n")
text = open(readme, encoding="utf-8").read()

heading = text.index("\n## How the data flows\n")
start = text.index("\n```mermaid\n", heading) + len("\n```mermaid\n")
end = text.index("\n```\n", start)
if "\n## " in text[heading + 1 : start]:
    sys.exit(f"{readme}: no mermaid block under 'How the data flows'")

open(readme, "w", encoding="utf-8").write(text[:start] + diagram + text[end:])
PY

for kind in svg pdf png; do
    cp "$TMP/architecture.$kind" "docs/architecture.$kind"
    echo "wrote docs/architecture.$kind ($(wc -c < "docs/architecture.$kind" | tr -d ' ') bytes)"
done
echo "updated the diagram in README.md"
