# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **LexiScope (科读镜)**, please **do not** open a public GitHub issue with exploit details. Instead:

1. Use GitHub's **Private Vulnerability Reporting** (Security Advisories) on this repository if enabled, or
2. Contact the maintainer directly via GitHub (`@zzlnz`) with reproduction steps and affected file paths.

We aim to acknowledge reports within 72 hours and provide a remediation plan once confirmed.

## Secure Configuration Guidelines

When running LexiScope locally or deploying Cloudflare Workers (`sync-api` / `library-proxy`):

- Store secrets (Gemini API keys, session signing keys, Cloudflare bindings) using `wrangler secret put` or local untracked `.dev.vars` files.
- **Never commit** `.env`, `.dev.vars`, `Google-key.xlsx`, `.wrangler/`, or private credentials to Git.
- Restrict CORS origins in `workers/sync-api` and `workers/library-proxy` to trusted deployment domains.
