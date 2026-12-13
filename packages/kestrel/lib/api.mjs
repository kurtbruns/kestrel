/*
 * `kestrel api`: call an instance's API as the person signed in, naming the program the
 * request came through, the way Claude Code reaches Kestrel (SPEC §11, Who acted).
 *
 * Deployed, it sends the access token `kestrel login` stored, refreshing it from the
 * refresh token when it is about to expire or Access has turned it away, and storing what
 * comes back. Locally there is no Access: the target is this directory's dev server, and
 * the credential is the dev server's human token, so a local run is a person through a
 * client just as a deployed one is. Every request names its client in `Kestrel-Client`:
 * `defaultClient` says which, unless `--client` names another program, so a person's own script
 * can name itself. It never names the editor: the server trusts the name it is sent (SPEC,
 * Trusted, not guarded), and the editor's name lifts a step only a person in the editor may take
 * (SPEC §7).
 *
 * With `KESTREL_LOCAL_ONLY` set it calls this directory's dev server and nothing else: a session
 * meant to work on a local server leaves `--local` off easily, and without the variable that
 * call goes to a deployed instance. It is a variable and not a default because a call with no
 * flag is how an instance's own scripts reach production, a dev server running or not.
 *
 * It prints the answer's body as it came, so a script or Claude reads a refusal whole; a
 * non-2xx answer also prints its status, and a refusal's code, message, field, and next move,
 * on stderr and exits 1, as curl --fail-with-body.
 *
 * What the API is comes from the instance itself: `--list` and `help` read its OpenAPI
 * document through the same sign-in, as `-f` and `-F` do to build a body and refuse a field
 * the route doesn't take (packages/kestrel/lib/openapi.mjs). It is read fresh each time it is needed, not
 * cached, so it can never describe a release the instance no longer runs.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { usageOf } from "./commands.mjs";
import { readSignIn, readSignIns, withCredentialsLock, writeSignInLocked } from "./credentials.mjs";
import { connectDevServer } from "./dev-api.mjs";
import { readDevServer } from "./dev-server.mjs";
import { CliError, UsageError } from "./errors.mjs";
import { folderOrigins } from "./folder-instance.mjs";
import { fileMediaType } from "./media-types.mjs";
import {
  defaultClient,
  instanceOrigin,
  isLoopback,
  needsRefresh,
  refreshTokens,
  SignInError,
  tokenFields,
} from "./oauth.mjs";
import {
  buildFields,
  describeRefusal,
  describeRoute,
  findOperation,
  listRoutes,
} from "./openapi.mjs";

const USAGE = usageOf("api");

// The name only the editor sends; `kestrel api` refuses to claim it (SPEC §7, §11). Mirrored
// from shared/who_acted.ts, since the CLI is plain Node; a spec holds the two equal.
export const EDITOR_CLIENT = "editor";

// The server's rule for a client name (shared/who_acted.ts), mirrored since the CLI is plain
// Node; a spec holds the two equal. Checking it here, after the trim fetch applies to a header
// value, means the name refused is the one the server would have read.
export const CLIENT_NAME_MAX = 32;
export const CLIENT_NAME_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*$";

// Set (to anything but nothing, 0, or false), `kestrel api` calls only this directory's dev server.
export const LOCAL_ONLY_VAR = "KESTREL_LOCAL_ONLY";

const ONE_WAY = "Send the body one way: --data, --form, or -f and -F fields, not two.";

// Options that take a value, by the name they are stored under.
const VALUED = {
  data: "data",
  type: "type",
  url: "url",
  client: "client",
  form: "forms",
  "raw-field": "fields",
  f: "fields",
  field: "fields",
  F: "fields",
};

/** A `--client` name as the server would read it, or a UsageError saying what one may be. */
export function checkedClient(name) {
  const client = name.trim();
  if (client.length > CLIENT_NAME_MAX || !new RegExp(CLIENT_NAME_PATTERN).test(client)) {
    throw new UsageError(
      `--client takes one short lowercase word, its parts joined by hyphens (my-script), up to ${CLIENT_NAME_MAX} characters.`,
    );
  }
  if (client === EDITOR_CLIENT) {
    throw new UsageError(
      "--client editor is refused: only the editor names itself the editor, since some acts only a person in the editor may confirm. Name your own program, or leave --client out.",
    );
  }
  return client;
}

/**
 * Read `kestrel api`'s argv. A call is a method and a path, `--form`, `-f`, and `-F`
 * repeatable; `--list [resource]`, `help`, and `help <resource>` list the routes, and
 * `help <method> <path>` describes one; `--help` or `-h` anywhere asks for the usage. The body
 * is sent one way: `--data`, `--form`, or fields, never two at once, since merging them would
 * leave a reader guessing which won; a field that is a query parameter may go beside `--data`
 * or `--form`.
 */
export function parseApiArgs(argv) {
  const opts = { forms: [], fields: [], local: false, list: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = /^--([^=]+)=(.*)$/s.exec(arg);
    const short = /^-([A-Za-z])$/.exec(arg);
    const name = eq ? eq[1] : short ? short[1] : arg.startsWith("--") ? arg.slice(2) : undefined;
    if (name === undefined) {
      positional.push(arg);
      continue;
    }
    if (name === "help" || name === "h") {
      // `--help` anywhere is a request for this usage, whatever else the line says.
      return { mode: "usage" };
    }
    if (name === "local" || name === "list") {
      // `--list=sends` names its resource as `--list sends` does; --local names nothing.
      if (eq && name === "local") {
        throw new UsageError(`--local takes no value; to name a server, use --url <url>.`);
      }
      if (eq) {
        positional.push(eq[2]);
      }
      opts[name] = true;
      continue;
    }
    const key = VALUED[name];
    const flag = short ? `-${name}` : `--${name}`;
    if (!key) {
      throw new UsageError(`unknown option ${flag}`, USAGE);
    }
    const value = eq ? eq[2] : argv[++i];
    if (value === undefined) {
      throw new UsageError(`${flag} needs a value`, USAGE);
    }
    if (key === "fields") {
      opts.fields.push({ typed: name === "F" || name === "field", text: value });
    } else if (key === "forms") {
      opts.forms.push(value);
    } else {
      opts[key] = value;
    }
  }
  if (opts.client !== undefined) {
    opts.client = checkedClient(opts.client);
  }
  if (opts.local && opts.url !== undefined) {
    // Sending to one and dropping the other would leave the caller wrong about where it went.
    throw new UsageError(
      "--local and --url each name a server, so they can't go together: --local is this directory's dev server, and --url names another. Pass one.",
    );
  }
  const { list, ...rest } = opts;
  const bodies = [opts.data !== undefined, opts.forms.length > 0, opts.fields.length > 0];
  const help = positional[0] === "help";
  if (list || help) {
    const args = help ? positional.slice(1) : positional;
    if (bodies.some(Boolean)) {
      throw new UsageError("--list and help send nothing, so they take no body or fields.");
    }
    if (args.length === 2 && help) {
      const [method, path] = args;
      return { mode: "help", method: method.toUpperCase(), path, ...rest };
    }
    if (args.length > 1) {
      throw new UsageError("help names one route, as a method and a path", USAGE);
    }
    return { mode: "list", resource: args[0], ...rest };
  }
  const [method, path, ...extra] = positional;
  if (!method || !path || extra.length) {
    throw new UsageError(
      extra.length ? `unexpected argument "${extra[0]}"` : "name a method and a path",
      USAGE,
    );
  }
  if (!path.startsWith("/")) {
    throw new UsageError("the path starts with a slash, as in /api/posts", USAGE);
  }
  // Fields may go with --data or --form only as query parameters, which apiCommand checks
  // once it knows where each field goes.
  if (bodies[0] && bodies[1]) {
    throw new UsageError(ONE_WAY);
  }
  return { mode: "call", method: method.toUpperCase(), path, ...rest };
}

/**
 * Which instance a call goes to: `--url`, then `KESTREL_URL`, then the instance whose
 * repository `dir` is (packages/kestrel/lib/folder-instance.mjs), then the one instance this
 * person is signed in to. A folder naming several, or several sign-ins and nothing naming one,
 * is a refusal, not a guess, and never a prompt, since an agent runs this with no terminal.
 * An instance taken from the folder or the one sign-in is named on stderr through `note`, since
 * nothing in the command named it and a person in another instance's folder should see the
 * mismatch; stdout stays the answer's.
 */
export function chooseInstance({
  url,
  env = process.env,
  dir = process.cwd(),
  signIns,
  note = (line) => process.stderr.write(`${line}\n`),
  command = "api",
}) {
  if (url) {
    return instanceOrigin(url);
  }
  if (env.KESTREL_URL) {
    return instanceOrigin(env.KESTREL_URL);
  }
  const named = folderOrigins(dir);
  if (named.length > 1) {
    throw new SignInError(
      `This folder's wrangler.jsonc names ${named.length} instances (${named.join(", ")}). Name one with --url.`,
    );
  }
  if (named.length === 1) {
    const origin = instanceOrigin(named[0]);
    note(
      `kestrel ${command}: calling ${origin}, this folder's instance. Pass --url to call a different one.`,
    );
    return origin;
  }
  const origins = Object.keys(signIns);
  if (origins.length === 1) {
    note(
      `kestrel ${command}: calling ${origins[0]}, the only instance you're signed in to. Pass --url to call a different one.`,
    );
    return origins[0];
  }
  if (origins.length === 0) {
    throw new SignInError(
      "You aren't signed in to an instance. Run `npx kestrel login <url>` first, or --local for this directory's dev server.",
    );
  }
  throw new SignInError(
    `You're signed in to ${origins.length} instances (${origins.join(", ")}). Name one with --url or KESTREL_URL.`,
  );
}

/** A file named on the command line, or a CliError saying why it can't be read. */
function readInput(file) {
  try {
    return readFileSync(file);
  } catch (err) {
    throw new CliError(`Couldn't read ${file}: ${err.message}`);
  }
}

/** The request body and its headers, from --data, --type, and --form. */
async function requestBody({ data, type, forms }) {
  if (forms.length) {
    const form = new FormData();
    for (const field of forms) {
      const at = field.indexOf("=");
      if (at < 1) {
        throw new SignInError(`--form takes name=value or name=@file, not "${field}".`);
      }
      const name = field.slice(0, at);
      const value = field.slice(at + 1);
      if (value.startsWith("@")) {
        const file = value.slice(1);
        const type = fileMediaType(file);
        form.append(name, new Blob([readInput(file)], { type }), basename(file));
      } else {
        form.append(name, value);
      }
    }
    return { body: form, headers: {} };
  }
  if (data === undefined) {
    return { body: undefined, headers: {} };
  }
  let body;
  if (data === "-") {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
  } else if (data.startsWith("@")) {
    body = readInput(data.slice(1));
  } else {
    body = data;
  }
  return { body, headers: { "content-type": type ?? "application/json" } };
}

/**
 * A usable access token for `origin`'s stored sign-in, refreshed first when it is about to
 * expire, or when `force` says Access just turned it away. The refresh runs under the
 * credentials lock, and a call that waited there uses the token the other stored, so one
 * refresh token is never spent twice. A grant that has ended leaves the person to sign in
 * again.
 */
export async function accessToken(origin, { force = false, env = process.env } = {}) {
  const ended = `Your sign-in to ${origin} has ended. Run \`npx kestrel login ${origin}\` again.`;
  const entry = readSignIn(origin, env);
  if (!entry) {
    throw new SignInError(
      `You aren't signed in to ${origin}. Run \`npx kestrel login ${origin}\`.`,
    );
  }
  if (!force && !needsRefresh(entry)) {
    return entry.access_token;
  }
  // The token Access just refused, when it did: a stored token equal to it is no use.
  const refused = force ? entry.access_token : undefined;
  return withCredentialsLock(async () => {
    const now = readSignIn(origin, env);
    if (!now) {
      throw new SignInError(
        `You aren't signed in to ${origin}. Run \`npx kestrel login ${origin}\`.`,
      );
    }
    if (!needsRefresh(now) && now.access_token !== refused) {
      return now.access_token;
    }
    if (!now.refresh_token) {
      throw new SignInError(ended);
    }
    try {
      const fields = tokenFields(await refreshTokens(now), now);
      writeSignInLocked(origin, { ...now, ...fields }, env);
      return fields.access_token;
    } catch (err) {
      if (!(err instanceof SignInError)) {
        throw err;
      }
      if (err.oauthError === "invalid_grant") {
        throw new SignInError(ended);
      }
      // The token endpoint saved at sign-in wasn't found; signing in again discovers where the
      // instance signs in now. It says what happened, not why: a renamed team domain and a
      // moved endpoint both answer 404.
      if (err.status === 404) {
        const team = new URL(now.token_endpoint).host;
        throw new SignInError(
          `Couldn't renew your sign-in to ${origin}: its Access team, ${team}, answered 404 (not found). Run \`npx kestrel login ${origin}\` again.`,
        );
      }
      if (err.status) {
        throw new SignInError(`Access refused the token request for ${origin} (${err.detail}).`);
      }
      throw err;
    }
  }, env);
}

/**
 * Call `origin`'s API as the signed-in person: one retry after a refresh when Access answers
 * 401, since a token can be revoked or shortened before its stated expiry. Answers the
 * Response.
 */
export async function signedInFetch(origin, path, { method = "GET", body, headers = {}, client }) {
  const send = async (token) =>
    bearerFetch(`${origin}${path}`, token, { method, body, headers, client, redirect: "manual" });
  let res = await send(await accessToken(origin));
  // Access's own refusal names its OAuth metadata; the app's 401 doesn't, and a fresh token
  // wouldn't change it. A streamed body (stdin) can't be sent twice, but it is read whole.
  if (res.status === 401 && /resource_metadata=/.test(res.headers.get("www-authenticate") ?? "")) {
    res = await send(await accessToken(origin, { force: true }));
  }
  return res;
}

/**
 * One request as `token`, naming `client`: the headers every call carries, the signed-in one
 * and the dev server's alike. A network failure is a CliError naming where it couldn't reach.
 */
async function bearerFetch(url, token, { method = "GET", body, headers = {}, client, redirect }) {
  try {
    return await fetch(url, {
      method,
      body,
      redirect,
      headers: {
        accept: "application/json",
        ...headers,
        "kestrel-client": client,
        authorization: `Bearer ${token}`,
      },
    });
  } catch (err) {
    const cause =
      err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : "";
    throw new CliError(`Couldn't reach ${new URL(url).origin}: ${err.message ?? err}${cause}`);
  }
}

/** Whether `env` asks for local-only calls: the variable set to anything but nothing, 0, or false. */
export function localOnly(env = process.env) {
  const value = String(env[LOCAL_ONLY_VAR] ?? "")
    .trim()
    .toLowerCase();
  return value !== "" && value !== "0" && value !== "false";
}

/**
 * Under `KESTREL_LOCAL_ONLY`, stop a call that isn't to this directory's dev server, naming the
 * variable and the host refused. A loopback address at the recorded port passes, and is then
 * reached as `--local` is, so the server there must still report this directory's run ID; any
 * other loopback address is another directory's server, and is refused as a deployed one is.
 * With nothing named, the host refused is the one the call would have chosen, when one can be.
 */
function refuseUnlessLocal(args, named) {
  let origin;
  if (named) {
    origin = instanceOrigin(named);
    if (isLoopback(origin) && new URL(origin).port === readDevServer()?.port) {
      return;
    }
  } else {
    try {
      origin = chooseInstance({ signIns: readSignIns(), note: () => {} });
    } catch (err) {
      if (!(err instanceof SignInError)) {
        throw err;
      }
    }
  }
  const from = args.url
    ? ", named by --url"
    : named
      ? ", named by KESTREL_URL"
      : origin
        ? ", the instance it would have chosen"
        : "";
  throw new CliError(
    `${LOCAL_ONLY_VAR} is set, so the call to ${origin ?? "a deployed instance"}${from} was refused and nothing was sent: only this directory's dev server may be called.`,
    {
      lines: [
        "Add --local to call this directory's dev server (`npm run dev` starts it).",
        `${LOCAL_ONLY_VAR} was set where this runs to keep calls off deployed instances. Reaching one is for whoever set it to decide, by running without it.`,
      ],
    },
  );
}

/**
 * How a run reaches its instance: a function that sends one request there and answers the
 * Response, with the instance's address as its `origin`. A loopback address, given or in
 * KESTREL_URL, is a dev server, which has no sign-in: its own human token is minted as the
 * editor's is (SPEC §10). Anything else is the stored sign-in, refreshed as it needs. Under
 * `KESTREL_LOCAL_ONLY` only this directory's dev server is reached, however the call names it.
 * `command` is the command running, as its notes and refusals name it.
 */
export async function instanceCaller(args, client, command = "api") {
  const named = args.url || process.env.KESTREL_URL || undefined;
  const guarded = !args.local && localOnly();
  if (guarded) {
    refuseUnlessLocal(args, named);
  }
  if (args.local || guarded || (named && isLoopback(instanceOrigin(named)))) {
    const { base, token } = await connectDevServer(
      args.local || guarded ? undefined : instanceOrigin(named),
      command,
      "human",
    );
    const call = (path, init = {}) => bearerFetch(`${base}${path}`, token, { ...init, client });
    return Object.assign(call, { origin: base });
  }
  const origin = chooseInstance({ url: args.url, signIns: readSignIns(), command });
  const call = (path, init = {}) => signedInFetch(origin, path, { ...init, client });
  return Object.assign(call, { origin });
}

/** The instance's OpenAPI document, read through `call`, or a refusal saying why there is none. */
export async function readOpenApi(call) {
  const res = await call("/api/openapi.json");
  const text = await res.text();
  if (res.status === 404) {
    throw new SignInError(
      "This instance serves no /api/openapi.json, so its routes can't be listed or checked: it runs a release older than this CLI's. Send a body with --data instead.",
    );
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    doc = undefined;
  }
  if (!res.ok || !doc?.paths) {
    const said = typeof doc?.message === "string" ? `: ${doc.message}` : "";
    throw new SignInError(
      `Couldn't read the instance's /api/openapi.json (HTTP ${res.status})${said}`,
    );
  }
  return doc;
}

/** A call's path with `query`'s pairs appended to whatever query string it already has. */
function withQuery(path, query) {
  if (!query.length) {
    return path;
  }
  const params = new URLSearchParams(query);
  return `${path}${path.includes("?") ? "&" : "?"}${params}`;
}

/**
 * The request a call sends: its path with any query fields, and its body and headers from
 * --data, --form, or the -f and -F fields, which are checked against the route's schema in the
 * instance's document. `doc` and `found` are that document and the route, when the fields
 * needed them, so a refusal can be explained without reading the document again.
 */
async function buildRequest(args, call) {
  let path = args.path;
  let { body, headers } = await requestBody(args);
  if (!args.fields.length) {
    return { path, body, headers };
  }
  const doc = await readOpenApi(call);
  const found = findOperation(doc, args.method, path);
  if (!found) {
    throw new SignInError(
      `This instance has no route ${args.method} ${path.split("?")[0]}, so its fields can't be checked. \`kestrel api --list\` lists them.`,
    );
  }
  const built = buildFields(doc, found, args.fields);
  path = withQuery(path, built.query);
  if (built.body && body !== undefined) {
    throw new UsageError(ONE_WAY);
  }
  if (built.body) {
    body = JSON.stringify(built.body);
    headers = { "content-type": "application/json" };
  }
  return { path, body, headers, doc, found };
}

/**
 * Print an answer's body on stdout as it came, and for a non-2xx answer throw a CliError naming
 * its status, with a refusal's code, message, field, and next move under it.
 */
async function printAnswer(res, { doc, found, call }) {
  const text = await res.text();
  if (text) {
    process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  }
  if (!res.ok) {
    throw new CliError(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`, {
      lines: (await refusalLines(text, { doc, found, call })) ?? [],
    });
  }
}

/**
 * `kestrel api`: list the routes, describe one, or call one. A call prints the answer's body
 * on stdout as it came; a non-2xx answer is also a CliError, so its status and, for a refusal,
 * its code, message, field, and next move go to stderr, and the command exits 1.
 */
export async function apiCommand(argv) {
  const args = parseApiArgs(argv);
  if (args.mode === "usage") {
    console.log(USAGE);
    return;
  }
  const call = await instanceCaller(args, args.client ?? defaultClient());
  if (args.mode === "list") {
    console.log(listRoutes(await readOpenApi(call), args.resource));
    return;
  }
  if (args.mode === "help") {
    console.log(describeRoute(await readOpenApi(call), args.method, args.path));
    return;
  }
  const { path, body, headers, doc, found } = await buildRequest(args, call);
  const res = await call(path, { method: args.method, body, headers });
  await printAnswer(res, { doc, found, call });
}

/**
 * A refusal's readable lines, its next move from the instance's document (read now if the
 * call didn't already), or undefined when the body isn't a refusal. A document that can't be
 * read only leaves the move out: the refusal itself is already printed.
 */
async function refusalLines(text, { doc, found, call }) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof body?.error !== "string") {
    return undefined;
  }
  let known = doc;
  if (!known) {
    known = await readOpenApi(call).catch(() => undefined);
  }
  return describeRefusal(body, { doc: known, op: found?.op });
}
