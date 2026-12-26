/**
 * A minimal iCalendar (RFC 5545) writer for read-only subscription feeds.
 * Timed events are written in UTC (converted from the given time zone), so no
 * VTIMEZONE block is needed and every client shows them right.
 */
import { addDays, zonedToUtc } from "@hakeee/schedule";

export type IcsEvent =
  | {
      uid: string;
      date: string;
      time: string;
      durationMinutes: number;
      summary: string;
      location?: string;
      description?: string;
      url?: string;
      cancelled?: boolean;
    }
  | { uid: string; date: string; allDay: true; summary: string; description?: string; url?: string; cancelled?: boolean };

const utcStamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

export const escapeText = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");

/** Lines longer than 75 octets continue on the next line after a space, without splitting a UTF-8 character. */
export function fold(line: string): string {
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join("\r\n ");
}

export function buildCalendar({
  name,
  timeZone,
  events,
  productId = "-//hakeee//Calendar//EN",
  now = Date.now(),
}: {
  name: string;
  timeZone: string;
  events: readonly IcsEvent[];
  productId?: string;
  now?: number;
}): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${productId}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name)}`,
    `X-WR-TIMEZONE:${timeZone}`,
    // Hints only: Google decides its own refresh (every few hours); Apple and Outlook follow these.
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  const stamp = utcStamp(now);
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${stamp}`);
    if ("allDay" in e) {
      lines.push(`DTSTART;VALUE=DATE:${e.date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(e.date, 1).replace(/-/g, "")}`, "TRANSP:TRANSPARENT");
    } else {
      const start = zonedToUtc(e.date, e.time, timeZone);
      lines.push(`DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(start + e.durationMinutes * 60_000)}`);
      if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
    }
    if (e.cancelled) lines.push("STATUS:CANCELLED");
    lines.push(`SUMMARY:${escapeText(e.summary)}`);
    // The address is in the text too: Google Calendar leaves URL out of subscribed calendars.
    const text = [e.description, e.url].filter(Boolean).join("\n\n");
    if (text) lines.push(`DESCRIPTION:${escapeText(text)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
