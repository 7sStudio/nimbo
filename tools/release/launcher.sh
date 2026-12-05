#!/bin/sh
# The installed command: runs this version's own Node on its CLI. It follows the links that lead to it (the launcher in
# ~/.local/bin, Homebrew's bin), so it works from wherever it is linked.
self=$0
while [ -h "$self" ]; do
  link=$(readlink "$self")
  case $link in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
done
root=$(cd "$(dirname "$self")/.." && pwd -P) || exit 1
# The system's trusted certificates beside Node's own, for every process it starts (a notebook's fetch too), as a
# browser trusts them: a managed machine's proxy that inspects TLS signs with an authority installed there. Not the
# proxy variables (NODE_USE_ENV_PROXY): Node would send the CLI's and the page's own 127.0.0.1 traffic through the
# proxy unless NO_PROXY names it; the app's own release fetches read them itself.
NODE_USE_SYSTEM_CA=${NODE_USE_SYSTEM_CA-1}
export NODE_USE_SYSTEM_CA
exec "$root/node/bin/node" "$root/app/dist/main.js" "$@"
