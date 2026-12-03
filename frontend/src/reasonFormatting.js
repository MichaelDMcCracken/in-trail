export function summarizeTmiReason(reason) {
    const value = reason.replace(/\s+/g, ' ').trim().replace(/^(OTHER\s+)+/i, '')
    if (/\bSTAFFING\b/i.test(value)) return 'Due to staffing'
    if (/^MILITARY OPS$/i.test(value)) return 'Due to military operations'
    const weatherMatch = value.match(/^WX\s*:\s*(.+)$/i) || value.match(/^WX\s+(.+)$/i)
    if (weatherMatch) return `Due to ${weatherMatch[1].toLowerCase()}`
    const volumeMatch = value.match(/^VOL\s*:\s*(.+)$/i) || value.match(/^VOL\s+(.+)$/i)
    if (volumeMatch && /^VOLUME$/i.test(volumeMatch[1].trim())) return 'Due to volume'
    if (volumeMatch && /^COMPACTED\s+DEMAND$/i.test(volumeMatch[1].trim())) return 'Due to compacted demand'
    if (volumeMatch) return `Due to volume: ${volumeMatch[1].replace(/[-_]+/g, ' ').toLowerCase()}`
    const reasonMatch = value.match(/^REASON\s+(.+)$/i)
    if (reasonMatch) return `Due to ${reasonMatch[1].toLowerCase()}`
    return `Due to ${value.replace(/[-_]+/g, ' ').toLowerCase()}`
}

export function summarizeDelayReason(reason) {
    const value = (reason || '').trim()
    if (!value) return 'reason not posted'
    if (/\bSTAFFING\b/i.test(value)) return 'Due to staffing'
    if (/^TM Initiatives:(?:SWAP|MIT):WX$/i.test(value)) return 'Due to weather'
    const weatherMatch = value.match(/^WX:(.+)$/i)
    if (weatherMatch) return `Due to ${weatherMatch[1].trim().toLowerCase()}`
    if (/^RWY:\s*DISABLED AIRCRAFT$/i.test(value)) return 'Due to a disabled aircraft on the runway'
    if (/^RWY:CONSTRUCTION$/i.test(value)) return 'Due to runway construction'
    if (/^VOL:\s*VOLUME$/i.test(value)) return 'Due to volume'
    if (/^(?:TM Initiatives:)?MIT:\s*VOL$/i.test(value)) return 'Due to volume'
    if (/^(?:TM Initiatives:)?ESP:\s*VOL$/i.test(value)) return 'Due to volume'
    if (/^VOL\s*:\s*COMPACTED\s+DEMAND$/i.test(value)) return 'Due to compacted demand'
    return `Due to ${value.replace(/^TM Initiatives:/i, '').trim().toLowerCase()}`
}
