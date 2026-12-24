/**
 * Names shown to the user (documents, folders, downloads) follow the clock of the
 * user's device. `toISOString()` is UTC, which names a morning export in Korea after
 * the day before. Machine-readable instants (`createdAt`) stay in UTC.
 */
const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

/** `YYYY-MM-DD` in the device's time zone. */
export const localDateStamp = (date: Date = new Date()): string =>
    `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** `YYYY-MM-DDTHH-mm-ss-SSS` in the device's time zone: fixed width, so names sort by time. */
export const localTimeStamp = (date: Date = new Date()): string =>
    `${localDateStamp(date)}T${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
