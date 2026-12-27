export const ACTIVITY_LOG_LIMIT = 500;

export function recordActivity(api, path, reason, details)
{
    if (!api.activityLog) return;
    try {
        api.activityLog.record(activityLine(new Date().toISOString(), path, reason, details));
    } catch (error) {
        // A diagnostic failure must never prevent a note update or recovery.
        console.warn('Revision Marks could not record the activity entry', error.name);
    }
}

export function createActivityLog(storage, vaultIdentity)
{
    const key = 'revision-marks.activity.v1:' + encodeURIComponent(vaultIdentity);

    function read()
    {
        const entries = JSON.parse(storage.getItem(key) ?? '[]');
        if (!Array.isArray(entries) || !entries.every((entry) => typeof entry === 'string')) {
            throw new Error('Invalid Revision Marks activity log');
        }
        return entries.slice(-ACTIVITY_LOG_LIMIT);
    }

    return {
        read,
        record(entry)
        {
            const entries = read();
            entries.push(entry);
            storage.setItem(key, JSON.stringify(entries.slice(-ACTIVITY_LOG_LIMIT)));
        },
    };
}

function displayValue(value, present)
{
    if (!present) return '(absent)';
    if (value instanceof Date) value = value.toISOString();
    if (value === null || typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    if (typeof value !== 'string') return '(non-scalar)';
    const singleLine = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');
    return singleLine.length > 120 ? singleLine.slice(0, 120) + '…' : singleLine;
}

function formatChanges(changes)
{
    if (!changes.length) return '';
    const keyWidth = Math.max(...changes.map(([key]) => key.length));
    const valueWidth = Math.max(...changes.map(([, oldValue]) => oldValue.length));
    return changes.map(([key, oldValue, newValue]) =>
        `${key.padEnd(keyWidth)}  ${oldValue.padEnd(valueWidth)} → ${newValue}`
    ).join('\n');
}

export function describeMetadataChange(before, after, keys)
{
    const changes = [];
    for (const key of keys) {
        const hadValue = Object.hasOwn(before, key);
        const hasValue = Object.hasOwn(after, key);
        const oldValue = before[key];
        const newValue = after[key];
        if (hadValue === hasValue && Object.is(oldValue, newValue)) continue;
        changes.push([key, displayValue(oldValue, hadValue), displayValue(newValue, hasValue)]);
    }
    return formatChanges(changes);
}

function indentDetails(changes)
{
    return '    ' + changes.replaceAll('\n', '\n    ');
}

export function activityLine(timestamp, path, reason, changes)
{
    const singleLinePath = path.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');
    return `${timestamp} | ${reason} | ${singleLinePath}\n${indentDetails(changes)}`;
}

export function formatActivityEntry(entry)
{
    // Older builds stored the note before the reason, with the details on the same line.
    const legacy = /^(.+?) \| (.+?) \| ([^:\n]+): (.*)$/.exec(entry);
    if (legacy) {
        const [, timestamp, path, reason, changes] = legacy;
        entry = activityLine(timestamp, path, reason, changes);
    }
    // Reformat earlier single-line property lists for display only.
    const [header, details, ...rest] = entry.split('\n');
    if (rest.length || !details?.includes('; ')) return entry;
    const rows = details.trimStart().split('; ').map((part) => /^(.+?) (.+?) → (.*)$/.exec(part));
    if (rows.some((row) => !row)) return entry;
    const changes = formatChanges(rows.map((row) => row.slice(1)));
    return header + '\n' + indentDetails(changes);
}
