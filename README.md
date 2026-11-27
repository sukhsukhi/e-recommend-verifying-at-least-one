# Sector13 Track Manager

A phone-friendly app for running the Sector13 RC drift track day to day. It works offline and can be installed on your home screen.

## What it tracks

- **Track days**: each day you open, with type (open practice, competition, club night, private hire…), opening hours, layout and notes.
  - **Drivers in**: who came, entry type and price, and how they paid (cash, bank/card, or *owed*). Your regulars show as one-tap buttons.
  - **Shop sales** on the day, and **costs** such as prizes.
  - **Cash up**: the starting float plus cash taken, minus cash spent, gives what should be in the tin. Count it to see any difference, then "Bank the cash".
  - Profit for each day: entry fees, plus shop profit, minus that day's costs.
- **Money**: Cash and Bank balances, and any other accounts you add (PayPal, SumUp…). Covers money in, expenses by category (rent, electricity, carpet, barriers…), transfers between accounts, and "Count money" to bring a balance back in line with reality.
- **Stock**: tyres, pinions, spurs, bodies, drinks and so on, with cost and sell price, quantity, low-stock warnings, restocks (logged as spending), sales (logged as income, with profit worked out), stocktakes and write-offs.
- **Drivers**: visits, total spent, money owed (tap to mark as paid), waiver signed, member status, car, emergency contact, and a banned flag.
- **Jobs & maintenance**: a to-do list with due dates (repairs, things to buy, layout changes, events).
- **Reports**: profit for any month or year, a 12-month chart, attendance (average per day, new drivers, busiest day of the week), income and spending by category, best sellers, and a table of every track day. Exports CSV files for your accountant.

Entries, shop sales and restocks update your account balances automatically, so nothing needs entering twice.

## Using it

1. Host the folder somewhere. The simplest option is **GitHub Pages**: repo *Settings → Pages → Deploy from branch*, then pick this branch and `/ (root)`.
2. Open the link on your phone and choose **Add to Home Screen**.
3. Go to **More → Settings** and set your entry prices and each account's **starting balance** (what was in the cash tin and the bank on the day you start).
4. If you want to look around first, use *Settings → Load example data*. **Erase everything** afterwards before you start for real.

## Your data and backups

All data is stored **on the device you use** (in the browser's local storage). It is not uploaded anywhere, which also means:

- Use **Settings → Download backup** regularly. The home screen reminds you after 7 days. Keep the file somewhere safe, such as email, Google Drive or iCloud.
- To move to a new phone, back up on the old one and choose **Restore from file** on the new one.

## Files

Plain HTML, CSS and JavaScript, with no build step: `index.html`, `styles.css`, `app.js`, `sw.js` (offline support), `manifest.webmanifest` and `icons/`.
