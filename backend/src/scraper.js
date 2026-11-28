const axios = require('axios');
const xml2js = require('xml2js');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { SOURCES } = require('./feed-status');

// File-based cache: survives process restarts on the same Render instance.
// TTL is 5 minutes so FAA data stays reasonably fresh while minimising
// outbound requests and Render bandwidth.
const CACHE_DIR = path.join(os.tmpdir(), 'faa-cache');
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (_) {}

function cacheGet(key) {
    try {
        const raw = fs.readFileSync(path.join(CACHE_DIR, `${key}.json`), 'utf8');
        const { expires, data, retrievedAt, sourceUpdatedAt, sourceUpdateLabel } = JSON.parse(raw);
        if (Date.now() < expires && Number.isFinite(Date.parse(retrievedAt))) return { data, retrievedAt, sourceUpdatedAt, sourceUpdateLabel };
    } catch (_) {}
    return undefined;
}

function cacheSet(key, data, sourceUpdatedAt = null, sourceUpdateLabel = null) {
    const retrievedAt = new Date().toISOString();
    try {
        fs.writeFileSync(
            path.join(CACHE_DIR, `${key}.json`),
            JSON.stringify({ expires: Date.now() + CACHE_TTL_MS, data, retrievedAt, sourceUpdatedAt, sourceUpdateLabel }),
        );
    } catch (_) {}
    return { data, retrievedAt, sourceUpdatedAt, sourceUpdateLabel };
}

function sourceResult(cached, source, sourceUpdatedAt = cached.sourceUpdatedAt) {
    return {
        ...source, retrievedAt: cached.retrievedAt, sourceUpdatedAt: sourceUpdatedAt || null,
        sourceUpdateLabel: cached.sourceUpdateLabel || null,
    };
}

function pageUpdateTime($) {
    const text = $('body').text().replace(/\s+/g, ' ');
    return text.match(/\bLast updated\s+([A-Za-z]{3},?\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?\s+(?:UTC|GMT))/i)?.[1] || null;
}

const REQUEST_TIMEOUT_MS = 15000;
const REROUTE_CONCURRENCY = 5;
let nasStatusRequest = null;
const CURRENT_REROUTES_URL = 'https://www.fly.faa.gov/current_reroutes/index';
const CANADIAN_AIRPORT_CODES = new Set([
    'YBC', 'YBG', 'YBL', 'YBR', 'YCB', 'YCD', 'YCG', 'YCL', 'YCT', 'YDF', 'YDL', 'YDQ',
    'YEG', 'YFB', 'YFC', 'YFS', 'YGK', 'YGP', 'YGR', 'YHM', 'YHZ', 'YKA', 'YKF', 'YLW',
    'YMM', 'YMO', 'YMW', 'YMX', 'YNA', 'YOW', 'YPA', 'YQB', 'YQG', 'YQR', 'YQT', 'YQU',
    'YQX', 'YQY', 'YRB', 'YRI', 'YSB', 'YSJ', 'YSM', 'YSR', 'YTS', 'YUL', 'YVR', 'YVT',
    'YWG', 'YWK', 'YWK', 'YXC', 'YXE', 'YXJ', 'YXY', 'YYB', 'YYC', 'YYG', 'YYJ', 'YYQ',
    'YYR', 'YYT', 'YYZ', 'YZF', 'YZP', 'YZR', 'YZT', 'YZV', 'YZT',
]);

const ADVISORY_FIELDS = [
    ['INCLUDE TRAFFIC', 'includeTraffic'],
    ['FACILITIES INCLUDED', 'facilitiesIncluded'],
    ['FLIGHT STATUS', 'flightStatus'],
    ['VALID', 'valid'],
    ['PROBABILITY OF EXTENSION', 'probabilityOfExtension'],
    ['REMARKS', 'remarks'],
    ['ASSOCIATED RESTRICTIONS', 'associatedRestrictions'],
    ['MODIFICATIONS', 'modifications'],
    ['REASON', 'reason'],
];

function parseAdvisoryDetail(rawText) {
    const lines = rawText.split('\n').map(line => line.replace(/\s+$/, ''));
    const details = {
        includeTraffic: null,
        facilitiesIncluded: null,
        flightStatus: null,
        valid: null,
        probabilityOfExtension: null,
        remarks: null,
        associatedRestrictions: null,
        modifications: null,
        reason: null,
    };
    let currentField = null;
    let routeStart = -1;

    for (const line of lines) {
        if (line.trim() === 'ROUTES:') {
            routeStart = lines.indexOf(line);
            break;
        }
        const field = ADVISORY_FIELDS.find(([label]) => line.startsWith(`${label}:`));
        if (field) {
            currentField = field[1];
            details[currentField] = line.slice(field[0].length + 1).trim();
        } else if (currentField && line.trim()) {
            details[currentField] += ` ${line.trim()}`;
        }
    }

    const routes = parseAdvisoryRoutes(routeStart < 0 ? [] : lines.slice(routeStart + 1));
    return { details, routes, routePlans: buildRoutePlans(routes) };
}

function buildRoutePlans(routes) {
    const directRoutes = routes.filter(route => route.section === 'DIRECT');
    if (directRoutes.length > 0) return directRoutes.map(route => ({ ...route, route: cleanRoute(route.route) }));

    const fromRoutes = routes.filter(route => route.section === 'FROM');
    const toRoutes = routes.filter(route => route.section === 'TO');
    return fromRoutes.flatMap(fromRoute => toRoutes.map(toRoute => ({
        origins: fromRoute.origins,
        originExclusions: fromRoute.originExclusions || [],
        destinations: toRoute.destinations,
        destinationExclusions: toRoute.destinationExclusions || [],
        route: cleanRoute(`${fromRoute.route} ${toRoute.route}`),
    })));
}

function cleanRoute(route) {
    const tokens = route.replace(/[<>]/g, '').trim().split(/\s+/).filter(Boolean);
    return tokens.filter((token, index) => index === 0 || token !== tokens[index - 1]).join(' ');
}

function parseEndpointGroup(value) {
    const normalized = (value || '').trim();
    if (!normalized) return { codes: [], exclusions: [] };

    const merged = normalized
        .replace(/\s*\)\s+\s*/g, ') ')
        .replace(/\s+\(/g, ' (')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s+/g, ' ')
        .trim();
    const exclusionMatch = merged.match(/([A-Z][A-Z0-9]{2,4})\s*\(\s*(.*?)\s*\)/i);
    if (exclusionMatch) {
        const groupText = (exclusionMatch[2] || '').trim();
        const isExclusionGroup = /^-?[A-Z0-9]{3,4}(?:\s+-?[A-Z0-9]{3,4})*$/.test(groupText);
        if (isExclusionGroup) {
            const base = exclusionMatch[1].toUpperCase();
            const exclusions = groupText.split(/\s+/).map(code => code.replace(/^-+/, '').toUpperCase()).filter(Boolean);
            const before = merged.slice(0, exclusionMatch.index).trim().split(/\s+/).filter(Boolean);
            const after = merged.slice(exclusionMatch.index + exclusionMatch[0].length).trim().split(/\s+/).filter(Boolean);
            return { codes: [...before, base, ...after], exclusions };
        }
    }

    return { codes: merged.split(/\s+/).filter(Boolean).map(code => code.replace(/[()]/g, '').toUpperCase()), exclusions: [] };
}

function parseAdvisoryRoutes(lines) {
    const routes = [];
    let section = 'DIRECT';
    let previous = null;
    let inTable = false;

    for (const line of lines) {
        const clean = line.trim();
        if (!clean || /^TMI ID:/.test(clean) || /^\d{6}-\d{6}$/.test(clean) || /^\d{2}\/\d{2}\//.test(clean)) continue;
        if (clean === 'FROM:') { section = 'FROM'; inTable = false; previous = null; continue; }
        if (clean === 'TO:') { section = 'TO'; inTable = false; previous = null; continue; }
        if (/^(ORIG\s+DEST\s+ROUTE|ORIG\s+ROUTE|DEST\s+ROUTE|[- ]{4,})$/.test(clean)) {
            if (/^-{4,}/.test(clean)) inTable = true;
            continue;
        }
        if (section !== 'DIRECT' && !inTable) {
            if (/^-{4,}/.test(clean)) inTable = true;
            continue;
        }

        const originOrDestination = line.slice(0, 37).trim();
        const route = line.slice(37).trim();
        if (!route && !originOrDestination) continue;

        if (section === 'DIRECT') {
            const origin = line.slice(0, 20).trim();
            const destination = line.slice(20, 39).trim();
            const directRoute = line.slice(39).trim();
            const endpointCandidate = [origin, destination].filter(Boolean).join(' ').trim();
            const hasRouteEndpoint = /\bK[A-Z0-9]{2,3}\b|\bZ[A-Z0-9]{2,3}\b/.test(endpointCandidate);
            if (hasRouteEndpoint) {
                const hasParentheticalException = /[A-Z][A-Z0-9]{2,4}\s*\([^)]*\)/i.test(endpointCandidate);
                const hasUnclosedParenthetical = /[A-Z][A-Z0-9]{2,4}\s*\([^)]*$/.test(endpointCandidate) || (origin.includes('(') && destination.startsWith('-')) || (origin.includes('(') && destination.includes(')')) || /^-[A-Z0-9]{3,4}\)?$/.test(destination);
                const shouldMergeException = hasParentheticalException || hasUnclosedParenthetical;
                const originValue = shouldMergeException ? endpointCandidate : origin;
                const destinationValue = shouldMergeException ? '' : destination;
                const parsedOrigins = parseEndpointGroup(originValue);
                const parsedDestinations = parseEndpointGroup(destinationValue);
                previous = {
                    section,
                    origins: parsedOrigins.codes,
                    originExclusions: parsedOrigins.exclusions,
                    destinations: parsedDestinations.codes,
                    destinationExclusions: parsedDestinations.exclusions,
                    route: directRoute,
                };
                routes.push(previous);
            } else if (previous) {
                previous.route = `${previous.route} ${clean}`.trim();
            }
        } else if (originOrDestination) {
            const endpoints = parseEndpointGroup(originOrDestination);
            previous = section === 'FROM'
                ? { section, origins: endpoints.codes, originExclusions: endpoints.exclusions, destinations: [], route }
                : { section, origins: [], destinations: endpoints.codes, destinationExclusions: endpoints.exclusions, route };
            routes.push(previous);
        } else if (previous) {
            previous.route = `${previous.route} ${clean}`.trim();
        }
    }

    return routes.filter(route => route.route || route.origins.length || route.destinations.length);
}

async function fetchCurrentReroutes() {
    const cacheKey = 'current-reroutes';
    const cachedData = cacheGet(cacheKey);
    if (cachedData) return { data: cachedData.data, sources: [sourceResult(cachedData, SOURCES.reroutes)] };

    try {
        const response = await axios.get(CURRENT_REROUTES_URL, { timeout: REQUEST_TIMEOUT_MS });
        const $ = cheerio.load(response.data);
        const rows = [];

        $('form[name^="SHOW_DETAILS"]').each((_, form) => {
            const formNode = $(form);
            const advisoryNumber = textValue(formNode.find('input[name="advzy_num"]').val());
            const summary = formNode.find('td').first().text().replace(/\s+/g, ' ').trim();
            const match = summary.match(/ATCSCC ADVZY (\d+) DCC (\d{2}\/\d{2}\/\d{4}) (ROUTE RQD|ROUTE RMD|FCA RQD)(?: \/?FL)?/i);
            const name = summary.match(/NAME:\s*(.+?)(?=\s+CONSTRAINED AREA:|\s+VALID:|$)/i)?.[1]?.trim();
            const constrainedArea = summary.match(/CONSTRAINED AREA:\s*(.+?)(?=\s+VALID:|$)/i)?.[1]?.trim();
            const validity = summary.match(/VALID:\s*(.+)$/i)?.[1]?.trim();
            if (!advisoryNumber || !match || !name) return;
            rows.push({
                advisoryNumber,
                advisoryDate: match[2],
                requirement: match[3].toUpperCase(),
                name,
                constrainedArea: constrainedArea || null,
                validity: validity || null,
                advisoryUrl: `${CURRENT_REROUTES_URL.replace(/\/index$/, '')}/showAdvisoryHandler?advzy=${encodeURIComponent(advisoryNumber)}`,
            });
        });

        async function fetchDetail(row) {
            const detailResponse = await axios.get(row.advisoryUrl, { timeout: REQUEST_TIMEOUT_MS });
            const detail$ = cheerio.load(detailResponse.data);
            const rawText = detail$('pre').first().text().replace(/\r/g, '').trim();
            const { details, routes, routePlans } = parseAdvisoryDetail(rawText);
            return {
                ...row,
                rawText,
                details,
                routes,
                routePlans,
                source: 'FAA_CURRENT_REROUTES',
                id: `reroute-${row.advisoryNumber}-${row.name}`,
                fetchedAt: new Date().toISOString(),
            };
        }

        const reroutes = new Array(rows.length);
        let nextRow = 0;
        let failed = false;
        const workers = Array.from({ length: Math.min(REROUTE_CONCURRENCY, rows.length) }, async () => {
            while (!failed && nextRow < rows.length) {
                const index = nextRow++;
                try {
                    reroutes[index] = await fetchDetail(rows[index]);
                } catch (error) {
                    failed = true;
                    throw error;
                }
            }
        });
        const results = await Promise.allSettled(workers);
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;

        const result = cacheSet(cacheKey, reroutes, pageUpdateTime($), 'FAA page update');
        return { data: result.data, sources: [sourceResult(result, SOURCES.reroutes)] };
    } catch (error) {
        console.error('Failed to fetch Current Reroutes', error.message);
        throw error;
    }
}

async function fetchNasStatus() {
    const cacheKey = 'nas-status';
    const cachedData = cacheGet(cacheKey);
    if (cachedData) return cachedData;
    if (nasStatusRequest) return nasStatusRequest;

    nasStatusRequest = (async () => {
        try {
            // Fetch the XML data used by the FAA OIS/NAS Status
            const response = await Promise.resolve().then(() =>
                axios.get('https://nasstatus.faa.gov/api/airport-status-information', { timeout: REQUEST_TIMEOUT_MS })
            );
            const parser = new xml2js.Parser({ explicitArray: false });
            const result = await parser.parseStringPromise(response.data);
            if (!result?.AIRPORT_STATUS_INFORMATION) throw new Error('NAS Status XML is missing airport status information');

            return cacheSet(cacheKey, result);
        } catch (error) {
            console.error('Failed to fetch NAS Status XML', error.message);
            throw error;
        } finally {
            nasStatusRequest = null;
        }
    })();
    return nasStatusRequest;
}

async function fetchAdvisories() {
    const cacheKey = 'advisories';
    const cachedData = cacheGet(cacheKey);
    if (cachedData) return cachedData.data;

    try {
        // Fetch the advisories list page
        const response = await axios.get('https://www.fly.faa.gov/adv/adv_list.jsp', { timeout: REQUEST_TIMEOUT_MS });
        const $ = cheerio.load(response.data);
        const advisories = [];

        // Simple scraper for the table on adv_list.jsp
        $('table tr').each((i, row) => {
            if (i === 0) return; // skip header
            const cols = $(row).find('td');
            if (cols.length >= 4) {
                advisories.push({
                    number: $(cols[0]).text().trim(),
                    date: $(cols[1]).text().trim(),
                    description: $(cols[2]).text().trim(),
                    facility: $(cols[3]).text().trim(),
                });
            }
        });

        cacheSet(cacheKey, advisories);
        return advisories;
    } catch (error) {
        console.error('Failed to fetch Advisories', error.message);
        throw error;
    }
}

async function fetchNasClosures() {
    const result = await fetchNasStatus();
    const status = result.data;
    const airportNodes = status?.AIRPORT_STATUS_INFORMATION?.Delay_type?.Airport_Closure_List?.Airport;
    const airports = Array.isArray(airportNodes) ? airportNodes : [airportNodes].filter(Boolean);

    const closures = airports.map(airport => {
        const code = String(airport.ARPT || '').trim().toUpperCase();
        const reason = String(airport.Reason || '').trim();
        const times = reason.match(/(\d{6})(\d{4})-(\d{6})(\d{4})/);
        return {
            id: `nas-${code}-${reason}`,
            aerodrome: icaoAirportCode(code),
            name: 'Airport closed',
            state: 'ACTIVATED',
            startTime: times ? parseNotamTime(times[1], times[2]) : null,
            endTime: times ? parseNotamTime(times[3], times[4]) : null,
            runways: [],
            source: 'NAS_STATUS',
        };
    }).filter(closure => closure.aerodrome !== 'K');
    return {
        data: closures,
        sources: [sourceResult(result, SOURCES.nasStatus, textValue(status?.AIRPORT_STATUS_INFORMATION?.Update_Time))],
    };
}

async function fetchAirportOperations() {
    const eventsCacheKey = 'airport-events';
    let eventsResult = cacheGet(eventsCacheKey);
    if (!eventsResult) {
        const eventsResponse = await axios.get('https://nasstatus.faa.gov/api/airport-events', { timeout: REQUEST_TIMEOUT_MS });
        if (!Array.isArray(eventsResponse.data)) throw new Error('Airport Events response is not an array');
        eventsResult = cacheSet(eventsCacheKey, eventsResponse.data);
    }
    const airportEvents = eventsResult.data;
    const statusResult = await fetchNasStatus();
    const status = statusResult.data;
    const delayTypes = toArray(status?.AIRPORT_STATUS_INFORMATION?.Delay_type);
    const groundStopType = delayTypes.find(type => type.Name === 'Ground Stop Programs');
    const groundDelayType = delayTypes.find(type => type.Name === 'Ground Delay Programs');
    const generalDelayType = delayTypes.find(type => type.Name === 'General Arrival/Departure Delay Info');
    const groundDelayMap = new Map(
        airportEvents
            .filter(event => event.groundDelay)
            .map(event => [airportCode(event.airportId), event.groundDelay])
    );
    const groundStops = airportEvents
        .filter(event => event.groundStop)
        .map(event => ({
            airport: airportCode(event.airportId),
            aerodrome: icaoAirportCode(event.airportId),
            reason: textValue(event.groundStop.impactingCondition),
            endTime: textValue(event.groundStop.endTime || event.groundStop.programExpirationTime),
            probabilityOfExtension: textValue(event.groundStop.probabilityOfExtension),
            center: textValue(event.groundStop.center),
            advisoryUrl: textValue(event.groundStop.advisoryUrl),
            simpleScope: textValue(event.groundStop.simpleScope),
            departureScope: event.groundStop.departureScope,
            includedFacilities: event.groundStop.includedFacilities,
            includedFlights: textValue(event.groundStop.includedFlights),
            scope: formatScope(event.groundStop),
        }))
        .filter(item => item.airport);
    const groundDelayPrograms = toArray(groundDelayType?.Ground_Delay_List?.Ground_Delay).map(program => {
        const arpt = airportCode(program.ARPT);
        const gdEvent = groundDelayMap.get(arpt);
        return {
            airport: arpt,
            aerodrome: icaoAirportCode(program.ARPT),
            reason: textValue(program.Reason || gdEvent?.impactingCondition),
            comments: textValue(program.Comment || program.Comments || program.Note || program.Notes),
            averageDelay: textValue(program.Avg || (gdEvent?.avgDelay ? `${gdEvent.avgDelay} minutes` : '')),
            maximumDelay: textValue(program.Max || (gdEvent?.maxDelay ? `${gdEvent.maxDelay} minutes` : '')),
            simpleScope: textValue(gdEvent?.simpleScope || program.simpleScope || program.Scope),
            departureScope: gdEvent?.departureScope,
            includedFacilities: gdEvent?.includedFacilities,
            includedFlights: textValue(gdEvent?.includedFlights),
            scope: formatScope(gdEvent) || formatScope(program) || textValue(program.Scope || program.simpleScope),
        };
    }).filter(item => item.airport);

    for (const [arpt, gdEvent] of groundDelayMap.entries()) {
        if (!groundDelayPrograms.some(p => p.airport === arpt)) {
            groundDelayPrograms.push({
                airport: arpt,
                aerodrome: icaoAirportCode(arpt),
                reason: textValue(gdEvent.impactingCondition),
                comments: '',
                averageDelay: textValue(gdEvent.avgDelay ? `${gdEvent.avgDelay} minutes` : ''),
                maximumDelay: textValue(gdEvent.maxDelay ? `${gdEvent.maxDelay} minutes` : ''),
                simpleScope: textValue(gdEvent.simpleScope),
                departureScope: gdEvent.departureScope,
                includedFacilities: gdEvent.includedFacilities,
                includedFlights: textValue(gdEvent.includedFlights),
                scope: formatScope(gdEvent),
            });
        }
    }
    const postedDepartureDelays = toArray(generalDelayType?.Arrival_Departure_Delay_List?.Delay)
        .flatMap(delay => toArray(delay.Arrival_Departure)
            .filter(item => String(item.$?.Type || '').toLowerCase() === 'departure')
            .map(item => ({
                airport: airportCode(delay.ARPT),
                aerodrome: icaoAirportCode(delay.ARPT),
                reason: textValue(delay.Reason).replace(/\bRWY:\s*DISABLED AIRCRAFT\b/i, 'a disabled aircraft on the runway'),
                minimumDelay: textValue(item.Min),
                maximumDelay: textValue(item.Max),
                trend: textValue(item.Trend),
            })));

    const sourceUpdatedAt = textValue(status?.AIRPORT_STATUS_INFORMATION?.Update_Time);
    return {
        data: { groundStops, groundDelayPrograms, departureDelays: postedDepartureDelays, fetchedAt: sourceUpdatedAt },
        sources: [sourceResult(statusResult, SOURCES.nasStatus, sourceUpdatedAt), sourceResult(eventsResult, SOURCES.airportEvents)],
    };
}

function toArray(value) {
    return Array.isArray(value) ? value : value ? [value] : [];
}

function textValue(value) {
    return value == null ? '' : String(value).trim();
}

function formatScope(obj) {
    if (!obj) return '';

    let rawScope = textValue(obj.departureScope || obj.simpleScope || obj.Departure_Scope || obj.simple_scope);
    if (!rawScope && obj.scope && !['ARRIVALS', 'DEPARTURES', 'TRAFFIC'].includes(String(obj.scope).trim().toUpperCase())) {
        rawScope = textValue(obj.scope);
    }
    if (!rawScope && obj.Scope && !['ARRIVALS', 'DEPARTURES', 'TRAFFIC'].includes(String(obj.Scope).trim().toUpperCase())) {
        rawScope = textValue(obj.Scope);
    }

    if (rawScope) {
        rawScope = rawScope.replace(/\.0$/, '');
        if (/^\d+$/.test(rawScope)) rawScope = `${rawScope}nm`;
    }

    let rawFacilities = obj.includedFacilities || obj.Facilities_Included || obj.Incl_Fac || obj.facilitiesIncluded || null;
    let rawFlights = textValue(obj.includedFlights || obj.Include_Traffic || obj.includeTraffic);

    let facilitiesList = [];
    if (Array.isArray(rawFacilities)) {
        facilitiesList = rawFacilities.map(f => textValue(f)).filter(Boolean);
    } else if (typeof rawFacilities === 'string' && rawFacilities.trim()) {
        facilitiesList = rawFacilities.trim().split(/[\s,/]+/).filter(Boolean);
    }

    if (rawScope && /^\d+\s*nm$/i.test(rawScope)) {
        const dist = rawScope.toLowerCase();
        if (facilitiesList.length > 0 && facilitiesList.length <= 6) {
            return `${dist} + ${facilitiesList.join(', ')}`;
        }
        return dist;
    }

    if (rawScope && /tier/i.test(rawScope)) {
        if (facilitiesList.length > 0 && facilitiesList.length <= 6) {
            return `${rawScope} + ${facilitiesList.join(', ')}`;
        }
        return rawScope;
    }

    if (rawScope) {
        if (facilitiesList.length > 0 && facilitiesList.length <= 6 && !rawScope.includes(facilitiesList[0])) {
            return `${rawScope} + ${facilitiesList.join(', ')}`;
        }
        return rawScope;
    }

    if (facilitiesList.length > 0) {
        if (facilitiesList.length >= 15 || /ALL CONTIGUOUS US/i.test(rawFlights)) {
            const canadian = facilitiesList.filter(f => /^CY/i.test(f));
            if (canadian.length > 0 && canadian.length <= 6) {
                return `Contiguous US + ${canadian.join(', ')}`;
            }
            return 'Contiguous US';
        }
        return facilitiesList.join(', ');
    }

    if (rawFlights) {
        if (/ALL CONTIGUOUS US/i.test(rawFlights)) return 'Contiguous US';
        return rawFlights.replace(/^:\s*/, '');
    }

    return '';
}

function airportCode(value) {
    return textValue(value).toUpperCase();
}

function icaoAirportCode(value) {
    const code = airportCode(value);
    if (CANADIAN_AIRPORT_CODES.has(code)) return `C${code}`;
    return /^[KC][A-Z0-9]{3}$/.test(code) ? code : `K${code}`;
}

async function fetchOpsPlan() {
    const cacheKey = 'ops-plan-v2';
    const cachedData = cacheGet(cacheKey);
    if (cachedData) return { data: cachedData.data, sources: [sourceResult(cachedData, { ...SOURCES.plan, url: cachedData.data.sourceUrl })] };

    const { url: planUrl, sendTime } = await findLatestOpsPlanUrl();
    const response = await axios.get(planUrl, { timeout: REQUEST_TIMEOUT_MS });
    const $ = cheerio.load(response.data);
    const rawText = $('pre').first().text().replace(/\r/g, '').trim();
    if (!rawText) throw new Error('Operations plan advisory has no text');
    const title = $('th.header').first().text().replace(/\s+/g, ' ').trim() || 'ATCSCC Operations Plan';
    const sections = parsePlanSections(rawText);
    const airportImpacts = parseAirportImpacts(sections);
    const plan = { title, rawText, sections, airportImpacts, sourceUrl: planUrl, fetchedAt: new Date().toISOString() };
    const result = cacheSet(cacheKey, plan, sendTime, 'FAA advisory send time (as published)');
    return { data: result.data, sources: [sourceResult(result, { ...SOURCES.plan, url: planUrl })] };
}

async function findLatestOpsPlanUrl() {
    const today = new Date();
    for (let daysAgo = 0; daysAgo < 3; daysAgo += 1) {
        const date = new Date(today);
        date.setUTCDate(today.getUTCDate() - daysAgo);
        const dateText = date.toISOString().slice(0, 10);
        const response = await axios.get('https://www.fly.faa.gov/adv/adv_list', {
            timeout: REQUEST_TIMEOUT_MS,
            params: {
                whichAdvisories: 'ATCSCC', advisoryCategory: 'All', date: dateText,
                airflow: 'true', ctop: 'true', gStop: 'true', gDelay: 'true', route: 'true', other: 'true',
            },
        });
        const $ = cheerio.load(response.data);
        const planLink = $('a[href*="adv_otherdis"]').filter((_, link) =>
            $(link).closest('tr').text().toUpperCase().includes('OPERATIONS PLAN')
        ).first();
        if (planLink.length) {
            const columns = planLink.closest('tr').find('td');
            return {
                url: new URL(planLink.attr('href'), 'https://www.fly.faa.gov').href,
                sendTime: columns.length >= 5 ? textValue(columns.eq(4).text()) : null,
            };
        }
    }
    throw new Error('No operations plan found in the last three days');
}

function parseAirportImpacts(sections) {
    const impactSection = sections.find(section => section.heading.startsWith('RUNWAY/EQUIPMENT'));
    const impacts = {};
    if (!impactSection) return impacts;

    for (const sourceLine of impactSection.lines) {
        const match = sourceLine.match(/^([A-Z]{3,4})\s+-\s+(.+)$/);
        if (!match) continue;
        const [, airport, detail] = match;
        const upperDetail = detail.toUpperCase();
        const endTime = parseImpactEndTime(detail);
        const kind = upperDetail.includes('TWY') || upperDetail.includes('TAXIWAY')
            ? 'TAXIWAY'
            : upperDetail.includes('RWY') || upperDetail.includes('RUNWAY')
                ? 'RUNWAY'
                : 'EQUIPMENT';
        const impact = {
            id: `ops-${airport}-${Buffer.from(sourceLine).toString('base64url')}`,
            airport,
            kind,
            detail,
            status: /LIMITED OPS/i.test(detail) ? 'LIMITED' : 'CLOSED',
            startTime: parseImpactStartTime(detail),
            endTime,
            sourceLine,
            searchableTokens: sourceLine.match(/[A-Z0-9]{2,}/g) || [],
            plainLanguage: toPlainImpactLanguage(airport, detail),
        };
        if (!impacts[airport]) impacts[airport] = [];
        impacts[airport].push(impact);
    }

    return impacts;
}

function parseImpactStartTime(detail) {
    const match = detail.match(/(?:CLOSED|LIMITED OPS)\s+(\d{2}\/\d{2}\/\d{2}) (\d{4})/i);
    return match ? parseShortDateTime(match[1], match[2]) : null;
}

function parseImpactEndTime(detail) {
    const match = detail.match(/(?:UNTIL|TO)\s+(\d{2}\/\d{2}\/\d{2})\s+(?:AT\s+)?(\d{4})Z?/i);
    return match ? parseShortDateTime(match[1], match[2]) : null;
}

function parseShortDateTime(dateText, timeText) {
    const [month, day, year] = dateText.split('/');
    return `20${year}-${month}-${day}T${timeText.slice(0, 2)}:${timeText.slice(2)}:00Z`;
}

function toPlainImpactLanguage(airport, detail) {
    const normalized = detail
        .replace(/\bTWY\b/gi, 'taxiway')
        .replace(/\bRWY\b/gi, 'runway')
        .replace(/\bCLOSED\b/gi, 'closed')
        .replace(/\bCLSD\b/gi, 'closed')
        .replace(/\bLIMITED OPS\b/gi, 'limited operations')
        .replace(/\bW\//gi, 'with ')
        .replace(/\bVARYING TIMES\b/gi, 'varying times')
        .replace(/\bCLOSURES\b/gi, 'closures')
        .replace(/\bHIGH SPEED TAXIWAY\b/gi, 'high-speed taxiway')
        .replace(/\s+/g, ' ')
        .trim();
    const sentence = normalized.charAt(0).toUpperCase() + normalized.slice(1);
    return `${airport} airport: ${sentence}.`;
}

function parsePlanSections(rawText) {
    const lines = rawText.split('\n').map(line => line.trimEnd());
    const sections = [];
    let current = null;

    for (const line of lines) {
        const clean = line.trim();
        if (!clean || /^_+$/.test(clean)) continue;
        const isHeading = /^[A-Z][A-Z0-9 /()&'-]{3,}:\s*$/i.test(clean);
        if (isHeading) {
            current = { heading: clean.replace(/:\s*$/, ''), lines: [] };
            sections.push(current);
        } else if (current) {
            current.lines.push(clean);
        }
    }

    return sections.filter(section => section.lines.length > 0);
}

function parseNotamTime(dateText, timeText) {
    const year = 2000 + Number(dateText.slice(0, 2));
    const month = dateText.slice(2, 4);
    const day = dateText.slice(4, 6);
    return `${year}-${month}-${day}T${timeText.slice(0, 2)}:${timeText.slice(2)}:00Z`;
}

async function fetchRestrictions() {
    const cacheKey = 'restrictions';
    const cachedData = cacheGet(cacheKey);
    if (cachedData) return { data: cachedData.data, sources: [sourceResult(cachedData, SOURCES.restrictions)] };

    try {
        const response = await axios.get('https://www.fly.faa.gov/restrictions/restrictions?reqFac=ALL&provFac=ALL', { timeout: REQUEST_TIMEOUT_MS });
        const $ = cheerio.load(response.data);
        const restrictions = [];

        $('table tr').each((index, row) => {
            if (index === 0) return;
            const columns = $(row).find('td').map((_, cell) => $(cell).text().trim()).get();
            if (columns.length < 5) return;
            if (columns[0] === 'REQUESTING' && columns[1] === 'PROVIDING') return;

            const [requestingFacility, providingFacility, description, startText, endText] = columns;
            if (/^APREQ\b/i.test(description)) return;
            if (isOperatorMessage(description) || isExcludedOperationalMessage(description)) return;
            const type = description.match(/^(STOP|GDP|GS|MINIT|MIT|EDCT|REROUTE|APREQ)\b/i)?.[1]?.toUpperCase()
                || (description.match(/\b\d+\s*MINIT\b/i) ? 'MINIT' : null)
                || (description.match(/\b\d+\s*MIT\b/i) ? 'MIT' : null)
                || 'FLOW';
            const id = [requestingFacility, providingFacility, description, startText, endText].join('|');
            const scope = inferRestrictionScope(description, type);

            restrictions.push({
                id: `faa-${Buffer.from(id).toString('base64url')}`,
                source: 'FAA_RESTRICTIONS',
                aerodrome: requestingFacility,
                requestingFacility,
                providingFacility,
                name: description,
                plainLanguage: toPlainLanguage(description),
                type,
                status: 'ACTIVE',
                startTime: parseFaaTime(startText),
                endTime: parseFaaTime(endText),
                untilFurtherNotice: !endText,
                nasElement: description,
                controlledElement: null,
                milesInTrail: 0,
                minutesInTrail: 0,
                reason: null,
                scope,
                restriction: scope,
            });
        });

        const result = cacheSet(cacheKey, restrictions, pageUpdateTime($), 'FAA page update');
        return { data: result.data, sources: [sourceResult(result, SOURCES.restrictions)] };
    } catch (error) {
        console.error('Failed to fetch FAA Restrictions', error.message);
        throw error;
    }
}

function isOperatorMessage(description) {
    return /\bPLEASE\s+SCHEDULE\b/i.test(description)
        || /\bDO\s+NOT\s+DELAY\s+AIRBORNE\s+FLTS\b/i.test(description);
}

function isExcludedOperationalMessage(description) {
    return /\bTBM\b|\bMETERING\b|\bSCHEDULE\b/i.test(description);
}

function inferRestrictionScope(description, type) {
    const upperDescription = String(description || '').toUpperCase();
    if (/\bARRIVALS?\b/.test(upperDescription)) return 'ARRIVALS';
    if (/\bDEPARTURES?\b/.test(upperDescription)) return 'DEPARTURES';
    if (type === 'GDP') return 'ARRIVALS';
    if (type === 'STOP' || type === 'GS') return 'DEPARTURES';
    return null;
}

function toPlainLanguage(description) {
    const sourceText = description
        .replace(/\s+[A-Z0-9/]+:[A-Z0-9/,]+\s*$/, '')
        .replace(/\b\d{4}-\d{4}\b/g, '')
        .replace(/\bRALT\b\s*/gi, '')
        .replace(/\bALT:\s*A(?:OA|OB)(?:\/A(?:OA|OB))?\s*(?:FL)?\d{2,3}\b\s*/gi, '')
        .replace(/\bRWY:\s*DISABLED AIRCRAFT\b/gi, 'a disabled aircraft on the runway')
        .replace(/\bVOL:\s*VOLUME\b/gi, 'volume')
        .replace(/\bWX:\s*([A-Z])?/gi, (_, firstLetter) => firstLetter ? `due to ${firstLetter.toLowerCase()}` : 'due to ')
        .replace(/\s*,?\s*\b(?:EXCL|EXCEPT):\s*NONE\b/gi, '')
        .replace(/\s*,?\s*\bexcept\s+NONE\b/gi, '')
        .trim();

    const stopMatch = sourceText.match(/^STOP\s+\S+\s+to\s+\S+\s+via\s+(\S+)(?:\s+SINGLE STREAM AS ONE)?(?:\s+WX:?\s*(.+))?$/i);
    const compactStopMatch = sourceText.match(/^STOP\s+(.+?)\s+via\s+(\S+)(.*)$/i);
    if (stopMatch || compactStopMatch) {
        const facilities = compactStopMatch ? compactStopMatch[1].replace(/\s*,\s*/g, ', ') : null;
        const route = stopMatch ? stopMatch[1] : compactStopMatch[2];
        const routeLabel = /^ARS$/i.test(route) ? 'the ARs' : route;
        const tail = stopMatch ? stopMatch[2] : compactStopMatch[3];
        const exceptionMatch = tail?.match(/\bexcept\s+(.+?)(?=\s+(?:OTHER:|WX:?|due to)\b|$)/i);
        const exceptions = exceptionMatch?.[1].replace(/\s*\/\s*/g, ', ').replace(/,\s*$/, '').trim();
        const hasStaffing = /\bSTAFFING\b/i.test(tail || '');
        const weather = !hasStaffing
            ? tail?.match(/(?:WX:?|due to)\s*(.+)$/i)?.[1].replace(/[.]+$/, '').trim()
            : null;
        const cause = hasStaffing ? ', due to staffing' : weather ? ` because of ${weather.toLowerCase()}` : '';
        const exceptionText = (exceptions && exceptions.toUpperCase() !== 'NONE') ? `, except ${exceptions}` : '';
        return `${facilities ? `Routing from ${facilities} via ${routeLabel} closed` : `Routing via ${routeLabel} is closed`}${exceptionText}${cause}.`;
    }

    if (/^STOP\s+\S+\s+via(?:\s+due to\s+.+)?$/i.test(sourceText)) {
        return 'Ground stop in effect.';
    }

    const scheduleMatch = sourceText.match(/^SCHEDULE DEPTS TO (\S+) INTO TBFM - DO NOT DELAY AIRBORNE FLTS$/i);
    if (scheduleMatch) {
        return `Schedule departures to ${scheduleMatch[1]} in the TBFM timeline; do not delay flights already airborne.`;
    }

    const requestScheduleMatch = sourceText.match(/^PLEASE SCHEDULE (.+?)\. THANK YOU$/i);
    if (requestScheduleMatch) {
        return `Schedule ${requestScheduleMatch[1].toLowerCase()}.`;
    }

    return sourceText
        .replace(/\b(\d+)\s*MINIT\b/gi, '$1-minute in-trail')
        .replace(/\b(\d+)MIT\b/gi, '$1-mile in-trail')
        .replace(/\b(\d+)\s+MIT\b/gi, '$1-mile in-trail')
        .replace(/\bDEPTS\b/gi, 'departures')
        .replace(/\bARRIVALS\b/gi, 'arrivals')
        .replace(/\bJETS\b/gi, 'jets')
        .replace(/\bSPD:\s*(\d+)\b/gi, 'speed $1 knots')
        .replace(/\bEXCL:\s*/gi, 'except ')
        .replace(/\bFLOW\b/gi, 'flow')
        .replace(/\s*:\s*/g, ': ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^./, character => character.toUpperCase()) + '.';
}

function parseFaaTime(value) {
    if (!value) return null;
    const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{4})$/);
    if (!match) return null;
    const [, month, day, year, hhmm] = match;
    return `${year}-${month}-${day}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`;
}

module.exports = {
    fetchCurrentReroutes,
    fetchNasStatus,
    fetchNasClosures,
    fetchAirportOperations,
    fetchOpsPlan,
    fetchAdvisories,
    fetchRestrictions,
};
