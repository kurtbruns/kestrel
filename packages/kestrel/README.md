# kestrel

The command-line client for [Kestrel](https://getkestrel.dev), an open-source, self-hosted newsletter app on Cloudflare Workers. It signs you in to a Kestrel instance and calls its API as you, from any folder, so Claude Code or your own scripts can work with your newsletter. It needs Node.js 22 or later.

```bash
npx kestrel login https://newsletter.example.com
npx kestrel api GET /api/posts
npx kestrel api --list
npx kestrel import subscribers.csv --dry-run
```

`login` signs you in through your instance's Cloudflare Access, in your browser, and keeps the sign-in in your user config. `api` calls a route as you, and `api --list` and `api help <method> <path>` describe the routes, read from the instance's own OpenAPI document so they match the release it runs. `logout` forgets the sign-in. `import <file>` brings a subscriber list in from a file in Kestrel's import format, however many rows it holds: it splits the file into the imports the instance takes, plans them all before writing anything, and imports on one approval (`--dry-run` only plans). Each command answers `--help` with its usage, and refuses an option it doesn't know.

`api` calls the instance `--url` or `KESTREL_URL` names; else, run in an instance's repository, that instance, the production `APP_ORIGIN` its `wrangler.jsonc` sets; else the only one you're signed in to. It names on stderr an instance it chose itself. `import` chooses its instance the same way. `--local` calls the dev server running in the current folder instead, and is refused beside `--url`, since each names a server.

Set `KESTREL_LOCAL_ONLY=1` where only a local dev server should be reached, such as a Claude Code session trying a change: `api` then refuses any call but one to the current folder's dev server, naming the variable and the host it refused, so a call that leaves `--local` off never reaches a deployed instance.

To start a new instance, run `npx kestrel init` in an empty folder. It writes the instance's repository from the `@kurtbruns/kestrel` package, which the instance installs and pins. The commands that act on that repository (`dev`, `seed`, `reset`, `sync-migrations`, and `check-context`) run from that install, through its npm scripts.

The setup guide and the publisher's docs are at [getkestrel.dev](https://getkestrel.dev). Kestrel's source is at [github.com/kurtbruns/kestrel](https://github.com/kurtbruns/kestrel).

Thanks to Mihai (matomesc) and Shane (vandesm14) for passing on the kestrel name. `kestrel@0.0.1` is their earlier, unrelated project.
