---
name: migrate-list
description: Bring a subscriber list from another newsletter service into this Kestrel instance, converting its export to Kestrel's import format by a method that checks itself, then planning and importing it with `kestrel import`, however long it is, on the publisher's one approval and attestation. Use when the person asks to import their subscribers, move their list from Sendy, migrate from Mailchimp, Substack, Buttondown, ConvertKit, or another service, or upload a CSV of readers.
argument-hint: "[path to the export]"
---

# Migrate a list

An import adds people to the list, and a wrong guess about who agreed to be emailed can't be taken back. So this skill holds no facts about any service's export, which change without notice. It holds a method that checks itself against the file in hand and against Kestrel's own plan.

The authority on the import format is the "The file format" section of the publisher's page "Bring your existing list": `GET /api/docs/your-list.md` on the instance, or `node_modules/@kurtbruns/kestrel/docs/publishing/your-list.md`. If anything here seems to disagree with it or with the API, they win; say so.

## Before you start

- **Read the truth from the instance, every time.** Call `GET /api/imports/format` and `GET /api/reference/imports.md` at the start of each migration. They give the columns, the values each takes, the outcomes, the attestation, and this deployment's `limits`. Never write the format from memory, or from this file.
- **Explain it in Kestrel's words.** For what to tell the publisher about the format, the row limit, and the Workers Free advice, read the rest of that page, above "The file format", with this deployment's numbers from `GET /api/imports/format`. Use them rather than your own account of the format.
- **Convert to the format the route names as `preferred`,** the full CSV. Fall back to a plain list only when the export holds nothing but addresses, and tell the publisher what a plain list loses, from the route's own `loses`.
- **Work outside the repository.** Make a working folder outside this repository, such as `~/kestrel-migration/`, for the export, the converter, its tests, the converted file, and what `kestrel import` writes beside it. They hold real addresses, so nothing from the list is ever committed here. A fixture that must be committed uses made-up rows only.

## Rules that never change

- **`opt_in` is `unknown` unless the file states how consent was collected.** A column that says double or single opt-in sets it; a service's reputation or default doesn't, and a code (`1`, `2`) counts only once the publisher confirms what it means.
- **Why someone left is a cause, not a suppression.** A source's unsubscribe, a complaint or spam report, and a deletion or erasure request are each an `unsubscribed` row, with `unsubscribe_cause` `reader`, `complaint`, or `erased` when the source says which (`publisher` when the publisher removed them on request), and empty when it doesn't. `suppression` takes only a bounce or a block. A row whose cause is `erased` is recorded with its address alone, so keep nothing else of that person in it.
- **Never invent a time.** A date with no time of day isn't an instant: leave the column empty and keep the date in `evidence`.
- **A time without a zone needs the publisher's answer.** Ask which zone the service wrote it in. With no answer, leave the column empty and keep the value in `evidence`. A Unix timestamp already is an instant, but what it records (a signup, a last change) is still the publisher's to say.
- **`evidence` is verbatim.** The source's consent-relevant columns, under their own names, with their values as written, as strings: a signup IP, a form, a join date, the source's own status flags. A blank value is left out; nothing is reformatted or added. A row's evidence fits in `limits.max_evidence_bytes`; when it wouldn't, the publisher chooses which columns to keep.
- **`origin` is the old service,** as a short lowercase name the format accepts. If neither the export nor the publisher has said which service, ask.
- **Every input row is accounted for:** as an output row, as a repeat Kestrel folds together, or as a drop reported by row number. A row is dropped only when the publisher says so, such as a kind they chose to leave behind. Write each address as the source has it: Kestrel trims and lowercases it, folds an address's repeats together, and reports an invalid one, so its plan's counts check the converter's. Never filter or dedupe rows yourself.
- **What a value means is the publisher's call** when the file doesn't say: a blank status, a "cleaned" or "inactive" state, a bounce count. Ask; never pick.

## The loop

1. **Inspect.** Read the header and a sample of every file, including its last rows, and count its rows. List each column with what it seems to hold, and how it maps to the format's columns or to `evidence`, or is left out (a name, a custom field). Ask the publisher about every ambiguity at once, before converting anything: what each distinct status means (or each combination, when the status is spread across flag columns), what each time column records and its zone, what a blank or a code means, whether an address listed twice with different states is one person, which columns to keep as evidence, and the origin. Point to any row that breaks a column's pattern. Say now that a list longer than `limits.max_rows` goes in as several imports, which one command runs under one approval (step 5).

2. **Once they've answered, hand-convert one row of each kind,** one per distinct combination of status, why they left, opt-in, suppression, and time shape, plus each oddity you found (a repeat, an address with spaces or capitals, an invalid one, a quoted comma). Show each beside its source line and get the publisher's approval before writing code.

3. **Write the converter** in the working folder. Its first tests are the approved rows, each source line in and the exact output line expected, plus a test for every edge case found while inspecting. Write the CSV as the format's reference page says (RFC 4180, UTF-8), with a header of every column the format lists, in its order, as the CSV template does. The converter reports, per input file: rows read, rows written, rows dropped with their numbers and why, the invalid rows, the repeats, and the distinct valid addresses by the status their rows claim. Judge an address valid as Kestrel does: once trimmed and lowercased, it has no spaces, one `@`, and a dot after it. Only a valid address's repeats count as repeats.

4. **Scale up in steps,** such as the first 100 rows, then all of them. At every step the tests pass, rows read equal rows written plus rows dropped, and anything surprising goes to the publisher with the source lines that show it.

5. **Plan the whole list** with `npx kestrel import <converted file> --dry-run`, sending its output to a file in the working folder. It reads the deployment's limits itself, splits the file into as many imports as it needs with all of an address's rows in one, plans every one, and writes nothing to the instance. Never split the file yourself. It prints the counts by outcome for the whole list, and writes `<converted file>.import-rows.csv` beside the file: every row that won't be confirmed, by its row number in the converted file, with its outcome.

6. **Check Kestrel's plan against the converter's report.** The rows it counted equal the rows written, `invalid` the invalid rows, and `merged` the repeats. The confirmed counts should follow from what the rows claim and the list as it stands, per the format route's `outcomes`, and each row in the rows file should have the outcome you predicted. Compare the rows file by script, and never read it into the conversation: it holds a line for every reader who left. Read any row you didn't predict, and resolve the difference before going on: a mismatch is a bug in the converter or a question for the publisher, never something to explain away.

7. **If it says a scheduled send would grow, stop here,** before asking for an attestation, and handle it as the next section says.

8. **Put the plan to the publisher:** the counts by outcome, each by its name as printed (a `kept_…` outcome means the row's status isn't imported: this list's own record wins, or for `kept_suppressed` a suppression here does; `erased` means someone already on this list will be erased, which can't be undone, so name them as the output does and make sure the publisher means it), the confirmed rows by opt-in and origin, the invalid and left-out rows, and anything it warns about. When it prints an attestation, put its words to them exactly as printed, word for word, and ask whether it's true. Their yes is for this plan, which the code on the output's last line stands for.

9. **Import on their yes** with `npx kestrel import <converted file> --approve <code>`, the code from that dry run. It plans each import again before committing it, and commits only what was approved: given a code for another plan it writes nothing, and if the list changes partway it stops with the rest unwritten. Report the counts as applied and any rows it says ended otherwise than planned.

## When the plan or the import says more

- **A scheduled send would grow:** it would reach the people this import adds, and the command writes nothing. Only the publisher acknowledges a growing send, in the dashboard, and the command never does. Tell the publisher which send and how many it gains. They can cancel the send or wait until it has gone out and then run the import, which is simpler, or import the file in the dashboard, which takes one file of up to the row limit at a time.
- **It prints advice to move to Workers Paid:** relay its words as they stand, before asking for the attestation. On the Workers Free plan's limits, the import leaves the list past about 1,000 confirmed subscribers, what the free plan suits, and past about 5,000 one send can use up the day's database writes and stop the newsletter until midnight UTC. An import writes about 7 rows for each new subscriber against the free plan's 100,000 a day, so a long list there can also run out partway. Recommend the move it names before importing.
- **It stops partway:** the imports before the stop are in, and a progress file beside the converted file records them. Say what it reported. Then run `npx kestrel import <converted file>` again with no flags: it settles an import whose answer never arrived, plans only what is left, and prints a new code, which needs the publisher's yes again, since it is a new plan. Never edit or delete the progress file to get past a stop.
- **A refusal:** read its message, and the row of the list it names. A problem in the file is fixed in the converter and its tests, never in the converted file by hand; then run the step again.

Finish by reporting, for the whole list: rows read, rows dropped and why, and the counts by outcome as applied. Then tell the publisher where the working folder is and that it holds their readers' addresses, and offer to delete it. Delete it only on their yes, since it may hold their only copy of the export.
