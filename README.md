# Shopwise

A small-shop sales and stock tracker. The interface supports a local demo and a Supabase-backed multi-user setup.

## Run the demo

Requirements: Node.js 20.19+ or 22.12+.

```sh
npm install
cp .env.example .env.local
# For a local-only demo, set VITE_DEMO_MODE=true in .env.local
npm run dev
```

Demo data is stored in this browser only. It is not shared, backed up, or suitable for real shop records.

## Configure Supabase

1. Create a Supabase project.
2. In the Supabase SQL editor, run the migrations in `supabase/migrations/` in timestamp order. If the initial schema is already installed, run only the newer migrations.
3. Copy `.env.example` to `.env.local`.
4. Set `VITE_DEMO_MODE=false`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` using the project URL and publishable anon key from Supabase project settings.
5. Never put a service-role key in a `VITE_` variable or browser code.
6. In Supabase Auth → URL Configuration, set the Site URL to `https://shopwise.sasumanasseh54.workers.dev` and add `https://shopwise.sasumanasseh54.workers.dev/**` to Redirect URLs. Also allow `com.shopwise.app://auth/callback` for Android and your localhost origin for development. If a redirect is not allow-listed, Supabase can fall back to the Site URL; a Site URL left on an old Vercel host can send email links to a 404 page. If customizing the reset email template, use Supabase's confirmation URL / redirect destination instead of hard-coding the old host. For a public service, configure email confirmation, SMTP, authentication rate limits, and owner MFA before launch.
7. Run `npm run dev`, create an owner account, create a shop, then add products.

The migration enables row-level security for shop, product, sale, and sale-item records. `record_sale` validates shop membership, locks stock rows, checks quantities, calculates totals from database prices, and writes the sale and stock changes in one transaction.

Shop owners can void sales from the Recent sales list. Voiding keeps the sale record for the audit trail, restores its item quantities to stock, and excludes it from sales totals and reports. The action is atomic in Supabase and can safely be retried; the local demo stores the same status in browser storage.

The sign-in screen's **Forgot password?** action sends a recovery email. The link returns web users to the active Shopwise host and opens the password form; Android uses the `com.shopwise.app://auth/callback` deep link. The user enters and confirms a new password, then signs in again. `VITE_AUTH_REDIRECT_URL` can override the web redirect during a build; otherwise Shopwise uses the host currently serving it. Ensure the matching URL is allow-listed in Supabase Auth as described above.

Cashiers can record sales but cannot add products, change prices, or adjust inventory. Product creation and inventory changes are restricted by both the interface and database policies. For Mobile money, the cashier selects MTN MoMo or Airtel Money, checks the provider app, enters the receipt reference, and confirms the amount and shop account. Shopwise records who confirmed and when, and rejects a reused receipt reference within that shop. This is a manual attestation, not an API verification; a dishonest cashier could still falsely confirm a payment. Shopwise does not issue refunds.

The database caps successful sales at 60 per cashier per minute to reduce bulk-sale abuse. This does not replace gateway-level request throttling for invalid or failed requests. No customer phone number or PIN is collected for manual Mobile money confirmation.

## Product costs, expenses, profit/loss, and cashier accounts

Run `20261212000000_cost_and_roles.sql` and then `20261213000000_expenses_and_net_profit.sql` after the earlier migrations. Owners enter the unit cost before the selling price; the form previews gross profit or loss per item. Cost is saved with each new sale item so later cost changes do not rewrite past sales. Existing products have no known cost until an owner sets it in Product stock, and historical sales without a recorded cost are marked unavailable rather than treated as zero-cost sales.

Owners can add and remove dated expenses in Reports → Shop expenses, with categories for rent, wages, transport, utilities, supplies, and other costs. **Gross profit/loss = sales revenue − cost of goods sold. Net profit/loss = gross profit/loss − recorded expenses.** Shopwise shows these totals for today and the current week. The date-range database summary includes all matching sales and expenses rather than relying on the sales table's 200-row display limit. If any sale in a period has no saved product cost, gross and net profit/loss for that period are unavailable. Expense and cost records are owner-only in both the app and database; cashiers cannot read them.

To add a cashier, have them create a Shopwise account with their email first. An owner can then add that registered email under Team accounts. Cashiers can record sales; owners can manage products and costs, restock, void sales, view financials, and add or remove cashiers. These account-management actions are owner-checked in the database.

## Build and deploy

```sh
npm run build
npm run preview
```

## Android app

The Android app packages the existing responsive Shopwise interface using Capacitor.

Requirements: Node.js 24+, Java 21, Android Studio, and Android SDK Platform 36. To launch the checked-in native project for the first time:

```sh
npm install
npm run android:sync
npm run android:open
```

In Android Studio, select an emulator or connected Android device and run the `app` configuration. For subsequent web changes, run `npm run android:sync` before launching Android Studio or rebuilding the APK. If regenerating the native project from a web-only checkout, run `npx cap add android` once before syncing. The application ID is `com.shopwise.app`.

Debug APK builds are copied as `Shopwise.apk` to `android/app/build/outputs/shopwise/debug/`. The Android bundle checks the public [`shopwise-downloads` manifest](https://raw.githubusercontent.com/Manasseh-sudo/shopwise-downloads/main/latest.json) on launch and when it returns to the foreground. It shows an in-app update notice when that manifest's version is newer than the installed app.

```json
{
  "version": "1.0",
  "downloadUrl": "https://github.com/Manasseh-sudo/shopwise-downloads/releases/latest/download/Shopwise.apk",
  "releaseNotes": "The current Shopwise Android release."
}
```

For each update, increment both Android version fields and build a debug APK with the same development signing key: `cd android && ./gradlew assembleDebug -PSHOPWISE_VERSION_CODE=3 -PSHOPWISE_VERSION_NAME=1.0.2`. Upload `android/app/build/outputs/shopwise/debug/Shopwise.apk` as an asset in a new release in `Manasseh-sudo/shopwise-downloads`, then update `latest.json` there with the same version and release notes. Keep the same signing key for APK updates. This is an in-app notice; it cannot alert a user while Shopwise is closed.

For production builds, configure `VITE_DEMO_MODE=false`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` before syncing/building, just as for web deployment. Add `com.shopwise.app://auth/callback` to the Supabase Auth redirect allow list for Android signup confirmation and password recovery links. The app handles these links through Android deep linking. Demo mode stores data only on that device and is not suitable for real shop records.

Deploy the generated `dist/` directory to a static host. Set `VITE_DEMO_MODE=false`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` in the **build environment**, then rebuild and redeploy. Vite embeds these values when it builds the frontend. For Cloudflare Workers, adding them only as Worker runtime variables/secrets does not change an already-built frontend; make them available to the build step (or set them in `.env.local` before building locally and deploy the resulting `dist/`). If the deployed app shows “Connect your shop database,” its current bundle was built without one or both values. The URL and publishable anon key are public client configuration; never use a service-role key in the browser. The `public/_headers` file provides security headers on hosts that support the Netlify/Cloudflare Pages `_headers` format. For other hosts, configure equivalent response headers in the host dashboard, and add your Supabase URL to the Content-Security-Policy `connect-src` directive if it uses a custom domain. Database RLS is the data access boundary. Do not launch until production Auth URLs, email delivery, authentication rate limits, owner MFA, database backups, and privacy/support details are configured.

## Current limitations

- This is an initial production foundation, not a fully launched service. Hosting, a Supabase project, real email delivery, terms/privacy pages, monitoring, and operational backups still need configuration.
- Product stock is tracked as whole units. No barcode scanning, receipt printer, multi-shop switching, offline sale queue, or customer-credit ledger yet.
- Credit is recorded as a payment method, not as a receivables ledger.
- Demo mode is local-only and must remain disabled in production builds.
