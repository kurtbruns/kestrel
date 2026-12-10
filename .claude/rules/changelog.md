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

A user-facing or operator-visible change earns one line under `## [Unreleased]`, written in the same commit that makes the change, by the same in-sync discipline that ties a behavior change to `docs/SPEC.md`. If a change is worth a SPEC or DESIGN edit, it is worth a changelog line.

What earns a line: a change to behavior, the admin UI, the HTTP API surface, configuration, or a bug an operator would notice. So does a change to the two log lines operators' Cloudflare alerts read (SPEC §12): `alert.sending` and its `cause`, and `sweep.tick` and its `ok`. Renaming either, or a field the alerts read, silently breaks every instance's alerts, so it is **Breaking**, and its Upgrading step says how to change the alerts' queries. A new `cause` value is not: the alert counts every `alert.sending` line, so it earns an Added line saying when the alert now fires, and Set up alerts' list of causes gains it. What does not: an internal refactor, a test, a build-tooling tweak, a comment, or a formatting pass. When in doubt, ask whether someone running Kestrel would want to know before they upgrade.

A non-blocking `Stop` hook (`.claude/hooks/changelog-reminder.mjs`, wired in `.claude/settings.json`, the repo's only hook) shows the maintainer a reminder in the transcript when a turn ends with code changed and no changelog line. A Stop hook's message reaches the person, not the model. It is a nudge, never a gate: it cannot block a turn, and an internal-only change correctly gets no entry.

## How to write the line

- **Section.** Group under `Added`, `Changed`, `Fixed`, or `Breaking`. A `Breaking` entry means the next release can't be a patch.
- **Level.** One line, written for the person running Kestrel: what changed for them, not the mechanism. Cite a `docs/SPEC.md` section if it helps; never a file or symbol.
- **Voice.** Match the entries already there. No PR or issue numbers (the repo's comment style keeps those out of prose).
- **Upgrade steps go once.** What an operator must do to upgrade (apply a migration, add a setting, rebuild a local database) lives in the *Upgrading* paragraph at the top of the release, never on an entry, so a later entry added above or below can't strand a pointer to it. A change that adds a step updates that paragraph in the same commit.
- **The operator's Claude context.** A change to `template/claude/` (the context `kestrel init` writes into an instance) gets a line saying what changed in it and why, since an operator who edited theirs merges it by hand. A change that bears on safety, such as a new caution, says so in the line.
- **A built-in email template.** A change to one (`shared/email_templates.ts`) reaches only publications that use it unchanged; a custom template never gets it (SPEC §9). So its line says which template and exactly what changed in the HTML or CSS, the rule or element before and after, so an operator on a custom template, or their Claude, can make the same change by reading the line alone. This is the one entry that names markup.
- **One story, one line.** When a later change reworks something already under `[Unreleased]`, edit that line rather than adding a second one that half-contradicts it. `[Unreleased]` describes the release as it will ship, not the order the work landed in.

## The Upgrading paragraph, read by someone skipping it

A release's *Upgrading* paragraph is written from the release before it, but an operator several releases behind reads every paragraph between theirs and the target, then installs only the target, once, as the upgrade guide's section 1 says. So each paragraph must still hold for someone who never installs its release:

- **What an older skill or guide reads, said here.** A release that removes or renames something an earlier release's upgrade skill or guide reads (a docs path, a command, a flag, an npm script) says so in its *Upgrading* paragraph, naming what to use instead, never only in an entry under *Changed*. An operator skipping releases upgrades on the oldest skill, and the paragraph is what the guide tells them to read.
- **A count is this release's own.** Say what this release changes (two context files, one migration), and let the guide say that `check-context` and `sync-migrations` count across every release skipped. Never write a count meant to cover more than this release.
- **A change to the upgrade itself takes effect at its install.** The skill rereads the guide from the package it has just installed, so a guide change after the install step is in force from the next step. A change at or before the install, and any change to the skill's own text, is guaranteed only from the next upgrade: an invoked skill's text stays in the conversation as it was loaded, and `check-context` replacing the file on disk doesn't reload it. So a new safety check after the install goes in the guide, where it holds at once and a person upgrading without Claude sees it too, and the skill adds judgment around the guide's steps, never a step the guide lacks. A change to how Claude runs a command, such as never piping the migration, belongs in the skill and takes a full upgrade to be in force. The paragraph says which applies when; the guide already tells someone skipping releases that what they have runs until the install.

## Cutting a release

When to cut one and how to number it is `.claude/rules/release.md`; the `release` skill cuts one, from the version bump to the docs site and the demo.
