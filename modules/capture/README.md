# @hakeee/module-capture

`capture`: a thought inbox that works offline and locked: `./offline` seals each entry on the device to the person's capture scope before it's stored, `drop` takes sealed entries without the vault, `settle` opens them on unlock; the app's `kinds` (idea, feeling, task) and the `captured` event route them on: a module that takes a kind reads it with `get`, stores it, then `remove`s it from the inbox (Ebba's journal entries); device ids are remembered 30 days, so a resend after a lost reply is skipped even once the entry is gone. Sealing needs WebCrypto, which browsers only give HTTPS and localhost pages: on plain HTTP the box sends with `write` and the server seals on arrival, online only. CaptureBox, CaptureInbox with an `entry.actions` slot

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
