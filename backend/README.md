# Backend refresh

The backend refreshes FAA feeds together, then sends one snapshot update. The
next refresh starts five minutes after the previous one finishes. A failed feed
keeps its last successful data while other feeds update normally; NAS and
operations-plan closures are retained independently.

The state snapshot includes `feedStatus` entries with `lastSuccessAt` and
`lastError`. A successful refresh may use the scraper's five-minute file cache, so
`lastSuccessAt` is the time the refresh succeeded, not necessarily the time
the FAA data was fetched. Last-good snapshot data is held in memory and can
become stale until the feed recovers or the backend restarts. The file cache
can also provide unexpired data after a restart on the same host.

Operations plans are discovered from FAA advisories for the last three UTC
days. If none is found, the plan feed fails and retains its last-good plan
instead of loading a fixed historical advisory. The former `OPS_PLAN_URL`
fallback is no longer used.

Run backend tests with `npm test` from this directory.
