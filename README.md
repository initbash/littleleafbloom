# Little Leaf Bloom

Online shop for children's audiobooks, eBooks and printable coloring books (PDF), with an admin dashboard.

## Run it on your computer (Windows)

1. Install **Node.js LTS** (version 18 or newer) from https://nodejs.org
2. Double-click **start.bat** in this folder.
   The first run installs dependencies, then the shop opens at http://localhost:3000
3. Open http://localhost:3000/admin and create your admin account (only possible once).

From a terminal instead: `npm install` then `npm start`.

## Admin dashboard (`/admin`)

- **Dashboard**: revenue, paid orders, average order, customers, open carts, 30-day revenue chart, top products, recent orders.
- **Products**: add, edit, hide/show, delete. Title, category, price, compare-at price, descriptions, badge (Popular!, New!), age range, featured on home page, sort order, cover image, free public preview, and the digital files customers download (MP3/M4A/M4B, PDF, EPUB, ZIP). Bundles unlock the files of the products ticked in them.
- **Orders**: search and filter, order detail, change status (paid, pending, refunded, cancelled, with optional Stripe refund), delete, CSV export.
- **Customers**: name, email, phone, orders, amount spent, items in cart; customer page with all orders and current cart; remove customer; CSV export.
- **Carts**: every open cart with its items, value, customer (if known) and last activity; abandoned carts flagged.
- **Sales**: revenue per day (7/30/90/365 days), by product, by category, refunds.
- **Settings**: Stripe status, change password, add or remove admins.

## Payments (Stripe)

Without a key the shop runs in **test mode**: orders complete without charging. To take payments:

1. Copy `.env.example` to `.env`.
2. Set `STRIPE_SECRET_KEY` (from https://dashboard.stripe.com/apikeys).
3. When the site is online, add a webhook in Stripe pointing to `https://YOUR-DOMAIN/stripe/webhook` with event `checkout.session.completed`, and put its signing secret in `STRIPE_WEBHOOK_SECRET`. Set `SITE_URL` to your domain and `COOKIE_SECURE=true`.
4. Restart the site.

## How customers get their files

After payment the customer lands on a private order page with download buttons (audiobooks also play in the browser; PDFs open for reading or printing). Customers can create an account to keep everything in **My Library**. Product files are stored in `private/files` and are only served to paid orders.

## Hosting on Render

`render.yaml` describes the whole setup: a $7/month web service, a 10 GB disk mounted at `/var/data` (database, uploaded books, local backups) and the settings.

1. Render dashboard > **New** > **Blueprint**, pick this repository, approve.
2. Fill in the prompted settings: `SITE_URL` (e.g. `https://littleleafbloom.onrender.com`, later your domain), Stripe keys; email and backup settings can stay empty for now.
3. After the first deploy, open the service **Logs** and copy the **Admin setup code**, then create the admin account at `/admin`.
4. Admin > Settings > **Connection check**: the first line must be your real IP address.
5. Stripe webhook: `https://YOUR-DOMAIN/stripe/webhook`, events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`; put the signing secret in `STRIPE_WEBHOOK_SECRET`.
6. Own domain: service > Settings > Custom Domains, add the DNS record shown, then update `SITE_URL`.

Every push to the repository's main branch redeploys automatically. Data on the disk is kept.

## Forgotten admin password

On Render: open the service, go to the **Shell** tab and run `node tools/reset-admin.js`. On Windows: double-click `reset-admin.bat`. Both work while the site is running. Pick the account, type the new password twice, then sign in at `/admin/login`.

## Backups and restore

A backup of the database and all uploaded files runs daily (kept 30 days) in `data/backups`, and off-site when `BACKUP_S3_*` is set (any S3-compatible storage). Admin > Settings > Backups shows the status. To restore on Windows: close start.bat and run `restore.bat`; on a server: `node tools/restore.js` with the site stopped.

## Where data lives

Inside the site folder, or inside `STORAGE_DIR` when set:

- `data/db.json` – products, customers, carts, orders, admins
- `uploads/covers`, `uploads/previews` – public images and previews
- `private/files` – the digital products

Back these folders up. Four sample products (from the design) are added on first run without files; edit or delete them in the admin.

## Fonts

Titles: Quicksand Bold · Text: Outfit · Buttons: Inter Medium (self-hosted, no Google requests).
