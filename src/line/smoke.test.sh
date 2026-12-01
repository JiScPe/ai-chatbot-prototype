npm test
npm start

# Simulates LINE's "Verify" call with a correctly signed empty payload -> expect 200
BODY='{"destination":"Uxxxxxxxx","events":[]}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$LINE_CHANNEL_SECRET" -binary | base64)
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/webhooks/line \
  -H 'Content-Type: application/json' -H "x-line-signature: $SIG" -d "$BODY"

# Wrong signature -> expect 401
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/webhooks/line \
  -H 'Content-Type: application/json' -H 'x-line-signature: invalid' -d "$BODY"