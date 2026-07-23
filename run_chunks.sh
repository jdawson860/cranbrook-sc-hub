#!/bin/bash
# Runs fullMigrate in chunks of 400, with 35s between each call
# Starting at offset 820 (first 820 already inserted)

source .agents/.env 2>/dev/null || true
TOKEN=$GOOGLESHEETS_ACCESS_TOKEN
APP_ID="6a619d9cf9413cd0d442de27"
API_KEY="11346183039644d68fb73d60e4e02740"

OFFSETS=(820 1220 1620 2020 2420 2793)
LIMITS=(400 400 400 400 373 0)

for i in "${!OFFSETS[@]}"; do
  OFFSET=${OFFSETS[$i]}
  LIMIT=${LIMITS[$i]}
  
  # Skip the last marker (2793 is just end sentinel)
  if [ "$LIMIT" -eq 0 ]; then
    echo "✅ All chunks done!"
    break
  fi
  
  echo ""
  echo "=== Chunk $((i+1)): offset=$OFFSET limit=$LIMIT ==="
  
  RESULT=$(curl -s -X POST \
    "https://api.base44.com/api/apps/${APP_ID}/functions/fullMigrate" \
    -H "api_key: ${API_KEY}" \
    -H "Content-Type: application/json" \
    -d "{\"sheets_token\": \"${TOKEN}\", \"offset\": ${OFFSET}, \"limit\": ${LIMIT}}" \
    --max-time 120)
  
  echo "$RESULT"
  
  CREATED=$(echo "$RESULT" | python3 -c "import sys,json; d=json.loads(sys.stdin.read()); print(d.get('created',0))" 2>/dev/null || echo "?")
  ERRORS=$(echo "$RESULT" | python3 -c "import sys,json; d=json.loads(sys.stdin.read()); print(d.get('errors',0))" 2>/dev/null || echo "?")
  echo "→ Created: $CREATED | Errors: $ERRORS"
  
  if [ "$i" -lt "$((${#OFFSETS[@]} - 2))" ]; then
    echo "Waiting 35s before next chunk..."
    sleep 35
  fi
done

echo ""
echo "Migration complete!"
