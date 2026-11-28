# FAA feeds and freshness

The backend refreshes the FAA feeds together and broadcasts a snapshot. The
next refresh starts five minutes after the previous one finishes. Failures are
isolated: the affected feed keeps its last-good data while other feeds update.
NAS and operations-plan closures are retained independently.

| Dashboard feed | FAA sources |
| --- | --- |
| Traffic restrictions | Traffic Management Restrictions |
| Current reroutes | Current Reroutes index and advisory details |
| NAS airport closures | NAS Status airport-status-information |
| Airport operations | NAS Status airport-status-information and airport-events |
| Operations plan | ATCSCC advisory list and the selected plan advisory |

`feedStatus` in `/api/state` and WebSocket snapshots includes the source URL,
last successful retrieval time, optional FAA-provided update value, and health
for each feed. `lastSuccessAt` is the oldest required source retrieval time,
not the time the refresh loop ran. Airport operations exposes both source times;
closures and airport operations share the NAS Status request. The FAA's NAS
`Update_Time` is displayed as supplied, separately from retrieval time; it is
not necessarily an independently verifiable timestamp for airport-events.
Restrictions and reroutes include their FAA page update time when recognized;
operations plans include the listing's advisory send time as published, without
assuming a time zone. Airport-event timestamps are per-event rather than a
reliable feed-wide update time. The existing airport-operations `fetchedAt`
field contains the NAS FAA value, not a retrieval time.

A feed is **unavailable** until it has a complete successful result. It is
**stale** as soon as a refresh fails, or when any required source retrieval is
at least 10 minutes old; otherwise it is **fresh**. A failed refresh never
replaces the feed's data or retrieval timestamps. A later cache hit does not
count as a new FAA retrieval and does not clear a failure until all required
sources have been successfully retrieved after the failed attempt. This
conservative rule may delay recovery until cached components expire. Slow
refreshes can also cross the threshold because the five-minute interval starts
after the previous refresh finishes.

The five-minute file cache preserves retrieval times across process restarts on
the same host; older cache entries without those times are refetched. Last-good
snapshot data itself is held in memory and is lost on restart. A host restart,
expired cache, malformed NAS XML or airport-events response, empty plan, or
failed initial fetch can therefore leave a feed unavailable. HTML pages are
parsed best-effort; unexpected upstream format changes can result in missing
or incomplete data even when retrieval succeeds.

The browser-to-backend WebSocket and FAA SWIM connections are separate from
polled feed health. SWIM is an event-driven stream without a known heartbeat:
connection state or the last processed message time does not establish that
the stream is complete or current. A disconnected browser shows last-known
snapshot data and ages its feed statuses locally. Some dashboard sections
combine data from multiple sources, and closure/plan data may be hidden in the
current UI; feed status describes the inputs, not an assurance of completeness.

Operations plans are discovered from FAA advisories for the last three UTC
days. If none is found, the plan feed fails and retains its last-good plan
instead of loading a fixed historical advisory. The former `OPS_PLAN_URL`
fallback is no longer used.

Run backend tests with `npm test` from this directory.
