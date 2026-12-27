# @hakeee/module-push

`push`: an inbox per person and org of what `notify` sent: NotificationBell for the header, a notifications page; the app's `kinds` of notification with each person's channels (in the app, browser, email through the app's `email`) and quiet hours, NotificationSettings; PushToggle; ./sw for the app's service worker; a notification given per language, `title: { en, cs }`, is written in each person's, `createPushServer({ languageOf })`

- Delivery: browser pushes go out 20 at a time, each given up after 10 s, so a dead endpoint doesn't hold up the
  request that notified.
- Erasing a client (`ctx.privacy` subject `client`, or `createPushServer({ clientSubject })`): the org's notifications
  naming them in full are deleted, and those matching only another of their terms (a first name) are listed for review.

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
