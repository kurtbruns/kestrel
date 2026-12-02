# Verify it works

This page checks your instance end to end with real email, while the list is empty and every email goes only to you. You confirm that inboxes trust your mail, that posts look right in a mail client, and that bounces, complaints, and unsubscribes reach the app.

You can do all of this while SES is still in the sandbox, since every email goes to the addresses you verified in [Connect Amazon SES](ses.md#3-verify-your-test-addresses) or to SES's test addresses.

In this guide, you send yourself a test email, reply to it, and check that it passes authentication. You check that notifications arrive, send a real post to yourself as a subscriber, and unsubscribe. Finally, you check that bounces and complaints reach the app, read the app's logs, and clean up the test subscribers.

## Before you begin

- The two addresses you verified in SES in [Connect Amazon SES](ses.md#3-verify-your-test-addresses). Some steps use both.
- The publication's time zone, set in the editor under **Settings → Time zone**. Nothing can be scheduled until it's set, and [Set the time zone](../publishing/name-your-publication.md#set-the-time-zone) says which to choose. The publisher can change it later.
- A Gmail address, or another mail client that shows a message's original source and an **Unsubscribe** button.

## 1. Send yourself a test email

A test email goes through the same code as a real send. If the test looks right, the real send looks the same.

1. In the editor at `https://newsletter.example.com/dashboard/`, create a post with a subject, a short body, and an image.

2. Select **Send test email**, enter your address, and send it. If SES refuses it, the test's line says why and what fixes it.

3. Open the email. It arrives in your inbox, not in spam, the image loads, and the subject reads as you wrote it. Gmail may file it under its **Promotions** tab, which counts as the inbox. Its links work, but a test email unsubscribes no one; section 5 unsubscribes for real.

4. In **Settings → Email provider**, check when SES last reported back. Within a few minutes it shows a time after the test you just sent, which proves SES's reports reach the app. The amber warning that reports aren't arriving shows only an hour after an email, so its absence proves nothing yet. If no newer report comes, check [Send bounces and complaints to the app](ses.md#4-send-bounces-and-complaints-to-the-app) and [Subscribe the app to the topic](ses.md#7-subscribe-the-app-to-the-topic).

5. Send a test email to your second address, not the publisher's inbox, and reply to it from there, as a reader would. The reply arrives in the publisher's inbox, the one you chose in [Connect Amazon SES](ses.md#8-receive-replies-at-your-from-address), or in your From address's own mailbox if you skipped forwarding. If it bounces, check the routing rule and the destination address there.

## 2. Check that it passes authentication

Inboxes trust mail that passes DKIM and DMARC for the domain it's from. Passing both is the best single sign that your mail reaches the inbox.

1. Open the test email's original source. In Gmail, open the message's menu and select **Show original**.

2. Find the `Authentication-Results` header. It shows:

    - `dkim=pass` for `send.example.com`
    - `dmarc=pass` for `send.example.com`
    - `spf=pass`, for a hostname under `send.example.com`

    If SPF passes for `amazonses.com` instead, SES couldn't read your custom MAIL FROM domain's MX record, and used its own. DMARC still passes, but check the MAIL FROM records from [Connect Amazon SES](ses.md#1-verify-your-sending-hostname).

If a check fails, compare your DNS records with the ones in [Connect Amazon SES](ses.md#1-verify-your-sending-hostname). [Sending-domain DNS](../reference/sending-domain-dns.md#verify-alignment) explains each result.

## 3. Check that notifications arrive

Kestrel emails each notifications address when a send finishes, and right away when one runs into a problem. Check that they reach you, using one of the addresses you verified in SES. While SES is in the sandbox, every notifications address has to be verified there too. If you're setting Kestrel up for someone else, you can add their address beside yours later.

1. In the editor, open **Settings → Notifications**, type that address under **Send notifications to**, and select **Add inbox**. It saves right away.

2. Select **Send a test notification**. It arrives at that address, from `Kestrel` until the publication has a name, and then from the publication's name followed by `via Kestrel`. If it doesn't arrive, **Last notification**, on the same page, says what happened.

Notifications travel through SES like the newsletter, so they can't tell anyone when SES refuses the account. [Set up alerts](../guides/alerts.md) covers that.

The publisher sets their own address in [Get notified](../publishing/get-notified.md).

## 4. Send a real post to yourself

This is a real send, to a list of one. It proves the whole path: subscribing, confirming, scheduling, and sending.

1. Open `https://newsletter.example.com/subscribe`, and subscribe with your second address. If AWS has already granted production access, you can use an address you own that isn't verified in SES instead. The sandbox couldn't mail it, so its arrival proves the grant too.

2. Open the confirmation email, and follow its link. In the browser you subscribed from, the link confirms you at once. Anywhere else, such as your mail app's own browser, it opens a page headed "Finish subscribing": select **Confirm subscription** there. In the editor, **Subscribers** shows the address as **Confirmed**.

3. Open the post, select **Schedule**, and then **Send now**.

4. In the **Send now?** dialog, uncheck **Include in archive**, and select **Send now**. The post goes out as email only, so it doesn't become the publication's first archived post. The dashboard keeps its **Finish setting up** steps for the publisher. Every send waits at least five minutes before it goes out, so you can cancel a mistake.

5. Cancel the send, to see that canceling stops it. Then select **Schedule** and **Send now** again, uncheck **Include in archive** as before, and let it go.

6. When the send finishes, the post arrives at the address you subscribed. A notification arrives at your first, with the subject `Sent:` and the post's title.

If the send shows in red under **Sent**, its line names the fix. Once that's fixed, the send resumes on its own.

## 5. Unsubscribe

Every email carries an unsubscribe link, and a header that lets mail clients show their own **Unsubscribe** button. The button works in one step, and the link asks you to confirm first. Neither needs a login.

1. Open the post from section 4 in your mail client. It shows an **Unsubscribe** button next to the sender. If your client shows none, use the **Unsubscribe** link in the email's footer, which asks you to confirm on a page.

2. Select it. In the editor, **Subscribers** shows the address as **Unsubscribed**, and later sends leave it out.

## 6. Check that bounces and complaints come back

When an address bounces or marks your mail as spam, SES tells the app through SNS. The app then stops mailing that address: a bounce suppresses it, and a complaint unsubscribes it. SES has test addresses that act out each case without reaching a real person, and the sandbox lets you mail them.

1. Open `https://newsletter.example.com/subscribe`, and subscribe each test address:

    - `bounce@simulator.amazonses.com`, which bounces
    - `complaint@simulator.amazonses.com`, which marks your mail as spam

    Each one gets a confirmation email, which bounces or is marked as spam.

2. In the editor, **Subscribers** lists the bounce address as **Pending** with a **bounced** flag, and the complaint address as **Unsubscribed**. Open its row: its page says it left by a complaint. The app mails neither again.

If the bounce address has no flag, or the complaint address is still pending, SES's events aren't reaching the app, and **Settings → Email provider** warns of it an hour after the confirmations went. Check the configuration set in [Send bounces and complaints to the app](ses.md#4-send-bounces-and-complaints-to-the-app), and the subscription in [Subscribe the app to the topic](ses.md#7-subscribe-the-app-to-the-topic).

## 7. Read the logs

The app writes a log line for each thing it does, and Cloudflare keeps them for a few days, depending on your plan. They're the one record of what the app did and when, the once-a-minute schedule that sends posts included, so it's worth knowing where to look before you need it. Each of the app's lines shows its event's name under **Message**, such as `sweep.tick`. Every minute also has a line reading `* * * * *`, Cloudflare's own for the schedule that runs `sweep.tick`.

1. In the Cloudflare dashboard, go to **Workers & Pages**, and select your Worker, the `name` in the `production` block of `wrangler.jsonc`. Select **Observability**.

2. Find the post you sent yourself in section 4. Search for it in either of two ways:

    - In **Search with query language...**, enter `event = "send.completed"`, and press Enter.
    - Open the **Query Builder** with the button at the left of the search box. Under **Filters**, add `event` equals `send.completed`, and select **Run Query**.

    The send is listed, with its `sendId`. If nothing is listed, choose a time range that covers the send, and search again.

3. Search the same way for `level` equal to `error`. A healthy instance shows nothing, and this is the first place to look when something seems wrong.

A long time range may show only a sample, so narrow it when you follow one send by its `sendId`. Cloudflare's [Query Builder](https://developers.cloudflare.com/workers/observability/query-builder/) describes the rest of the screen.

## 8. Clean up the test subscribers

The checks leave test addresses on the list. Erase them, so the publisher starts with only real readers.

1. In the editor, open **Subscribers**.

2. Erase `bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com`. Open each one's menu (⋯), and select **Erase**.

3. Erase the address you subscribed in section 4 too, if it won't be a reader.

Erasing keeps only the address, so it's never mailed again, but the person can subscribe again through the subscribe page. Erasing your own address doesn't lock you out.

When every section gives the result it describes and AWS grants production access, your instance is ready to go live.

Next, [go live](go-live.md).
