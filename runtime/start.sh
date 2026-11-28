#!/bin/sh
# Starts a local web server for this site (macOS, Linux) and opens it in the browser.
# Browsers block the site's scripts when index.html is opened directly from disk.
# Run with: sh start.sh   (Ctrl+C stops the server; PORT=9000 sh start.sh picks another port)
cd "$(dirname "$0")" || exit 1
PORT=${PORT:-8080}
PY=$(command -v python3 || command -v python) || { echo "Python 3 is needed (or serve this folder with any static web server)."; exit 1; }
URL="http://localhost:$PORT/"
echo "Serving $(pwd) at $URL (Ctrl+C to stop)"
( sleep 1; if command -v open >/dev/null 2>&1; then open "$URL"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"; fi ) >/dev/null 2>&1 &
exec "$PY" -c "import http.server as h, sys
H = h.SimpleHTTPRequestHandler
H.extensions_map['.mjs'] = 'text/javascript'
h.test(HandlerClass=H, port=int(sys.argv[1]), bind='127.0.0.1')" "$PORT"
