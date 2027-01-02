# Contributing

5-Mins is a static HTML, CSS and JavaScript PWA. There is no build step, backend,
or environment-specific configuration.

## Set up and test

Install the locked development dependencies and run the Playwright suite:

```bash
npm ci
npx playwright install --with-deps chromium
npm test
```

The tests use stubbed public feeds and run locally without contacting those
services. Pull requests must pass the test and dependency-audit checks in
GitHub Actions. There is no separate lint or build command.

## Pull requests

- Keep changes focused and add or update Playwright tests for user-visible
  behavior.
- Do not add credentials or private user data. The app does not need secrets or
  environment variables.
- Update the README or security policy when behavior or operational guidance
  changes.

## Releases

Use semantic version tags for releases and record user-facing changes under
`Unreleased` in [CHANGELOG.md](CHANGELOG.md). The published site is deployed
from `main`; there is no generated release artifact because the site has no
build step.

Bump the shared `?v=` token in HTML (including stylesheet links), module
imports, worker URLs, and the service worker's `APP_SHELL` together for each
release so cached assets match their pages.
