# Edit your email template

You write each post in Markdown, and the template is the HTML frame it's sent in, like a layout in a static site generator. `{{ .Post.Body }}` marks where your post goes, and the rest is plain HTML around it. The built-in template works as it comes, so changing it is optional.

To change it, choose **Template** in the sidebar, edit the HTML, and choose **Save changes**. **Start from example** offers three starting points. **Signed** ends each post with your logo, name, and tagline, **Plain** has just your post and the footer links, and **Bare bones** is your post as a plain email, with no fonts, colors, or rules of its own.

## The built-in template or your own

Until you save a change, you use Kestrel's built-in template, and each new release of Kestrel can improve it, so your emails get those changes when your instance is upgraded. Once you save a change, the template is your own: upgrades leave it as you wrote it, and only you change it. The line above the editor says which you have.

To go back, choose **Reset to built-in**, then **Save changes**. Your emails use the built-in template again, and get its improvements from then on. Saving the built-in template's text unchanged does the same. Posts already scheduled keep the email they were made with until a change re-makes it, as below.

## What every template needs

Kestrel won't save a template without `{{ .Post.Body }}` and `{{ .Email.UnsubscribeURL }}`. Every email has to carry the post and a way to leave. The two **Required** pills above the editor turn green or red as your template gains or loses them.

Wrap a part in `{{ if .IsEmail }}` and `{{ end }}` to keep it off each post's public page. The starting templates do this with the unsubscribe link, the View in browser link, and the mailing address.

A region is a marked part, not a general `if`: `.IsEmail` is its only condition, there's no `else`, and regions don't nest. Kestrel won't save a template with a region left open, an `{{ end }}` with nothing to close, another condition, or `{{ .Post.Body }}` inside a region, which would leave the post's page empty. Keep each region's two tags inside the same element, outside any attribute, and not loose between a table's rows or cells, where the browser would move what's inside. A template that breaks that rule saves, but every email shows the built-in template instead until it's fixed, and the preview and a test say so. An unsubscribe link inside a region is fine, since every email still carries it.

## Styling

Put your CSS in a `<style>` block in the template. Kestrel copies its rules onto each element when it makes the email, since most mail clients drop a `<style>` block, and keeps `@media` rules, such as a dark-mode palette, in the block. The starting templates style the headings, links, and quotes a post's Markdown makes, and set a quote off with a grey bar on its left. To match them in a template of your own, copy those rules from **Start from example**. A `<link rel="stylesheet">` is left out of the email, and the template saves with a warning saying so: most mail clients wouldn't load it either.

## Fonts

Name only fonts your readers already have, and end the list with a generic family, as the starting templates do with `Georgia, 'Times New Roman', serif`. Most mail clients ignore web fonts, and your posts' public pages refuse them, so a font your template downloads shows nowhere: readers see the next font in the list. A sent email keeps the fonts it names for good.

## Variables

A variable is replaced with its value in each email. Type it exactly as shown, or it renders as empty.

| Variable | What it holds |
| --- | --- |
| `{{ .Post.Body }}` | Your post, rendered from Markdown. Required. |
| `{{ .Post.Subject }}` | The post's subject line. |
| `{{ .Publication.Name }}` | Your publication's name. |
| `{{ .Publication.Tagline }}` | Your tagline. |
| `{{ .Publication.Logo }}` | Your logo as an image, or nothing when no logo is set. |
| `{{ .Publication.LogoURL }}` | Your logo's address, or empty. |
| `{{ .Publication.Address }}` | Your mailing address, or empty. |
| `{{ .Email.SentTo }}` | The address this email was sent to. |
| `{{ .Email.UnsubscribeURL }}` | This reader's unsubscribe link. Required. |
| `{{ .Email.ViewInBrowserURL }}` | The post's own web link, which opens its page once it's sent, in your archive or not. |

## Test it

**Send test email** on the **Template** page sends a sample post through your saved template, so you see it in a real inbox. With unsaved edits, the button reads **Save & send test**, since a test always uses the saved template.

A change to the template, or to a publication detail it shows, re-makes the email of every scheduled post, with the same content and send time. Kestrel asks before it saves, and each re-made post then asks you to send a new test. A change is refused while a post is within its last few minutes before sending. Posts already sending or sent never change.
