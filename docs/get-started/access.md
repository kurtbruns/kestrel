# Lock the dashboard with Access

Cloudflare Access puts a login in front of the editor and the API. Kestrel checks every request against that login as well, so a path left out of Access stays locked. The public pages readers see stay public.

In this guide, you set up Cloudflare Zero Trust, create one Access application that covers the editor and the API, and allow yourself in. Then you give the app two values from that application, and check that the login works.

## 1. Set up Zero Trust

Access is part of Cloudflare Zero Trust. Your account needs a Zero Trust organization before it can create an Access application. Skip this section if your account already has one.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), select **Zero Trust**.

2. Choose a team name. It becomes your team domain, `YOUR_TEAM.cloudflareaccess.com`, where your login page lives. You can change the name later under **Zero Trust → Settings**.

3. Choose a plan. The Free plan covers a newsletter's editors. Cloudflare asks for payment details even on the Free plan, and doesn't charge them.

## 2. Create the Access application

The editor lives under `/dashboard`, and the API under `/api`. One application covers both, so they share one login.

1. In **Zero Trust**, go to **Access controls → Applications**, and select **Create new application**.

2. Select **Self-hosted and private**.

3. Select **Add public hostname**, and enter your app's hostname with the first path:

    - **Subdomain:** `newsletter`
    - **Domain:** `example.com`
    - **Path:** `dashboard`

4. Add a second public hostname with the same subdomain and domain, and the path `api`:

    | Path | What it covers |
    | --- | --- |
    | `dashboard` | the editor |
    | `api` | everything the editor and Claude read and change: posts, sends, subscribers, settings, the in-app docs, and the MCP server Claude Desktop and claude.ai connect to (`/api/mcp`) |

    Each path covers everything under it. Leave every other path out. The home page, the archive, subscribing, unsubscribing, images, and your email provider's webhooks must stay public.

5. Add only these two public hostnames. If the form also shows an empty private hostname or IP row, remove it. Otherwise saving fails with an error naming `use_clientless_isolation_app_launcher_url`, saying it needs private destinations.

6. Name the application after your app's hostname, `newsletter.example.com`. Cloudflare suggests a name made from the subdomain, which won't tell two newsletters apart.

7. **(Optional)** Choose how long a sign-in lasts. The application's session duration defaults to 24 hours, so everyone signs in again each day. You can set anything from immediately to one month, as Cloudflare's [session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/) describes. For example, a week may suit a publisher on their own computer.

## 3. Allow yourself in

Every Access application denies everyone until a policy allows them.

1. Under **Access policies**, create a new policy:

    - **Policy name:** the publication's name and `publishers`, such as `Example publishers`
    - **Action:** Allow
    - **Include:** the **Emails** selector, with your email address

2. Select **Create**.

Cloudflare's own login is on by default, and admits members of your Cloudflare account, so the email in the policy you made should be one.

## 4. Connect the app to Access

The app verifies each login against your team domain, and checks that it was issued for this application.

1. Find your team domain under **Zero Trust → Settings**. It looks like `YOUR_TEAM.cloudflareaccess.com`.

2. Find the application's audience tag. Under **Access controls → Applications**, select **Configure** on your application. On the **Additional settings** tab, copy the **Application Audience (AUD) Tag**.

3. Store the team domain as a secret. The command prompts you for the value. Enter the hostname alone, without `https://`:

    ```bash
    npx wrangler secret put ACCESS_TEAM_DOMAIN --env production
    ```

    If you change the team name later, store the new team domain the same way, or the editor refuses every sign-in.

4. Store the audience tag the same way:

    ```bash
    npx wrangler secret put ACCESS_AUD --env production
    ```

    A secret takes effect as soon as you store it, with no redeploy.

5. **(Optional, recommended)** Limit the editor to named people. The Access policy decides who can sign in. This list keeps that true if the policy is widened later, for another app or by mistake. Store the list of addresses allowed in:

    ```bash
    npx wrangler secret put ACCESS_ALLOWED_EMAILS --env production
    ```

    At the prompt, enter the addresses separated by commas:

    ```
    you@example.com, publisher@example.com
    ```

    Spaces and capital letters don't matter. Without the list, the app lets in anyone your Access policy allows.

## Check it

1. In a private browser window, open `https://newsletter.example.com/dashboard/`. Cloudflare asks you to sign in.

2. Sign in. The editor loads, and its sidebar shows the email address you signed in with.

3. In the same window, open `https://newsletter.example.com/api/whoami`. It shows you as a signed-in person, verified through Access:

    ```
    {"principal":{"kind":"human","email":"you@example.com","client":null},"auth":{"mode":"access"}}
    ```

4. The public pages still need no login:

    ```bash
    curl https://newsletter.example.com/health
    ```

    ```
    {"status":"ok","service":"kestrel"}
    ```

If a check fails:

- **The editor says the configuration needs a fix.** Store the secret it names. While only one of the two is stored, `/health` answers `500` naming the other, and the public pages say the newsletter is temporarily unavailable.
- **Cloudflare lets you in, but the editor answers `401`.** Kestrel refused the sign-in, and its log says why. [If Kestrel refuses a sign-in](#if-kestrel-refuses-a-sign-in) lists each reason and its fix.
- **The editor says Kestrel can't check your sign-in right now.** Kestrel couldn't fetch your Access team's signing keys, so the API answers `503`, naming `access_unreachable`. Try again in a minute, and if it keeps happening, see [If Kestrel refuses a sign-in](#if-kestrel-refuses-a-sign-in).
- **The editor says Access let you in but didn't say who you are.** Your login carried no email, which happens through a kind of policy the app doesn't accept, such as a device check. Sign out, and sign in through the policy you made above.

## If Kestrel refuses a sign-in

Cloudflare Access signs you in, and Kestrel then checks that sign-in itself. When Kestrel refuses it, the editor answers `401`, and the log says which check failed. This can happen long after setup, such as when a secret is stored again or the Access team is renamed.

1. In the Cloudflare dashboard, open your Worker's **Observability** tab, as in [Read the logs](verify.md#7-read-the-logs).

2. Filter on `event` equal to `auth.refused`, and read the newest line's `reason`:

    - `audience` means the sign-in was made for another application. Store `ACCESS_AUD` again, with this Access application's audience tag.
    - `signature` or `issuer` means the sign-in came from another Access team. Store `ACCESS_TEAM_DOMAIN` again, with your team's domain.
    - `expired` means the sign-in ran out. Sign in again.
    - `not_yet_valid` means the sign-in starts at a time still ahead of the app's clock, so the two clocks disagree. Try again in a minute.
    - `malformed` means what arrived wasn't a sign-in from Access, or was one the app couldn't read. Check that you opened the address the Access application covers.
    - `not_allowed` means the sign-in was good and `ACCESS_ALLOWED_EMAILS` left the address out. Check the list for a typo. The line doesn't name the address, which Cloudflare's own Access log has.
    - `unidentified` means Access let the sign-in through without an email or a service token. The editor says the same, and names the two kinds of policy Kestrel accepts. The line's `claims` lists what the sign-in did carry, by name.
    - `jwks_unreachable` means Kestrel couldn't fetch your Access team's signing keys, so it answered `503`, not `401`. Try again in a minute. If it keeps happening, `ACCESS_TEAM_DOMAIN` doesn't name your Access team, so store it again.

3. If the filter shows no line, the request reached Kestrel with no Access sign-in. Check that the Access application covers the address you opened.

[Connect the app to Access](#4-connect-the-app-to-access) shows where to find each value and how to store it. The line never holds the sign-in itself or a value from it. An `unidentified` line names what the sign-in carried, never the values.

## Allow someone else in

To let someone else into the editor, such as the publisher or a co-editor, add their email address to the policy from [Allow yourself in](#3-allow-yourself-in). If you set `ACCESS_ALLOWED_EMAILS`, run the command again and enter the whole list with their address added, since the new value replaces the old one.

If they don't have a Cloudflare account, add another way to sign in, such as a one-time code by email, under **Zero Trust → Integrations → Identity providers**.

## Let Claude Code sign in

If you're setting up with Claude Code, it can sign in to the instance as you now, with `npx kestrel login`. It can then check the rest of setup through the API, such as whether SES is connected or AWS has granted production access, instead of asking what a screen shows. Section 1 of [Allow Claude to connect](../guides/allow-claude.md) turns on what it needs, Managed OAuth on this application, and its Check it shows the sign-in working. This is optional, and can wait until the instance is live.

Next, [create an AWS account](aws-account.md).
