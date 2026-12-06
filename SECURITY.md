# Security policy

This repo holds code that handles secrets, so please report problems privately.

## How to report

Use GitHub's private vulnerability reporting: open the **Security** tab of this repo and choose
**Report a vulnerability**. Please do not open a public issue for a security problem.

Include what you did, what you expected and what happened. Do not include a real secret in the report.

This is a one-person project. Expect an answer within about a week, not within hours.

## Supported versions

Only the latest release on `main`. Pin an exact commit if you run it.

## Scope

In scope: `secure-share/secure_share_core.py`, `secure-share/dashboard/plugin_api.py`, the page in
`secure-share/dashboard/app/`, and the CLI. Examples: a way to read a value without the one-time link, reuse a link
after it was used, write a file outside the allowed folders, or get a secret into logs, URLs or chat.

Out of scope, and written down in the README under "Security model":

- Someone who already holds a signed-in dashboard session or root on the server. That session is treated as
  equivalent to root.
- Protection against a compromised browser or something the receiver does with the value after copying it.
- Response headers that the Hermes dashboard or a reverse proxy would have to add.

## Review status

The crypto and one-time-link code was reviewed by its author and by an AI reviewer during development. It has not had a
paid or independent human security audit. Treat it as a prototype.
