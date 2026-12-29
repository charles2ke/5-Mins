# Production readiness

This checklist describes the repository's current scope. 5-Mins is a
browser-only static PWA published on GitHub Pages, not a hosted application
server. Repository-level settings are called out where they cannot be verified
from source files.

| Area | Status | Notes |
| --- | --- | --- |
| Dependencies | Done | The direct Playwright dependency is pinned exactly and `package-lock.json` locks its full dependency tree. Dependabot checks npm and GitHub Actions weekly. |
| Known vulnerabilities | Done | `npm audit` currently reports no vulnerabilities; pull-request CI fails on high or critical advisories. |
| CI | Done | GitHub Actions runs the audit and Chromium Playwright suite on pull requests and pushes to `main`. There is no build or lint command for this no-build static site. |
| Core tests | Done | Playwright covers the home, setup, sources and PWA paths. The configured Chromium project has no skipped tests. |
| Secrets | Runtime N/A; history needs platform verification | The app requires no credentials or environment secrets. A clean secret scan of all repository history cannot be certified from this source checkout; enable GitHub secret scanning if available and remediate any findings there. |
| Security | Done for applicable controls | Client-side input and stored data are validated; the app has no user accounts or authorization boundary. CodeQL is enabled for the repository; dependency updates and the CI audit cover dependency risk. |
| Observability | Server-side N/A | There is no server to instrument with logs, metrics or a health endpoint. The UI shows feed failures and the time of its last successful refresh. |
| Environments | N/A | There are no environment variables or server environments. The same static files are served locally and deployed to GitHub Pages. |
| Documentation | Done | The README, contributing guide, this checklist, security policy and license cover setup, architecture, deployment and project policy. |
| Releases | Done for this project | Use semantic version tags and maintain the changelog. Reproducible build artifacts are N/A because there is no build step; GitHub Pages publishes the source files. |
| Performance and reliability | Weather request bounds outstanding | There is no server to load-test or gracefully shut down. Alert-feed requests have a 5-second timeout and one retry after a timeout, network error or HTTP 408, 429 or 5xx response; other failures are reported immediately. Weather requests have no timeout or retry, so a stalled request can leave Refresh disabled. Availability depends on those external services and GitHub Pages. |
