# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

The Next.js here (16.x, with `cacheComponents` and `partialPrefetching` turned on in `next.config.ts`) is newer than your training data. Read the guides in `node_modules/next/dist/docs/` before you use an API you aren't sure of.

## Project

This is the public website of Carneiro & Ziller Imóveis, a real-estate agency in Belo Horizonte and Nova Lima, plus `/painel`, an admin panel where the team manages properties and users. The site is the source of truth for properties. GranCRM receives the site's leads and properties, never the other way round. The code, comments, identifiers, UI text and commit messages are in **Brazilian Portuguese**. Keep them that way.

The backend docs are `docs/backend.md` (local setup, env vars, how photo upload works) and `docs/superpowers/specs/2026-10-26-backend-design.md`. `docs/backend-pendencias.md` describes the Vercel deploy that was originally planned. Production actually runs on the Gran VPS: see Deploy below.

## Commands

```bash
cp .env.example .env.local   # once; next.config.ts throws without photo-storage env
npm run db:subir             # local Postgres, MinIO (S3) and Mailpit via docker-compose.yml
npm run db:migrar            # apply drizzle/*.sql
npm run admin:criar -- --nome "Nome" --email "a@b.com"   # the single ADMIN; prints the set-password link
npm run loft:importar -- --feed <url|file> --ativos <csv> --pendentes <csv> --responsavel <email> [--simular]   # Loft import
npm run db:semente           # local only: the 35 sample properties (refuses non-localhost)
npm run dev
npm run db:gerar             # new migration from src/lib/dados/esquema.ts
npm run lint
npm run typecheck            # next typegen && tsc --noEmit
npm test                     # vitest; the DB is PGlite in memory, so no Docker needed
npx vitest run scripts/importar-imoveis.test.ts   # one file
npx vitest run -t "nome do teste"
npm run test:e2e             # playwright; needs `npm run db:subir` (uses the cz_e2e DB and cz-e2e bucket)
```

Note: the local `docker-compose.yml` uses the same `cgr.dev/chainguard/minio` image (pinned by digest) as production. If host ports clash with another project, set `CZ_PORTA_*` in `.env` (see `docs/backend.md`).

## Architecture

- **Routes:** `/` (Home), `/imoveis` (the property grid with filters and pagination), `/imovel/[id]` (the property page), the institutional pages `/contato`, `/sobre` and `/politica-de-privacidade` (`PaginaInstitucional`; the privacy page has no menu item marked) and `/painel/*`. Every URL is built in `src/lib/routes.ts` (`routes` for the site, `painel` for the panel), so never hard-code paths. "Lançamentos" isn't a separate page. It is `/imoveis?finalidade=lancamentos`.
- **Data:** PostgreSQL through Drizzle. The schema is in `src/lib/dados/esquema.ts` and migrations in `drizzle/`. `src/lib/config.ts` reads and validates every env var, and `src/instrumentation.ts` refuses to boot in production if the DB, photo storage or `SITE_URL` is missing.
- **Public catalogue:** `src/lib/imoveis/index.ts` is the only entry point for the site. It wraps `catalogo.ts` in `"use cache"` with `cacheTag(TAG_IMOVEIS)` and a finite `cacheLife`. Panel actions invalidate that tag when a property is saved, published or deleted. `next build` reads the DB to prerender, so a build needs a reachable, migrated database. `obterImovel` returns a `ResultadoImovel` union (`disponivel` / `indisponivel` / `inexistente`).
- **Panel:** `src/app/painel/` (route groups `(acesso)` and `(app)`, server actions in `_acoes/`). The domain logic is in `src/lib/painel/`. Permissions live in `regras.ts` and are checked on the server in every action. Since 2026-11-24 there can be several ADMINs: an ADMIN invites users as Corretor or ADMIN by e-mail and can change another user's role (`alterarPapel`; nobody changes their own, and the last active ADMIN can't be demoted). Since 2026-11-19 (client decision) every panel user edits, publishes and deletes any property and sees all leads; only an ADMIN changes a property's responsible broker, manages users and picks the Home highlights. A property's internal data (who captured it, the owner's name, phone, e-mail and notes) lives in the separate `imovel_interno` table, which the public catalogue never reads; only ADMINs, the property's responsible broker and users an ADMIN granted "ver dados internos" (`usuarios.ve_dados_internos`, set in Usuários › Editar) see or change it (`podeVerInterno`), and the server ignores it from anyone else. Each ADMIN also chooses whether to get every lead by e-mail (`recebe_contatos`). Characteristics (`src/lib/imoveis/caracteristicas.ts`) come in two groups, the unit (`imovel`) and the building (`condominio`), mirroring the Loft CRM's "Características" and "Infraestrutura" tabs; the site shows them separately. Sessions and argon2 passwords are in `contas.ts`, `sessao.ts` and `src/lib/seguranca/`.
- **Photos:** S3-compatible storage or Vercel Blob (`src/lib/armazenamento/`). The browser uploads straight to storage with a short-lived presigned PUT. Then `POST /painel/fotos/[id]/confirmar` checks the size, type and magic bytes. The DB stores only the key, and the public URL is `FOTOS_URL_PUBLICA` + key. `FOTOS_URL_PUBLICA` is read at build time for `images.remotePatterns`.
- **Loft import:** `scripts/loft/` reads the Loft CRM data (`vrsync.ts` feed, `planilha.ts` CSVs), `mapear.ts` joins them into `ImovelLoft`, and `importar.ts` writes them idempotently (control table `importacao_loft` keeps a snapshot per Loft reference, so panel edits are preserved, panel-deleted properties don't return and photos are reused by stable key). CLI: `scripts/importar-loft.ts`; production runs via `deploy/deploy.sh importar-loft`. A second source, `--crm <dir>` (`crm.ts`), takes per-property JSON records read from the Ziller CRM screen (that CRM has no feed); their references get the `ZL-` prefix and `origemDe` keeps each run from touching the other CRM's properties. The feed URL is sensitive: never log or commit it. The ADMIN can give any non-admin user a **temporary password** in the panel ("Definir senha provisória", valid 72 h, forces a change on first login), which works without SMTP.
- **Leads:** `POST /api/interesses` → `registrarInteresse` (`src/lib/interesse/servidor.ts`). It validates again, limits sends per IP (only a hash of the IP is stored), writes to the `interesses` table, then, inside `after()`, sends it to GranCRM and e-mails the responsible broker, the ADMINs that receive leads and `LEADS_EMAIL`. **GranCRM** (since 2026-12-01; API guide at https://api.grancrm.com.br/docs/integracao.md): `src/lib/integracoes/grancrm.ts` is the HTTP client and `src/lib/interesse/crm.ts` the sync. Each lead becomes a CRM lead in the default pipeline's first stage, with `Idempotency-Key` = the lead id, the property code/title/link in the description (no custom fields yet, client decision), and `assignedTo` = the CRM user whose name matches the property's responsible broker. The row keeps `crm_situacao` (`pendente`/`enviado`/`erro`/`anterior` = before the integration, never sent on its own) and retries with backoff: on every new lead, every 5 min (`src/instrumentation.ts`, never during `next build`) and in `/api/cron/limpeza`. The panel's Contatos shows the status and can resend. Properties go to GranCRM as **products** (`src/lib/integracoes/produtos.ts`): every published property is upserted by `externalCode` = its code (name "CZ1444 · título", category = type, price, summary + description, cover photo URL, site link), an unpublished one is sent as inactive and a deleted one is deactivated by product id. Table `crm_produtos` (keyed by code, no FK) keeps the product id and the hash of the last accepted body, so each 5-min round sends only what changed, at most 40 calls; internal data (`imovel_interno`) is never sent. `GRANCRM_API_KEY` is optional (without it leads stay `pendente`); `GRANCRM_URL` points at staging (`api.grancrm.online`).
- **Filters live in the URL:** `src/lib/imoveis/filtros.ts` (`lerFiltros` validates and drops unknown values; `urlGrid` builds the URL). The filter values (`comprar|alugar|lancamentos`) differ from the domain `Finalidade`, and `finalidadeDoFiltro` maps between them.
- **Back to results:** cards link to `/imovel/<id>?de=<grid querystring>`. `contextoVolta` re-validates `de`, and `src/lib/navegacao/retorno.ts` goes back through browser history when the visitor really came from that grid.
- **Pages with dynamic data** wrap their content in `<Suspense>` with a skeleton fallback. Under `cacheComponents`, `await searchParams`/`params` must happen inside the suspended child.
- Scripts in `scripts/` run with `tsx --conditions=react-server` and load `.env.local`/`.env` (variables already in the environment win). The destructive ones (`db:semente`, the `s3-local` helpers) refuse anything that isn't `localhost`. Remember that an SSH tunnel also looks like localhost.

## Deploy (production = shared Gran VPS)

The full runbook is `deploy/README.md`. In short:
- It runs on `ssh granconsultoria.vps` as three containers: `carneiro-ziller-site`, `-db` and `-s3` (MinIO), defined in `deploy/docker-compose.vps.yml`, behind the shared `nginx-proxy` (vhost template in `deploy/nginx/`). The domain is `carneiroziller.com.br`, on the client's Cloudflare. `www` and the old temporary `carneiroziller.granconsultoria.com.br` redirect to it.
- `deploy/deploy.sh` runs **on the dev machine**. It opens an SSH tunnel to the VPS's loopback-only DB/S3 ports, migrates, then `docker build --network host` (the build reads the production DB, and secrets go in as a BuildKit secret), and ships the image with `docker save | ssh docker load`. The VPS never builds and holds no source code. Other modes: `deploy.sh admin "Nome" email`, `deploy.sh exemplos` and `deploy.sh importar-loft ...`.
- Photos are served from the site's own origin at `/cz-fotos/`, which nginx proxies to MinIO unchanged so S3 signatures stay valid. `S3_ENDPOINT` is therefore `SITE_URL`.
- The VPS is shared with other clients. Always run `nginx -t` before reloading, and never run bulk deletes against the bucket or the DB.

## Styling (three systems)

- The identity tokens (`--noite`, `--champanhe`, `--font-display`, `--font-sans`…) live in `:root` in `src/app/globals.css`, so all three systems share them.
- The **Home** (`src/components/home/`) uses **Tailwind v4**, with `@theme` in `src/app/globals.css` mapping the tokens to utilities (`bg-noite`, `text-champanhe`).
- The **grid, property and institutional pages** (and the 404) use plain CSS (`src/styles/cz-site.css`, `cz-imovel.css`), scoped under `.cz`. The title band (`.pg-cab`, `.pg-eyebrow`, `.pg-titulo`) is shared by `/imoveis` and `PaginaInstitucional`; `.pg-aviso` is the full-page notice (404, property not found or unavailable).
- Two things are plain CSS at the end of `cz-site.css`, **outside** the `.cz` scope, because the Home (Tailwind) uses them too: the shared chrome (`layout/Header`, `Footer`, `MenuDrawer`, `Logo`, `MarcaDagua`) and the property card `CardImovel` (`.cz-card*`), which is shared by the Home (Destaques), `/imoveis` and `/imovel` (Semelhantes).
- The **panel** uses `src/styles/cz-painel.css`.

## Design handoff and specs

- The visual source of truth is the Claude Design handoff (`docs/handoff/`, `carneiro-ziller-site-handoff/`). It is **gitignored and may not be present**. Code comments cite its "Lacunas" (gaps).
- Decisions are recorded in `docs/superpowers/specs/` and `plans/`. Comments marked "decisão do usuário" record choices the client made. Don't undo them.
- The sample properties and their photo dimensions are in `scripts/semente-imoveis.ts`. Production started with three of them (`EXEMPLOS` in `scripts/vps-exemplos.ts`).

## Tests

- Vitest sits next to the code as `*.test.ts(x)`, and also under `scripts/`. `src/lib/dados/testes.ts` gives each file a PGlite DB with the migrations applied and seeded users.
- The E2E tests (`e2e/`) check behaviour (no horizontal scroll, the drawer menu below 900px, navigation, axe WCAG 2 A/AA, and panel flows in `painel.spec.ts`). Keep the accessible names they rely on stable. The specs import `test`/`expect` from `e2e/base.ts`, which starts every session with the Home logo intro (`home/Intro`, 3 s, once per session) already seen; only `intro.spec.ts` turns that off.
