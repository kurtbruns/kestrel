---
paths:
  - "CHANGELOG.md"
  - "package.json"
  - "docs/SPEC.md"
  - "docs/DESIGN.md"
  - "README.md"
---

# Keeping Kestrel's changelog

`CHANGELOG.md` is the human-readable record of what changed between releases. It exists so an operator can upgrade their own instance safely, and so getkestrel.dev can pin its docs to a tagged version and see the delta on each bump. It follows [Keep a Changelog](https://keepachangelog.com/), and its versions are `MAJOR.RELEASE.PATCH` (`.claude/rules/release.md`), not semver: the running instance reports its `package.json` version (see the build stamp), so the version people see is the one this file describes.

## Add an entry in the same commit as the change

A user-facing or operator-visible change earns an entry under `## [Unreleased]`, written in the same commit that makes the change, by the same in-sync discipline that ties a behavior change to `docs/SPEC.md`. If a change is worth a SPEC or DESIGN edit, it is worth a changelog entry.

What earns an entry: a change to behavior, the admin UI, the HTTP API surface, configuration, or a bug an operator would notice. So does a change to the two log lines operators' Cloudflare alerts read (SPEC §12): `alert.sending` and its `cause`, and `sweep.tick` and its `ok`. Renaming either, or a field the alerts read, silently breaks every instance's alerts, so it is **Breaking**, and the action under its entry says how to change the alerts' queries. A new `cause` value is not: the alert counts every `alert.sending` line, so it earns an Added entry saying when the alert now fires, and Set up alerts' list of causes gains it. What does not: an internal refactor, a test, a build-tooling tweak, a comment, or a formatting pass. When in doubt, ask whether someone running Kestrel would want to know before they upgrade.

A non-blocking `Stop` hook (`.claude/hooks/changelog-reminder.mjs`, wired in `.claude/settings.json`, the repo's only hook) shows the maintainer a reminder in the transcript when a turn ends with code changed and no changelog entry. A Stop hook's message reaches the person, not the model. It is a nudge, never a gate: it cannot block a turn, and an internal-only change correctly gets no entry.

## How to write the entry

An entry is short unless the reader has to act. It says what changed, and when someone must do something because of it, what to do sits under it.

- **Section.** Group under `Added`, `Changed`, `Fixed`, or `Breaking`. A `Breaking` entry means the next release can't be a patch.
- **The first sentence says what the person running Kestrel notices,** by its on-screen name and its API name. For most entries that sentence is the whole entry, around 30 words. Cite a `docs/SPEC.md` section if it helps; never a file or symbol.
- **A second sentence only for a fact that changes what they do or expect:** a default, a new refusal, something converted for them, or who is not affected when they would otherwise worry.
- **Leave out** how to use it (the docs say), how it works, why the old way failed, and what stays the same. A fix says what was wrong as the operator saw it, in a clause, and never the cause.
- **Names are exact.** A setting's path, a label, a field, a command, a log line, and a value before and after are copied, never paraphrased.
- **An action goes under its entry,** as a nested bullet that opens `**Action required:**` when every operator does it, or `**Action if you …:**` when only some do (a script of their own that reads a renamed field, an alert on a renamed line, a custom template). It says exactly what to do, with each name or value before → after. One nested bullet for each kind of operator it applies to. An entry that asks nothing has none.
- **Breaking.** The first sentence says what now behaves differently, and each thing now refused gets its own sentence. A Breaking entry may run longer than the rest, since the upgrade skill reads each one to the person for a go-ahead.
- **The operator's Claude context.** A change to `template/claude/` (the context `kestrel init` writes into an instance) gets an entry naming the file, what changed in it, and why in a clause, since an operator who edited theirs merges it by hand. A change that bears on safety, such as a new caution, says so.
- **A built-in email template.** A change to one (a file under `shared/email_templates/`, each the whole HTML of one template) reaches only publications that use it unchanged; a custom template never gets it (SPEC §9). The entry says which template and what a reader of the email sees, in words and not measurements, then names what changed in a clause (the rule or element, never its before and after) and the template's file by path, the one entry that names a file. It carries no markup: the upgrade compares that file between the two releases (the upgrade guide), which can't leave part of a change out and covers a skipped release. Under it, `**Action if you have a custom template:**` says it doesn't get the change and points to the guide's section. When the release is cut, the path becomes a link to the file at the release's tag.
- **A docs-only change** is one entry, however many pages it touches: it names each page and what it now covers, in one sentence.
- **One story, one entry.** When a later change reworks something already under `[Unreleased]`, edit that entry rather than adding a second one that half-contradicts it. `[Unreleased]` describes the release as it will ship, not the order the work landed in.
- **No PR or issue numbers** (the repo's comment style keeps those out of prose).

Five entries in this shape, the fourth one Breaking and the last a built-in template's:

```markdown
- **Settings → Reader pages** has a switch, **Show latest posts on the home page** (`home.show_posts` in the API), on until you turn it off. Off, the home page is the subscribe form alone (SPEC §5, §9).
- On a phone, tapping a field in the admin app no longer zooms the page in.
- Every log line carries a `message`, its event's name, and the `config.invalid` line's error text moves from `message` to `error` (SPEC §12).
  - **Action if a log filter or alert of your own reads `message` on the `config.invalid` line:** read `error` instead. The Set up alerts queries need no change.
- `fire_at` with a numeric offset (`2026-11-13T09:00-05:00`) is refused with a 400 naming the field (SPEC §6).
  - **Action if a script of your own sends `fire_at` with an offset:** send the local time with no offset (`2026-11-13T09:00`), which is read on the publication's clock, with `time_zone` beside it for another place's; or an exact moment ending in `Z`; or epoch milliseconds.
- The built-in Signed template links the sign-off's logo and publication name to the home page, and its footer sits a little lower. It changes the sign-off's markup and the `.signoff .name a` and `.footer` rules in `shared/email_templates/signed.ts`.
  - **Action if you have a custom template:** it doesn't get the change. To see it and bring it into yours, follow When a built-in email template changes in the upgrade guide.
```

Releases through 1.29.0 were written before this shape. Their entries run long and their upgrade steps sit in one *Upgrading* paragraph. They are the record and stay as shipped; they are not the model for a new entry.

## The Upgrading block

Each release opens with **Upgrading from X.Y.Z.**, a link to that release's upgrade guide, and a short labeled list of what the release as a whole asks. It never restates the guide's standing steps (start clean, install, typecheck, commit, restore point, deploy).

- **Migrations:** each by file name, or none.
- **Settings:** each to add to or remove from `wrangler.jsonc`, or none.
- **Claude context:** each file of `template/claude/` the release changes, and whether any change bears on safety.
- **Entries with an action:** each by its opening words, so someone reading only the block finds them. An upgrade skill from a release through 1.29.0 reads only this block and the Breaking entries, and this list is what sends it to the rest.
- **Anything else the release as a whole asks,** as a line of its own: what going back needs when it is more than the guide's Go back, or what to check after deploying.

The block is completed when the release is cut, from the entries and the tree (the `release` skill). A change that adds a line no entry carries, such as what going back needs, adds it to `[Unreleased]`'s block in the same commit.

### Read by someone skipping the release

A release's block is written from the release before it, but an operator several releases behind reads every block between theirs and the target, then installs only the target, once, as the upgrade guide's section 1 says. So each block must still hold for someone who never installs its release:

- **What an older skill or guide reads, said here.** A release that removes or renames something an earlier release's upgrade skill or guide reads (a docs path, a command, a flag, an npm script) says so in its block, naming what to use instead, never only in an entry under *Changed*. An operator skipping releases upgrades on the oldest skill, and the block is what the guide tells them to read.
- **A count is this release's own.** Say what this release changes (two context files, one migration), and let the guide say that `check-context` and `sync-migrations` count across every release skipped. Never write a count meant to cover more than this release.
- **A change to the upgrade itself takes effect at its install.** The skill rereads the guide from the package it has just installed, so a guide change after the install step is in force from the next step. A change at or before the install, and any change to the skill's own text, is guaranteed only from the next upgrade: an invoked skill's text stays in the conversation as it was loaded, and `check-context` replacing the file on disk doesn't reload it. So a new safety check after the install goes in the guide, where it holds at once and a person upgrading without Claude sees it too, and the skill adds judgment around the guide's steps, never a step the guide lacks. A change to how Claude runs a command, such as never piping the migration, belongs in the skill and takes a full upgrade to be in force. The block says which applies when; the guide already tells someone skipping releases that what they have runs until the install.

## Cutting a release

When to cut one and how to number it is `.claude/rules/release.md`; the `release` skill cuts one, from the version bump to the docs site and the demo.
