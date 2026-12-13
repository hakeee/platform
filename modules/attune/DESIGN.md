# attune design

The goal is an app that feels like it's *for you*: it remembers where you were, notices how you work, and
gets out of your way. In practice that means fewer choices and less clutter, not more features. Empathy here
is a design constraint, not a feature:

- **It meets the state you're in.** Pins that fit this weekday and part of the day come first; "pick up where you left off"
  is the first thing on the home page.
- **It gives you agency and honesty.** It never changes anything by itself: every change is a suggestion with its reason in
  numbers ("in 5 of the last 6 weeks"), accepted, put off or declined, and undone from where it shows. Everything it learned
  is on one page, with pause and forget.
- **The test is whether people leave better off, not whether they stay longer.** It sends no notifications and keeps no
  streaks. Its metrics are suggestions accepted, undone and declined: an undo is a suggestion that missed.

## What it learns

module-host's `observe` reports page views (`contractId`, page name, href) and the commands a browser called (names only,
never inputs or results). `AttuneProvider` counts them per local day and part of the day (night 22–5, morning 5–11,
afternoon 11–17, evening 17–22) and reports once a minute while the vault is unlocked. Knob choices (`useKnob(...).chose`)
are counted the same way. Queries aren't counted: they're noise (refetches) and say little about intent.

The counts live in one row per person and org, as JSON encrypted with the person's vault (`attune.person.data`), kept
for 90 days and at most 600 keys (least used dropped first). Suggestions keep their kind, status and times in the clear,
because the limits and metrics read them while locked. What they're about and why is encrypted (`attune.item.payload`).

## Detectors (`src/detect.ts`, pure)

| Habit | Evidence | Suggests |
|---|---|---|
| routine | the same page, weekday and part of the day on ≥ 4 of the last 6 such weekdays the app was used (≥ 75 %) | pin it, first at that time |
| frequent | a page on ≥ 6 and ≥ 80 % of the active days among the last 14 (≥ 8 active days) | pin it |
| unused | a nav entry not opened in 45 days, with ≥ 15 active days in them and ≥ 45 days of history | hide it from the menu |
| settled | one value of a knob chosen on ≥ 3 days and ≥ 80 % of the choices in 30 days, and it isn't the value already | make it the default |

Pages in the nav are never suggested as pins (they're one click away). Ranking: settled, routine, frequent, unused (an
explicit choice says the most; hiding is the most intrusive).

## Limits (in the server, not left to apps)

- Nothing before 7 days of use (`learnDays`).
- One open suggestion per surface; suggestions go to the app's first surface.
- At most 3 suggestions shown in any 7 days (`perWeek`).
- "Not now" comes back after 7 days, then 14, 28… (`laterDays`), and only if the evidence still holds.
- "Never" is final, until the person asks for it again on the learned page.
- An undone change isn't suggested again for 90 days (`undoneDays`).
- Paused: nothing recorded or suggested; changes in place stay. Forget: counts and suggestions go, accepted changes
  stay unless "everything".

## Not done yet

- Moments: a `quick` / `settled` pace a surface can adapt to (only the main action when quick). Pace comes from the
  person or the app (Ebba knows a mood), never guessed from clicks.
- Rule proposals ("you do A then B every Friday": a draft rule for the rules module) and idea proposals worded by the ai
  module from captures and habits, with consent.
- AI-built prototypes as a suggestion kind: `../../PROTOTYPES.md`.
