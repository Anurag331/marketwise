(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const money = (value, digits = 2) => Number.isFinite(value) ? '₹' + value.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
  const pct = (value) => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(2)}%` : '—';
  const dateFmt = (value) => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' });
  let snapshot = null;
  let metal = 'gold';
  let period = '3m';
  let fundCache = [];
  let notificationState = '';
  let hasRenderedSnapshot = false;

  function animatePrice(node, target) {
    const format = value => value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (hasRenderedSnapshot || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.textContent = format(target);
      return;
    }
    const started = performance.now();
    const duration = 220;
    node.classList.add('counting');
    const tick = now => {
      const progress = Math.min(1, (now - started) / duration);
      node.textContent = format(target * (1 - (1 - progress) ** 3));
      if (progress < 1) requestAnimationFrame(tick);
      else node.classList.remove('counting');
    };
    requestAnimationFrame(tick);
  }

  function movingAverage(values, n) {
    if (values.length < n) return null;
    return values.slice(-n).reduce((sum, value) => sum + value, 0) / n;
  }
  function rsi(values, n = 14) {
    if (values.length <= n) return null;
    const changes = values.slice(1).map((value, i) => value - values[i]);
    let gains = changes.slice(0, n).reduce((sum, change) => sum + Math.max(0, change), 0) / n;
    let losses = changes.slice(0, n).reduce((sum, change) => sum + Math.max(0, -change), 0) / n;
    for (const change of changes.slice(n)) {
      gains = (gains * (n - 1) + Math.max(0, change)) / n;
      losses = (losses * (n - 1) + Math.max(0, -change)) / n;
    }
    if (losses === 0) return 100;
    return 100 - 100 / (1 + gains / losses);
  }
  function volatility(values) {
    if (values.length < 20) return null;
    const returns = values.slice(-21).slice(1).map((value, i) => value / values.slice(-21)[i] - 1);
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length - 1);
    return Math.sqrt(variance * 252) * 100;
  }
  function setTag(node, text, type) {
    node.textContent = text;
    node.className = `tag ${type || ''}`.trim();
  }
  function historyFor(asset) {
    if (!snapshot) return [];
    if (asset === 'gold') return snapshot.goldHistory || [];
    if (asset === 'silver') return snapshot.silverHistory || [];
    return snapshot.quotes?.[asset]?.history || [];
  }
  function assess(values) {
    const closes = values.map(x => typeof x === 'number' ? x : x.close ?? x.price).filter(Number.isFinite);
    const last = closes.at(-1);
    const sma200 = movingAverage(closes, 200);
    const sma50 = movingAverage(closes, 50);
    const momentum = rsi(closes);
    if (!Number.isFinite(last) || !sma50 || !sma200 || momentum === null) return { label: 'HOLD', type: 'hold', why: 'Not enough history for the 50/200-day averages and RSI; no signal is shown.', score: null, rsi: momentum, sma200 };
    if (last > sma200 * 1.10 && momentum >= 70) return { label: 'SELL / CAUTION', type: 'sell', why: `Price is ${(last / sma200 * 100 - 100).toFixed(1)}% above its 200-day average and RSI is ${momentum.toFixed(0)} (momentum is stretched). This is a technical caution, not a price target.`, score: 35, rsi: momentum, sma200 };
    if (last < sma200 * 0.97 && momentum <= 35) return { label: 'BUY WATCH', type: 'buy', why: `Price is ${(100 - last / sma200 * 100).toFixed(1)}% below its 200-day average and RSI is ${momentum.toFixed(0)} (weak recent momentum). A falling price can keep falling; this is a watch signal, not a recommendation.`, score: 70, rsi: momentum, sma200 };
    return { label: 'HOLD / WAIT', type: 'hold', why: `No extreme combination: RSI ${momentum.toFixed(0)}; price ${last >= sma200 ? 'above' : 'below'} its 200-day average. The indicators are mixed or neutral.`, score: 55, rsi: momentum, sma200 };
  }
  function renderMarket() {
    const q = snapshot?.quotes || {};
    const items = [['Nifty 50', 'nifty'], ['Sensex', 'sensex'], ['USD / INR', 'usdinr'], ['Brent crude', 'brent']];
    $('#market-cards').replaceChildren();
    for (const [label, key] of items) {
      const quote = q[key];
      const card = document.createElement('article');
      card.className = 'card metric';
      card.innerHTML = `<div class="label"></div><div class="value"></div><div class="change"></div><div class="small"></div>`;
      $('.label', card).textContent = label;
      const value = $('.value', card);
      if (quote && Number.isFinite(quote.price)) {
        const displayValue = key === 'brent' && Number.isFinite(q.usdinr?.price)
          ? quote.price * q.usdinr.price
          : quote.price;
        animatePrice(value, displayValue);
      } else value.textContent = 'Unavailable';
      const change = $('.change', card);
      if (Number.isFinite(quote?.changePct)) {
        change.textContent = `${pct(quote.changePct)} today`;
        change.className = `change ${quote.changePct >= 0 ? 'positive' : 'negative'}`;
      } else change.textContent = 'Change unavailable';
      $('.small', card).textContent = key === 'usdinr' ? 'Rupees per US dollar' : key === 'brent' ? 'Approx. rupees per barrel' : 'Index points';
      $('#market-cards').append(card);
    }
    hasRenderedSnapshot = true;
    const fetched = new Date(snapshot?.fetchedAt || NaN);
    $('#updated-at').textContent = Number.isNaN(fetched.getTime()) ? 'Snapshot unavailable' : `Snapshot generated ${fetched.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`;
    const ageHrs = (Date.now() - fetched.getTime()) / 36e5;
    $('#market-status').textContent = Number.isFinite(ageHrs) ? ageHrs > 24 ? `Snapshot is ${Math.floor(ageHrs / 24)} day(s) old` : ageHrs < 1 ? 'Recently collected prices' : `Snapshot is ${Math.floor(ageHrs)} hour(s) old` : 'No timestamp available';
    const notice = $('#data-notice');
    notice.classList.toggle('error', ageHrs > 24 || !Number.isFinite(ageHrs));
    notice.textContent = ageHrs > 24 ? `The last successful price snapshot is ${Math.floor(ageHrs / 24)} day(s) old. Refresh the data before relying on any figures.` : 'Market quotes can be delayed and the feed is not exchange-certified real time. Always confirm the latest price with your broker.';
  }
  function drawChart() {
    const canvas = $('#metal-chart');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    const ctx = canvas.getContext('2d');
    const palette = getComputedStyle(document.documentElement);
    const chartLabel = palette.getPropertyValue('--chart-label').trim();
    const chartGrid = palette.getPropertyValue('--chart-grid').trim();
    const chartGreen = palette.getPropertyValue('--green').trim();
    ctx.scale(ratio, ratio);
    const width = rect.width, height = rect.height;
    ctx.clearRect(0, 0, width, height);
    const all = historyFor(metal).filter(p => Number.isFinite(p.price) && Number.isFinite(p.time));
    const days = ({ '1m': 31, '3m': 92, '6m': 183, '1y': 366 })[period] || 92;
    const cutoff = Date.now() - days * 864e5;
    const points = all.filter(p => p.time >= cutoff);
    if (points.length < 2) {
      ctx.fillStyle = palette.getPropertyValue('--muted').trim(); ctx.font = '13px DM Sans'; ctx.fillText('No historical chart data in the current snapshot.', 12, 28);
      $('#metal-summary').textContent = 'Run the scheduled market data workflow to populate history.';
      return;
    }
    const pad = { l: 70, r: 12, t: 16, b: 28 };
    const min = Math.min(...points.map(p => p.price));
    const max = Math.max(...points.map(p => p.price));
    const spread = Math.max(1, max - min);
    const low = min - spread * .08, high = max + spread * .08;
    const x = i => pad.l + i / (points.length - 1) * (width - pad.l - pad.r);
    const y = v => pad.t + (high - v) / (high - low) * (height - pad.t - pad.b);
    ctx.font = '11px DM Mono'; ctx.fillStyle = chartLabel; ctx.strokeStyle = chartGrid; ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i++) {
      const value = low + (high - low) * i / 3, yy = y(value);
      ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(width - pad.r, yy); ctx.stroke();
      ctx.fillText(Math.round(value).toLocaleString('en-IN'), 2, yy + 4);
    }
    const gradient = ctx.createLinearGradient(0, pad.t, 0, height - pad.b);
    gradient.addColorStop(0, `color-mix(in srgb, ${chartGreen} 20%, transparent)`); gradient.addColorStop(1, 'transparent');
    ctx.beginPath(); points.forEach((point, i) => i ? ctx.lineTo(x(i), y(point.price)) : ctx.moveTo(x(i), y(point.price)));
    ctx.lineTo(x(points.length - 1), height - pad.b); ctx.lineTo(x(0), height - pad.b); ctx.closePath(); ctx.fillStyle = gradient; ctx.fill();
    ctx.beginPath(); points.forEach((point, i) => i ? ctx.lineTo(x(i), y(point.price)) : ctx.moveTo(x(i), y(point.price)));
    ctx.strokeStyle = chartGreen; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = chartLabel; ctx.fillText(dateFmt(points[0].time), pad.l, height - 5);
    const end = dateFmt(points.at(-1).time); ctx.fillText(end, Math.max(pad.l, width - ctx.measureText(end).width - 3), height - 5);
    const change = (points.at(-1).price / points[0].price - 1) * 100;
    $('#metal-summary').textContent = `${points.length} daily points · ${pct(change)} over selected period`;
  }
  function renderMetals() {
    if (!snapshot) return;
    const isGold = metal === 'gold';
    const current = isGold ? snapshot.goldInrPer10g : snapshot.silverInrPerKg;
    const hist = historyFor(metal).map(x => x.price);
    $('#chart-asset-name').textContent = isGold ? 'Gold · India estimate ₹ / 10 g' : 'Silver · India estimate ₹ / kg';
    $('#chart-current').textContent = Number.isFinite(current) ? money(current, 0) : 'Price unavailable';
    $('#gold-reference').textContent = Number.isFinite(snapshot.goldInrPer10g) ? money(snapshot.goldInrPer10g, 0) : '—';
    $('#silver-reference').textContent = Number.isFinite(snapshot.silverInrPerKg) ? money(snapshot.silverInrPerKg, 0) : '—';
    const signal = $('#metal-signal');
    if (Number.isFinite(current) && hist.length) {
      const values = hist.slice(); values[values.length - 1] = current;
      const checked = assess(values);
      setTag(signal, checked.label, checked.type);
      $('#metal-signal-title').textContent = checked.label;
      $('#metal-explanation').textContent = checked.why;
      notificationState = checked.label;
      let priorAlert = '';
      try { priorAlert = localStorage.getItem('mw-last-alert') || ''; } catch {}
      if ('Notification' in window && Notification.permission === 'granted' && checked.type !== 'hold' && notificationState !== priorAlert) {
        new Notification(`Marketwise ${checked.label}`, { body: checked.why });
        try { localStorage.setItem('mw-last-alert', notificationState); } catch {}
      }
    } else {
      setTag(signal, 'Signal unavailable', 'hold');
      $('#metal-signal-title').textContent = 'Waiting for price history';
      $('#metal-explanation').textContent = 'Historical daily data is required for the indicators; we will not infer a signal from a single quote.';
    }
    drawChart();
  }
  function renderStocks() {
    if (!snapshot) return;
    const cards = $('#stock-cards'); cards.replaceChildren();
    const rows = $('#stock-rows'); rows.replaceChildren();
    const budget = Number($('#budget-filter').value) || Infinity;
    const risk = $('#risk-filter').value;
    const industry = $('#industry-filter').value;
    const sortBy = $('#stock-sort').value;
    const matches = [];
    for (const stock of snapshot.stocks || []) {
      const { companyName: name, industry: sector, quote: q } = stock;
      if (industry !== 'all' && sector !== industry) continue;
      if (!q || !Number.isFinite(q.price)) continue;
      const hist = q.history || [];
      const closes = hist.map(x => x.close);
      const oneYear = closes.length > 1 ? (q.price / closes[0] - 1) * 100 : null;
      const assessed = assess(closes);
      const vol = volatility(closes);
      const riskLabel = vol === null ? 'Insufficient history' : vol < 25 ? 'Lower price swings' : 'Higher price swings';
      if (q.price > budget || (risk === 'low' && vol !== null && vol >= 25) || (risk === 'high' && (vol === null || vol < 25))) continue;
      matches.push({ name, sector, q, oneYear, assessed, riskLabel });
    }
    matches.sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      const aValue = sortBy === 'return' ? a.oneYear : a.assessed.score;
      const bValue = sortBy === 'return' ? b.oneYear : b.assessed.score;
      if (aValue === null) return bValue === null ? a.name.localeCompare(b.name) : 1;
      if (bValue === null) return -1;
      return bValue - aValue || a.name.localeCompare(b.name);
    });
    let rankPosition = 0;
    let rankedCount = 0;
    let previousRankValue;
    matches.forEach(({ name, sector, q, oneYear, assessed, riskLabel }) => {
      const rankValue = sortBy === 'return' ? oneYear : assessed.score;
      if (sortBy !== 'name' && rankValue !== null) {
        rankedCount++;
        if (rankValue !== previousRankValue) rankPosition = rankedCount;
        previousRankValue = rankValue;
      }
      const rank = sortBy === 'name' ? 'A–Z' : rankValue === null ? '—' : `#${rankPosition}`;
      const article = document.createElement('article'); article.className = 'card stock-card';
      const top = document.createElement('div'); top.className = 'stock-top';
      const title = document.createElement('div'); title.innerHTML = '<div class="stock-name"></div><div class="small"></div><div class="stock-price"></div>';
      $('.stock-name', title).textContent = name; $('.small', title).textContent = sector; $('.stock-price', title).textContent = money(q.price);
      const badges = document.createElement('div'); badges.className = 'stock-badges';
      const rankTag = document.createElement('span'); rankTag.className = 'rank-tag'; rankTag.textContent = rank === '—' ? 'Unranked' : rank;
      const tag = document.createElement('span'); setTag(tag, assessed.label, assessed.type); badges.append(rankTag, tag); top.append(title, badges); article.append(top);
      const foot = document.createElement('div'); foot.className = 'stock-foot';
      const change = document.createElement('span'); change.className = `change ${oneYear >= 0 ? 'positive' : 'negative'}`; change.textContent = `${pct(oneYear)} · 1Y historical`;
      const score = document.createElement('span'); score.className = 'small'; score.textContent = assessed.score === null ? 'Score —' : `Trend score ${assessed.score}/100`;
      foot.append(change, score); article.append(foot);
      const reason = document.createElement('div'); reason.className = 'small'; reason.textContent = `${riskLabel}. Signal: ${assessed.why}`; article.append(reason);
      cards.append(article);
      const tr = document.createElement('tr');
      [rank, name, sector, money(q.price), pct(oneYear), assessed.label, riskLabel, assessed.score === null ? '—' : `${assessed.score}/100`].forEach(text => { const td = document.createElement('td'); td.textContent = text; tr.append(td); });
      rows.append(tr);
    });
    if (!matches.length) {
      const empty = document.createElement('div'); empty.className = 'card empty';
      empty.textContent = snapshot.errors?.stock_universe ? 'The Nifty constituent feed could not be loaded. The dashboard will try again with the next data refresh.' : !snapshot.stocks?.length ? 'No stock constituent data is in this snapshot yet. Run the market-data workflow to populate it.' : 'No stocks match these filters or have a usable quote. Try clearing filters.';
      cards.append(empty);
    }
    if (!rows.children.length) { const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 8; td.className = 'muted'; td.textContent = 'No stock quotes match the selected filters.'; tr.append(td); rows.append(tr); }
  }
  function updateIndustryOptions() {
    const select = $('#industry-filter');
    const selected = select.value;
    const industries = [...new Set((snapshot?.stocks || []).map(stock => stock.industry).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    select.replaceChildren(new Option('All industries', 'all'));
    industries.forEach(value => select.add(new Option(value, value)));
    select.value = industries.includes(selected) ? selected : 'all';
    const fetched = new Date(snapshot?.stockUniverseFetchedAt || NaN);
    $('#stock-universe-status').textContent = Number.isNaN(fetched.getTime())
      ? snapshot?.errors?.stock_universe ? 'Nifty 50 constituents unavailable' : `${snapshot?.stockUniverse || 'Stock'} data timestamp unavailable`
      : `${snapshot?.stockUniverse || 'Stock universe'} · refreshed ${fetched.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`;
  }
  function renderIpos() {
    const list = $('#ipo-list');
    if (!list) return;
    list.replaceChildren();
    const issues = Array.isArray(snapshot?.ipoIssues) ? snapshot.ipoIssues : [];
    const fetched = new Date(snapshot?.ipoFetchedAt || NaN);
    $('#ipo-updated').textContent = Number.isNaN(fetched.getTime()) ? 'IPO feed timestamp unavailable' : `NSE data refreshed ${fetched.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`;
    if (!issues.length) {
      const empty = document.createElement('div');
      empty.className = 'card empty';
      empty.textContent = snapshot?.errors?.ipo_current || snapshot?.errors?.ipo_upcoming
        ? 'NSE IPO data could not be refreshed. Check the official NSE calendar for the latest issues.'
        : 'NSE currently reports no active or forthcoming IPO issues.';
      list.append(empty);
      return;
    }
    for (const issue of issues) {
      const card = document.createElement('article'); card.className = 'card ipo-card';
      const top = document.createElement('div'); top.className = 'stock-top';
      const heading = document.createElement('div');
      const title = document.createElement('h3'); title.textContent = issue.companyName || 'Unnamed IPO';
      heading.append(title);
      if (issue.symbol) { const symbol = document.createElement('div'); symbol.className = 'small'; symbol.textContent = `NSE symbol: ${issue.symbol}`; heading.append(symbol); }
      const badge = document.createElement('span');
      setTag(badge, issue.status || 'Issue', String(issue.status).toLowerCase() === 'active' ? 'buy' : 'hold');
      top.append(heading, badge); card.append(top);
      const meta = document.createElement('div'); meta.className = 'ipo-meta';
      const dateRange = [issue.issueStartDate, issue.issueEndDate].filter(Boolean).join(' – ') || 'Not announced';
      const subscription = Number.isFinite(issue.subscription) ? `${issue.subscription.toFixed(2)}× subscribed` : 'Not available';
      for (const [label, value] of [
        ['Issue dates', dateRange], ['Price band', issue.issuePrice || 'Not announced'],
        ['Segment', issue.segment || 'Not specified'], ['Issue type', issue.issueType || subscription],
      ]) {
        const cell = document.createElement('div'); const caption = document.createElement('span'); caption.className = 'small'; caption.textContent = label;
        const text = document.createElement('b'); text.textContent = value; cell.append(caption, text); meta.append(cell);
      }
      if (Number.isFinite(issue.subscription) && issue.issueType) {
        const subscriptionNote = document.createElement('div'); subscriptionNote.className = 'small'; subscriptionNote.textContent = `Subscription: ${subscription} (NSE snapshot)`;
        card.append(meta, subscriptionNote);
      } else card.append(meta);
      const source = document.createElement('a'); source.href = 'https://www.nseindia.com/market-data/all-upcoming-issues-ipo'; source.target = '_blank'; source.rel = 'noopener'; source.textContent = 'Verify on NSE'; source.className = 'small';
      card.append(source); list.append(card);
    }
  }
  async function loadSnapshot() {
    const button = $('#refresh-data');
    const buttonLabel = $('.refresh-label', button);
    button.disabled = true;
    buttonLabel.textContent = 'Checking…';
    $('#refresh-status').textContent = 'Checking published snapshot…';
    try {
      const response = await fetch(`./data.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data || !data.quotes || !data.fetchedAt) throw new Error('Data snapshot is missing required fields');
      snapshot = data;
      updateIndustryOptions();
      renderMarket(); renderMetals(); renderStocks(); renderIpos();
      const checkedAt = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      $('#refresh-status').textContent = `Checked ${checkedAt} IST`;
    } catch (error) {
      $('#data-notice').classList.add('error');
      $('#data-notice').textContent = `Could not load data.json (${error.message}). Run the scheduled workflow or open this site through a local web server.`;
      $('#market-status').textContent = 'Price feed unavailable';
      $('#refresh-status').textContent = 'Snapshot check failed';
      $('#stock-universe-status').textContent = 'Stock data unavailable';
      const emptyMarket = document.createElement('div');
      emptyMarket.className = 'card empty';
      emptyMarket.textContent = 'Market snapshot unavailable. Check your connection and try again.';
      $('#market-cards').replaceChildren(emptyMarket);
      const emptyStocks = document.createElement('div');
      emptyStocks.className = 'card empty';
      emptyStocks.textContent = 'Stock quotes unavailable until the snapshot loads.';
      $('#stock-cards').replaceChildren(emptyStocks);
      const emptyRow = document.createElement('tr');
      const emptyCell = document.createElement('td');
      emptyCell.colSpan = 8;
      emptyCell.className = 'muted';
      emptyCell.textContent = 'Stock data unavailable.';
      emptyRow.append(emptyCell);
      $('#stock-rows').replaceChildren(emptyRow);
    } finally {
      button.disabled = false;
      buttonLabel.textContent = 'Check for updates';
    }
  }

  async function searchFunds() {
    const query = $('#fund-query').value.trim();
    if (!query) return;
    const select = $('#fund-results'); select.innerHTML = '<option>Searching…</option>';
    try {
      const res = await fetch(`https://api.mfapi.in/mf/search?q=${encodeURIComponent(query)}`);
      if (!res.ok) throw new Error(`MFAPI returned HTTP ${res.status}`);
      fundCache = await res.json();
      select.replaceChildren();
      if (!Array.isArray(fundCache) || !fundCache.length) { select.add(new Option('No matching schemes', '')); return; }
      select.add(new Option(`Choose from ${fundCache.length} results`, ''));
      fundCache.slice(0, 100).forEach(item => select.add(new Option(`${item.schemeName} · ${item.schemeCode}`, item.schemeCode)));
      if (fundCache.length > 100) select.add(new Option(`Showing first 100 of ${fundCache.length}`, ''));
    } catch (error) {
      select.innerHTML = '<option>Search temporarily unavailable</option>';
      $('#fund-detail').textContent = `Could not reach the public NAV service: ${error.message}. Check your connection and try again.`;
    }
  }
  function parseMfDate(value) {
    const [day, month, year] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  function renderFundDetail(meta, points) {
    const detail = $('#fund-detail'); detail.replaceChildren();
    const valid = points.map(p => ({ date: parseMfDate(p.date), nav: Number(p.nav) })).filter(p => Number.isFinite(p.nav) && !Number.isNaN(p.date.getTime())).sort((a, b) => a.date - b.date);
    if (!valid.length) { detail.textContent = 'No valid NAV history is available for this scheme.'; return; }
    const latest = valid.at(-1); const stats = document.createElement('div'); stats.className = 'fund-stats';
    const addStat = (label, value) => { const cell = document.createElement('div'); cell.innerHTML = '<span class="small"></span><b></b>'; $('span', cell).textContent = label; $('b', cell).textContent = value; stats.append(cell); };
    addStat('Latest NAV', `₹${latest.nav.toFixed(4)}`); addStat('NAV date', latest.date.toLocaleDateString('en-IN'));
    for (const years of [1, 3, 5, 10]) {
      const target = new Date(latest.date); target.setFullYear(target.getFullYear() - years);
      let prior = null;
      for (const point of valid) if (point.date <= target) prior = point;
      let value = 'Not enough data';
      if (prior) {
        const actualYears = (latest.date - prior.date) / 864e5 / 365.2425;
        const cagr = (Math.pow(latest.nav / prior.nav, 1 / actualYears) - 1) * 100;
        value = `${cagr >= 0 ? '+' : ''}${cagr.toFixed(2)}% CAGR`;
      }
      addStat(`${years}-year return*`, value);
    }
    const name = document.createElement('p'); name.className = 'small'; name.textContent = meta.schemeName || 'Selected scheme';
    const caveat = document.createElement('p'); caveat.className = 'small'; caveat.textContent = `Scheme code ${meta.schemeCode}. Historical point-to-point NAV CAGR, before investor taxes and exit loads. AUM and expense ratio are not supplied by this API. Source: MFAPI.in / AMFI NAV records.`;
    detail.append(name, stats, caveat);
  }
  async function loadFund(code) {
    const meta = fundCache.find(item => String(item.schemeCode) === String(code));
    if (!meta) return;
    $('#fund-detail').textContent = 'Loading historical NAV…';
    try {
      const response = await fetch(`https://api.mfapi.in/mf/${encodeURIComponent(code)}`);
      if (!response.ok) throw new Error(`MFAPI returned HTTP ${response.status}`);
      const result = await response.json(); renderFundDetail(result.meta || meta, result.data || []);
    } catch (error) { $('#fund-detail').textContent = `Could not load this NAV history: ${error.message}`; }
  }

  function addCashflow(date = '', amount = '') {
    const row = document.createElement('div'); row.className = 'cashflow';
    row.innerHTML = '<input aria-label="Cash flow date" type="date"><input aria-label="Cash flow amount in rupees" type="number" step="0.01" placeholder="Amount (₹)"><button type="button" aria-label="Remove cash flow">Remove</button>';
    const [dateInput, amountInput, remove] = row.children; dateInput.value = date; amountInput.value = amount;
    remove.addEventListener('click', () => row.remove()); $('#cashflows').append(row);
  }
  function calculateXirr() {
    const flows = $$('.cashflow').map(row => ({ date: new Date($('input[type=date]', row).value), amount: Number($('input[type=number]', row).value) })).filter(x => !Number.isNaN(x.date.getTime()) && Number.isFinite(x.amount) && x.amount !== 0);
    const output = $('#xirr-result');
    if (flows.length < 2 || !flows.some(x => x.amount < 0) || !flows.some(x => x.amount > 0)) { output.textContent = 'Add dated deposits and a positive current value/withdrawal.'; return; }
    const base = Math.min(...flows.map(f => f.date.getTime()));
    const npv = rate => flows.reduce((sum, f) => sum + f.amount / Math.pow(1 + rate, (f.date.getTime() - base) / (365.2425 * 864e5)), 0);
    let low = -.9999, high = 10, fLow = npv(low), fHigh = npv(high);
    if (!Number.isFinite(fLow) || !Number.isFinite(fHigh) || fLow * fHigh > 0) { output.textContent = 'No stable annualized solution found for these cash flows.'; return; }
    for (let i = 0; i < 160; i++) { const mid = (low + high) / 2, fMid = npv(mid); if (Math.abs(fMid) < .000001) { low = high = mid; break; } if (fLow * fMid <= 0) { high = mid; fHigh = fMid; } else { low = mid; fLow = fMid; } }
    const result = (low + high) / 2 * 100;
    output.textContent = `${result >= 0 ? '+' : ''}${result.toFixed(2)}% XIRR`;
    output.className = `score-result ${result >= 0 ? 'positive' : 'negative'}`;
  }

  function updateFundFit() {
    const horizon = $('#fund-horizon').value;
    const risk = $('#fund-risk').value;
    const budget = Number($('#fund-budget').value);
    const choices = {
      under1: { low: 'Savings account, bank FD or overnight/liquid fund; equity funds can fall when you need the money.', medium: 'Overnight or liquid fund; avoid market risk for a near-term goal.', high: 'Even high risk tolerance does not make an equity fund suitable for money needed within a year.' },
      '1to3': { low: 'Bank FD or high-quality short-duration debt fund; check credit and interest-rate risk.', medium: 'Short-duration debt or a conservative hybrid may fit, but the value can still move.', high: 'A limited equity allocation is still risky over 1–3 years; protect essential goal money.' },
      '3to5': { low: 'Short-duration debt or a conservative hybrid; consider matching maturities to your goal.', medium: 'A diversified hybrid fund may suit, provided you can tolerate temporary losses.', high: 'Diversified equity can be considered only if the goal date is flexible and losses are affordable.' },
      over5: { low: 'A diversified index fund may be considered only if you can accept market losses; otherwise use a lower-risk mix.', medium: 'A low-cost diversified equity index fund or balanced allocation is a simple starting point to research.', high: 'Diversified equity categories may fit a long horizon; avoid concentrating in sectors or small companies.' },
    };
    const budgetNote = budget > 0 ? ` Your stated monthly amount is ${money(budget, 0)}; this is affordability context only, not a return estimate.` : '';
    $('#fund-fit-result').textContent = `${choices[horizon][risk]} The fit depends on your full financial situation; this guide is not personal advice.${budgetNote}`;
  }

  function updateScore() {
    const fields = $$('.score-input');
    let weighted = 0, available = 0;
    fields.forEach(input => {
      const value = input.value.trim() === '' ? null : Number(input.value);
      const weight = Number(input.dataset.weight) / 100;
      if (value !== null && Number.isFinite(value) && value >= 0 && value <= 100) { weighted += value * weight; available += weight; }
    });
    const total = $('#score-value');
    const label = $('#score-label');
    if (available < 1) {
      total.textContent = available ? `${(weighted / available).toFixed(0)} / 100*` : '—';
      $('#score-bar').style.width = `${available ? weighted / available : 0}%`;
      setTag(label, available ? 'Partial score' : 'Awaiting evidence', 'hold');
      $('#score-reason').textContent = available ? `Partial score from ${(available * 100).toFixed(0)}% of the weighted factors only. *Not comparable to a full score until all five ratings are entered.` : 'Scores are not auto-filled where the source data is missing. In the risk input, 100 means lower risk / better risk controls. The five weighted components total 100%.';
      return;
    }
    total.textContent = `${weighted.toFixed(0)} / 100`;
    $('#score-bar').style.width = `${weighted}%`;
    const verdict = weighted >= 75 ? ['Strong on entered evidence', 'buy'] : weighted >= 55 ? ['Mixed / monitor', 'hold'] : ['Weak / avoid for now', 'sell'];
    setTag(label, verdict[0], verdict[1]);
    $('#score-reason').textContent = 'Weighted score calculated from your inputs. This framework is a checklist, not a forecast or personalized recommendation. Confirm each rating with dated primary-source evidence.';
  }

  const themeToggle = $('#theme-toggle');
  function applyTheme(theme, save = true) {
    document.documentElement.dataset.theme = theme;
    const isDark = theme === 'dark';
    $('#theme-label').textContent = isDark ? 'Light mode' : 'Dark mode';
    themeToggle.setAttribute('aria-pressed', String(isDark));
    themeToggle.setAttribute('aria-label', `Switch to ${isDark ? 'light' : 'dark'} mode`);
    themeToggle.title = `Switch to ${isDark ? 'light' : 'dark'} mode`;
    $('.theme-icon', themeToggle).innerHTML = isDark
      ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>'
      : '<path d="M20.2 15.4A8.5 8.5 0 0 1 8.6 3.8 8.5 8.5 0 1 0 20.2 15.4Z"/>';
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = isDark ? '#10171c' : '#f5f7f8';
    if (save) { try { localStorage.setItem('mw-theme', theme); } catch {} }
    drawChart();
  }
  const savedTheme = document.documentElement.dataset.theme;
  const initialTheme = savedTheme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyTheme(initialTheme, false);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', event => {
    let preference = '';
    try { preference = localStorage.getItem('mw-theme') || ''; } catch {}
    if (!preference) applyTheme(event.matches ? 'dark' : 'light', false);
  });
  themeToggle.addEventListener('click', () => {
    const currentlyDark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
    applyTheme(currentlyDark ? 'light' : 'dark');
  });
  $('#refresh-data').addEventListener('click', loadSnapshot);
  $('#metal-switch').addEventListener('click', event => { const button = event.target.closest('button[data-metal]'); if (!button) return; metal = button.dataset.metal; $$('button', $('#metal-switch')).forEach(b => b.classList.toggle('active', b === button)); renderMetals(); });
  $('#period-switch').addEventListener('click', event => { const button = event.target.closest('button[data-period]'); if (!button) return; period = button.dataset.period; $$('button', $('#period-switch')).forEach(b => b.classList.toggle('active', b === button)); drawChart(); });
  $('#industry-filter').addEventListener('change', renderStocks); $('#stock-sort').addEventListener('change', renderStocks);
  $('#risk-filter').addEventListener('change', renderStocks); $('#budget-filter').addEventListener('input', renderStocks);
  $('#fund-search').addEventListener('click', searchFunds); $('#fund-query').addEventListener('keydown', event => { if (event.key === 'Enter') searchFunds(); });
  $('#fund-results').addEventListener('change', event => loadFund(event.target.value));
  ['#fund-horizon', '#fund-risk', '#fund-budget'].forEach(selector => $(selector).addEventListener('input', updateFundFit));
  ['#fund-horizon', '#fund-risk'].forEach(selector => $(selector).addEventListener('change', updateFundFit));
  $('#add-cashflow').addEventListener('click', () => addCashflow()); $('#calculate-xirr').addEventListener('click', calculateXirr);
  $$('.score-input').forEach(input => input.addEventListener('input', updateScore));
  $('#enable-alerts').addEventListener('click', async () => {
    if (!('Notification' in window)) { $('#alert-permission').textContent = 'Browser notifications are not supported here.'; return; }
    const permission = await Notification.requestPermission();
    $('#alert-permission').textContent = permission === 'granted' ? 'Alerts enabled while this page is open.' : 'Permission not granted.';
  });
  window.addEventListener('resize', drawChart);
  addCashflow(); addCashflow();
  updateFundFit();
  loadSnapshot();
  setInterval(loadSnapshot, 15 * 60 * 1000);
})();
