#!/usr/bin/env bash
# Fails if tracked files or commit metadata contain private data, local paths or credentials.
# Private names/addresses are NOT written here: they come from the PRIVATE_PATTERNS environment variable
# (GitHub Actions secret, extended regex, e.g. "name1|name2|street|test model names"), so the check itself
# leaks nothing.
set -u
fail=0
report() { echo "::error::$1"; fail=1; }

GENERIC='(ghp_|gho_|ghs_|github_pat_)[A-Za-z0-9_]{20,}|\bsk-(ant-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abpr]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|([Aa]pi[_-]?[Kk]ey|API_KEY|[Ss]ecret|SECRET|[Pp]assw(or)?d|PASSWORD|[Tt]oken|TOKEN)["'"'"' ]*[:=] *["'"'"'][^"'"'"']{8,}'
PATHS='[A-Za-z]:\\\\(Users|modelle|3D|Projekt|Website|Installdatein)|[A-Za-z]:/(Users|modelle)|/home/[a-z][a-z0-9_-]+/|/Users/[A-Za-z]'
EMAIL='[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
EMAIL_OK='noreply|users\.noreply\.github\.com|example\.(com|org)|@fsf\.org|gnu\.org'

grep_tree() { git grep -I -n ${CASE:--i} -E "$1" -- . ':!LICENSE' ':!package-lock.json' ':!src/textfont.json' ':!**/*.woff2' "${@:2}"; }

out=$(CASE=--no-ignore-case grep_tree "$GENERIC");            [ -n "$out" ] && { echo "$out"; report "possible credential"; }
out=$(grep_tree "$PATHS");              [ -n "$out" ] && { echo "$out"; report "local path"; }
out=$(grep_tree "$EMAIL" | grep -v -i -E "$EMAIL_OK"); [ -n "$out" ] && { echo "$out"; report "e-mail address"; }
if [ -n "${PRIVATE_PATTERNS:-}" ]; then
  out=$(grep_tree "$PRIVATE_PATTERNS" | sed -E 's/:.*$/: (match hidden)/'); [ -n "$out" ] && { echo "$out"; report "private name or address"; }
fi

# Commit authors/committers and messages of everything that would be pushed
range="${SCAN_RANGE:---all}"
bad=$(git log $range --format='%an <%ae>%n%cn <%ce>' | sort -u | grep -v -i -E 'noreply')
[ -n "$bad" ] && { echo "$bad"; report "commit identity without noreply address"; }
if [ -n "${PRIVATE_PATTERNS:-}" ]; then
  n=$(git log $range --format='%an %ae %cn %ce %B' | grep -c -i -E "$PRIVATE_PATTERNS")
  [ "$n" != 0 ] && report "private name in commit metadata ($n lines, hidden)"
fi
# Files that must never be tracked
out=$(git ls-files | grep -i -E '(^|/)(docs/|UMSETZUNGSLISTE\.md|LIESMICH|\.env|start\.log)|\.(stl|3mf|step|stp|obj|schnittwerk|pem|key|pfx|p12)$')
[ -n "$out" ] && { echo "$out"; report "file type that must not be in the repository"; }

[ $fail = 0 ] && echo "privacy scan: clean"
exit $fail
