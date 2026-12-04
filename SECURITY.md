# Security

## Reporting a vulnerability

Please do not open a public issue for something that lets one person read, forge or change what is not theirs. Use GitHub's **Report a vulnerability** on this repository (Security tab), or write to the address on [luigimicca.com](https://luigimicca.com). Say what you did, what happened, and what you expected; a failing test, or a request against `examples/tasks`, is the best report there is.

You will get an answer within a few days. A fix is released before the details are published, and you are credited unless you would rather not be.

## What is in scope

Everything borgo ships: the Go module, `borgo-framework`, `create-borgo`, the `borgo` CLI, the code `borgogen` writes, the templates, and the configs `borgo deploy init` generates. A scaffolded app that is unsafe before its author has changed a line is borgo's problem, not the author's.

Not in scope: an application's own handlers, the example app's business logic, and what [the security page](docs/security.md) says borgo leaves to you - rate limiting, account lockout, TLS.

## Supported versions

The latest release. Until 1.0, fixes are not backported: the upgrade is the fix, and [the migration guide](docs/migration-0.30.md) is how to get there.

## What borgo does by default

[The security page](docs/security.md) is the full account: the headers and the content security policy, CSRF, sessions, body limits, timeouts, the WebSocket origin check, and each variable that changes them.
