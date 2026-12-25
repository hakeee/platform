# @hakeee/module-messaging

`messaging`: outbox, templates, MessageHistory; ./smtp

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)

- Two processes on one database (a pilot release beside the normal one): give the one that mustn't send
  `sendElsewhere: true`. Its messages, retries included, wait as `queued` for the other one's timer (30 s).
