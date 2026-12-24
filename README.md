# Budget

A lightweight mobile web app for logging budget transactions directly into your own Google Sheet.

- **Live Web App**: [https://cstarke.github.io/budget/](https://cstarke.github.io/budget/)
- **Template Google Sheet**: [Open Template Sheet](https://docs.google.com/spreadsheets/d/1Lc_h2783X5wQ55_hJs01Z-EAmZ9p2if0uVGjQfGlqG0/edit?usp=sharing)

> **New here?** Jump straight to Section 3 — [**Step-by-Step Setup Guide**](#3-step-by-step-setup-guide) — to copy the template Google Sheet and connect your phone in a few minutes.

## Contents

1. [What It Does](#1-what-it-does)
2. [How From and To Accounts Work](#2-how-from-and-to-accounts-work)
3. [Step-by-Step Setup Guide](#3-step-by-step-setup-guide)
4. [Using the App](#4-using-the-app)
5. [Customizing Your Google Sheet](#5-customizing-your-google-sheet)
6. [App Settings and Features](#6-app-settings-and-features)
7. [Updating the Google Apps Script](#7-updating-the-google-apps-script)
8. [Troubleshooting](#8-troubleshooting)
9. [Repository Structure](#9-repository-structure)

---

## 1. What It Does

Budget is built for fast, one-handed expense logging on your phone:

- **Quick Mobile Entry**: ATM-style dollar keypad, quick date pills (**Today**, **Yesterday**, **Custom**), and full-screen radial chip pickers.
- **3D Quick Fill Wheel**: Flick through saved presets to auto-fill description, dollar amount, category, and accounts in one motion.
- **Live Account Balances**: View **Total Net Worth** and per-account running balances synced directly from your Google Sheet.
- **Recent & All Transactions**: View recent entries, browse your entire multi-year history, search across all fields, filter by date/amount/accounts, and edit, skip, or delete transactions from your phone.
- **Offline-First Sync**: New transactions, edits, and deletions are saved locally when you have no signal and batch-sync automatically when you reconnect.
- **Continuous Single-Tab Ledger**: All transactions live on a single unified `Transactions` tab across all years, keeping formulas simple and edits synchronized in one place.

---

## 2. How From and To Accounts Work

Every transaction in Budget is tracked as money moving from a source (**From**) to a destination (**To**). This single concept covers spending, income, and transfers:

- **Spending (Expenses)**:
  - **From**: The account you paid with (e.g., `Checking`, `Credit Card`, `Cash`).
  - **To**: `Spending`.
  - Money leaves your account and counts toward your spending. Shown in **Red**.
- **Income**:
  - **From**: `Income`.
  - **To**: The account where the money was deposited (e.g., `Checking`, `Savings`).
  - Money enters your account and increases your balance. Shown in **Green**.
- **Transfers (Between Accounts)**:
  - **From**: The sending account (e.g., `Checking`).
  - **To**: The receiving account (e.g., `Savings`, `Credit Card`, `Venmo`).
  - Money moves between accounts without changing your total net worth. Shown in **Yellow**.

### Built-In Account Guardrails
- **Auto-Swap**: Selecting an account that is already chosen in the opposite field (**From** vs. **To**) automatically swaps them instead of creating an invalid `Checking → Checking` entry.
- **Income/Spending Protection**: `Income → Spending` is prevented automatically when picking accounts or submitting.

---

## 3. Step-by-Step Setup Guide

Follow these steps to copy the sheet and connect it to the mobile app:

### Step 1: Copy the Google Sheet Template

1. Open the [Budget Template Sheet](https://docs.google.com/spreadsheets/d/1Lc_h2783X5wQ55_hJs01Z-EAmZ9p2if0uVGjQfGlqG0/edit?usp=sharing).
2. Click **File > Make a copy** to save your own copy to your Google Drive.
3. The backend script is already attached inside your copied sheet.

### Step 2: Deploy the Google Apps Script Web App

1. In your copied Google Sheet, open **Extensions > Apps Script**.
2. Click the blue **Deploy** button in the top right and select **New deployment**.
3. Click the gear icon next to *Select type* and pick **Web app**.
4. Set the deployment options:
   - **Description**: `Budget Backend` (or any name you prefer)
   - **Execute as**: `Me (<your-email>)`
   - **Who has access**: `Anyone` *(This lets your phone send entries to your script without signing in with OAuth every time. Your sheet remains private to your Google account; only requests containing your deployment URL can read or write transactions.)*
5. Click **Deploy**.
6. Authorize access when prompted:
   - Click **Authorize access** and choose your Google account.
   - If Google displays *"Google hasn't verified this app"*, click **Advanced** in the bottom left, then click **Go to Budget Helper (unsafe)**.
   - Click **Allow**.
7. Copy the **Web App URL** ending in `/exec`.

### Step 3: Connect the Mobile App

1. Open [https://cstarke.github.io/budget/](https://cstarke.github.io/budget/) in your phone's browser.
2. Tap the **Settings** gear icon in the top right.
3. Paste your **Web App URL** into **Google Apps Script Web App URL**.
4. Tap **Save & Sync**. The header status dot turns green and pulls your categories, accounts, and recent transactions from your sheet.
5. *(Optional)* Configure **Set Default Inputs** so new entries open with your most common choices pre-selected.

### Step 4: Add to Your Home Screen

Install the app so it launches fullscreen like a native phone app and works offline:

- **iPhone (Safari)**: Tap **Share** (square with upward arrow) > scroll down and tap **Add to Home Screen** > tap **Add**.
- **Android (Chrome)**: Tap the **Menu** (three dots in the top right) > tap **Add to Home screen** (or **Install app**).

---

## 4. Using the App

### Header & Status Controls
- **Budget Logo (top-left)**: Tap to clear cached app files and force-reload to the latest deployed version.
- **Status Indicator**:
  - **Gray dot**: Offline or setup required.
  - **Blue pulsing dot**: Syncing dropdown options or queued changes.
  - **Green dot**: Connected to your sheet (`Connected: Transactions`).
- **Script Update Banner**: An amber bar under the header saying *Your sheet's script needs an update* appears when your sheet's Google Apps Script is older than the app needs. Tap it for a step-by-step guide (see [Section 7](#7-updating-the-google-apps-script)). The app keeps working until you update.
- **Pending Queue Badge**: Appears in amber next to the status text (e.g., `2 pending`) whenever entries, edits, or deletions were saved offline. Tap it anytime to retry syncing immediately.
- **Wallet Icon (top-right)**: Opens **Account Balances**, displaying your **Total Net Worth** card, per-account balances with sheet column tags, and sync timestamp. Cached offline and refreshable via the refresh button.
- **Settings Gear (top-right)**: Opens **Settings**.

### Main Entry Screen
- **Dollar Amount**: Works like an ATM keypad—digits shift left from cents (e.g., typing `430` enters `$4.30`; `128567` enters `$1,285.67`). Pressing **Enter** moves focus to **Description**.
- **Date**: Choose **Today**, **Yesterday**, or **Custom**.
- **Description & Quick Fill Wheel**:
  - Type directly into **Description** (the field expands to full width; pressing **Enter** opens the **Category** selector), **or**
  - Scroll/flick the **Quick Fill Wheel** on the right to choose a saved preset and auto-fill Description, Amount, Category, From, and To. Tap the `×` reset button on the right to clear back to manual entry.
- **Category, From, To**: Tap any pill to choose from the centered radial picker.
- **Add Transaction**: Saves immediately to your local history, plays the droplet splash animation (if enabled), clears the form for the next entry, and syncs to your sheet in the background.

### Recent Transactions & Editing
- Tap **Recent Transactions** below **Add Transaction** to view your latest 6 entries (`Date · Category`).
- **Undo Last Transaction**: Deletes the top recent transaction (or cancels it from the offline queue if not yet synced).
- **Edit Transaction**: Tap any row in **Recent Transactions** or **All Transactions** to edit its Description, Amount, Date, Category, From, To, toggle **Skip from Calculations**, or **Delete** it.
  - Changing a transaction's date automatically moves it into its correct chronological row in the sheet.
  - Keeping the same date updates the row in place.

### All Transactions, Search & Filters
- Tap **See All Transactions** at the bottom of **Recent Transactions** to open the full multi-year history view.
- Transactions are grouped under sticky centered date headers (`Today`, `Yesterday`, or human-readable date) and show `Category · From → To` on each row.
- **Search**: Type into the search box to match descriptions, categories, accounts, dates, or dollar amounts in real time.
- **Filter Transactions**: Tap the filter icon next to the search box to filter by **Date Range**, **Dollar Amount Range**, **Category**, **From**, and **To** (**Apply Filters** / **Reset**).

---

## 5. Customizing Your Google Sheet

Here is what you can safely adjust in your spreadsheet and what to avoid so formulas and syncing continue working properly.

### 1. Unified Ledger Sheet (`Transactions` Tab)

#### Columns A through F: Transaction Data
These columns store each transaction in fixed positional order: **Date** (A), **Description** (B), **Category** (C), **From** (D), **To** (E), and **Amount** (F).

- **What you can edit**:
  - Edit any existing cell in Columns A–F directly in Google Sheets at any time.
  - Type new entries manually into the next open row.
- **What you should NOT do**:
  - **Do not add cell borders to Columns A–F**: The script clears borders in Columns A–F whenever it writes or updates entries to prevent formatting artifacts.
  - **Do not delete entire rows using right-click "Delete row" in Google Sheets**: Deleting whole rows shifts rows upward and disrupts the running balance formulas in the balance columns below. To remove a row manually in the sheet, clear the contents of cells A–F instead, or delete/undo the transaction from the mobile app.
  - **Do not insert blank rows between transactions**: Column A dates determine row count and chronological placement; empty gaps in the middle can disrupt sorting and next-row detection.
  - **Do not rename or rearrange Columns A–F**: Data is read and written strictly by position (`A` = Date through `F` = Amount).

#### Columns G up to Column "X": Running Balances & Net Worth
Account balances and Net Worth are read dynamically from **Column G** up to the column right before Column **"X"**.

- **What you can edit**:
  - **Starting balances in Row 2**: Enter your initial account balances in Row 2 during setup so running balances match your real accounts.
  - **Adding accounts**: You can insert additional account columns before Column **"X"** and they will automatically appear in the app's **Account Balances** screen. Any header named `Total Net Worth`, `Net Worth`, or `Total` is displayed as the Net Worth hero total (if absent, the app sums all account columns).
- **What you should NOT do**:
  - **Do not edit formulas in Row 3 downward**: These cells compute running balances after each transaction.

#### Column "TxID": Hidden Transaction IDs
- **What it is**: A hidden column headed **`TxID`**, created automatically just after Column **"X"**. Every transaction gets a permanent ID here, which the app uses to find the exact row to edit or delete, even when two transactions look identical.
- **What you can do**:
  - Ignore it. Rows you type in by hand get an ID on the next sync, and rows you copy and paste get a new ID automatically.
  - Sort with **Data > Sort sheet** or move whole rows. The ID moves with its row.
- **What you should NOT do**:
  - **Do not edit, clear or delete the `TxID` column** or its header.
  - **Do not sort or cut/paste only Columns A–F**: that separates transactions from their IDs, and the app would then edit or delete the wrong row.

#### Column "X": Skip Checkbox
- **What it is**: An optional checkbox column whose Row 1 header is **`X`** (detected dynamically regardless of which column letter it occupies). Checking a row excludes that transaction from balance calculations—useful for notes, placeholder splits, or non-balance records.
- **How to edit**: Check or uncheck the box directly in the sheet, or toggle **Skip from Calculations** inside **Edit Transaction** in the app. Skipped entries show `· Skipped` in **Recent Transactions** and **All Transactions**.

### 2. Category Sheet (`Category` Tab)

Your mobile dropdown chips come from the native table named **`CategoryToFrom`** on the `Category` tab.

- **What you can edit**:
  - Add, rename, reorder, or remove items under **`Category`**, **`From`**, and **`To`** inside **`CategoryToFrom`** (the three columns can appear in any order).
  - Style category cells with background colors in the sheet for your own visual organization.
  - Other tables on the `Category` tab (such as `Spending by Category`) can have their own columns without interfering—the backend targets **`CategoryToFrom`** specifically.
- **What you should NOT do**:
  - Do not rename the **`CategoryToFrom`** table or its `Category`, `From`, and `To` headers.
  - Summary rows beginning with `"Total spent"` are ignored automatically; avoid placing unrelated non-option text inside those columns.
- **Updating your phone**: After changing options in the sheet, open **Settings** in the app and tap **Save & Sync**.

---

## 6. App Settings and Features

Open **Settings** (gear icon in the top right) to customize the app:

- **Set Default Inputs**: Pick default **Category**, **From**, and **To** values to pre-fill on app launch and after submitting a transaction.
- **Accent Color**: Switch between 7 preset accent themes (**Emerald**, **Mint Cyan**, **Sapphire**, **Royal Violet**, **Magenta**, **Crimson Rose**, **Amber Gold**).
- **Haptic Feedback**: Enable or disable tactile vibrations on buttons, pickers, and the Quick Fill wheel.
- **Animations**: Enable or disable the droplet splash animation on **Add Transaction**.
- **Quick Fill Settings**:
  - Tap **Quick Fill Settings** to open **Quick Fill Wheel** management.
  - Tap **+ Add Option** to create presets (with required description, optional dollar amount, and optional autofill Category/From/To), tap edit/delete icons on any item, or drag `☰` to reorder wheel slots.
  - **Export Presets**: Copies all Quick Fill presets to your clipboard as JSON.
  - **Import Presets**: Reads JSON from your clipboard (or opens a manual paste box if clipboard permission is blocked). When imported preset titles match existing ones, a **Resolve Conflicts** screen lets you choose **Keep Existing** or **Replace** per item (plus **Keep All** / **Replace All** bulk buttons).
- **Round-Up Savings (Hidden Easter Egg)**:
  - Hidden by default so the entry screen stays uncluttered unless intentionally turned on.
  - **Unlock / Hide**: Tap the version label at the bottom right of **Settings** (e.g., `v115`) **5 times** in succession.
  - **Per-Transaction Toggle**: When unlocked, a text button appears directly above **Add Transaction**. It automatically switches **on** (white, e.g., `$0.70 to Savings`) when **From** matches your configured activation account and **To** is `Spending`, and **off** (grey, `No round up this transaction`) otherwise. Tap it anytime to override for the current transaction.
  - **Companion Transfer**: Submitting with Round-Up active logs a second `Transfer` entry (`<Original Description> - Round Up`) for the spare change up to the next dollar. Whole-dollar amounts (e.g., `$5.00`) generate no companion transfer.
  - **Set Round Up Accounts**: When unlocked, a **Set Round Up Accounts** section appears in **Settings** to customize the activation **From** account (default: `Checking`) and target **To** account (default: `Savings`).

---

## 7. Updating the Google Apps Script

When a new version of the app needs a newer script, an amber **Script Update Banner** appears under the header. Tap it for a guide with these steps:

1. **Open your script**: tap **Open My Apps Script**, or open your Google Sheet and go to **Extensions > Apps Script**. (The direct button appears once your script is on a version that reports its ID.)
2. **Replace the code**: tap **Copy Latest Script** (or open **View on GitHub** on a computer). In `Code.gs`, select all the existing code, paste the new script over it, and click **Save**.
3. Click **Deploy > Manage deployments**.
4. Click the **Edit** pencil icon in the top right of your active Web App deployment.
5. Under **Version**, choose **New version**.
6. Click **Deploy**.

*(Deploying a New version preserves your existing `/exec` URL, so you do not need to change settings on your phone. Don't use **New deployment**, which creates a new URL.)*

7. Back in the app, tap **I've Updated: Check Again**. The banner disappears once the new script answers.

### For maintainers: script versions
- `BACKEND_VERSION` at the top of `Code.gs` is the script's version. Raise it by 1 whenever `Code.gs` changes.
- `MIN_BACKEND_VERSION` in `app.js` is the oldest script the app accepts. Raise it to match only when the app depends on the script change. Users then see the update banner.
- App-only releases leave both alone, so users aren't asked to redeploy for nothing. The test suite fails if `MIN_BACKEND_VERSION` is higher than `BACKEND_VERSION`.

---

## 8. Troubleshooting

- **"Failed to fetch" or connection error in the app**:
  - Confirm the URL in **Settings** ends with `/exec` (not `/edit` or `/dev`).
  - Under **Deploy > Manage deployments**, ensure **Who has access** is set to **Anyone**.
- **An edit or delete showed "couldn't be applied"**:
  - The transaction was changed or removed in the sheet. The app refreshes its list. Make the change again on the refreshed entry.
- **Dropdown chips don't match the sheet**:
  - Open **Settings** and tap **Save & Sync**.
  - Verify your categories and accounts are inside the native **`CategoryToFrom`** table on the `Category` tab.
- **Running balances look broken or out of sync**:
  - Usually caused by deleting a whole row in Google Sheets instead of clearing cells A–F. Select a working formula cell in the row above the issue and drag its fill handle downward across the affected rows.
- **Balances screen is empty or missing newly added accounts**:
  - Make sure you updated Apps Script and deployed a **New version**, and that your account balance columns sit between Column **G** and Column **`X`**.
- **App looks stuck on an older version**:
  - Tap the **Budget logo** in the top-left corner of the header to purge Service Worker caches and hard-reload the latest release.
- **Apps Script edits didn't take effect**:
  - Re-deploy under **Manage deployments** and verify you picked **New version** under **Version**.

---

## 9. Repository Structure

```
budget/
├── index.html                    # Mobile PWA markup
├── style.css                     # Dark theme, layout & animations
├── app.js                        # Core client logic, offline queue, wheel & views
├── sw.js                         # Service worker for offline caching
├── manifest.json                 # Web App Manifest
├── VERSION                       # Current app version number
├── bump.js                       # Version bump helper for assets & service worker
├── README.md                     # Setup & user documentation
├── icons/                        # App icons
│   ├── icon.svg                  # Vector PWA icon
│   └── apple-touch-icon.png      # iOS home screen icon (180x180)
├── .github/workflows/
│   └── deploy.yml                # GitHub Pages deployment workflow
└── google-apps-script/
    ├── Code.gs                   # Google Apps Script backend
    └── appsscript.json           # Apps Script project manifest
```
