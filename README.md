# Nota Kasir

A till for a small Indonesian shop, installable on Android, Windows and iPhone.

## Fill the shop

An empty shop offers four ways to add products, and they can be mixed.

- **Foto barang** photographs one package. Name and category are filled in; you add the price and stock.
- **Foto nota pembelian** photographs a supplier's receipt. Products, quantities and costs appear as a list. Check every line, then save them all at once.
- **Impor daftar** reads a CSV file.
- **Ketik sendiri** is the plain form.

Later deliveries use the same receipt photo under **Stok > Dari nota**.

## Selling with the camera

**Pindai** opens the camera. A barcode adds the product straight away. For goods without a barcode, turn on **Kenali barang tanpa barcode** once on each device. That downloads about 39 MB. The camera then shows its best guesses with name and price, and the cashier taps the right one. Nothing is added from a guess alone.

It compares what it sees with the photos in **Stok**, so a product needs at least one photo. Four photos from different sides work best. In a test with 81 kinds of supermarket goods, many of them lookalikes, the right product came first about two times in three and was among the first three nearly nine times in ten.

Recognition runs on the device and works offline. Reading a package or a receipt needs internet: the photo goes to Cloudflare Workers AI, in the same Cloudflare account. The app doesn't keep receipt photos. Product photos are stored in the shop's database and open from a long random address without signing in.

## Connect Google Sheets

A small script inside your own spreadsheet receives the data. There is no Google Cloud project, key file or cost. Use a laptop, because the script editor is awkward on a phone.

1. In the app, open **Lainnya > Google Sheets** and press **Salin skrip**.
2. Open your spreadsheet and choose **Extensions > Apps Script**. Clear the editor, paste the script and save.
3. Next to **Services**, press **+**, choose **Google Sheets API**, then **Add**.
4. Press **Deploy > New deployment** and pick the type **Web app**. Set **Execute as** to **Me** and **Who has access** to **Anyone**, then press **Deploy**.
5. Allow access. Google warns that the app isn't verified, because the script is your own. Choose **Advanced**, then **Go to (project name)**.
6. Copy the web app URL, which ends in `/exec`. Paste it into the app and press **Hubungkan**.

"Anyone" means Google lets the request reach the script. The script then ignores every request that isn't signed with the key inside it. Don't share the script's text, and be careful whom you make an Editor of the spreadsheet, because editors can open the script and read the key.

If you ever change the script, choose **Deploy > Manage deployments > Edit > New version**. Saving alone doesn't update the live copy.

The app creates four tabs: Penjualan, Barang Terjual, Stok and Riwayat Stok. Changes usually arrive within a few seconds of each sale.

The copy runs one way, from the app to the sheet. Edits in the sheet don't change stock or prices, and the next sale can overwrite cells in the Stok tab. Keep your own formulas in a separate tab. If rows in the app's tabs get sorted or deleted, press **Tulis ulang semua** in the app.

## Security

- There are no passwords. Each person signs in with a passkey, checked by the device's fingerprint, face or PIN.
- Opening the app always asks again. A session needs a cookie that scripts cannot read and a key that exists only in the open window.
- The app locks after 5 idle minutes. Change this under **Lainnya > Toko**.
- The server checks every role, price, discount and stock level. A cashier cannot see cost prices, change stock, void a sale or open reports.
- Voids, staff changes, settings, backups and restores ask for a new fingerprint if the last one is older than 10 minutes.
- Voided sales stay on record. The activity log lists every price, stock and staff change.
- Strangers cannot get in, but they can still use up the 100,000 free requests a day by calling the app's real addresses. Made-up addresses don't count. A limit inside the app cannot stop this, because Cloudflare counts a request before the app sees it. Blocking it earlier needs Cloudflare's firewall, which works only on a domain of your own, not on a `workers.dev` address.

If a device is lost, sign in on another one with a recovery code, then remove the lost device under **Orang dan perangkat**. The code ends every open session, but the lost device's passkey stays valid until you remove it.

## Owners and cashiers

A cashier sells, prints and runs their own cash drawer. They see only their own sales and no cost prices. An owner can do everything, and a shop can have several.

Under **Lainnya > Orang dan perangkat**, an owner can:

- add a cashier or another owner, who joins through a one-time link
- press **Jadikan pemilik** to make a cashier an owner, or **Jadikan kasir** for the reverse
- press **Nonaktifkan** to shut someone out, owners included

All of these ask for a recent fingerprint and are in the activity log. Every owner has the same power, also over the other owners, so add only people you fully trust. Nobody can change their own account, so a shop always keeps at least one owner. Each owner gets their own recovery codes the first time they sign in as an owner.

## Backup and restore

**Lainnya > Cadangan** saves one file with products, photos, sales, stock, cash drawers, people, settings and the activity log. Keep it private, because it includes cost prices.

Passkeys, recovery codes and the Google Sheets link are not in the file. A stolen or altered file therefore lets nobody in, and restoring an old one can't bring back a device you removed.

**Pulihkan dari berkas**, on the same screen, puts a file back. Only an owner can do it, with a recent fingerprint.

- Products, photos, stock, cash drawers and shop settings become what is in the file. Stock and drawer entries made since then are replaced too, so the app first downloads what you have now.
- Everything is put in place in one step. If the connection drops or the file is damaged, nothing changes.
- Sales are never lost. If the shop has a sale or a void that isn't in the file, the restore is refused.
- People and devices already in the shop keep their access. People found only in the file are added as cashiers, even if they were owners; give each one a new invitation under **Orang dan perangkat**, and make them an owner again if needed.
- Offline sales waiting for the owner's approval are in the file too. Ones already in the shop stay, and so does what the owner decided.
- The activity log keeps its present entries and gains the ones from the file.

After losing the whole database, set the shop up again under the same name as before, then restore the file before selling anything.

In a local test, restoring 4,000 sales of three items with 500 products and 1,000 photos into an empty shop wrote about 73,000 database rows. The free plan allows 100,000 a day, so a shop with more than about 5,000 such sales may not fit in one day's allowance. For a mistake in the last 7 days, D1's own history is the other way back.

## Selling without internet

An open or already registered device keeps selling offline. Sales wait on that device and are sent when the connection returns. If a price or stock level changed in the meantime, the sale is kept and marked **Perlu dicek** for the owner. If a cashier's sale has a price the shop didn't use in the last 7 days, or a discount above the cashier limit, it waits under **Penjualan** and counts in no report, stock or drawer until the owner approves it. Clearing the browser's data before the sales are sent loses them.

## Printing

- **Normal print dialog** works everywhere and cuts the page to the receipt's length, 58 or 80 mm.
- **Direct Bluetooth** works in Chrome on Android and Windows with printers that support Bluetooth Low Energy.
- **Direct USB/COM** works in Chrome and Edge on Windows with printers that appear as a COM port.

The two direct options use standard ESC/POS commands. They have not been tried on a real printer.

## Limits

- Package and receipt reading makes mistakes, mostly with blurred or handwritten text. It never fills in a barcode.
- Quantities are whole numbers. Goods sold by weight need a product per pack size.
- A void cancels the whole sale. There are no partial returns.
- QRIS and transfer are recorded by hand. The app does not check that the money arrived.
- Passkeys belong to the web address. If you move the app to another domain, everyone has to register again.

## What runs where

| Part | Cloudflare service | Free limit |
|---|---|---|
| API and app files | Workers | 100,000 API requests a day |
| Shop data | D1, Asia-Pacific region | 500 MB, 100,000 rows written a day |
| Live updates and Sheets sync | Durable Object `Hub` | 100,000 requests a day |
| Reading packages and receipts | Workers AI | 10,000 neurons a day; the app stops at 250 photos |

A three-item sale writes about 50 rows by my count, so the free plan covers around 2,000 such sales a day. These limits are shared with the other Workers in the same account. If one is reached, Cloudflare refuses requests until 07.00 WIB and does not charge. Tills that are already open keep recording sales when the database, the internet or the daily request limit gets in the way, and send them later. A till that locks meanwhile can still be unlocked for selling; press **Masuk** on it afterwards to send the sales. D1 also keeps restorable history for 7 days on the free plan.

## Updating

An installed app downloads a new version in the background and uses it the next time it opens. While the app is open it shows **Versi baru siap**; press **Muat ulang** to switch straight away.

## Working on the code

Needs Node 22.

```
npm install
npm run dev       # local copy at http://localhost:8787, reads .dev.vars
npm test          # browser tests; needs Chrome and ffmpeg
npx wrangler login
npm run deploy    # builds, applies database changes, goes live
```

If the Worker is connected to this repository in Cloudflare (**Settings > Builds**), every merge to `main` goes live by itself. Database changes don't, so apply them before merging: `npx wrangler d1 migrations apply nota --remote`. To go back to an earlier version, use **Deployments** in Cloudflare.

`.dev.vars` needs `APP_SECRET` and `SETUP_TOKEN`, each a long random value. Set `CHROME` if Chrome is not at `/usr/bin/google-chrome`.

Workers AI runs only in Cloudflare's cloud, so the tests use a stand-in for it.

`worker/` is the API, `src/` the app, `shared/` the money rules both use, `migrations/` the database. `public/ai/` holds the recognition model, DINOv2-small by Meta (Apache 2.0), converted to ONNX and 8-bit, and ONNX Runtime Web by Microsoft (MIT). Their licences are in `licenses/`.
