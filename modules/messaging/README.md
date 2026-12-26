# @hakeee/module-messaging

`messaging`: outbox, templates, MessageHistory; ./smtp

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)

- Two processes on one database (a pilot release beside the normal one): give the one that mustn't send
  `sendElsewhere: true`. Its messages, retries included, wait as `queued` for the other one's timer (30 s).
- `messaging:manage` (checked by the module itself): changing or resetting a template, and seeing the org's whole outbox. Templates carry
  invite and password links, so whoever words them could send those elsewhere: grant it to admins only. Without it people see the
  emails they caused and those about a person or record they name, never someone else's account emails or notifications.
