/*
 * `kestrel import` (SPEC §7): a list of any size divided into the imports an instance takes,
 * planned whole before anything is written, approved once, and held to that approval. The
 * instance is a fake that keeps the routes' contract (a plan's hash goes stale when another
 * import lands, a commit replays by its hash), reading each file with the Worker's own parser;
 * the routes themselves are tested in test/imports.spec.ts.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliError } from "../../packages/kestrel/lib/errors.mjs";
import {
  addressKey,
  pieceName,
  pieceText,
  planPieces,
  runImport,
  scanCsv,
} from "../../packages/kestrel/lib/import.mjs";
import { isValidEmail, normalizeEmail } from "../../shared/email.ts";
import { mergeRows, parseImportFile, splitCsv } from "../../shared/imports.ts";

const HEADER = "email,status,opt_in,origin";
const INSTANCE = "https://news.example.com";
const ATTESTATION = { version: 1, text: "Everyone opted in.", publication: "Owls" };
const sha = (text) => createHash("sha256").update(text).digest("hex");

/** A list of `n` subscribed rows, a@, b@, … as `r<i>@example.com`. */
const subscribed = (n, from = 0) =>
  Array.from({ length: n }, (_, i) => `r${from + i}@example.com,subscribed,single,sendy`);
const csv = (rows) => [HEADER, ...rows].join("\r\n");

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kestrel-import-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A list written to disk, as `runImport` takes it. */
function listFile(text, name = "list.csv") {
  const path = join(dir, name);
  writeFileSync(path, text);
  return { path, name, text };
}

/**
 * An instance that takes `maxRows` rows an import. `list` is who is on it, by address;
 * `requests` every request it got; `before` runs ahead of each, to change the instance or fail.
 */
function fakeInstance({ maxRows = 3, maxBodyBytes = 1_000_000 } = {}) {
  const instance = {
    list: new Map(),
    imports: [],
    requests: [],
    sends: [],
    before: () => {},
    after: () => {},
  };
  const answer = (status, body) => new Response(JSON.stringify(body), { status });
  const planOf = (body) => {
    const parsed = parseImportFile(body.file, body.plain_list_status);
    if (!parsed.ok) {
      return { refusal: parsed.error };
    }
    const merged = mergeRows(parsed.file.rows);
    const counts = {};
    const rows = [];
    const bump = (outcome) => {
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    };
    for (const row of merged.rows) {
      const outcome = instance.list.has(row.email)
        ? "unchanged"
        : row.status === "subscribed"
          ? "added_confirmed"
          : row.status === "unsubscribed"
            ? "added_unsubscribed"
            : "left_out";
      bump(outcome);
      if (outcome !== "added_confirmed") {
        rows.push({ row: row.row, email: row.email, outcome, suppression_added: false });
      }
    }
    for (const row of merged.repeats) {
      bump("merged");
      rows.push({ row: row.row, email: row.email, outcome: "merged", suppression_added: false });
    }
    for (const row of merged.invalid) {
      bump("invalid");
      rows.push({ row: row.row, email: row.email, outcome: "invalid", suppression_added: false });
    }
    const confirming = counts.added_confirmed ?? 0;
    return {
      merged,
      plan: {
        file: {
          name: body.file.name,
          kind: parsed.file.kind,
          rows: parsed.file.rows.length,
          addresses: merged.rows.length,
          plain_list_status: body.plain_list_status ?? null,
        },
        counts,
        suppressions_added: 0,
        confirmed: { opt_in: { single: confirming }, origin: { sendy: confirming } },
        rows: rows.sort((a, b) => a.row - b.row),
        sends_growing:
          confirming > 0 ? instance.sends.map((s) => ({ ...s, gains: confirming })) : [],
        attestation: confirming > 0 ? ATTESTATION : null,
        plan_hash: sha(JSON.stringify([instance.imports.at(-1)?.id ?? null, body.file, counts])),
        workers_plan_advice: null,
      },
    };
  };
  instance.call = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    instance.requests.push({ path, body });
    await instance.before(path, body);
    if (path === "/api/imports/format") {
      return answer(200, {
        limits: { max_rows: maxRows, max_rows_reason: null, max_body_bytes: maxBodyBytes },
        outcomes: [{ outcome: "added_confirmed" }, { outcome: "unchanged" }],
      });
    }
    const made = planOf(body);
    if (made.refusal) {
      return answer(400, { error: made.refusal.code, ...made.refusal });
    }
    if (path === "/api/imports/plan") {
      return answer(200, made.plan);
    }
    const done = instance.imports.find((i) => i.plan_hash === body.plan_hash);
    if (done) {
      return answer(200, {
        import: done,
        counts: done.counts,
        rows: [],
        differed: [],
        replayed: true,
      });
    }
    if (made.plan.plan_hash !== body.plan_hash) {
      return answer(409, {
        error: "plan_stale",
        message: "The import would no longer do what its plan said.",
      });
    }
    if (made.plan.attestation && body.attestation?.accepted !== true) {
      return answer(409, { error: "attestation_required", message: "Needs the attestation." });
    }
    const record = {
      id: `imp_${instance.imports.length + 1}`,
      plan_hash: body.plan_hash,
      file_name: body.file.name,
      counts: made.plan.counts,
    };
    instance.imports.push(record);
    for (const row of made.merged.rows) {
      if (!instance.list.has(row.email)) {
        instance.list.set(row.email, row.status);
      }
    }
    await instance.after(path, body);
    return answer(201, {
      import: record,
      counts: made.plan.counts,
      suppressions_added: 0,
      rows: made.plan.rows,
      differed: [],
      replayed: false,
    });
  };
  return instance;
}

/** Run an import of `file` against `instance`, collecting what it printed. */
async function run(instance, file, options = {}) {
  const printed = [];
  const result = await runImport({
    call: instance.call,
    instance: INSTANCE,
    file,
    out: (line) => printed.push(line),
    sleep: async () => {},
    ...options,
  });
  return { ...result, printed: printed.join("\n") };
}

const commits = (instance) => instance.requests.filter((r) => r.path === "/api/imports");

describe("dividing a file as the server reads it", () => {
  const TRICKY = [
    'a,"b,c",d\r\n"line\r\nbreak",x,y\n',
    'q,"say ""hi""",z\rlast,one,',
    "\r\n\r\nonly,after,blanks\r\n",
    'no,newline,"at the end"',
    '"closed"trailing,x\n,,\n',
    "",
  ];

  it.each(TRICKY)(
    "scanCsv finds the same records and fields as the Worker's splitCsv: %j",
    (text) => {
      const scanned = scanCsv(text);
      expect(scanned.records.map((r) => r.fields)).toEqual(splitCsv(text).records);
    },
  );

  it("scanCsv's spans are each record's own text, without its line break", () => {
    const text = 'a,"b\r\nc"\r\nd,e\nf,g';
    expect(scanCsv(text).records.map((r) => text.slice(r.start, r.end))).toEqual([
      'a,"b\r\nc"',
      "d,e",
      "f,g",
    ]);
  });

  it("scanCsv reports an unclosed quote by the record it opened in, as splitCsv does", () => {
    const text = 'a,b\r\nc,"never closed\r\nd,e';
    expect(scanCsv(text)).toEqual(splitCsv(text));
  });

  it.each([
    "ada@example.com",
    "  Ada@Example.COM ",
    "ada@example",
    "ada example@x.com",
    "a@b@c.com",
    "",
  ])(
    "addressKey is the Worker's normalized address, or null for one it calls invalid: %j",
    (raw) => {
      const email = normalizeEmail(raw);
      expect(addressKey(raw)).toBe(isValidEmail(email) ? email : null);
    },
  );
});

describe("planPieces", () => {
  it("keeps every row once, in order, in pieces of at most the row limit", () => {
    const text = csv(subscribed(7));
    const { pieces, header, rows } = planPieces({
      name: "l.csv",
      text,
      maxRows: 3,
      maxBodyBytes: 1e6,
    });
    expect(rows).toBe(7);
    expect(pieces.map((p) => p.map((row) => row.n))).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    expect(pieceText(header, pieces[2])).toBe(
      `${HEADER}\r\nr6@example.com,subscribed,single,sendy`,
    );
  });

  it("puts every row of one address in the same piece, however far apart they are", () => {
    const rows = subscribed(7);
    // Row 7 repeats row 1's address, written differently; the server folds them as one.
    rows[6] = " R0@Example.com ,unsubscribed,single,sendy";
    const { pieces } = planPieces({
      name: "l.csv",
      text: csv(rows),
      maxRows: 3,
      maxBodyBytes: 1e6,
    });
    expect(pieces.map((p) => p.map((row) => row.n))).toEqual([[1, 2, 7], [3, 4, 5], [6]]);
  });

  it("the pieces, each read by the Worker's parser, fold to the same list as the whole file", () => {
    const rows = [
      ...subscribed(5),
      "r1@example.com,unsubscribed,single,sendy",
      "not an address,subscribed,single,sendy",
      ...subscribed(4, 5),
      "R3@example.com,subscribed,unknown,sendy",
    ];
    const text = csv(rows);
    const whole = mergeRows(parseImportFile({ name: "l.csv", text }).file.rows);
    const { pieces, header } = planPieces({ name: "l.csv", text, maxRows: 4, maxBodyBytes: 1e6 });
    const folded = { rows: [], repeats: 0, invalid: 0 };
    for (const piece of pieces) {
      const parsed = parseImportFile({ name: "l.csv", text: pieceText(header, piece) });
      const merged = mergeRows(parsed.file.rows);
      // A piece's row numbers are its own; the address and what it folds to are the list's.
      folded.rows.push(...merged.rows.map(({ row: _row, ...rest }) => rest));
      folded.repeats += merged.repeats.length;
      folded.invalid += merged.invalid.length;
    }
    const byEmail = (a, b) => a.email.localeCompare(b.email);
    expect(folded.rows.sort(byEmail)).toEqual(
      whole.rows.map(({ row: _row, ...rest }) => rest).sort(byEmail),
    );
    expect(folded.repeats).toBe(whole.repeats.length);
    expect(folded.invalid).toBe(whole.invalid.length);
  });

  it("keeps each piece's request under the body limit, counting what JSON adds to the text", () => {
    // Evidence is JSON inside a CSV field, so its quotes are doubled, then escaped again in the request.
    const evidence = `"{""signup_ip"":""203.0.113.7"",""list"":""Field Notes""}"`;
    const rows = Array.from(
      { length: 200 },
      (_, i) => `r${i}@example.com,subscribed,single,sendy,${evidence}`,
    );
    const text = [`${HEADER},evidence`, ...rows].join("\r\n");
    const maxBodyBytes = 8000;
    const { pieces, header } = planPieces({ name: "l.csv", text, maxRows: 10_000, maxBodyBytes });
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.flat().length).toBe(200);
    for (const [i, piece] of pieces.entries()) {
      const request = JSON.stringify({
        file: { name: pieceName("l.csv", i, pieces.length), text: pieceText(header, piece) },
        plan_hash: "h".repeat(64),
        attestation: { version: 1, accepted: true },
      });
      expect(Buffer.byteLength(request)).toBeLessThanOrEqual(maxBodyBytes);
    }
  });

  it("divides a plain list by its lines, numbering each as the whole file would", () => {
    const text = "a@example.com\n\nb@example.com\r\nc@example.com\n";
    const { pieces, header } = planPieces({ name: "l.txt", text, maxRows: 2, maxBodyBytes: 1e6 });
    expect(header).toBeNull();
    expect(pieces.map((p) => p.map((row) => row.n))).toEqual([[1, 3], [4]]);
    expect(pieceText(header, pieces[0])).toBe("a@example.com\r\nb@example.com");
  });

  it("refuses an address with more rows than one import takes, since they can't be divided", () => {
    const rows = Array.from({ length: 4 }, () => "same@example.com,subscribed,single,sendy");
    expect(() =>
      planPieces({ name: "l.csv", text: csv(rows), maxRows: 3, maxBodyBytes: 1e6 }),
    ).toThrow(/Row 1's address has 4 rows/);
  });

  it("names a piece for its place, and a list in one piece by its own name", () => {
    expect(pieceName("list.csv", 2, 25)).toBe("list.part-03-of-25.csv");
    expect(pieceName("list.csv", 0, 1)).toBe("list.csv");
  });
});

describe("runImport (SPEC §7)", () => {
  it("a dry run plans every piece, prints the plan and its code, and commits nothing", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(7)));
    const result = await run(instance, file, { dryRun: true });
    expect(result.committed).toBe(false);
    expect(result.code).toMatch(/^[0-9a-f]{12}$/);
    expect(result.printed).toContain("7 rows, in 3 imports of up to 3 rows each");
    expect(result.printed).toContain("added_confirmed  7");
    expect(result.printed).toContain(`"${ATTESTATION.text}"`);
    expect(result.printed).toContain(`--approve ${result.code}`);
    expect(instance.requests.filter((r) => r.path === "/api/imports/plan").length).toBe(3);
    expect(commits(instance)).toEqual([]);
    expect(instance.list.size).toBe(0);
    expect(existsSync(`${file.path}.import-progress.json`)).toBe(false);
  });

  it("with the plan's code, commits each piece with the attestation and leaves no progress file", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(7)));
    const { code } = await run(instance, file, { dryRun: true });
    const result = await run(instance, file, { approve: code });
    expect(result.committed).toBe(true);
    expect(instance.list.size).toBe(7);
    expect(instance.imports.map((i) => i.file_name)).toEqual([
      "list.part-1-of-3.csv",
      "list.part-2-of-3.csv",
      "list.part-3-of-3.csv",
    ]);
    expect(commits(instance).every((r) => r.body.attestation?.accepted === true)).toBe(true);
    expect(result.printed).toContain("Imported 7 rows in 3 imports.");
    expect(existsSync(`${file.path}.import-progress.json`)).toBe(false);
  });

  it("without a terminal or a code, prints the plan and commits nothing", async () => {
    const instance = fakeInstance();
    const result = await run(instance, listFile(csv(subscribed(4))));
    expect(result.committed).toBe(false);
    expect(result.printed).toContain("there is no terminal to ask at");
    expect(commits(instance)).toEqual([]);
  });

  it("at a terminal, commits on yes and writes nothing on anything else", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(4)));
    const asked = [];
    const no = await run(instance, file, {
      confirm: async (question) => {
        asked.push(question);
        return false;
      },
    });
    expect(no.committed).toBe(false);
    expect(commits(instance)).toEqual([]);
    const yes = await run(instance, file, { confirm: async () => true });
    expect(yes.committed).toBe(true);
    expect(instance.list.size).toBe(4);
    expect(asked[0]).toContain("Is that true");
  });

  it("refuses a code given for another plan, and writes nothing", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(4)));
    const { code } = await run(instance, file, { dryRun: true });
    // The list changes after the code was given: one of the file's addresses joins.
    instance.list.set("r2@example.com", "subscribed");
    await expect(run(instance, file, { approve: code })).rejects.toThrow(
      /isn't the code for this plan/,
    );
    expect(commits(instance)).toEqual([]);
  });

  it("stops at a piece whose plan changed after the approval, keeps the pieces before it, and resumes", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(7)));
    const { code } = await run(instance, file, { dryRun: true });
    // While the first piece commits, a reader in the second piece subscribes on their own.
    instance.after = () => {
      instance.list.set("r4@example.com", "subscribed");
      instance.after = () => {};
    };
    await expect(run(instance, file, { approve: code })).rejects.toThrow(
      /Piece 2 of 3 would no longer do what was approved/,
    );
    expect(instance.imports.length).toBe(1);
    expect(instance.list.has("r6@example.com")).toBe(false);
    const progress = JSON.parse(readFileSync(`${file.path}.import-progress.json`, "utf8"));
    expect(progress.pieces.map((p) => p.status)).toEqual(["committed", "pending", "pending"]);

    // Running again plans only what is left, under a new code, and finishes.
    const again = await run(instance, file, { dryRun: true });
    expect(again.printed).toContain("1 import of 3 already in; 2 to go.");
    expect(again.printed).toContain("unchanged        1");
    expect(again.code).not.toBe(code);
    const rest = await run(instance, file, { approve: again.code });
    expect(rest.committed).toBe(true);
    expect(instance.imports.length).toBe(3);
    expect(instance.list.size).toBe(7);
    expect(rest.printed).toContain("added_confirmed  6");
  });

  it("a commit whose answer was lost is asked again by its plan's hash, and never applied twice", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(5)));
    const { code } = await run(instance, file, { dryRun: true });
    // The second piece's commit lands, and its answer never arrives, however often it is asked.
    let lost = false;
    instance.after = (_path, body) => {
      if (body.file.name === "list.part-2-of-2.csv") {
        lost = true;
        throw new CliError("Couldn't reach the instance");
      }
    };
    instance.before = (path) => {
      if (lost && path === "/api/imports") {
        throw new CliError("Couldn't reach the instance");
      }
    };
    await expect(run(instance, file, { approve: code })).rejects.toThrow(/Couldn't reach/);
    expect(instance.imports.length).toBe(2);

    instance.before = () => {};
    // A dry run can't ask again, since asking could make the import: it says so and sends no commit.
    const sent = commits(instance).length;
    const dry = await run(instance, file, { dryRun: true });
    expect(dry.printed).toContain("Piece 2 of 2: its commit in the run before never answered.");
    expect(commits(instance).length).toBe(sent);

    const again = await run(instance, file);
    expect(again.committed).toBe(true);
    expect(again.printed).toContain("Piece 2 of 2: imported, as approved in the run before.");
    expect(instance.imports.length).toBe(2);
    expect(existsSync(`${file.path}.import-progress.json`)).toBe(false);
  });

  it("plans a piece again when another import lands between its plan and its commit", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(2)));
    const { code } = await run(instance, file, { dryRun: true });
    // Someone else's import, of other people, lands just before this one's commit.
    let once = true;
    instance.before = (path) => {
      if (path === "/api/imports" && once) {
        once = false;
        instance.imports.push({ id: "imp_other", plan_hash: "other", counts: {} });
      }
    };
    const result = await run(instance, file, { approve: code });
    expect(result.committed).toBe(true);
    expect(commits(instance).length).toBe(2);
    expect(instance.list.size).toBe(2);
  });

  it("writes nothing when the import would grow a scheduled send, and says who can allow it", async () => {
    const instance = fakeInstance();
    instance.sends = [{ id: "send_1", subject: "Owls", fire_at: Date.now() + 3_600_000 }];
    const file = listFile(csv(subscribed(4)));
    await expect(run(instance, file, { confirm: async () => true })).rejects.toThrow(
      /would grow a scheduled send/,
    );
    expect(commits(instance)).toEqual([]);
    const dry = await run(instance, file, { dryRun: true });
    expect(dry.printed).toContain('"Owls"');
    expect(dry.printed).toContain("would gain 4");
    expect(dry.printed).toContain("Only a person in the editor");
  });

  it("names a refused row by its place in the list, not in its piece", async () => {
    const instance = fakeInstance();
    const rows = subscribed(5);
    rows[4] = "r4@example.com,subscribed,sideways,sendy";
    await expect(run(instance, listFile(csv(rows)), { dryRun: true })).rejects.toMatchObject({
      message: expect.stringContaining("Piece 2 of 2 can't be imported"),
      lines: expect.arrayContaining(["Its row 2 is row 5 of the list."]),
    });
    expect(commits(instance)).toEqual([]);
  });

  it("lists each row that won't be confirmed, by its row in the list, beside the file", async () => {
    const instance = fakeInstance();
    const rows = subscribed(5);
    rows[4] = "r4@example.com,unsubscribed,single,sendy";
    const file = listFile(csv(rows));
    await run(instance, file, { dryRun: true });
    expect(readFileSync(`${file.path}.import-rows.csv`, "utf8")).toBe(
      "row,email,outcome,suppression_added\r\n5,r4@example.com,added_unsubscribed,false\r\n",
    );
  });

  it("sends a request again when the platform answers for the app, then goes on", async () => {
    const instance = fakeInstance();
    const real = instance.call;
    let failed = 0;
    instance.call = async (path, init) => {
      if (path === "/api/imports/plan" && failed < 2) {
        failed += 1;
        return new Response("upstream error", { status: 503 });
      }
      return real(path, init);
    };
    const result = await run(instance, listFile(csv(subscribed(2))), { dryRun: true });
    expect(failed).toBe(2);
    expect(result.printed).toContain("added_confirmed  2");
  });

  it("won't carry on a begun import with a list that has changed since", async () => {
    const instance = fakeInstance();
    const file = listFile(csv(subscribed(7)));
    const { code } = await run(instance, file, { dryRun: true });
    instance.after = () => {
      instance.list.set("r4@example.com", "subscribed");
      instance.after = () => {};
    };
    await expect(run(instance, file, { approve: code })).rejects.toThrow(/no longer do what/);
    const changed = { ...file, text: csv(subscribed(8)) };
    await expect(run(instance, changed, { dryRun: true })).rejects.toThrow(
      /records an import already begun that this one doesn't match/,
    );
  });
});
