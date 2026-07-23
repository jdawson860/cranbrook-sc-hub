#!/usr/bin/env python3
"""
Bulk insert migration_data.csv into Rowing Hub SessionLog entity.
Uses the Base44 REST API directly with the service token.
Rate-limit safe: 50 records per batch, 2 second sleep between batches.
"""

import csv
import json
import time
import urllib.request
import urllib.error
import sys

APP_ID = "6a619d9cf9413cd0d442de27"
API_KEY = "11346183039644d68fb73d60e4e02740"
BASE_URL = f"https://api.base44.com/api/apps/{APP_ID}/entities/SessionLog"

# ── Load CSV ──
records = []
with open("migration_data.csv", newline="") as f:
    reader = csv.DictReader(f)
    for row in reader:
        rec = {
            "timestamp": row["timestamp"],
            "athlete": row["athlete"],
            "session_type": row["session_type"],
            "exercise": row["exercise"],
            "set_number": int(row["set_number"]) if row["set_number"] else 1,
            "reps": row["reps"],
            "load": row["load"],
        }
        if row["rpe"]:
            try:
                rec["rpe"] = float(row["rpe"])
            except ValueError:
                pass
        records.append(rec)

print(f"Loaded {len(records)} records from CSV")

# ── Insert one at a time (most reliable against rate limits) ──
BATCH_SIZE = 1
SLEEP_BETWEEN = 0.15  # 150ms between each insert
RETRY_SLEEP = 3.0     # 3s if we hit a rate limit

created = 0
errors = 0
first_error = None
start = time.time()

for i, rec in enumerate(records):
    payload = json.dumps(rec).encode("utf-8")
    req = urllib.request.Request(
        BASE_URL,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "api_key": API_KEY,
        }
    )
    
    retries = 3
    success = False
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                created += 1
                success = True
                break
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")
            if e.code == 429 or "rate limit" in body.lower():
                print(f"  Rate limit on record {i+1}, sleeping {RETRY_SLEEP}s...", flush=True)
                time.sleep(RETRY_SLEEP)
                RETRY_SLEEP = min(RETRY_SLEEP * 1.5, 15)  # backoff
            else:
                if first_error is None:
                    first_error = f"HTTP {e.code}: {body[:200]}"
                errors += 1
                break
        except Exception as ex:
            if first_error is None:
                first_error = str(ex)
            errors += 1
            break
    
    if not success and retries > 0:
        # After all retries exhausted
        pass
    
    # Progress every 100 records
    if (i + 1) % 100 == 0:
        elapsed = time.time() - start
        rate = (i + 1) / elapsed
        remaining = len(records) - (i + 1)
        eta = remaining / rate if rate > 0 else 0
        print(f"Progress: {i+1}/{len(records)} | Created: {created} | Errors: {errors} | ETA: {eta:.0f}s", flush=True)
    
    time.sleep(SLEEP_BETWEEN)

print(f"\n✅ DONE: {created} created, {errors} errors out of {len(records)} total")
if first_error:
    print(f"First error: {first_error}")
