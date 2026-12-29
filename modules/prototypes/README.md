# @hakeee/module-prototypes

`prototypes`: small features a model sketches from the person's ideas and habits: a bundle of data pieces - a collection, quick add, chart, prompt, note, reminder, pin - installed and undone as one unit through the other modules' commands as the person, or one app piece of generated code in a sandboxed frame with no network, reaching data only through granted capabilities checked again as a session policy (module-host); code pinned by hash; a person's own provider and key in their vault with a monthly budget; sharing by description only (never data) to the app owner, who publishes a template or graduates it with a brief for a coding agent; a suggestions source for attune; SketchButton, DueReminders; PROTOTYPES.md

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)

## Which model answers

Every call says what it's for: `bundle` (a sketch), `themes` (the daily scan of ideas), `code` or `ask`. The model is,
in this order:

1. the person's own provider (Settings): always for `code`, for everything else when they said so;
2. the app's choice for them, `createPrototypesServer({ modelFor: (call, purpose, { prototypeId }) => model | undefined })`,
   e.g. a model they reach through the app (Ebba's bridge to their own Claude);
3. the app's `model`.

What runs by itself, the `themes` scan and the sketch it starts, only ever uses 3, the app's own model: nobody saw what
it sends, so it goes neither to the person's own provider (even set to "everything") nor to the app's choice for them. A model of `kind: "cloud"` sends text off the machine:
`modelOf({ purpose })` says which model a call would use, and the web part's buttons then show what goes along (the
ideas, the lists' names and fields) with a tick box for each before anything is sent (`sketch` and `buildCode` take
`lists`, and `buildCode` `ideas: false`), and say what else goes along (habits, the sketch so far). The model is asked
again when the button is pressed, and one that can't be told is treated as off the machine. Ideas left out of a prompt
stay with the prototype.

Sending from that list puts `cloud: true` in the request (`sketch`, `buildCode`). A cloud model chosen for the person
(their own provider, or `modelFor`) is used only with it: a request made while the choice was local, whose job then
waited (a model down) while the route changed, fails with "ask again" instead of sending what nobody saw. The app's own
`model` is the app's decision and needs no such yes.
