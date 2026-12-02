# As your list grows

A new instance runs on Cloudflare's free Workers plan with your starting Amazon SES limits. Workers Free suits a list of up to about 1,000 subscribers. Past about 5,000, one send can use up the day's database writes and stop the newsletter until midnight UTC. As the list grows, two limits start to matter: how fast a send goes out, and how many database writes the free plan allows a day.

In this guide, you raise your SES limits, which helps on either plan, and upgrade to Workers Paid, which a larger list needs. You see how long a send takes after each, and what SES's Virtual Deliverability Manager adds.

## 1. Raise your SES limits

SES caps how many emails your account sends a day, and how many a second. A send that hits the daily quota waits, emails you, and resumes on its own once the quota frees up. Raising your maximum send rate to 50 a second costs nothing, and it makes every send faster.

1. Ask AWS for a higher daily quota and a maximum send rate of 50, as AWS's [Increasing your Amazon SES sending quotas](https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas-request-increase.html) describes.

2. When AWS grants it, the app takes the new rate from your account within about ten minutes, and **Settings → Email provider** shows it under **Send rate**. If `SES_MAX_SEND_RATE` is set in `wrangler.jsonc`, the app keeps to the lower of the two, so remove it or raise it to match, then deploy, as [Configuration](../reference/configuration.md#vars) describes.

## 2. Upgrade to Workers Paid

Cloudflare's $5 Workers Paid plan helps in two ways, at any size of list.

- **Faster sends.** On the free plan, Cloudflare caps how much one minute's work can do. A send then uses your SES rate for only a few seconds of each minute: about 56 emails a minute at a rate of 14. On Workers Paid, a send uses about 50 seconds of each minute, about 700 emails a minute at the same rate. If sends feel slow, upgrading speeds them up more than raising your SES rate does. [How long a send takes](#how-long-a-send-takes) compares them.
- **No daily limit on database writes.** On the free plan, [D1](https://developers.cloudflare.com/d1/platform/pricing/) allows 100,000 written rows a day, reset at midnight UTC. A send writes about 14 rows a recipient, receipts included, and an import about 7 for each new subscriber. So at 1,000 subscribers, an import of the whole list and two sends on one day use about a third of the day. Once the day's rows are spent, the whole app stops until midnight UTC, the SES webhook with it. That day's bounces and complaints are lost, and suppress or unsubscribe no one.

    It's recommended to upgrade from about 1,000 subscribers. Past that, the Dashboard and the Subscribers screen say so, and so does an import that would take the list past it. Past about 5,000, a send that could use up the day on its own also warns before it's scheduled. The app doesn't count the day's writes, so between the two, two large sends or several imports and a send on one UTC day can still use it up without a warning at that moment.

1. Upgrade your Cloudflare account to the $5 [Workers Paid plan](https://developers.cloudflare.com/workers/platform/pricing/), which has no daily limit on writes.

2. In `wrangler.jsonc`, add `"SUBREQUEST_BUDGET": "10000"` to the `production` block's `vars`. It tells the app it's on Workers Paid, so each minute sends far more. [Configuration](../reference/configuration.md#vars) describes `SUBREQUEST_BUDGET`.

3. Commit the change, and push it:

    ```bash
    git commit -am "Run on Workers Paid"
    git push
    ```

4. Deploy:

    ```bash
    npx wrangler deploy --env production
    ```

Over years, one more limit can matter: on the free plan, one [D1 database](https://developers.cloudflare.com/d1/platform/limits/) holds at most 500 MB, and every send keeps a row for each recipient in its record. Workers Paid raises it to 10 GB.

## 3. Consider Virtual Deliverability Manager

[Connect Amazon SES](../get-started/ses.md#1-verify-your-sending-hostname) leaves SES's Virtual Deliverability Manager off. Kestrel already records each delivery, bounce, and complaint, and **Settings → Email provider** says when email stops getting out.

The manager adds what Kestrel doesn't show: delivery, bounce, and complaint rates for each inbox provider, such as Outlook, and advice on your DNS and sending. So when bounces or complaints rise, it can show which inbox provider they come from. Neither it nor Kestrel shows whether mail lands in the inbox or in spam.

To turn it on, open the [SES console](https://console.aws.amazon.com/ses/) in the region the app sends from:

1. Open **Pricing plan** in the menu, and choose **Essentials**, which includes the manager for $0.16 per 1,000 emails. À la carte with the manager added costs more, as [Amazon SES pricing](https://aws.amazon.com/ses/pricing/) lists.

2. Open **Virtual Deliverability Manager** in the menu, and turn it on. Leave engagement tracking off, since it changes every email after the publisher has tested it.

## How long a send takes

| Setup | 1,000 subscribers | 5,000 subscribers | 10,000 subscribers |
| --- | --- | --- | --- |
| Free plan, a starting SES rate of 14 | about 18 minutes | about 1.5 hours | over the free plan's daily writes |
| Free plan, SES rate raised to 50 | about 5 minutes | about 25 minutes | over the free plan's daily writes |
| Workers Paid, SES rate of 14 | about 2 minutes | about 7 minutes | about 15 minutes |
| Workers Paid, SES rate of 50 | under a minute | about 2 minutes | about 4 minutes |

## Check it

1. **Settings → Email provider** shows your new maximum send rate under **Send rate**, "from your SES account".

2. On Workers Paid, the import screen under **Subscribers → Import** reads "CSV or .txt, up to 10,000 rows."
