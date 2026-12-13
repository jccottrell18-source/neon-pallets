# Neon Pallets

**100% free, single-user, local-first Progressive Web App (PWA)** for wholesale pallet liquidation, multi-booth Trader Bucks inventory tracking, camera QR/barcode audits, CSV sales reconciliation, Schedule C tax accounting, and Google Drive backup sync.

Live GitHub Pages URL (when deployed):
`https://jccottrell18-source.github.io/neon-pallets/`

---

## Core Capabilities

- **100% Free & Local-First**: Runs entirely in your browser using **IndexedDB** (`neon_pallets_db`) and a Service Worker for offline operation on phones and Samsung Book 5 laptops. No backend server, no Firebase, and no monthly hosting fees.
- **Pallet Management & Landed Cost Weighting**: Track `merchandisePrice + buyersPremium + inboundFreight + otherLandedFees` and allocate MSRP-weighted COGS across sellable items (automatically zeroing damaged/unsalvageable write-offs).
- **Multi-Booth & Multi-Location Support**: Native support for `713` / `713-CRA` (Crawfordsville), `713-LAF` (Lafayette), plus unlimited user-defined booths and locations with strict per-booth isolation and QR booth transfer scanning.
- **Camera Scanning & Free-Tier Gemini AI Lookup**: Scan QR price tags and 1D/UPC barcodes with your phone camera, or snap photos of individual/group tools for AI identification and eBay/Facebook listing copy using your own free-tier Gemini API key in Settings. Missing API keys or offline mode fail gracefully and keep manual entry working.
- **Seamless Backup JSON & Trader Bucks CSV Reconciliation**:
  - Import and export full `wholesale_inventory_backup_*.json` files verbatim (preserving Active, Sold, Stolen, Damaged counts, pallet links, booth tags, and cost/price fields).
  - Reconcile raw Trader Bucks Monthly Vendor CSV statements (including repeated headers, mojibake, rent/VIP fees, balance transfers, and hard-copy receipts) plus direct cash sales.
- **Safety Restore Points & Google Drive Sync**: Automatic pre-action restore points in IndexedDB, manual JSON backup export/import, and optional client-side Google Identity Services (GIS) Drive sync targeting your **Neon Pallets** Google Drive folder (`1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct`).
- **Schedule C Tax Hub & Mileage Log**: Part I/II/III Schedule C rollup, year-aware IRS mileage rates, and Schedule C / Wave Accounting CSV exports.

---

## Quick Start (Local Development)

```bash
npm install
npm run dev
```

> **Google Drive for Desktop (`H:\` virtual FAT32) Note**: Standard clones on local NTFS, macOS, or Linux drives run `npm ci` / `npm install` directly. If you are working directly inside a Google Drive for Desktop mount (`H:\My Drive\...`, which mounts as virtual `FAT32`), keep `node_modules/` off `H:\` and mirror source files to a local NTFS directory for `npm ci`, builds, and tests (see [SETUP.md](./SETUP.md)).

Build & verify production PWA:

```bash
npm run typecheck
npm test
npm run build
npm run preview
```

Run Playwright E2E & responsive viewport checks (`390x844` phone & `1280x800` / `1536x960` Samsung Book 5):

```bash
npm run test:e2e
```

---

## Personal Data & Workspace Privacy

Your personal folders (`Backups/`, `Exports & Media/`, `Invoices & Manifests/`, `Trader Bucks Statements/`, and `wholesale-pallet-inventory-tracker-main.zip`) are explicitly listed in `.gitignore` so personal business records and receipts are never committed or pushed to GitHub.

For step-by-step instructions on setting up your free Gemini API key, Google Cloud OAuth Web Client ID for Drive sync, and GitHub Pages deployment, see **[SETUP.md](./SETUP.md)**.
