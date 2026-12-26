<div align="center">

# LexiScope · 科读镜

**Personal English Science Comprehensible Input (i+1) Console, Built-in Library Reader & Compound Progress Dashboard**

[简体中文](./README.md) | [English](./README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6.svg)](https://www.typescriptlang.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020.svg)](https://workers.cloudflare.com/)
[![Live Demo](https://img.shields.io/badge/Live-GitHub%20Pages-2ea44f.svg)](https://zzlnz.github.io/Yourself-library/)

</div>

---

- **Frontend**: React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + `pdfjs-dist` v6 + PWA
- **Testing**: Vitest (Frontend unit tests + Cloudflare Workers backend tests)
- **Backend**: Cloudflare Workers (`sync-api`: D1 + Durable Objects + Workers AI + Gemini; `library-proxy`: GitHub Releases media proxy)
- **Live Site**: https://zzlnz.github.io/Yourself-library/
- **Built-in Assets Repo**: [`zzlnz/Yourself-library-assets`](https://github.com/zzlnz/Yourself-library-assets)

---

## Common Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Sync local library and start Vite dev server (`http://localhost:5180`) |
| `npm run verify` | **Pre-delivery verification**: `typecheck` → `test` → `library:verify` → `build` |
| `npm run typecheck` | Run `tsc -b` across frontend, Vite config, tests, and `sync-api` |
| `npm test` | Run full Vitest suite (15 test files / 150 test cases) |
| `npm run build` | Sync library and build production bundle to `dist/` |
| `npm run preview` | Preview production build (`http://localhost:5180`) |
| `npm run library:verify` | Verify consistency between `library/` and `public/library/` |
| `npm run library:sync` | Rebuild `public/library/` from `library/` and `src/data/libraryCatalog.json` |
| `npm run library:release` | Stage or publish library assets to GitHub Releases |
| `npm run sync:dev` | Run `workers/sync-api` locally on port `8787` |
| `npm run sync:dry-run` | Dry-run Wrangler bundle for `workers/sync-api` |
| `npm run sync:deploy` | Deploy `workers/sync-api` to Cloudflare |
| `npm run library:proxy:dry-run` | Dry-run Wrangler bundle for `workers/library-proxy` |
| `npm run library:proxy:deploy` | Deploy `workers/library-proxy` to Cloudflare |

---

## Project Structure

```text
.
├── AGENTS.md                 # Engineering guardrails & architecture navigation rules
├── README.md / README.en.md  # Bilingual documentation
├── index.html                # Vite HTML entry
├── package.json              # Scripts & dependencies
├── tsconfig*.json            # Layered TypeScript project references
├── vite.config.ts            # Vite + Vitest + PWA configuration
├── scripts/                  # Library organization, sync verification & release scripts
├── workers/                  # Cloudflare Workers
│   ├── sync-api/             # Multi-account sync, AI cataloging & private media API
│   └── library-proxy/        # GitHub Releases proxy (CORS / Range / MIME)
├── src/
│   ├── app/                  # App shell (App / NavShell / CommandPalette)
│   ├── features/             # Feature domains (today / library / reader / audio / progress / settings)
│   ├── shared/               # Cross-feature UI components & feedback
│   ├── hooks/                # Shared React hooks (useAccountSync / useMediaQuery)
│   ├── data/                 # Authoritative catalog (libraryCatalog.json) & seed data
│   ├── types/                # Core TypeScript types (lexiscope.ts)
│   └── lib/                  # Domain logic, media storage, PDF.js wrapper & API clients
├── tests/
│   ├── frontend/             # Frontend unit & state machine tests
│   └── workers/              # Cloudflare Workers backend & proxy tests
└── docs/                     # Specs, guides, references & engineering logs
```

---

## Architecture Conventions

- **Unidirectional layering**: `app/` → `features/*` → `shared/` & `hooks/` → `lib/*` → `data/` & `types/`.
- **Cross-feature isolation**: `features/<A>/` must not directly import internal components from `features/<B>/`; lift shared pieces into `shared/` or compose in `app/`.
- **Worker-shared modules**: Modules imported by `workers/sync-api/src/index.ts` must keep relative imports internally (no `@/`) so Wrangler esbuild bundles independently.

## License

Licensed under the [MIT License](./LICENSE).
