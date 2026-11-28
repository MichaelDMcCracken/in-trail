require('dotenv').config();
const http = require('http');
const express = require('express');
const cors = require('cors');
const { WebSocketServer } = require('ws');
const { connectToSWIM, getSnapshot, applyScrapedUpdate, addListener, removeListener } = require('./src/swim');
const { fetchRestrictions, fetchCurrentReroutes, fetchNasClosures, fetchAirportOperations, fetchOpsPlan } = require('./src/scraper');
const { collectFeedResults, startRefreshLoop } = require('./src/refresh');

const app = express();
app.use(cors());

// REST endpoint: full snapshot of current state
app.get('/api/state', (req, res) => {
    res.json(getSnapshot());
});

// Health check
app.get('/api/health', (req, res) => {
    res.json({ ok: true, connected: getSnapshot().connected });
});

const server = http.createServer(app);

// WebSocket: push live updates to browser
const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
    console.log('Browser connected via WebSocket');

    // Send full snapshot immediately on connect
    ws.send(JSON.stringify({ event: 'snapshot', data: getSnapshot() }));

    const listener = (msg) => {
        if (ws.readyState === ws.OPEN) ws.send(msg);
    };
    addListener(listener);

    ws.on('close', () => {
        removeListener(listener);
        console.log('Browser disconnected');
    });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
    console.log(`Backend listening on http://localhost:${PORT}`);
    connectToSWIM();
    startRefreshLoop(refreshRestrictions, 5 * 60 * 1000);
});

async function refreshRestrictions() {
    const result = await collectFeedResults({
        restrictions: fetchRestrictions,
        reroutes: fetchCurrentReroutes,
        closures: fetchNasClosures,
        airportOperations: fetchAirportOperations,
        plan: fetchOpsPlan,
    });
    for (const [name, error] of Object.entries(result.errors)) {
        console.error(`FAA ${name} refresh failed:`, error);
    }
    applyScrapedUpdate(result);
}
