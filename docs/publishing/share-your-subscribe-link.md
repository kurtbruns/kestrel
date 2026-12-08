# Share your subscribe link

Your publication's subscribe page is at `/subscribe` on your publication's address, such as `https://newsletter.example.com/subscribe`. Copy it from the dashboard's checklist or **Settings → Ways to subscribe**, and share it wherever your readers are. A reader joins only once they confirm by email. The dashboard's **Share your subscribe link** step is never checked off, since Kestrel can't see where you share it.

**Signups open only once email is working.** Until an email provider is connected and has sent an email, such as a test from **Template → Send test email**, the page says the newsletter isn't taking subscribers yet. If your provider starts refusing your email, the page says signups are paused, and the dashboard says what to fix. Either way every visitor gets the same page and nothing is saved. You can share the link anyway, and it opens once email works ([Connect Amazon SES](../get-started/ses.md)).

**On Amazon SES, share it once AWS grants production access.** Until then, SES mails only addresses verified in it, so a reader who signs up never gets their confirmation email. The dashboard's checklist and an empty **Subscribers** list say so, and link [Request production access](../get-started/production-access.md). Importing your list is safe meanwhile, since an import sends no email.

## How a reader joins

A reader enters their address, gets a confirmation email, and opens its link. In the browser they subscribed from, that confirms them at once. Anywhere else, such as another device or their mail app's own browser, the link opens a page headed "Finish subscribing", and they press **Confirm subscription**. Only then do they receive your posts. Opening the link anywhere but the browser that subscribed records nothing, since mail scanners open links before a person does. Kestrel knows that browser by a cookie the subscribe form sets just for this, which lasts no longer than a link would. This double opt-in is your record that each reader asked for your newsletter. To see it as a reader does, subscribe with a personal address and confirm: you appear under **Subscribers** as **Confirmed**.

Every address gets the same answer, so the form never reveals who subscribes. Behind it, Kestrel sends a confirmation only when one is due:

- **Already subscribed, bounced, or blocked:** no email goes out.
- **Waiting to confirm:** at most one confirmation every 15 minutes, however often the form is submitted. A link works for 7 days, and an expired one offers a fresh link.
- **Unsubscribed earlier, for any reason, a complaint or an erasure included:** they get a confirmation, and confirming puts them back on your list. This form is the only way back for someone who complained or was erased.

## The confirmation email

Change its subject, message, button label, and reassurance line under **Settings → Confirmation email**. Kestrel adds your name, your logo, and the confirm link itself, so no edit can leave them out. The confirmation isn't a post, so it doesn't use your email template.

## Put the form on your own site

**Settings → Ways to subscribe → Embed a form** gives you HTML to paste into any page you control. **Styled** looks like your subscribe page, and **Plain** takes your site's own styles. A reader who submits it confirms by email, as on the subscribe page.

**If your posts are read on your own website, make your home page the subscribe form.** Your publication's home page lists your latest posts once you've sent one. To have it show the subscribe form alone, turn off **Show latest posts on the home page** under **Settings → Reader pages**. It takes effect at once. Only the home page changes: each public post keeps its address, and your archive still lists them. Turn it back on and the posts return. [Use Kestrel as your website's mailing list](your-websites-mailing-list.md) walks through that whole setup.

**Settings → Reader pages** shows every page a reader can land on, at desktop and phone widths, without walking through the steps. You can also limit how often anyone submits the form, which slows down abuse ([Rate-limit the subscribe form](../guides/rate-limit.md)).

## Send readers to pages on your website

After a reader subscribes, Kestrel shows a page telling them to check their inbox, and after they confirm, a page saying they're subscribed. To show pages on your website instead, open **Settings → Ways to subscribe → Where readers land**, paste a page's address under **After a reader subscribes**, **After a reader confirms**, or both, and choose **Save**. Leave a field empty to keep Kestrel's page.

- Enter the whole address, starting with `https://`.
- The page has to be on your website, not at your newsletter's own address. An address there is refused, since Kestrel's pages are already what readers get.
- Kestrel adds nothing about the reader to the address, so your page can't greet them by email. Write the first page for everyone who gets it: "Check your inbox for a link to confirm."
- Only a signup that went through and a confirmation that worked are sent on. A mistyped address or an expired link still gets Kestrel's page.

Try it once yourself after saving: subscribe with an address of yours and follow the link.
