# Neon Pallets — Free Setup & Deployment Guide

Neon Pallets is designed to stay **$0/month** forever. No keys or secrets are embedded in the repository or required at build time—your personal API key and OAuth Client ID live only in your browser's local IndexedDB Settings.

---

## 1. 100% Free Local-First Usage (Zero Accounts Required)

You can use Neon Pallets immediately without creating any cloud API keys:
1. Open the app on your phone or Samsung Book 5 at `https://jccottrell18-source.github.io/neon-pallets/` (or locally via `npm run preview`).
2. Install it as a PWA:
   - **Android / Chrome**: Tap **Install app** (or browser menu -> **Add to Home screen**).
   - **Windows / Edge / Chrome (Samsung Book 5)**: Click the **Install** icon in the address bar.
   - **iOS Safari**: Tap **Share -> Add to Home Screen**.
3. All pallets, items, audit logs, sales ledger entries, and mileage logs persist locally in IndexedDB and work offline.
4. Use **Settings -> Export Backup JSON** regularly to save a copy to your computer or Google Drive folder.

---

## 2. Adding a Free-Tier Gemini API Key (Optional AI Intake & Lookup)

1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and sign in with your Google account.
2. Click **Create API key** (the free tier requires no billing card for standard rate-limited usage).
3. In Neon Pallets, open **Settings & Sync**, paste the key into **Gemini API Key**, and keep the default model **`gemini-3.6-flash`** (with automatic fallback to `gemini-3.5-flash-lite` and `gemini-3.8-flash` if rate-limited).
4. If you are offline or leave the key blank, Neon Pallets gracefully falls back to manual intake, local SKU/UPC matching, and offline QR/barcode scanning.

---

## 3. Setting Up Free Google Drive Sync (Target Folder `1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct`)

Neon Pallets uses **Google Identity Services (GIS)** client-side OAuth directly from your browser—no backend server is required.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a free project (e.g., `neon-pallets-sync`).
2. Enable the **Google Drive API**:
   - Navigate to **APIs & Services -> Library**, search **Google Drive API**, and click **Enable**.
3. Configure the **OAuth consent screen**:
   - Choose **External** (or Internal if using Google Workspace).
   - Fill in App Name (`Neon Pallets`) and your email.
   - Under **Test users**, add your own Google email address (while in Testing mode, you do not need Google app verification—just authorize your own account).
4. Create an **OAuth 2.0 Web Client ID**:
   - Go to **APIs & Services -> Credentials -> Create Credentials -> OAuth client ID**.
   - Application type: **Web application**.
   - **Authorized JavaScript origins**:
     - `https://jccottrell18-source.github.io`
     - `http://localhost:5173` (optional, for local `npm run dev`)
     - `http://127.0.0.1:4173` (optional, for local `npm run preview`)
   - Copy the generated **Client ID** (ends in `.apps.googleusercontent.com`).
5. In Neon Pallets -> **Settings & Sync**:
   - Paste your **Google OAuth Client ID**.
   - Confirm **Target Drive Folder ID** is set to:
     `1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct`
   - Click **Connect & Sync with Google Drive**.
   - Neon Pallets automatically looks up existing subfolders inside `1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct` (`Backups`, `Trader Bucks Statements`, `Invoices & Manifests`, `Exports & Media`) before creating any missing ones so duplicates are never created.
   - *Note on `drive.file` vs full `drive` scope*: If Google Drive returns `403`/`404` when writing into a pre-existing folder not created by the app, toggle **"Use Full Drive Folder Access Scope"** in Settings (or let Neon Pallets create an app-owned `"Neon Pallets"` backup folder automatically).

---

## 4. Hosting Free on GitHub Pages (`jccottrell18-source/neon-pallets`)

1. Ensure your repository on GitHub is named `neon-pallets` under `jccottrell18-source` (public repo = 100% free GitHub Pages & GitHub Actions minutes).
2. Verify `.gitignore` is intact before pushing so local folders (`Backups/`, `Exports & Media/`, `Invoices & Manifests/`, `Trader Bucks Statements/`, `*.zip`) are never uploaded.
3. Push the `main` branch to GitHub:
   ```bash
   git remote add origin https://github.com/jccottrell18-source/neon-pallets.git
   git push -u origin main
   ```
4. In GitHub repository **Settings -> Pages**:
   - Set **Source** to **GitHub Actions**.
5. The included workflow `.github/workflows/deploy.yml` automatically runs `npm ci`, typecheck, tests, and `VITE_BASE_PATH=/neon-pallets/ npm run build`, then deploys `./dist` to:
   `https://jccottrell18-source.github.io/neon-pallets/`

---

## 5. Local Development Notes (Standard Clones vs. Google Drive Mounts)

- **Standard local clones (Windows NTFS `C:\`, macOS, Linux)**: Clone from GitHub and run `npm ci` directly in the repository folder.
- **Google Drive for Desktop (`H:\` virtual `FAT32`)**: Google Drive mounts `H:\` as a virtual `FAT32` drive, which does not support NTFS directory junctions, rejects high-concurrency `npm` tar writes, and would try to sync thousands of `node_modules` files to Drive. Keep `h:\My Drive\Neon Pallets` clean (source only) and mirror to a local NTFS folder (excluding `node_modules`, `.git`, `dist`, and personal Drive data folders) when running `npm ci`, `typecheck`, `build`, or `test`.
