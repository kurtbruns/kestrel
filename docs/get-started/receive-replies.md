# Receive replies

Replies to a post go to your From address, `newsletter@send.example.com`, which has no inbox yet, so they bounce. The reader is told your domain couldn't be found. Kestrel never sees a reply, so nothing tells the publisher.

In this guide, you forward the From address to the publisher's inbox with Cloudflare Email Routing, and check that a reply arrives. Forwarding only receives mail, so it doesn't change how SES sends. You can do this while AWS reviews your [production access](production-access.md) request.

## Before you begin

- The publisher's inbox, for readers' replies.

## 1. Forward your From address

1. Check that your From address has no inbox yet. This prints nothing:

    ```bash
    dig +short MX send.example.com
    ```

    If it lists mail servers, `send.example.com` already receives mail elsewhere, and Email Routing would replace those servers. Check that your mail host has a mailbox for `newsletter@send.example.com`, and skip the rest of this page.

2. In the [Cloudflare dashboard](https://dash.cloudflare.com/), go to **Compute → Email Service → Email Routing**.

3. Add `send.example.com` to Email Routing: select `example.com`, then **Settings**, and add `send` under **Subdomains**.

4. Cloudflare adds MX and SPF records for `send.example.com`, and locks them. The subdomain's row shows **Enabled**, with its DNS records **Locked**. Its SPF record is for forwarding: SES's mail passes SPF at `bounce.send.example.com`, from [Connect Amazon SES](ses.md#1-set-up-ses).

5. Under **Destination addresses**, add the publisher's inbox. Open the email Cloudflare sends to it, and select **Verify email address**. If it isn't your inbox, ask the publisher to do this step.

6. Open `example.com`'s **Routing rules** tab, and select **Create routing rule**. For **Email pattern**, enter `newsletter`, the part of your From address before the `@`. The domain menu beside it starts on `example.com`, so change it to `send.example.com`. Set **Action** to **Send to an email**, select the publisher's inbox as the **Destination**, and save.

## 2. Forward your DMARC reports (optional)

If you collect DMARC reports, and the address in your DMARC record from [Connect Amazon SES](ses.md#2-publish-the-dns-records) doesn't receive mail, forward them too.

1. Add a routing rule that forwards `dmarc` to the publisher's inbox, or yours, the same way as section 1, step 6.

2. Change the DMARC record's `rua` to `mailto:dmarc@send.example.com`.

3. A day or two after your next email goes out, check that reports arrive. They come about once a day from each inbox provider that received your mail. Email Routing's **Activity log** shows each forward's status.

## Check it

1. Check that your From address receives mail. This now lists Cloudflare's three `route` mail servers:

    ```bash
    dig +short MX send.example.com
    ```

2. Send an email to `newsletter@send.example.com` from an address whose mail doesn't go through the publisher's inbox. Gmail, for one, hides a forwarded copy of mail you sent yourself. In Email Routing's **Activity log**, the email shows as **Forwarded**.

    If it bounces saying the domain couldn't be found, the sender's provider is still remembering that `send.example.com` had no mail servers. That happens after an email to it before this page, and lasts up to 30 minutes on Cloudflare's DNS. Wait, and send it again.

Out-of-office and other automatic replies reach the publisher's inbox too. Bounces don't: they go to SES, which reports them to the app. The publisher answers from their own inbox, not from `newsletter@send.example.com`. To answer from the newsletter's address instead, give it a mailbox at a mail host such as [Fastmail](https://www.fastmail.help/hc/en-us/articles/360060591133) or [Google Workspace](https://support.google.com/a/answer/140034), in place of forwarding.

Next, [verify it works](verify.md).
