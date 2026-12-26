# @hakeee/module-orgs

`orgs`: orgs pages, OrgSwitcher; membership attributes the app declares, `createOrgsServer({ attributes })`, typed as form fields, checked on save, edited on the org page and offered to rules as `attributes.<key>`

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)

- `orgs:manageAll` (checked by the module itself, with the caller's roles in the org being changed): adding, changing and archiving orgs,
  their divisions and members. A role held in one org covers that org only.
