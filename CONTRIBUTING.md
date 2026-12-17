# Contributing

Thanks for taking a look. This is a small, deliberately plain project; the rules
below exist so a change can be reviewed quickly and nothing arrives that nobody
can check.

## The shape of the code

- **No build.** The studio is plain HTML, CSS and ES modules loaded as they are.
  A change that needs a bundler, a framework or a package at runtime will not be
  merged.
- **No new runtime dependency** unless it is unavoidable and explained in the
  pull request. The collaboration server uses Node's standard library alone.
- **One document, one undo.** Paint and Screens edit one page through
  `PageStore` in `js/page.js`. A document change goes through one
  `store.change(...)` so it is one undo step and one autosave.
- **Exports are generated, never hand-edited.** If a format is wrong, the fix
  belongs in `js/export.js` or `js/ui-export.js`.

## Please avoid

- Adding `innerHTML` with anything a person can type or a shared page can carry.
  Use `textContent`, or escape at the boundary. Page content is untrusted input:
  a collaboration link lets someone else author it.
- Writing a secret, token, key or personal note into the repository. If you spot
  one, report it privately per [`SECURITY.md`](SECURITY.md) instead of a pull
  request that quotes it.
- Widen-and-hope validation. Values that arrive from a file, an agent command or
  a collaboration op are validated in the model before they are used.

## Checks before a pull request

```sh
npm run syntax      # every module parses; no browser needed
npm ci
npx playwright install chromium
npm test            # tests.html plus the studio in headless Chromium
npm start           # then, in another shell:
npm run api-test    # the collaboration server's HTTP checks
```

A change to the page format, the command protocol or the ops merge needs a test
in `tests.html` beside the existing ones, and an update to the matching file in
`spec/`.

## Pull requests

- Keep one pull request to one change, with the reason in the description.
- Say what you checked, and what you could not check.
- Anything that changes who can see or change a page, or that touches
  `server/`, gets an extra careful read: that is the security boundary.

## Licence

By contributing you agree your work is licensed under the [MIT Licence](LICENSE),
the same as the rest of the project.