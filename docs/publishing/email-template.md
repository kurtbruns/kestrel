# Edit your email template

To change how your emails look, choose **Template** in the sidebar, pick a built-in template or edit the HTML, and choose **Save changes**. The built-in template works as it comes, so changing it is optional.

You write each post in Markdown, and the template is the email it's sent as: a whole HTML document, like a layout in a static site generator. `{{ .Post.Body }}` marks where your post goes, and the rest is plain HTML around it. Kestrel sends the template as you wrote it and wraps nothing around it. It adds only the hidden preview text an inbox shows beside the subject, and a doctype, a character set, and a title if yours leaves them out.

## Choose a template

Choose **Template** in the sidebar. The page shows a sample email in your template, beside the template's HTML.

The template's name above the code, such as **Signed template**, is a menu of Kestrel's built-in templates. **Signed**, the one a new publication starts with, ends each post with your logo, name, and tagline, with the logo and the name linking your home page. **Plain** has just your post and the footer links. **Bare bones** has no styling at all, so it reads in each mail app's own font and colors. Pick one to load it, then choose **Save changes** to use it, or **Discard** to keep what you had. You never have to read the HTML to change templates: the sample shows each one as you pick it. A built-in template is kept current by Kestrel's releases, so a fix to it reaches your emails when your instance is upgraded. The comment at the top of each one says so.

## Write your own

Change the HTML and the sample follows as you type. Choose **Save changes** and your version becomes your **Custom** template and the one in use. Releases never change it, so a later fix to the built-in you started from isn't applied to yours. The release's notes say when a built-in changed, and the upgrade shows what changed in it, so you or Claude can make the same change in yours.

In the HTML, **Tab** indents by two spaces and **Shift+Tab** takes an indent off, on the line you're on or on every line you've selected. To move out of the editor with the keyboard, press **Escape**, then **Tab**.

There is one template, so your custom template is kept only while it's the one in use. Loading a built-in and saving replaces it for good, and the bar with **Save changes** says so before you save. To keep a copy, choose **Copy** in the editor first and paste it somewhere safe.

Looking at a built-in changes nothing until you save. Claude can read any built-in too without switching to it (`GET /api/settings/template/built-ins` in the API), so you can ask it what Plain looks like, how your custom template differs from Signed, or to start a template of your own from one, and your template stays as it is.

## What every template needs

Kestrel won't save a template without `{{ .Post.Body }}` and `{{ .Email.UnsubscribeURL }}` in its `<body>`. Every email has to carry the post and a way to leave. A `<head>` that is never closed is refused too, since a mail app would show nothing after it. The two **Required** pills under the editor turn green or red as your template gains or loses them.

Wrap a part in `{{ if .IsEmail }}` and `{{ end }}` to keep it off each post's public page. The built-in templates do this with the unsubscribe link, the View in browser link, and the mailing address.

Wrap a part in `{{ if .Publication.Logo }}` and `{{ end }}` to leave it out while you have no logo. Without it, a link around `{{ .Publication.Logo }}` would be sent empty:

```html
{{ if .Publication.Logo }}
  <a href="{{ .Publication.BaseURL }}">{{ .Publication.Logo }}</a>
{{ end }}
```

The built-in Signed template wraps the whole cell that holds its logo this way.

`.Publication.Name`, `.Publication.Tagline`, `.Publication.LogoURL`, and `.Publication.Address` work as the condition too. The part is kept when the value is set and left out when it's empty. Kestrel decides this when it makes the email, so the email and the post's page always match. The sample on the **Template** page follows it too. It shows a sample name and tagline while yours are blank, so a part that depends on either shows in the sample until you set them.

A region is a marked part, not a general `if`: there's no `else`, no `not`, and no comparison. One region can't contain another, with one exception: a `.Publication` region can sit inside `{{ if .IsEmail }}`, as a line for your mailing address in the footer would. Kestrel won't save a template with a region left open, an `{{ end }}` with nothing to close, or a condition it doesn't support. It also refuses `{{ .Post.Body }}` inside any region, and `{{ .Email.UnsubscribeURL }}` inside a `.Publication` region, since an email could then go out without its post or its unsubscribe link. An unsubscribe link inside `{{ if .IsEmail }}` is fine, since every email still carries it.

Keep the two tags of an `{{ if .IsEmail }}` region inside the same element, outside any attribute, and not loose between a table's rows or cells, where the browser would move what's inside. A template that breaks that rule saves, but every email shows the built-in template instead until it's fixed, and the preview and a test say so. A region on a publication value has no such rule: Kestrel decides it before it builds the email, so it can wrap a whole cell or row.

## Styling

Put your CSS in a `<style>` block in the template. Kestrel copies its rules onto each element when it makes the email, since most mail clients drop a `<style>` block, and keeps `@media` rules, such as a dark-mode palette, in the block. Signed and Plain style the headings, links, and quotes a post's Markdown makes, and set a quote off with a grey bar on its left. To match them in a template of your own, load one of them from the menu and change it. The page's background, the column's width, and its margins are your template's too: in Signed and Plain they are the rules for `body`, `.k-outer`, `.column`, and `.email`. 

A `<link rel="stylesheet">` is left out of the email, and the template saves with a warning saying so. Most mail clients wouldn't load it either.

## Fonts

Name only fonts your readers already have, and end the list with a generic family, as Signed and Plain do with `Georgia, 'Times New Roman', serif`. Most mail clients ignore web fonts, and your posts' public pages refuse them, so a font your template downloads shows nowhere: readers see the next font in the list. A sent email keeps the fonts it names for good.

## Variables

A variable is replaced with its value in each email. Type it exactly as shown, or it renders as empty.

| Variable | What it holds |
| --- | --- |
| `{{ .Post.Body }}` | Your post, rendered from Markdown. Required. |
| `{{ .Post.Subject }}` | The post's subject line. |
| `{{ .Post.Permalink }}` | The post's own web link, which opens its page once it's sent, in your archive or not. |
| `{{ .Publication.Name }}` | Your publication's name. |
| `{{ .Publication.Tagline }}` | Your tagline. |
| `{{ .Publication.Logo }}` | Your logo as an image, or nothing when no logo is set. |
| `{{ .Publication.LogoURL }}` | Your logo's address, or empty. |
| `{{ .Publication.Address }}` | Your mailing address, or empty. |
| `{{ .Publication.BaseURL }}` | Your publication's home page. |
| `{{ .Email.SentTo }}` | The address this email was sent to. |
| `{{ .Email.UnsubscribeURL }}` | This reader's unsubscribe link. Required. |
| `{{ .Email.ViewInBrowserURL }}` | The same link as `{{ .Post.Permalink }}`, under its older name. |

## On the post's page

Each sent post has a page on the web, and it shows the email as it went out, under a bar of Kestrel's own with your publication's name and the date. The bar isn't part of your template, so nothing in the template places or styles it. Posts sent before the bar existed keep the heading they were sent with.

Two class names mean something to Kestrel on that page, and you can use them in a template of your own. Every other class name is yours.

| Class | What the page does with it |
| --- | --- |
| `k-bg` | Gives the element the page's background, so the post sits on the same ground as your other pages. |
| `k-outer` | Removes the element's top and bottom padding, since the page has its own bar above the post. |

## Test it

**Send test email** on the **Template** page sends a sample post through your saved template, so you see it in a real inbox. With an unsaved change, the button reads **Save & send test**, since a test always uses the saved template.

A change to the template, or to a publication detail it shows or tests in a region, re-makes the email of every scheduled post, with the same content and send time. Kestrel asks before it saves, and each re-made post then asks you to send a new test. A change is refused while a post is within its last few minutes before sending. Posts already sending or sent never change.
