# Marketwise — Indian investing dashboard

A beginner-oriented static dashboard for Indian market prices, gold and silver history, a small stock watchlist, mutual-fund NAV history and transparent technical indicators. It avoids fabricating financial data or treating estimates as guaranteed returns.

## Publish

1. Push this repository to GitHub.
2. Open **Repository → Settings → Pages**.
3. Under **Build and deployment**, choose **GitHub Actions**.
4. Open **Actions → Update and publish market desk** and run the workflow.
5. Open the Pages URL shown under **Settings → Pages**.

## Data sources and refresh

The GitHub Actions workflow in `.github/workflows/live-data.yml` runs `market-live.mjs` every 30 minutes, commits `data.json`, and deploys the site. The collector downloads approximately one year of daily Yahoo Finance chart history for Nifty, Sensex, gold/silver futures, USD/INR and Brent. It also reads the official Nifty 50 constituent CSV from Nifty Indices, then fetches each constituent's price history from Yahoo Finance with bounded concurrency. Company names and industry labels are therefore sourced from the current index constituent file, not a hardcoded watchlist; the dashboard builds its industry filter from that snapshot and supports sorting by technical trend score, one-year price change or name. This is a Nifty 50 universe, not every listed Indian stock, and Yahoo Finance is an unofficial quote source. The collector also fetches current/open and forthcoming IPO issues from NSE's public endpoints and writes names, status, dates, price bands, segment and issue type into `data.json`; the browser reloads that snapshot every 15 minutes. GitHub may delay scheduled starts, and source feeds may be delayed, rate-limited or unavailable. The page labels metal values as India estimates based on COMEX futures converted to rupees with configurable import-duty/GST/dealer premiums. The workflow uses 12% for gold and 6% for silver; these are not live MCX or jewellery-shop quotes. The page displays snapshot timestamps and stale-data warnings.

Mutual-fund search and NAV history are requested from the free MFAPI.in service in the browser. The service provides scheme NAV records, but this dashboard does not claim to have live AUM or expense ratios. If either external service is unavailable, the dashboard shows an error rather than inventing data.

IPO names, dates, price bands and issue details are fetched dynamically from the NSE current-issue and all-upcoming-issues APIs. A failed IPO fetch is reported separately so it does not prevent market data from being collected. NSE does not provide the IPO's audited three-year financials in this feed; the dashboard does not invent an IPO score or return forecast. Use the SEBI DRHP/RHP filings and the NSE issue page to verify financials and final offer details.

For local testing:

```powershell
node market-live.mjs
python -m http.server 8000
```

Open `http://localhost:8000/` (or `http://localhost:8000/dashboard.html`). The root `index.html` redirects to the dashboard. Node 18 or newer is required for the collector; no npm packages are needed by the collector. You can also use any local static HTTP server. The page cannot fetch the local JSON when opened directly as a `file://` URL.

## Signals and limitations

- Metal and stock labels use a simple technical rule based on the 50/200-day moving averages and 14-day RSI. They are educational watch signals, not buy/sell instructions or price forecasts.
- Stock risk filters and scores use price volatility/trend only. Revenue, profit, debt, valuation and sector outlook require current filings and are not represented as assessed.
- Mutual-fund 1/3/5/10-year figures are historical point-to-point NAV CAGR, before investor taxes and exit loads. XIRR is calculated only from cash flows entered by the user.
- The weighted scorecard uses the requested 30/20/15/20/15 weights but asks the user to enter evidence-based ratings. Partial scores are marked; missing financial data is not silently assigned a score.
- Browser alerts require permission and the page to remain open. No alert is a promise of profit. The site is informational, not personalized investment advice.
