# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue or pull request.

Use GitHub's private vulnerability reporting: open the
[Security tab](https://github.com/sthirion/synapse/security) of this repository and choose
**Report a vulnerability**.

Include what you found, how to reproduce it, and what you think the impact is. You will get a reply
as soon as the maintainer can, and the fix is coordinated with you before details are made public.

## Supported versions

Only the latest [release](https://github.com/sthirion/synapse/releases) is supported. Fixes land on
`main` and ship in the next release.

## Scope

In scope: the server (`apps/server`), the web client (`apps/web`), the shared contracts
(`packages/shared`) and the CI configuration in `.github/`.

Out of scope: findings that need a compromised host, physical access, or a server reached without its
reverse proxy. The per-IP rate limits rely on that proxy overwriting `X-Forwarded-For` with
a single address.
