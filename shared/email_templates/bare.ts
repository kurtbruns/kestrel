// Kestrel's built-in Bare bones email template, the whole document (SPEC §9): the post and
// the links an email must carry, with no styling at all, so the mail app's own fonts and
// colors show.
//
// Nothing here is assembled or interpolated: what this file holds is the HTML that is sent, so
// a change to the template reads as a change to its HTML, and this file as a release shipped
// it is that release's template, which an upgrade compares between two releases (the upgrade
// guide).

export const BARE_TEMPLATE = `<!doctype html>
<html lang="en">
<head>
  <!-- Kestrel's Bare bones template. Updates automatically with Kestrel until you edit it. -->
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>{{ .Post.Subject }}</title>
</head>
<body>
  {{ .Post.Body }}
  {{ if .IsEmail }}<p>
    <a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a> ·
    <a href="{{ .Post.Permalink }}">View in browser</a><br>
    {{ .Publication.Address }}
  </p>{{ end }}
</body>
</html>`;
