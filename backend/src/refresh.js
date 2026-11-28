async function collectFeedResults(fetchers) {
    const entries = Object.entries(fetchers);
    const results = await Promise.allSettled(entries.map(([, fetcher]) => Promise.resolve().then(fetcher)));
    const data = {};
    const errors = {};

    results.forEach((result, index) => {
        const [name] = entries[index];
        if (result.status === 'fulfilled') {
            data[name] = result.value;
        } else {
            errors[name] = result.reason;
        }
    });

    return { data, errors };
}

function startRefreshLoop(refresh, intervalMs, schedule = setTimeout) {
    let stopped = false;
    let timer;

    async function run() {
        try {
            await refresh();
        } catch (error) {
            console.error('FAA refresh failed:', error);
        } finally {
            if (!stopped) timer = schedule(run, intervalMs);
        }
    }

    run();
    return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
    };
}

module.exports = { collectFeedResults, startRefreshLoop };
