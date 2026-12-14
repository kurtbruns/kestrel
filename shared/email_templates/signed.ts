// Kestrel's built-in Signed email template, the whole document (SPEC §9): the post in a
// centered column, then the publication's logo, name, and tagline as a sign-off.
//
// Nothing here is assembled or interpolated: what this file holds is the HTML that is sent, so
// a change to the template reads as a change to its HTML, and this file as a release shipped
// it is that release's template, which an upgrade compares between two releases (the upgrade
// guide). Plain (plain.ts) is this document without the sign-off, so a change to what they
// share is made in both files, and a spec holds them to that
// (shared/email_templates.spec.ts). The font names are spelled out and held equal to
// shared/fonts.ts by a spec (client/settings/fonts.spec.ts).
//
// The sign-off's logo and name each link the publication's home page with a link of their
// own: one link around the table is dropped by Outlook and some other mail apps. The logo's
// cell sits inside {{ if .Publication.Logo }}, so a publication with no logo gets neither an
// empty link nor an empty cell.

export const SIGNED_TEMPLATE = `<!doctype html>
<html lang="en">
<head>
  <!-- Kestrel's Signed template. Updates automatically with Kestrel until you edit it. -->
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>{{ .Post.Subject }}</title>
  <style>
    /* Two tables hold the post in a centered column, which Outlook needs. */
    /* Name only fonts your readers already have, with a generic family (serif,
       sans-serif) last: mail clients ignore web fonts, and a sent email keeps its
       font names for good. */
    body {
      margin: 0;
      padding: 0;
    }
    /* The page behind the post. On the post's web page, whatever carries this class
       takes the reader pages' background. */
    .k-bg {
      background: #ffffff;
    }
    /* The space around the post: 24px a side at every width, set here and nowhere else, so
       a mail app that drops this style block still shows it. On the post's web page,
       whatever carries this class loses its top and bottom padding, since the page has
       its own bar above the post. */
    .k-outer {
      padding: 8px 24px 48px;
    }
    .column {
      width: 100%;
      max-width: 600px;
    }
    .email {
      padding: 24px 0 32px;
      font: 16px/1.6 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #18181b;
      word-break: break-word;
    }
    .email h1,
    .email h2,
    .email h3 {
      font-family: Georgia, 'Times New Roman', serif;
      line-height: 1.2;
    }
    .email a {
      color: #3355cc;
    }
    .email blockquote {
      margin: 20px 0;
      padding: 0 0 0 16px;
      border-left: 3px solid #d4d4d8;
      color: #52525b;
    }
    .email .rule {
      border: 0;
      border-top: 1px solid #e4e4e7;
      margin: 28px 0;
    }
    .signoff td {
      vertical-align: middle;
    }
    .signoff .logo {
      display: block;
      border-radius: 9px;
      margin-right: 14px;
    }
    .signoff .name {
      font: 600 17px/1.2 Georgia, 'Times New Roman', serif;
    }
    .signoff .name a {
      color: #18181b;
      text-decoration: none;
    }
    .signoff .tagline {
      font-size: 13px;
      color: #52525b;
      margin-top: 2px;
    }
    .footer {
      margin-top: 28px;
      font-size: 12px;
      line-height: 1.7;
      color: #8a8a93;
    }
    .footer a {
      color: #8a8a93;
      text-decoration: underline;
    }
    .footer .address {
      margin-top: 6px;
    }
    @media (prefers-color-scheme: dark) {
      .k-bg {
        background: #18181b !important;
      }
      .email {
        color: #ededed !important;
      }
      .email a {
        color: #93c5fd !important;
      }
      .email blockquote {
        border-left-color: #52525b !important;
        color: #a1a1aa !important;
      }
      .email .rule {
        border-color: #2e2e33 !important;
      }
      .signoff .name {
        color: #ededed !important;
      }
      .signoff .name a {
        color: #ededed !important;
      }
      .signoff .tagline {
        color: #a1a1aa !important;
      }
      .footer {
        color: #a1a1aa !important;
      }
      .footer a {
        color: #a1a1aa !important;
      }
    }
  </style>
</head>
<body class="k-bg">
  <table class="k-bg" role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td class="k-outer" align="center">
    <table class="k-bg column" role="presentation" width="600" cellpadding="0" cellspacing="0">
      <tr><td class="email">
        {{ .Post.Body }}

        <hr class="rule" />

        <table class="signoff" role="presentation" cellpadding="0" cellspacing="0">
          <tr>
            {{ if .Publication.Logo }}<td><a href="{{ .Publication.BaseURL }}">{{ .Publication.Logo }}</a></td>{{ end }}
            <td>
              <div class="name"><a href="{{ .Publication.BaseURL }}">{{ .Publication.Name }}</a></div>
              <div class="tagline">{{ .Publication.Tagline }}</div>
            </td>
          </tr>
        </table>

        <div class="footer">
          Powered by Kestrel{{ if .IsEmail }} ·
          <a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a> ·
          <a href="{{ .Post.Permalink }}">View in browser</a>
          <div class="address">{{ .Publication.Address }}</div>{{ end }}
        </div>
      </td></tr>
    </table>
    </td></tr>
  </table>
</body>
</html>`;
