/*
 * `kestrel import <file>`: bring a list in from one file in Kestrel's import format, however many rows
 * it holds (SPEC §7). An instance takes a bounded number of rows in one import, so this splits
 * the file into pieces of that size and runs each as its own import, through the same plan and
 * commit routes the editor uses. It converts nothing: a file from another service is put in
 * Kestrel's format first.
 *
 * The person approves once, and the approval is held to. Every piece is planned before
 * anything is written, the plans are shown as one, and each piece is planned again just before
 * its commit: a plan that no longer says what was approved stops the run with that piece and
 * the ones after it unwritten. Without a terminal there is no prompt, so a run prints the plan
 * and a code for it, and commits only when given that code back (`--approve`): an approval can
 * never come before the plan it approves.
 *
 * What an instance takes, the attestation's words, and what each outcome means are read from
 * the instance (`GET /api/imports/format`), never restated here, so this works against the
 * release the instance runs. Two things are mirrored from shared/imports.ts and shared/email.ts,
 * since the client is plain Node: how CSV text divides into records and which addresses are
 * the same one. A spec holds them equal; a difference would only move a row to another piece
 * or be refused by the server, which reads every piece itself.
 *
 * A run that stops partway leaves a progress file beside the list, and running again resumes
 * from it. Each piece is one database batch on the server, so a stop falls between pieces, and
 * a commit whose answer was lost is asked again by its plan's hash, which the server answers
 * with the import already made. Plain Node, no dependency, as the whole client is.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { checkedClient, instanceCaller } from "./api.mjs";
import { commandArgs } from "./args.mjs";
import { usageOf } from "./commands.mjs";
import { CliError, UsageError } from "./errors.mjs";
import { defaultClient } from "./oauth.mjs";

const USAGE = usageOf("import");

// What a plain list's addresses may be declared as; the server refuses any other.
const PLAIN_LIST_STATUSES = ["subscribed", "unsubscribed", "bounced"];

// Room in a request for everything but the file's text: the file's name, the plan's hash, the
// attestation, and the JSON around them.
const ENVELOPE_BYTES = 4096;

// A request that failed without an answer from the app (the network, or the platform in
// front of it) is sent again this many times, after these waits. Safe for a commit too: the
// server answers a plan already committed with the import it made.
const RETRY_WAITS_MS = [1000, 4000];
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

const count = (n) => n.toLocaleString("en-US");
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The file kind its name says, or null for a name that is neither `.csv` nor `.txt`. */
function fileKind(name) {
  const lower = name.trim().toLowerCase();
  return lower.endsWith(".csv") ? "csv" : lower.endsWith(".txt") ? "txt" : null;
}

/** The form the server compares an address in, or null for one it would count invalid. */
export function addressKey(raw) {
  const email = String(raw ?? "")
    .trim()
    .toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function nextDelimiter(text, from) {
  for (let k = from; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c === 44 || c === 10 || c === 13) {
      return k;
    }
  }
  return text.length;
}

/**
 * RFC 4180 text as records, each with its fields and where its own text starts and ends (its
 * line break left out), or `{ unclosed }` naming the record an unclosed quote opened in. It
 * divides text exactly as the server's `splitCsv` does.
 */
export function scanCsv(text) {
  const records = [];
  let fields = [];
  let start = 0;
  let i = 0;
  const n = text.length;
  while (i <= n) {
    if (i === n) {
      if (fields.length > 0) {
        records.push({ start, end: n, fields });
      }
      break;
    }
    let field;
    if (text.charCodeAt(i) === 34 /* " */) {
      let out = "";
      let j = i + 1;
      for (;;) {
        const q = text.indexOf('"', j);
        if (q === -1) {
          return { unclosed: records.length };
        }
        out += text.slice(j, q);
        if (text.charCodeAt(q + 1) === 34) {
          out += '"';
          j = q + 2;
          continue;
        }
        i = q + 1;
        break;
      }
      const end = nextDelimiter(text, i);
      field = out + text.slice(i, end);
      i = end;
    } else {
      const end = nextDelimiter(text, i);
      field = text.slice(i, end);
      i = end;
    }
    fields.push(field);
    const c = text.charCodeAt(i);
    if (c === 44 /* , */) {
      i += 1;
      if (i === n) {
        fields.push("");
      }
      continue;
    }
    records.push({ start, end: i, fields });
    fields = [];
    i += c === 13 /* \r */ && text.charCodeAt(i + 1) === 10 ? 2 : 1;
    start = i;
    if (i >= n) {
      break;
    }
  }
  return { records };
}

/** A file's rows, each with its number as the server would report it for the whole file, its
 *  own text, and its address's key; a CSV's header apart. */
function readRows(kind, text) {
  if (kind === "txt") {
    const rows = [];
    const lines = text.split(/\r\n|\n|\r/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() !== "") {
        rows.push({ n: i + 1, raw: lines[i], key: addressKey(lines[i]) });
      }
    }
    return { header: null, rows };
  }
  const scanned = scanCsv(text);
  if ("unclosed" in scanned) {
    throw new CliError(
      `This isn't valid CSV: a quoted value that opens in row ${scanned.unclosed} is never closed.`,
    );
  }
  const records = scanned.records.filter((r) => !(r.fields.length === 1 && !r.fields[0].trim()));
  const [head, ...rest] = records;
  if (!head) {
    return { header: null, rows: [] };
  }
  // Without an email column the server refuses the file in its own words, on the first piece.
  const at = head.fields.indexOf("email");
  return {
    header: text.slice(head.start, head.end),
    rows: rest.map((r, i) => ({
      n: i + 1,
      raw: text.slice(r.start, r.end),
      key: at === -1 ? null : addressKey(r.fields[at]),
    })),
  };
}

// A row's cost in a request: its text as JSON writes it, and the line break after it.
const jsonBytes = (raw) => Buffer.byteLength(JSON.stringify(raw)) - 2;
const BREAK_BYTES = jsonBytes("\r\n");
const lineCount = (raw) => {
  let lines = 1;
  for (let at = raw.indexOf("\n"); at !== -1; at = raw.indexOf("\n", at + 1)) {
    lines += 1;
  }
  return lines;
};

/**
 * A file divided into the pieces an instance takes: each at most `maxRows` rows and a request
 * of at most `maxBodyBytes`, with every row of one address in the same piece, so a repeat is
 * folded with its first row as it would be in the whole file. Rows keep their order within a
 * piece. Answers `{ kind, header, rows, pieces }`, each piece its rows; `pieceText` writes one.
 */
export function planPieces({ name, text, maxRows, maxBodyBytes }) {
  const kind = fileKind(name);
  if (kind === null) {
    throw new CliError(
      `"${name}" is neither a .csv in Kestrel's import format nor a .txt plain list of addresses.`,
    );
  }
  const { header, rows } = readRows(kind, text.startsWith("﻿") ? text.slice(1) : text);
  const groups = [];
  const byKey = new Map();
  for (const row of rows) {
    const held = row.key === null ? undefined : byKey.get(row.key);
    if (held) {
      held.push(row);
      continue;
    }
    const group = [row];
    groups.push(group);
    if (row.key !== null) {
      byKey.set(row.key, group);
    }
  }
  const headBytes = header === null ? 0 : jsonBytes(header) + BREAK_BYTES;
  const headLines = header === null ? 0 : lineCount(header);
  const roomBytes = maxBodyBytes - ENVELOPE_BYTES - Buffer.byteLength(name) - headBytes;
  // The server refuses a file on its line count before reading it, at twice the row limit.
  const roomLines = 2 * maxRows - headLines;
  const pieces = [];
  let piece = [];
  let bytes = 0;
  let lines = 0;
  for (const group of groups) {
    let groupBytes = 0;
    let groupLines = 0;
    for (const row of group) {
      groupBytes += jsonBytes(row.raw) + BREAK_BYTES;
      groupLines += lineCount(row.raw);
    }
    if (group.length > maxRows || groupBytes > roomBytes || groupLines > roomLines) {
      throw new CliError(
        `Row ${group[0].n}'s address has ${plural(group.length, "row")}, ${count(groupBytes)} bytes in all, which is more than one import takes (${count(maxRows)} rows, ${count(maxBodyBytes)} bytes), and an address's rows go in one import. Remove its repeats.`,
      );
    }
    if (
      piece.length > 0 &&
      (piece.length + group.length > maxRows ||
        bytes + groupBytes > roomBytes ||
        lines + groupLines > roomLines)
    ) {
      pieces.push(piece);
      piece = [];
      bytes = 0;
      lines = 0;
    }
    piece.push(...group);
    bytes += groupBytes;
    lines += groupLines;
  }
  if (piece.length > 0) {
    pieces.push(piece);
  }
  for (const p of pieces) {
    p.sort((a, b) => a.n - b.n);
  }
  return { kind, header, rows: rows.length, pieces };
}

/** One piece as the file the server reads: the header, when there is one, then its rows. */
export function pieceText(header, piece) {
  const lines = piece.map((row) => row.raw);
  return (header === null ? lines : [header, ...lines]).join("\r\n");
}

/** A piece's file name, which its import's record keeps: the list's own for a list in one piece. */
export function pieceName(name, index, total) {
  if (total === 1) {
    return name;
  }
  const dot = name.lastIndexOf(".");
  const width = String(total).length;
  return `${name.slice(0, dot)}.part-${String(index + 1).padStart(width, "0")}-of-${total}${name.slice(dot)}`;
}

/**
 * What an approval covers of one piece's plan: everything the plan says but its hash, which
 * changes with every import committed, and the hosting advice, which follows the list's size
 * as the pieces before it land. Two plans with one fingerprint do the same thing.
 */
export function planFingerprint(plan) {
  const { plan_hash: _hash, workers_plan_advice: _advice, ...said } = plan;
  return sha256(JSON.stringify(said));
}

/** The code a person gives back to approve a plan: short, and different for any other plan. */
export function approvalCode(instance, fileSha, pieces) {
  return sha256(
    JSON.stringify([instance, fileSha, pieces.map((p) => [p.index, p.fingerprint])]),
  ).slice(0, 12);
}

/** A refusal's body as an object, or undefined for an answer that isn't one. */
function refusalOf(text) {
  try {
    const body = JSON.parse(text);
    return typeof body?.error === "string" ? body : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Send one request and read its answer as `{ status, ok, body, refusal }`, sending it again
 * after a wait when it failed without an answer from the app.
 */
async function send(call, sleep, path, init) {
  for (let attempt = 0; ; attempt++) {
    const last = attempt === RETRY_WAITS_MS.length;
    let res;
    try {
      res = await call(path, init);
    } catch (err) {
      if (last || !(err instanceof CliError)) {
        throw err;
      }
      await sleep(RETRY_WAITS_MS[attempt]);
      continue;
    }
    const text = await res.text();
    const refusal = refusalOf(text);
    if (!res.ok && !refusal && RETRY_STATUSES.has(res.status) && !last) {
      await sleep(RETRY_WAITS_MS[attempt]);
      continue;
    }
    let body;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = undefined;
    }
    return { status: res.status, ok: res.ok, body, refusal };
  }
}

const post = (call, sleep, path, json) =>
  send(call, sleep, path, {
    method: "POST",
    body: JSON.stringify(json),
    headers: { "content-type": "application/json" },
  });

/** The CliError for an answer that wasn't the one a step needed, naming the piece it was for. */
function refused(answer, what, piece, lines = []) {
  const said = answer.refusal
    ? `${answer.refusal.message} (${answer.refusal.error})`
    : `HTTP ${answer.status}`;
  const row = answer.refusal?.row;
  const where =
    piece && Number.isInteger(row) && row > 0 && piece.rows[row - 1]
      ? [`Its row ${count(row)} is row ${count(piece.rows[row - 1].n)} of the list.`]
      : [];
  return new CliError(`${what}: ${said}`, { lines: [...where, ...lines] });
}

/** Add `more`'s numbers to `into`'s, key by key. */
function addCounts(into, more) {
  for (const [key, value] of Object.entries(more ?? {})) {
    into[key] = (into[key] ?? 0) + value;
  }
  return into;
}

/** The lines that say what the pieces' plans, or their commits, do: a count for each outcome. */
function outcomeLines(counts, order) {
  const names = [...order, ...Object.keys(counts).filter((name) => !order.includes(name))];
  const shown = names.filter((name) => counts[name] > 0);
  const width = Math.max(0, ...shown.map((name) => name.length)) + 2;
  return shown.map((name) => `  ${name.padEnd(width)}${count(counts[name])}`);
}

/** The progress file's contents, or undefined when there is none. */
function readProgress(path) {
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new CliError(`${path} isn't a progress file this command wrote. Move it aside.`);
  }
}

/** A value as one CSV field. */
const csvField = (value) => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/**
 * Run an import of `file` (`{ path, name, text }`) through `call`, which sends one request to
 * the instance. `approve` is the code given with `--approve`; `confirm`, when the run has a
 * terminal, asks the person and answers whether they said yes. `out` prints a line. Answers
 * `{ committed, code }`: whether the list was imported, and the plan's code when it wasn't.
 */
export async function runImport({
  call,
  instance,
  file,
  plainListStatus,
  dryRun = false,
  approve,
  confirm,
  out = console.log,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const progressPath = `${file.path}.import-progress.json`;
  const reportPath = `${file.path}.import-rows.csv`;

  const formatAnswer = await send(call, sleep, "/api/imports/format", {});
  if (!formatAnswer.ok || !formatAnswer.body?.limits) {
    throw formatAnswer.status === 404
      ? new CliError(
          `${instance} has no /api/imports/format: it runs a release from before Kestrel could import a list.`,
        )
      : refused(formatAnswer, `Couldn't read what ${instance} takes in an import`);
  }
  const { limits, outcomes = [] } = formatAnswer.body;
  const order = outcomes.map((o) => o.outcome);

  const split = planPieces({
    name: file.name,
    text: file.text,
    maxRows: limits.max_rows,
    maxBodyBytes: limits.max_body_bytes,
  });
  if (split.kind === "csv" && plainListStatus !== undefined) {
    throw new UsageError(
      "--plain-list-status is for a plain list (.txt); a CSV says each row's status itself",
      USAGE,
    );
  }
  if (split.rows === 0) {
    throw new CliError(`${file.name} holds no rows to import.`);
  }
  const total = split.pieces.length;
  const fileSha = sha256(file.text);
  const pieces = split.pieces.map((rows, index) => {
    const text = pieceText(split.header, rows);
    return { index, rows, text, sha: sha256(text), name: pieceName(file.name, index, total) };
  });
  const label = (piece) => (total === 1 ? "The import" : `Piece ${piece.index + 1} of ${total}`);
  const bodyOf = (piece) => ({
    file: { name: piece.name, text: piece.text },
    ...(plainListStatus === undefined ? {} : { plain_list_status: plainListStatus }),
  });

  out(
    `${file.name}: ${plural(split.rows, "row")}, in ${plural(total, "import")} of up to ${count(limits.max_rows)} rows each, into ${instance}.`,
  );
  if (limits.max_rows_reason) {
    out(limits.max_rows_reason);
  }

  // What an earlier run left: which pieces are in, and any whose commit never answered.
  const fresh = {
    version: 1,
    instance,
    file_sha256: fileSha,
    plain_list_status: plainListStatus ?? null,
    pieces: pieces.map((p) => ({ sha256: p.sha, status: "pending" })),
  };
  let state = readProgress(progressPath);
  if (state) {
    const same =
      state.version === 1 &&
      state.instance === instance &&
      state.file_sha256 === fileSha &&
      state.plain_list_status === (plainListStatus ?? null) &&
      state.pieces?.length === total &&
      state.pieces.every((p, i) => p.sha256 === pieces[i].sha);
    if (!same && state.pieces?.some((p) => p.status !== "pending")) {
      throw new CliError(
        `${progressPath} records an import already begun that this one doesn't match: another instance, a list changed since, or a different row limit.`,
        {
          lines: [
            "To carry on with it, run it as it was begun.",
            "To start over with this list, delete that file. Rows already imported are then planned as unchanged.",
          ],
        },
      );
    }
    if (!same) {
      state = undefined;
    }
  }
  state ??= fresh;
  const save = () => writeFileSync(progressPath, `${JSON.stringify(state, null, 2)}\n`);
  const commitBody = (piece, planHash) => ({
    ...bodyOf(piece),
    plan_hash: planHash,
    ...(state.attestation_version == null
      ? {}
      : { attestation: { version: state.attestation_version, accepted: true } }),
  });
  const landed = (piece, answer) => {
    state.pieces[piece.index] = {
      sha256: piece.sha,
      status: "committed",
      import_id: answer.body.import?.id ?? null,
      counts: answer.body.counts ?? {},
      suppressions_added: answer.body.suppressions_added ?? 0,
    };
    save();
  };

  // A commit an earlier run sent and never heard back from: asked again by the same plan's
  // hash, it answers with the import it made, or makes it now, exactly as approved then.
  for (const piece of pieces) {
    const held = state.pieces[piece.index];
    if (held.status !== "committing") {
      continue;
    }
    if (dryRun) {
      // Asking again could make the import, and a dry run writes nothing.
      out(
        `${label(piece)}: its commit in the run before never answered. A dry run can't ask again, so the plan below counts it as still to do; a run without --dry-run settles it first.`,
      );
      continue;
    }
    const answer = await post(call, sleep, "/api/imports", commitBody(piece, held.plan_hash));
    if (answer.ok) {
      landed(piece, answer);
      out(`${label(piece)}: imported, as approved in the run before.`);
    } else if (answer.refusal?.error === "plan_stale") {
      state.pieces[piece.index] = { sha256: piece.sha, status: "pending" };
      save();
    } else {
      throw refused(answer, `${label(piece)} was refused`, piece);
    }
  }

  const done = pieces.filter((p) => state.pieces[p.index].status === "committed");
  const todo = pieces.filter((p) => state.pieces[p.index].status !== "committed");
  if (done.length > 0 && todo.length > 0) {
    out(`${plural(done.length, "import")} of ${total} already in; ${todo.length} to go.`);
  }

  const planPiece = async (piece) => {
    const answer = await post(call, sleep, "/api/imports/plan", bodyOf(piece));
    if (!answer.ok || !answer.body?.plan_hash) {
      throw refused(answer, `${label(piece)} can't be imported`, piece, [
        done.length > 0
          ? `Nothing more was written; ${plural(done.length, "import")} of ${total} stay in.`
          : "Nothing was written.",
      ]);
    }
    if (answer.body.file?.rows !== piece.rows.length) {
      throw new CliError(
        `${label(piece)} was read by ${instance} as ${count(answer.body.file?.rows ?? 0)} rows, where this command counted ${count(piece.rows.length)}. Nothing was written. This is a fault in kestrel import; please report it.`,
      );
    }
    return answer.body;
  };

  // Every piece planned before anything is written.
  const planned = { counts: {}, suppressions: 0, optIn: {}, origin: {} };
  const report = ["row,email,outcome,suppression_added"];
  const erased = [];
  const growing = new Map();
  let attestation = null;
  let advice = null;
  for (const piece of todo) {
    const plan = await planPiece(piece);
    piece.fingerprint = planFingerprint(plan);
    addCounts(planned.counts, plan.counts);
    planned.suppressions += plan.suppressions_added ?? 0;
    addCounts(planned.optIn, plan.confirmed?.opt_in);
    addCounts(planned.origin, plan.confirmed?.origin);
    for (const row of plan.rows ?? []) {
      const n = piece.rows[row.row - 1]?.n ?? row.row;
      report.push([n, row.email, row.outcome, row.suppression_added].map(csvField).join(","));
      if (row.outcome === "erased") {
        erased.push(row.email);
      }
    }
    for (const sendRow of plan.sends_growing ?? []) {
      const held = growing.get(sendRow.id);
      growing.set(sendRow.id, { ...sendRow, gains: (held?.gains ?? 0) + sendRow.gains });
    }
    attestation = plan.attestation ?? attestation;
    advice = plan.workers_plan_advice ?? advice;
    if (total > 1) {
      out(`Planned ${piece.index + 1} of ${total}.`);
    }
  }

  if (todo.length === 0) {
    rmSync(progressPath, { force: true });
    out("Every import was already in. Nothing to do.");
    return { committed: true };
  }

  const code = approvalCode(instance, fileSha, todo);
  writeFileSync(reportPath, `${report.join("\r\n")}\r\n`);
  const confirming = Object.values(planned.optIn).reduce((sum, n) => sum + n, 0);
  out("");
  out(
    `What ${todo.length === total ? "the import" : `the ${todo.length} left`} would do, by outcome:`,
  );
  for (const line of outcomeLines(planned.counts, order)) {
    out(line);
  }
  if (confirming > 0) {
    const by = (counts) =>
      Object.entries(counts)
        .filter(([, n]) => n > 0)
        .map(([name, n]) => `${name} ${count(n)}`)
        .join(", ");
    out(`  Confirmed by opt-in: ${by(planned.optIn)}. By origin: ${by(planned.origin)}.`);
  }
  if (planned.suppressions > 0) {
    out(`  Suppressions added: ${count(planned.suppressions)}.`);
  }
  if (report.length > 1) {
    out(`  Each row that won't be confirmed, with its outcome: ${reportPath}`);
  }
  if (erased.length > 0) {
    out("");
    out(
      `This erases ${plural(erased.length, "person", "people")} already on the list, which can't be undone:`,
    );
    for (const email of erased.slice(0, 50)) {
      out(`  ${email}`);
    }
    if (erased.length > 50) {
      out(`  and ${count(erased.length - 50)} more, listed as erased in ${reportPath}`);
    }
  }
  if (advice) {
    out("");
    out(advice);
  }

  if (growing.size > 0) {
    out("");
    out("A scheduled send would reach the people this import adds:");
    for (const sendRow of growing.values()) {
      out(
        `  "${sendRow.subject}", sending ${new Date(sendRow.fire_at).toISOString()}, would gain ${count(sendRow.gains)}.`,
      );
    }
    const how =
      "Only a person in the editor can let an import grow a send. Cancel the send or wait until it has gone out, then run this again; or import the list in the editor, under Subscribers, Import.";
    if (dryRun) {
      out(how);
      out("");
      out("Nothing was written.");
      return { committed: false, code };
    }
    throw new CliError("Nothing was written: the import would grow a scheduled send.", {
      lines: [how],
    });
  }

  if (attestation) {
    out("");
    out(`Importing these ${plural(confirming, "subscriber")} as confirmed takes your attestation:`);
    out(`  "${attestation.text}"`);
  }
  const again = `kestrel import ${file.path} --approve ${code}`;
  if (dryRun) {
    out("");
    out(`Nothing was written. To import exactly this plan: ${again}`);
    return { committed: false, code };
  }
  if (approve !== undefined) {
    if (approve !== code) {
      throw new CliError(
        `Nothing was written: --approve ${approve} isn't the code for this plan, which is the one above.`,
        {
          lines: [
            `The list, the instance's list, or what is left to import has changed since that code was given. If the plan above is right: ${again}`,
          ],
        },
      );
    }
  } else if (confirm) {
    const yes = await confirm(
      attestation
        ? `Is that true, and should this be imported into ${instance}? Type yes: `
        : `Import this into ${instance}? Type yes: `,
    );
    if (!yes) {
      out("Nothing was written.");
      return { committed: false, code };
    }
  } else {
    out("");
    out(
      `Nothing was written: there is no terminal to ask at. Once the person whose list this is has seen the plan above${attestation ? " and said its attestation is true" : ""}: ${again}`,
    );
    return { committed: false, code };
  }

  // Each piece planned again, held to what was approved, then committed.
  state.attestation_version = attestation?.version ?? null;
  const applied = { counts: {}, suppressions: 0 };
  const differed = [];
  for (const piece of todo) {
    const stopped = [
      piece.index === todo[0].index && done.length === 0
        ? "Nothing was written."
        : `Nothing more was written. The imports before this one stay in; run this again to see the plan for the rest.`,
    ];
    for (let attempt = 0; ; attempt++) {
      const plan = await planPiece(piece);
      if (planFingerprint(plan) !== piece.fingerprint) {
        throw new CliError(
          `${label(piece)} would no longer do what was approved: the list on ${instance} changed while this ran.`,
          { lines: stopped },
        );
      }
      state.pieces[piece.index] = {
        sha256: piece.sha,
        status: "committing",
        plan_hash: plan.plan_hash,
      };
      save();
      const answer = await post(call, sleep, "/api/imports", commitBody(piece, plan.plan_hash));
      if (answer.ok) {
        landed(piece, answer);
        addCounts(applied.counts, answer.body.counts);
        applied.suppressions += answer.body.suppressions_added ?? 0;
        for (const d of answer.body.differed ?? []) {
          differed.push({ ...d, row: piece.rows[d.row - 1]?.n ?? d.row });
        }
        if (total > 1) {
          out(`Imported ${piece.index + 1} of ${total}.`);
        }
        break;
      }
      // Another import landed between this piece's plan and its commit: plan it once more.
      if (answer.refusal?.error === "plan_stale" && attempt < 2) {
        state.pieces[piece.index] = { sha256: piece.sha, status: "pending" };
        save();
        continue;
      }
      state.pieces[piece.index] = { sha256: piece.sha, status: "pending" };
      save();
      throw refused(answer, `${label(piece)} was refused`, piece, stopped);
    }
  }

  for (const held of done.map((p) => state.pieces[p.index])) {
    addCounts(applied.counts, held.counts);
    applied.suppressions += held.suppressions_added ?? 0;
  }
  rmSync(progressPath, { force: true });
  out("");
  out(
    `Imported ${plural(split.rows, "row")} in ${plural(total, "import")}. As applied, by outcome:`,
  );
  for (const line of outcomeLines(applied.counts, order)) {
    out(line);
  }
  if (applied.suppressions > 0) {
    out(`  Suppressions added: ${count(applied.suppressions)}.`);
  }
  if (differed.length > 0) {
    out("");
    out(
      `${plural(differed.length, "row")} ended otherwise than planned, because the list changed as the import ran:`,
    );
    for (const d of differed.slice(0, 50)) {
      out(`  row ${count(d.row)}, ${d.email}: planned ${d.planned}, applied ${d.applied}`);
    }
    if (differed.length > 50) {
      out(`  and ${count(differed.length - 50)} more.`);
    }
  }
  return { committed: true };
}

/** Ask one question at the terminal and answer whether the reply was yes. */
async function askYes(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase() === "yes";
  } finally {
    rl.close();
  }
}

/** `kestrel import <file>`: read the command line and the file, and run the import. */
export async function importCommand(argv) {
  const parsed = commandArgs(USAGE, argv, {
    options: {
      "dry-run": { type: "boolean" },
      approve: { type: "string" },
      "plain-list-status": { type: "string" },
      url: { type: "string" },
      local: { type: "boolean" },
      client: { type: "string" },
    },
    max: 1,
  });
  if (!parsed) {
    return;
  }
  const { values, positionals } = parsed;
  const [path] = positionals;
  if (!path) {
    throw new UsageError("name the file to import", USAGE);
  }
  if (values["dry-run"] && values.approve !== undefined) {
    throw new UsageError("--dry-run writes nothing, so it takes no --approve", USAGE);
  }
  if (values.local && values.url !== undefined) {
    throw new UsageError(
      "--local and --url each name a server, so they can't go together. Pass one.",
      USAGE,
    );
  }
  const status = values["plain-list-status"];
  if (status !== undefined && !PLAIN_LIST_STATUSES.includes(status)) {
    throw new UsageError(
      `--plain-list-status takes ${PLAIN_LIST_STATUSES.join(", ")}, not "${status}"`,
      USAGE,
    );
  }
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new CliError(`Couldn't read ${path}: ${err.message}`);
  }
  const client = values.client === undefined ? defaultClient() : checkedClient(values.client);
  const call = await instanceCaller(
    { url: values.url, local: values.local === true },
    client,
    "import",
  );
  await runImport({
    call,
    instance: call.origin,
    file: { path, name: basename(path), text },
    plainListStatus: status,
    dryRun: values["dry-run"] === true,
    approve: values.approve,
    confirm: process.stdin.isTTY && process.stdout.isTTY ? askYes : undefined,
  });
}
