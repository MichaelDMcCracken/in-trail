const GUIDE_SECTIONS = [
    {
        title: 'Start with the headline',
        text: 'The dashboard shows active and upcoming traffic management restrictions across the national airspace system. Overview counts are nationwide: active restrictions include route closures and MIT/MINIT, while active reroutes include all current route advisories, including FCAs. These counts do not change with your search.',
    },
    {
        title: 'Search by airport or facility',
        content: <>Use the search field to find an airport, ARTCC, TRACON, fix, or restriction. Search multiple airports at once by separating their codes with spaces or commas, such as <code>MCO RDU</code> or <code>MCO, RDU</code>; results match any entered code. Airport searches work with either the three-letter IATA code or the four-letter ICAO code, such as <code>MCO</code> or <code>KMCO</code>. An advisory-information match does not necessarily mean a published route matches the search.</>,
    },
    {
        title: 'Read the status and timing',
        text: 'ACTIVE measures are currently in effect. PROPOSED measures are planned or pending. Time displays use UTC with a Z suffix, and the relative time makes it easier to see how long a measure has left.',
    },
    {
        title: 'Check feed freshness',
        text: 'Select the status in the header to see the feed list. A feed is stale after 10 minutes or a failed refresh; missing means no complete result is available. Select a feed to see its sources and FAA update times, when supplied, separately from retrieval times. The dashboard connection and SWIM connection do not guarantee feed freshness.',
    },
    {
        title: 'Open the details you need',
        text: 'Select a section header to expand or collapse a group. Reroutes open to show the affected area, requirement, facilities, and route details. Hover or focus an airport or facility code for its full name.',
    },
]

const TERMS = [
    ['MIT / MINIT', 'Miles or minutes in trail: spacing required between aircraft.'],
    ['GROUND STOP', 'A temporary stop on departures headed to a destination or area.'],
    ['REROUTE', 'A required or recommended alternate route around a constrained area.'],
    ['EDCT', 'Expect departure clearance time: the planned release time for a flight.'],
]

export default function Guide({ onBack }) {
    return (
        <main className="guide-page">
            <div className="guide-page__topline">
                <button className="guide-back" type="button" onClick={onBack}>
                    <span aria-hidden="true">←</span> Back to airspace watch
                </button>
                <span className="eyebrow">FIELD GUIDE / IN TRAIL</span>
            </div>

            <header className="guide-hero">
                <p className="guide-hero__kicker">A quick orientation</p>
                <h1>Make sense of the airspace picture.</h1>
                <p>In Trail turns live FAA traffic measures into a concise view of what is active, what is coming, and where operations may be affected.</p>
            </header>

            <section className="guide-section guide-section--steps" aria-labelledby="guide-start-heading">
                <div className="guide-section__heading">
                    <span className="guide-index">01</span>
                    <h3 id="guide-start-heading">A few useful habits</h3>
                </div>
                <div className="guide-steps">
                    {GUIDE_SECTIONS.map((section, index) => (
                        <article className="guide-step" key={section.title}>
                            <span className="guide-step__number">{String(index + 1).padStart(2, '0')}</span>
                            <div>
                                <h4>{section.title}</h4>
                                <p>{section.content || section.text}</p>
                            </div>
                        </article>
                    ))}
                </div>
            </section>

            <section className="guide-section" aria-labelledby="guide-terms-heading">
                <div className="guide-section__heading">
                    <span className="guide-index">02</span>
                    <h3 id="guide-terms-heading">The short version of the jargon</h3>
                </div>
                <dl className="guide-terms">
                    {TERMS.map(([term, definition]) => (
                        <div key={term}>
                            <dt>{term}</dt>
                            <dd>{definition}</dd>
                        </div>
                    ))}
                </dl>
            </section>

            <section className="guide-note" aria-label="Data note">
                <span className="guide-note__mark" aria-hidden="true">i</span>
                <p>Data comes from FAA SWIM/TFDM and FAA NAS and advisory sources. Last-good data can be stale, and SWIM is event-driven without a known heartbeat. In Trail is an information display, not an operational clearance or substitute for official FAA advisories.</p>
            </section>
        </main>
    )
}
