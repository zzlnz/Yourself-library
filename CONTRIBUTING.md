# Contributing to LexiScope (科读镜)

Thank you for your interest in contributing to **LexiScope**!

## Development Setup

1. **Prerequisites**: Node.js 22+ and npm.
2. **Install dependencies**:
   ```bash
   npm ci
   ```
3. **Start local dev server**:
   ```bash
   npm run dev
   ```
   The frontend runs at `http://localhost:5180`.

## Architecture & Coding Rules

- Follow the unidirectional layer boundaries in `src/`:
  `app/` → `features/*` → `shared/` & `hooks/` → `lib/*` → `data/` & `types/`.
- Keep cross-feature imports isolated (`features/<A>/` must not directly import internals from `features/<B>/`).
- For modules shared with `workers/sync-api/src/index.ts`, preserve **relative imports** (do not use `@/` inside those shared files) so Wrangler esbuild bundles cleanly.
- Read [AGENTS.md](./AGENTS.md) before making substantial architectural or UI changes.

## Verification Before Submitting a PR

Run the full verification suite locally:

```bash
npm run typecheck
npm test
npm run build
```

If you modified Cloudflare Workers, also validate Wrangler builds:

```bash
npm run sync:dry-run
npm run library:proxy:dry-run
```

## Pull Request Checklist

- Keep PRs focused and concise.
- Never commit local media binaries (`library/`, `public/library/`), `.wrangler/`, or secret files (`Google-key.xlsx`, `.dev.vars`).
- Update relevant documentation when changing commands, architecture, or Worker configuration.
