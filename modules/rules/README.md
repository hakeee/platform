# @hakeee/module-rules

`rules`: automation page: `automation: [contracts]` plus the app's own triggers (events, or dates on its records) and actions, schedules, date triggers, `{last.x}` chaining; rules shown as flows with a run strip, "coming up" and a map of what starts what; RecordRules: the rules naming one record, then those acting on every record of its kind (a trigger field holding the kind, `ref: "client"` or kind `ref`, that no condition narrows away); records picked by searching the modules' `lookup`; conditions fit the field's kind (a list, a person, yes/no, more or less than a number, after or before a day: fields of kind `date`, timestamps compared by their day); typing `{` in a text param offers the values available there, and a rule using one that won't be there is refused, src/placeholders.ts

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)

- `rules:manage` (checked by the module itself): writing, switching and removing rules. They run as the org's own account, so grant it to
  admins only.
