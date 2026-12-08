# Use Kestrel as your website's mailing list

If your posts are read on a website you already have, Kestrel can run as the mailing list behind it. Your website keeps its content and carries the sign-up form. Kestrel holds your list, sends your email, and shows a reader only the few pages every email depends on.

In this guide, you point your publication at your website, put the sign-up form on your website, and send readers back to your website after they sign up. Optionally, you make your publication's home page the subscribe form alone. Then you subscribe once yourself, to see what a reader sees.

These steps start from a publication that is set up and sending, as [Publishing with Kestrel](README.md) describes.

## 1. Enter your website's address

Your public pages link to your website from their top corner. It's the way back to your website from every page Kestrel still shows a reader.

1. Open **Settings → Publication identity → Website**.

2. Enter your website's address, such as `https://example.com`.

3. Select **Save changes**.

4. Open your publication's subscribe page, such as `https://newsletter.example.com/subscribe`. Its top corner reads `example.com`, and the link leads to your website.

A post's own page doesn't carry the link, and it isn't part of your emails.

## 2. Put the form on your website

The form is HTML that you paste into a page of your website. It sends the reader's address to your publication, and Kestrel emails them a link to confirm.

1. Open **Settings → Ways to subscribe → Embed a form**.

2. Choose **Styled** for a form that looks like your subscribe page, or **Plain** for one that takes your website's own styles.

3. Select **Copy HTML**.

4. Paste the HTML into a page of your website, and publish the page.

5. Open that page. It shows the form, headed "Subscribe to" and your publication's name.

Pressing **Subscribe** takes a reader off your page, since the form submits to your publication. They land on Kestrel's "Check your inbox" page, or on a page of yours once you finish section 3.

This is the dashboard's **Share your subscribe link** step, done on your website. The step is never checked off, since Kestrel can't see where your form is.

## 3. Send readers back to your website

After a reader subscribes, Kestrel shows a page telling them to check their inbox. After they confirm, it shows a page saying they're subscribed. Pages of your own can take the place of either one, or both.

1. On your website, make a page that tells a reader to check their inbox for a link to confirm. Kestrel adds nothing about the reader to the address, so write it for everyone who gets it.

2. On your website, make a page that welcomes a reader who has confirmed.

3. Open **Settings → Ways to subscribe → Where readers land**.

4. Paste the first page's address under **After a reader subscribes**, and the second page's under **After a reader confirms**. Enter each whole address, starting with `https://`.

5. Select **Save**. The row then reads `example.com after signing up`.

[Send readers to pages on your website](share-your-subscribe-link.md#send-readers-to-pages-on-your-website) has the rules for these addresses.

This is what keeps signing up on your website. Leave a field empty, and readers see Kestrel's page for that step, under your publication's name, with your website in the corner as the way back.

## 4. (Optional) Make your home page the subscribe form

Some readers will visit your publication's own address, such as `https://newsletter.example.com`, from your publication's name at the top of a post, or by trimming a longer address. Once you've sent a post, the home page there lists your latest posts, which reads as a second website beside yours. With the list turned off, it's a simple sign-up form.

1. Open **Settings → Reader pages**.

2. Turn off **Show latest posts on the home page**. It saves at once, and the preview below shows your home page as the subscribe form alone.

3. Open your publication's home page. It shows the form and lists no posts.

Only the home page changes. Each public post keeps its address, and your archive still lists them, so a reader who looks for the archive finds it.

**To keep a post off the archive as well, send it as email only.** Uncheck **Include in archive** when you schedule or send it, as [Post settings](write-a-post.md#post-settings) describes. The post is mailed as usual and stays off your archive and home page. Its **View in browser** link still works for anyone who has the email. A publication that sends every post this way shows readers nothing at its own address but the form.

Skip this section if you want your publication's address to show your posts. Your home page and archive then carry a **Subscribe** button, with your website in the far corner.

## Check it

Subscribe once yourself, from your website, to see each page a reader sees.

1. On your website, enter an address of yours that isn't on your list yet in the form, and press **Subscribe**. You land on Kestrel's "Check your inbox" page, or on your own if you set one in section 3.

    If the page says the newsletter isn't taking subscribers yet, [Share your subscribe link](share-your-subscribe-link.md) says what opens signups.

2. Open the confirmation email, and follow its link in the browser you subscribed from. You land on Kestrel's "You're subscribed" page, or on your welcome page.

3. Open **Subscribers**. Your address is listed as **Confirmed**.

4. Open **Settings → Reader pages**. Each page your website replaces is marked **your website**, and the preview shows every other page a reader can land on.

A reader who opens the link anywhere else, such as their mail app or another device, gets Kestrel's "Finish subscribing" page first. Pressing **Confirm subscription** there leads to the same page as step 2. [How a reader joins](share-your-subscribe-link.md#how-a-reader-joins) says why.

## What stays Kestrel's

Some pages are always Kestrel's, whatever you set. Each is one a reader reaches from an email, or one that says a step didn't work. Once you've entered your website's address, each links your website from its corner, except the post's own page.

- **"Finish subscribing".** The **Confirm subscription** button is what confirms the reader, so it has to be Kestrel's. Mail scanners open links before people do, and only a press of the button counts.
- **A link that has expired or isn't valid, and something typed that isn't an email address.** Your pages from section 3 say the step worked, and these didn't. An expired link gets a page that offers a fresh one. A mistyped entry gets Kestrel's subscribe form again, headed "That doesn't look like an email". Every real email address gets the same answer, so where a reader lands says nothing about who is on your list.
- **Signups that aren't open or are paused.** Kestrel answers a form with a page saying so, and saves nothing. The dashboard says what to fix.
- **The unsubscribe pages.** Every email's **Unsubscribe** link leads to Kestrel, which holds your list and the record of who asked to leave. It has to work for every email you ever sent, whatever becomes of your website.
- **View in browser.** Every email links the post as it was sent, at your publication's address. That copy is Kestrel's record of the send.
