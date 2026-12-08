# Shopwise

A small-shop sales and stock tracker. The interface supports a local demo and a Supabase-backed multi-user setup.

## Run the demo

Requirements: Node.js 20.19+ or 22.12+.

```sh
npm install
cp .env.example .env.local
npm run dev
```

Demo data is stored in this browser only. It is not shared, backed up, or suitable for real shop records.

## Configure Supabase

1. Create a Supabase project.
2. In the Supabase SQL editor, run `supabase/migrations/20261207000000_initial_schema.sql`.
3. Copy `.env.example` to `.env.local`.
4. Set `VITE_DEMO_MODE=false`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` using the project URL and publishable anon key from Supabase project settings.
5. Never put a service-role key in a `VITE_` variable or browser code.
6. Configure the Supabase Auth site URL and redirect URLs for localhost and the production domain. For a public service, configure email confirmation and SMTP before launch.
7. Run `npm run dev`, create an owner account, create a shop, then add products.

The migration enables row-level security for shop, product, sale, and sale-item records. `record_sale` validates shop membership, locks stock rows, checks quantities, calculates totals from database prices, and writes the sale and stock changes in one transaction.

## Build and deploy

```sh
npm run build
npm run preview
```

Deploy the generated `dist/` directory to a static host. Set the three `VITE_` variables in that host's build environment. The URL and anon key are public client configuration; database RLS is the security boundary. Do not deploy until the production Supabase Auth URLs, email delivery, database backup/retention, and privacy/support contact are configured.

## Current limitations

- This is an initial production foundation, not a fully launched service. Hosting, a Supabase project, real email delivery, terms/privacy pages, monitoring, and operational backups still need configuration.
- Product stock is tracked as whole units. No barcode scanning, receipt printer, multi-shop switching, offline sale queue, or customer-credit ledger yet.
- Credit is recorded as a payment method, not as a receivables ledger.
- Demo mode is local-only and must remain disabled in production builds.
