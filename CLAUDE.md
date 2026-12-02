# Vanagopal Kanakku – rules for anyone changing this app

## Production data is real and must never be lost

The live database (Neon Postgres connected to the Vercel project `vanagopal-kanakku`) holds the
association's actual accounts and the real login accounts created by flat owners. The owner
(repository admin) has instructed:

- **Never delete, truncate, reset or overwrite production data or user accounts.** That includes
  dropping or re-creating tables, "clean" re-imports, test data written to production, and
  migrations that rewrite existing rows.
- **Take a backup before any change that touches the database or ships new features**, and keep it.
  At minimum: download Ledger → Excel from the live app and keep it with the owner. Prefer a Neon
  branch/snapshot as well.
- **Schema changes must be additive** (new tables/columns with defaults). Never change the meaning
  of existing columns. `transactions.maint_paise` / `corpus_paise` are paise; do not convert them.
- **Backups run every 3 days** (owner's choice, not daily) to a private Vercel Blob store, and admins
  can press "Back up now". Never add code that deletes or prunes backups.
- **Imports must stay add-only.** The owner had the "replace all transactions" option removed;
  do not reintroduce any bulk delete/replace path.
- Every owner may see every flat's dues (owner's decision, 2 Dec 2026).
- Owner access: an "Owners Shared" login (`users.shared = TRUE`, role `owner`) whose username/password
  is shared in the owners' WhatsApp group (owner's decision, 2 Dec 2026). It must stay view-only, must
  never be able to change its own password or become admin, and is never forced to change its password.
  Personal one-time invite links also exist. Do not add open self-registration.
  Only the owner and one other person are admins.
- **Ask the owner before deploying.** The production branch currently deploys on every push.
- Never commit exported workbooks or any owner names, payments or credentials to this repository.

## Working on the code

- `npm test` runs against an in-memory embedded Postgres (PGlite) and never touches production.
- Local runs without `DATABASE_URL` use `data/pglite/`, never the live database.
- Running totals must match the original sheet: running balance = previous + income − expense,
  per fund, ordered by date then entry id.
