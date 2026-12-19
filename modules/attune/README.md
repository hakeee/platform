# @hakeee/module-attune

`attune`: the app learns each person's habits from module-host's `observe` (page and command names, never contents), counted per day and part of the day in their vault, and proposes one small change at a time they accept, put off or decline: pin a page they open every Monday morning, a knob value they keep choosing, hide a nav entry they never open; never changes anything unasked; limits built in (one open suggestion per surface, 3 a week, "not now" doubles its wait, "never" is final, nothing while paused); `AttuneProvider` around the app (it also provides knobs), `Suggestion`, `Pinned`, `ResumeCard` ("pick up where you left off"), `useAttunedNav`, a "what the app learned" page with undo, pause and forget; metrics: accepted, undone, declined; DESIGN.md has the principles

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
