# Allow Claude to connect

Connecting Claude to the instance lets the publisher draft, test, and schedule posts by asking for them in Claude. Claude works through the same API as the dashboard, and its changes show as the publisher's, via Claude.

In this guide, you turn on Cloudflare's Managed OAuth for the Access application that locks the dashboard, then connect Claude, or send the publisher the address to connect to.

Claude Code signs in through the same setting, with `npx kestrel login`. If you're setting up with Claude Code, you can do section 1 as soon as the dashboard is locked with Access, so Claude can check the rest of setup through the API.

To run a script or scheduled job with no one present, use a service token instead, as [Automate with a service token](automate.md) describes.

## Before you begin

You need:

- The dashboard locked with Access, from [Lock the dashboard with Access](../get-started/access.md).
- A deployed instance. Claude Desktop and claude.ai reach it from Anthropic's servers, so they can't reach one running on your own computer.

## 1. Turn on Managed OAuth

Managed OAuth lets an app such as Claude act with a person's account, the way the editor does in their browser. Cloudflare marks it as beta, and its [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) page describes it.

1. In **Zero Trust**, go to **Access controls → Applications**, and select **Configure** on your application.

2. On the **Additional settings** tab, select the **OAuth** filter, and find **Managed OAuth (Beta)**.

3. Turn on **Managed OAuth**.

4. Turn on **Allow localhost clients** and **Allow loopback clients**. Claude Code receives the person's approval on their own computer, at a `localhost` or `127.0.0.1` address.

5. Under **Allowed redirect URIs**, add Claude's address, so Claude Desktop and claude.ai can connect:

    ```
    https://claude.ai/api/mcp/auth_callback
    ```

    Access accepts Claude only with an address listed here. Leave it out if no one will connect Claude Desktop or claude.ai.

6. Set the **Grant session duration** to 1 week. A connection renews itself while it's in use until this ends, and then Claude asks the person to approve it again. Cloudflare recommends one to two weeks for a command-line tool. If the application's own session duration is already a week, leave it on **Same as session duration**.

7. Save the application.

8. Check that a request with no sign-in now says where an app signs in:

    ```bash
    curl -si https://newsletter.example.com/api/whoami
    ```

    You should see `401`, with a `www-authenticate` line that starts with `Bearer`. Access can take a few minutes more to start accepting sign-ins. Until it does, signing in shows `invalid_target` (`OAuth not enabled for the targeted resource`); wait, then try again.

## 2. Connect Claude, or send the publisher the address

The publisher connects at the instance's address followed by `/api/mcp`:

```
https://newsletter.example.com/api/mcp
```

If you're the publisher, connect now, as [Connect Claude](../publishing/connect-claude.md) describes. If someone else is, send them that address and a link to the same page.

## Who can connect

Anyone the Access application's Allow policy lets into the dashboard can connect Claude, since they sign in the same way. To stop someone connecting, remove them from that policy. If you set `ACCESS_ALLOWED_EMAILS`, store the list again without them: the app checks it on every request, so it takes effect at once.

## Check it

1. Connect Claude Desktop or claude.ai, as [Connect Claude](../publishing/connect-claude.md) describes. The connector lists Kestrel's tools, such as **Get the publication** and **Save a draft**.

2. Ask Claude what the publication is called. It answers with the name the dashboard shows.

3. For Claude Code, or any use of the CLI, sign in from your instance's repository. Your browser opens on your Access login for you to approve it:

    ```bash
    npx kestrel login https://newsletter.example.com
    ```

    It ends by saying who you're signed in as:

    ```
    Signed in to https://newsletter.example.com as you@example.com.
    ```

4. Check that the CLI reaches the API. This prints the instance's settings:

    ```bash
    npx kestrel api GET /api/settings
    ```

If you use only the CLI, steps 3 and 4 are the checks, and steps 1 and 2 don't apply.

If a check fails:

- **Claude can't connect, or the sign-in fails.** Check section 1's settings, and that the connector's address is the instance's address followed by `/api/mcp`.
- `kestrel login` says the instance "doesn't offer a sign-in for programs". Managed OAuth is off. Turn it on, as section 1 describes.
- `kestrel login` or `kestrel api` reports a `401`. If you set `ACCESS_ALLOWED_EMAILS`, check that it includes the person's address. The log's `auth.refused` line says why either way, as [Lock the dashboard with Access](../get-started/access.md#if-kestrel-refuses-a-sign-in) lists.
- **The sign-in says Access didn't say who the person is.** The same goes for a `401` naming `access_unidentified`. The app accepts only an Allow policy on people's emails and a Service Auth policy on a service token. Remove or change any other kind.
