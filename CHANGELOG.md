# Changelog

All notable changes to **LexiScope (科读镜)** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Open-Source Engineering Base**: Added MIT `LICENSE`, bilingual `README.md` / `README.en.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `.editorconfig`, `.gitattributes`, Dependabot config, and GitHub Issue/PR templates.

## [3.5.0] - 2026-12-26

### Added
- **Frontend Apple HIG UI & Reader Experience**:
  - Unified Apple HIG visual design system across `today`, `library`, `reader`, `audio`, `progress`, and `settings` feature domains.
  - Built-in PDF reader powered by `pdfjs-dist` v6 with optimized scroll rendering, plus local audio engine and mini-player experience.
  - Offline-first PWA support with IndexedDB media storage (`vite-plugin-pwa`).
- **Cloudflare Workers Backend (`workers/`)**:
  - `sync-api`: Multi-account real-time state sync using Cloudflare D1 + Durable Objects, plus AI cataloging via Workers AI & Gemini.
  - `library-proxy`: GitHub Releases media proxy supporting CORS, HTTP Range requests, and proper MIME headers.
- **Automated Verification & Deployment**:
  - Vitest test suite covering frontend state machines and Cloudflare Workers backend logic (15 test files / 150 test cases).
  - GitHub Actions workflow (`deploy-pages.yml`) deploying to GitHub Pages (`https://zzlnz.github.io/Yourself-library/`).
