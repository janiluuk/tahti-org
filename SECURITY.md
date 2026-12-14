# Security policy

## Reporting a vulnerability

Please do not open a public issue, pull request or discussion for a security problem.

Report it privately through GitHub (Security → Report a vulnerability on this repository), or email **tech@tahti.live** with "Security" in the subject. Include:

- what is affected (an API route, the worker, streaming, or the infrastructure config in this repository),
- steps to reproduce, or a proof of concept,
- what an attacker could do with it.

We answer within 5 working days, keep you told while we fix it, and credit you in the release notes unless you ask us not to.

## Scope

This repository holds the Tahti API, worker, database schema and infrastructure. Issues in the web app or desktop player (`janiluuk/tahti-player`) are reported the same way.

Please test only against your own account, and do not access other people's data, degrade the service, or run automated scanners against tahti.live.
