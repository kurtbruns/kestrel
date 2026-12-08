# Use Kestrel as your website's mailing list

If your posts are read on a website you already have, Kestrel can run as the mailing list behind it. Your website keeps its content and carries the sign-up form. Kestrel holds your list, sends your email, and shows a reader only the few pages every email depends on. The setup is three settings and a form pasted into your website, with one optional step.

**Start from a publication that already works.** These steps change what readers see, not how you send. [Publishing with Kestrel](README.md) lists the setup steps that come first.

## 1. Enter your website's address

Under **Settings → Publication identity → Website**, enter your website's address, such as `https://example.com`, and choose **Save changes**.

Your public pages then link to your website from their top corner, by its address, `example.com`. It's the way back to your website from every page Kestrel still shows a reader. A post's own page doesn't carry it, and it isn't part of your emails.

## 2. Make your home page the subscribe form

Turn off **Show latest posts on the home page** under **Settings → Reader pages**. It takes effect at once.

Your newsletter's home page, such as `https://newsletter.example.com`, is then the subscribe form alone, so it doesn't read as a second front page beside your website's. Only the home page changes: each public post keeps its address, and your archive still lists them. To keep a post off the archive too, uncheck **Include in archive** when you send it ([Post settings](write-a-post.md#post-settings)).

## 3. Put the form on your website

Open **Settings → Ways to subscribe → Embed a form**, choose **Copy HTML**, and paste it into a page of your website. **Styled** looks like your subscribe page, and **Plain** takes your website's own styles.

The form sends the reader's address to your newsletter, so pressing **Subscribe** takes them off your page. They land on Kestrel's "Check your inbox" page, or on a page of yours once you do step 4. A reader joins only once they confirm by email, as [How a reader joins](share-your-subscribe-link.md#how-a-reader-joins) describes.

This is the dashboard's **Share your subscribe link** step done on your website. The step is never checked off, since Kestrel can't see where your form is.

## 4. (Optional) Send readers back to your website

Make two pages on your website: one that tells a reader to check their inbox, and one that welcomes them. Then open **Settings → Ways to subscribe → Where readers land**, paste the first page's address under **After a reader subscribes** and the second under **After a reader confirms**, and choose **Save**. Either one works alone. [Send readers to pages on your website](share-your-subscribe-link.md#send-readers-to-pages-on-your-website) has the rules for the addresses.

Kestrel adds nothing about the reader to either address, so write the first page for everyone who gets it: "Check your inbox for a link to confirm."

**Skip this step and the setup is still complete.** Readers then see Kestrel's "Check your inbox" and "You're subscribed" pages, under your publication's name, with your website in the corner as the way back.

## 5. Subscribe yourself from your website

Enter an address of yours in the form on your website, open the confirmation email, and follow its link. You then appear under **Subscribers** as **Confirmed**. If the form's page says the newsletter isn't taking subscribers yet, [Share your subscribe link](share-your-subscribe-link.md) says what opens signups.

Here is what you, and every reader, should see:

| When a reader | They see |
| --- | --- |
| Presses **Subscribe** on your website | Kestrel's "Check your inbox" page, or your page from step 4 |
| Opens the confirmation link in the browser they subscribed from | Kestrel's "You're subscribed" page, or your welcome page from step 4 |
| Opens the link anywhere else, such as their mail app or another device | Kestrel's "Finish subscribing" page. Pressing **Confirm subscription** leads to the same page as the row above |

Open the link on another device once, to see the third row. **Settings → Reader pages** shows every one of these pages without walking through the steps, and marks the ones your website replaces.

## What stays Kestrel's

Some pages are always Kestrel's, whatever you set. Each is one a reader reaches from an email, or one that says a step didn't work. With step 1 done, each links your website from its corner, except the post's own page.

- **"Finish subscribing".** The **Confirm subscription** button is what confirms the reader, so it has to be Kestrel's. Mail scanners open links before people do, and only a press of the button counts.
- **A link that has expired or isn't valid, and something typed that isn't an email address.** Your pages from step 4 say the step worked, and these didn't. An expired link gets a page that offers a fresh one. A mistyped entry gets Kestrel's subscribe form again, headed "That doesn't look like an email". Every real email address gets the same answer, so where a reader lands says nothing about who is on your list.
- **Signups that aren't open or are paused.** Kestrel answers a form with a page saying so, and saves nothing. The dashboard says what to fix.
- **The unsubscribe pages.** Every email's **Unsubscribe** link leads to Kestrel, which holds your list and the record of who asked to leave. It has to work for every email you ever sent, whatever becomes of your website.
- **View in browser.** Every email links the post as it was sent, at your newsletter's address. That copy is Kestrel's record of the send, so the link works for as long as your publication does.

## If your posts stay on Kestrel

A publication that has a website but keeps its posts on Kestrel needs only step 1. Leave **Show latest posts on the home page** on, and your home page and archive carry a **Subscribe** button with your website in the far corner. Steps 3 and 4 still work if you also want a form on your website.
