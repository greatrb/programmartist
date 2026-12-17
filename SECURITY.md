# Security policy

## Reporting a vulnerability

Please report security issues **privately**, not in a public issue, so a fix can
be prepared before the problem is described in the open.

- Open a private advisory:
  <https://github.com/greatrb/paint/security/advisories/new>
- If you cannot use advisories, open an issue that says only *"security issue,
  please contact me"* and no details, and a private channel will be arranged.

Please include what you did, what happened, what you expected, and the smallest
page or link that reproduces it. A shared collaboration link is a capability: if
you found a working link that is not yours, stop and report it rather than using
it.

## What to expect

- **Acknowledgement** within 3 days.
- **An assessment** — whether it is a vulnerability, and roughly how severe —
  within 10 days.
- **A fix** for a confirmed issue as soon as is practical; a straightforward
  defect is usually fixed within 30 days of the report.
- **Disclosure** by coordinated release: the advisory and the fix go out
  together, and you are credited unless you ask not to be.

## Scope

In scope:

- The studio (Paint and Screens) served from `index.html` and `js/`.
- The collaboration server in `server/` and its HTTP API.
- The exports (PNG, JPEG, SVG, PDF, HTML/CSS, SwiftUI, Page bundle) — especially
  anything that lets page content escape into the generated file as code.
- The service worker and the offline shell.

Out of scope:

- Anything that needs the person's own device or browser to be already
  compromised.
- Denial of service through sheer volume from many machines; the caps in
  `server/rooms.mjs` are documented limits, not secrets.
- Reports about a **shared link being editable by whoever holds it**, a
  **view-only link refusing edits or revocation**, or a **revoked or expired
  link answering `404`**. All are the designed behaviour and are written in
  the README: an edit link is a capability and anyone with it can edit or
  revoke, and a view-only link is a separate capability that only watches live
  updates and presence.

## Known limits, stated deliberately

These are design decisions rather than vulnerabilities, and they are listed so a
report can be judged against them:

- Collaboration rooms live in server memory and end when the process restarts.
- Revoking a link deletes the room and closes every open stream; it never
  changes or removes a local page on any device.
- A view-only link lets anyone holding it watch the page live and see who is
  present; it does not hide the page's content or the painters' names.
- The service is meant to run as a **single instance**; two replicas would hold
  two different sets of rooms.
- A painter's name is a label, not an identity, and two people may type the same
  one.
- Ask AI sends the request and the person's own API key directly from the
  browser to the picture provider; the studio never sees that key. The key is
  kept in this browser's `localStorage` under `paint.key.<provider>` so it
  survives a reload, which also means any JavaScript running on the studio's
  origin — an XSS bug, a compromised dependency, a browser extension with site
  access, or someone using the same browser profile — can read it. Use a key
  made only for picture generation, with the provider's lowest useful quota,
  rotate it if a shared page or extension makes you suspect it was exposed, and
  clear the field and save to remove it. Do not paste a key with account-level
  permissions here.

## Hardening roadmap

For the open-source repository and its maintainers:

- Turn on secret scanning and push protection, Dependabot alerts and security
  updates, CodeQL, private vulnerability reporting, and a `main` ruleset that
  requires the `tests` and `codeql` checks and blocks force pushes and deletion.
- Keep actions pinned to commit SHAs and the container base pinned by digest,
  keep `npm ci --ignore-scripts` and `npm audit` in CI, and split the promo
  render job from the job allowed to write, pinning `piper-tts` rather than
  installing it by bare name.
- Keep untrusted shared pages on the same path as a local import: normalise the
  room document before adoption, drop prototype-named token groups and names,
  cap node depth, check the static allowlist on the decoded and real path after
  encoded slashes, and trust `x-forwarded-*` only when `TRUST_PROXY=1` (set
  `APP_ORIGIN` when a proxy rewrites `Host`). Behind Cloud Run, whose own layer
  rewrites `Host` to a `*.run.app` address, its `X-Forwarded-Host` is trusted for
  the same-origin check.
- Keep presence writes rate-limited per room, and let watchers never extend a
  room's expiry: only reads and page changes should keep a document in memory.
- Check a room's wrong-passphrase budget before running scrypt (a missing
  passphrase is not a guess), let a stream that already presented the passphrase
  on open read without re-hashing every tick, and close every stream on a rekey,
  revoke or expiry.
- Keep every value a remote op can write out of code contexts in the exports —
  an op set can put an arbitrary string into any document field, so an export
  that writes a field into a style attribute or a PDF name must allowlist the
  value itself (the layer blend is the current example).
- Keep the server limits and same-origin JSON rule in place for every new
  route, and keep body, room, presence and op caps tightened rather than
  relaxed.

User-facing work tracked on the project roadmap:

- A Clear Ask AI keys action beside the `localStorage` warning (done).
- Optional passphrase-protected rooms (done): the digest is the only thing kept,
  every request to a protected room re-presents the passphrase, and the text is
  never stored in the page, the link or the browser.

## Supported versions

The project is a rolling web app with no releases. Only the current `main` is
supported; fixes land there.