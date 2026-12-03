# Create an AWS account

Kestrel sends the newsletter's email through Amazon SES, which runs in an Amazon Web Services (AWS) account. This page assumes a brand-new account, made for the newsletter. If you'd rather use one you already have, skip to [Connect Amazon SES](ses.md).

If you plan to run multiple publications, you may want to consider setting up one account for each publication. With this setup, you can use [AWS Organizations](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_introduction.html) to keep the accounts under one bill. Multiple publications can be run through one account. However, they share its sandbox, sending quotas, and suppression list, and AWS can pause sending for the whole account if one publication's bounces or complaints run high.

In this guide, you choose the account's email address, sign up, and secure the account's root user. Then you set a monthly budget, so AWS emails you if the account ever costs more than you expect.

## Before you begin

- A phone number, and a credit or debit card for AWS's charges.
- Your domain's DNS on Cloudflare, if the account's email address will be forwarded with Cloudflare Email Routing.

## 1. Choose the account's email address

The address you sign up with belongs to the account's root user, the identity that owns the account and everything in it. You sign in as the root user with it, AWS contacts you there about the account, and it's how you recover the account. AWS recommends an address used for nothing else, which forwards to whoever looks after the account, as its [root user best practices](https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-best-practices.html) describe.

1. Choose an address named for its purpose, on your own domain, such as `aws@example.com`. Use one you'll keep, since recovering the account depends on it.

2. Make sure it receives mail before you sign up, since AWS emails it a code right away. If `example.com` is already on Cloudflare Email Routing, go to **Compute → Email Service → Email Routing**, and skip to step 4. If it receives mail at another mail host, create the address there, and skip to step 6. Email Routing, which the next steps use, replaces a domain's mail servers.

3. If `example.com` receives no mail yet, forward the address to your inbox with Cloudflare Email Routing. In the [Cloudflare dashboard](https://dash.cloudflare.com/), go to **Compute → Email Service → Email Routing**, select **Onboard Domain**, and choose `example.com`. Cloudflare adds the DNS records that deliver the domain's mail to it. Cloudflare's [Enable Email Routing](https://developers.cloudflare.com/email-routing/get-started/enable-email-routing/) shows each screen.

4. Under **Destination addresses**, add your inbox's address, unless it's already listed as verified. Cloudflare emails it a link. Open that email, and select **Verify email address**.

5. Select `example.com`, open its **Routing rules** tab, and select **Create routing rule**. For **Email pattern**, enter `aws`, with `example.com` beside it. Set **Action** to **Send to an email**, select your inbox as the **Destination**, and select **Save**.

6. Send an email to `aws@example.com` from another account. It arrives in your inbox.

## 2. Sign up

AWS may offer two ways to sign up. Choose **Sign up for AWS (advanced)**. The other way, **Sign up for AWS (new)**, makes an account with no root user, and chooses its region from your address. Its console differs from the one this guide describes. AWS's [Compare sign-up options](https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html) explains both.

1. Open [Sign up for AWS](https://signin.aws.amazon.com/signup?request_type=register). If it offers a choice, select **Sign up for AWS (advanced)**.

2. Enter the address from section 1 as the root user's email address, and an account name, such as your publication's name. Verify the address with the code AWS sends to it, and choose a password for the root user.

3. Choose the paid plan. The free plan closes the account automatically after six months, or sooner once its credits are used, unless you upgrade it before then. The paid plan gets the same sign-up credits, and keeps running once they're used. [AWS Free Tier plans](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html) describes both.

4. Enter your contact information and payment details, and confirm your phone number if AWS asks.

5. Choose the free Basic support plan. It's enough for everything the setup guide does. Asking AWS to let SES send to anyone is a form in the SES console, with no paid support plan needed.

6. Complete the sign-up. The console opens, signed in as the root user.

## 3. Secure the root user

The root user can do anything in the account, including close it, so it needs more than a password. AWS requires multi-factor authentication (MFA) for it, and asks you to set it up soon after your first sign-in.

1. In the console, select your account name at the top right, and then **Security credentials**.

2. Under **Multi-factor authentication (MFA)**, choose **Assign MFA device**. Enter a device name that says where the passkey is kept, such as `laptop-passkey`. Select **Passkey or Security Key**, and follow the prompts. A passkey on your computer or phone works.

3. **(Optional)** Assign a second device the same way, such as a passkey on your phone or a security key. Losing your only device locks you out of the root user, and AWS [recommends more than one](https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-best-practices.html).

4. Leave **Access keys** empty. A root user's key could do anything the root user can. [Connect Amazon SES](ses.md#5-create-the-apps-aws-key) makes a separate key that can only send email and read the account's sending status.

## 4. Set a budget alert

AWS charges for what you use, with no spending limit, so a mistake or a leaked key could run up a bill before you notice. A budget emails you as the month's costs near an amount you choose. SES charges for each email it sends, as [Amazon SES pricing](https://aws.amazon.com/ses/pricing/) lists.

1. In the console, open **Billing and Cost Management**, then **Budgets**, and choose **Create budget**.

2. Under **Use a template (simplified)**, select **Monthly cost budget**.

3. Enter a name, and an amount a little above what you expect to spend each month. At $0.10 per 1,000 emails, a weekly newsletter to 5,000 readers costs about $2 a month, so $5 suits a small list. Add the account's email address, or your own, as an email recipient. Choose **Create budget**.

4. AWS emails each recipient to verify it, and sends alerts only to a verified address. Open that email while you're signed in to the account, and verify the address within 12 hours, as [Budgets email recipients](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-email-recipients.html) describes.

## Check it

1. Sign out, and sign in again as the root user, with the address from section 1. After the password, AWS asks for your passkey or security key.

2. Select your account name at the top right, and then **Security credentials**. The MFA list shows your device, and **Access keys** lists none.

3. Under **Budgets**, your budget is listed, and its email recipient shows as **Active**.

    If it shows as **Pending**, select **Resend verification** on its row, and verify the address as section 4 describes.

Next, [connect Amazon SES](ses.md).
