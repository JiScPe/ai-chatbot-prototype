#!/usr/bin/env bash
set -euo pipefail

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Created .env. Add your OPENROUTER_API_KEY before asking questions."
fi

npm install
npm run seed

case "${OSTYPE:-}" in
  msys*|cygwin*|win32*) ;;
  *)
    chmod 0444 data/wms.db
    ;;
esac

npm start
