# Request production access

Once Amazon SES is connected, request production access to start sending email to subscribers. AWS answers some requests at once, and reviews the rest by hand, where its first answer can take up to 96 hours. Its reviewer looks for what's now in place: a website that says what the newsletter is, a subscribe form that confirms each signup by email, and bounces and complaints that reach the app.

In this guide, you name the publication, submit the request, and answer any questions AWS asks. Then, once AWS answers, you check that it granted access.

## Before you begin

- Amazon SES connected, from [Connect Amazon SES](ses.md).
- The publication's name and tagline, from the publisher.

## 1. Name the publication

AWS may visit the publication's website to review the request. On a new instance with no posts, the tagline is the only line on the home page that says what the newsletter is about.

1. In the editor, open **Settings → Publication identity**, and enter the name and tagline. Both can change later.

2. If the newsletter will mainly sell something, add a mailing address there too, with **Add a mailing address**. [When to provide a mailing address](../publishing/name-your-publication.md#when-to-provide-a-mailing-address) explains when US law asks for one.

3. Open `https://newsletter.example.com/` in a browser. The home page shows the tagline, and a subscribe form.

## 2. Submit the request

AWS grants production access one region at a time, so request it for the region the app sends from.

1. In the [SES console](https://console.aws.amazon.com/ses/), choose the region the app sends from, the one in `AWS_REGION`. Open the **Account dashboard**, select **View Get set up page**, and then **Request production access**.

2. Fill in the request:

    - **Mail type:** Marketing
    - **Website URL:** `https://newsletter.example.com/`

    Leave the other fields as they are.

3. Check the acknowledgement, and select **Submit request**. AWS Support answers by email.

4. Within about ten minutes, the editor's **Settings → Email provider** says AWS is reviewing your request for production access, and later whether AWS has granted it.

Most often, within seconds of the request, AWS sends an automated email asking for more information, in a support case. The SES console then shows **More information needed**, and the editor says AWS hasn't granted production access yet and has replied in AWS Support, with the case number. That's expected, and not a refusal: answer it as the next section describes.

AWS may grant the request as soon as it's submitted, with no questions. If its answer says production access is granted, skip to [Check that AWS granted it](#4-check-that-aws-granted-it).

## 3. Answer AWS's questions

AWS usually asks how you collect addresses and handle bounces before it decides. A newsletter may be asked for more detail again, or turned down the first time, sometimes without a reason. A reply that explains how the list is built usually gets further than a new request. Reply in the support case, whichever it is, or open a new request from the **Account dashboard**. The editor reads the same until AWS grants access, since AWS's account reports a request for more information and a refusal alike.

In the sandbox, the subscribe form's confirmation email reaches only addresses verified in SES. If AWS's reviewer tries the form, say that this is why no confirmation arrives. In your reply, cover:

- That signups use double opt-in: each subscriber confirms by email before joining the list.
- That every post offers one-click unsubscribe.
- That bounces and complaints reach the app, and it stops mailing those addresses automatically. [Verify it works](verify.md#6-check-that-bounces-and-complaints-come-back) shows it working.
- That the publication's website shows what the newsletter is, and how readers subscribe.
- That an imported list was gathered with opt-in on the previous service.
- How many subscribers the newsletter expects, and how often it sends.
- A sample email. Send yourself a test of a post, as [Verify it works](verify.md#1-send-yourself-a-test-email) shows, and attach it to your reply or paste its text.

## 4. Check that AWS granted it

Until AWS grants production access, SES sends only to your verified addresses, so check it before you go live.

1. In the editor, open **Settings → Email provider**. Its **Production access** row reads **Production**. From the API, `npx kestrel api GET /api/provider` shows `state` as `production`.

2. If it reads **Sandbox** after AWS has said access is granted, look again in ten minutes. The app reads the account about that often, and nothing you do in the editor makes it read sooner.

3. If it still reads **Sandbox**, AWS hasn't granted access yet. If it also says AWS has replied, with a case number, answer in that case, as section 3 describes. Meanwhile, continue with [Receive replies](receive-replies.md) and [Verify it works](verify.md), which runs in the sandbox. Come back to this section when AWS answers.

4. If it says Kestrel's AWS key needs permission to read your account, select **Add the permission** and follow the step it opens. The app checks again within an hour.

5. If it reads just "Amazon SES", with nothing under it, the app hasn't heard from SES yet. Look again in ten minutes. If it still reads that way, the app's logs say why, in their `provider.account_checked` line, as [Read the logs](verify.md#7-read-the-logs) describes.

Next, [receive replies](receive-replies.md).
