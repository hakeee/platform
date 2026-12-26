# @hakeee/module-calendar

`calendar`: subscriptions (ICS) behind secret links, for Google, Apple and Outlook. Each person arranges as many links
as they like and decides what's in each; every link is a calendar of its own in their calendar app.

A link has a name and one or more **parts**. A part is a source the app registered, narrowed by what's picked in its
fields: any of a field's values, all of the fields, and a field with nothing picked is everything. Parts add up, and an
event that's in several of them (the same `uid`) is in the calendar once.

```ts
createCalendarServer({
  timeZoneOf: (orgId) => "Europe/Prague",
  sources: {
    sessions: {
      label: { en: "Sessions", cs: "Hodiny" },
      fields: {
        who: {
          label: { en: "Who", cs: "Kdo" },
          all: { en: "Everyone", cs: "Všichni" },
          initial: ["me"], // picked when someone starts a new link
          choices: (owner, orgId) => [{ value: "me", label: { en: "Me", cs: "Já" } }, …],
        },
        course: { label: …, all: …, choices: … }, // { value, label, archived? }
      },
      events: (owner, picks, orgId) => [{ uid, date, time, durationMinutes, summary }], // or { allDay: true }
    },
  },
  ownerActive: (userId) => …, // disabled accounts' links stop
  allowed: (owner, orgId) => …, // still a member
});
```

- Events are computed as the link's owner, through IAM. Call other modules with `owner`: a link never shows more than
  the person may see. Its session is never unlocked, so only `vault: false` operations run.
- `choices` is asked at every fetch too: a pick that's no longer offered gives nothing, it never widens the link.
- Only a hash of the token is stored, so an address is shown once. `update` changes what's in a link and keeps its
  address; `renew` gives it a new one, and the old stops.
- Web: the page `feeds`, `CalendarLinks` (the same, as a section for settings) and
  `<mod.Component of={calendarContract.components.CalendarFeeds} name={course.name} parts={[{ source: "sessions", picks: { course: ["7"] } }]} />`
  for a record's page: the caller's links with that record in them, and a button for one. They need
  `createWebHost({ publicUrl })`, and `host.publicRoutes` mounted outside the login.

0.1 had `kinds` with one `param`, one kind per link. The migration makes such a link one part with the kind as its
source and the param as a pick of the field `param`: keep those source names, or rewrite `calendar_feed.parts`.
