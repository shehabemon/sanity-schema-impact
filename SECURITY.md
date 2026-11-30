# Security policy

## Reporting a vulnerability

Please report security issues privately, not in a public issue. Use [Report a vulnerability](https://github.com/shehabemon/sanity-schema-impact/security/advisories/new) on this repository's Security tab. I'll reply within a week, and I'll credit you in the release notes unless you'd rather I didn't.

Useful reports include, for example:

- a way for the token to show up in a report, a log or a pull request comment
- a way for the tool to write to a dataset
- a way for a pull request from a fork to run the check with the repository's secrets
- a dependency issue that affects the published package

## Supported versions

Only the latest `0.x` release gets fixes. The Action's `v0` tag always points at it.

## How the tool handles the token

The tool reads a Viewer token from `SANITY_AUTH_TOKEN` and never writes to a dataset. Custom validators in your Studio run with the token in their environment, which is why the token should be a dedicated Viewer token. The [security notes](docs/reference.md#security) have the details.
