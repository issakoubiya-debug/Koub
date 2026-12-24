'use strict';

(() => {
  const STORAGE_KEY = 'agri_manager_v2';
  const LEGACY_KEY = 'agri_manager_v1';
  const EPS = 1e-6;

  const DEFAULT_PRODUCTS = [
    { name: 'Soja', unit: 'kg', threshold: 200 },
    { name: 'Maïs', unit: 'kg', threshold: 300 },
    { name: 'Riz', unit: 'kg', threshold: 200 },
    { name: 'Haricot', unit: 'kg', threshold: 100 },
    { name: 'Arachide', unit: 'kg', threshold: 100 },
    { name: 'Anacarde', unit: 'kg', threshold: 100 }
  ];

  const EXPENSE_CATEGORIES = [
    'Transport / Livraison',
    "Main-d'œuvre / Manutention",
    'Loyer / Stockage',
    'Sacherie / Emballage',
    'Électricité / Eau / Téléphone',
    'Taxes / Marché',
    'Perte / Freinte',
    'Autre charge'
  ];

  const PAGE_LABELS = {
    dashboard: 'Tableau de bord',
    purchases: 'Achats',
    sales: 'Ventes',
    expenses: 'Dépenses',
    stock: 'Stocks & Produits',
    contacts: 'Contacts',
    invoices: 'Factures',
    reports: 'Rapports',
    settings: 'Paramètres'
  };

  let db = loadDB();
  let currentPage = 'dashboard';
  let confirmCallback = null;
  let activeInvoiceRef = null;

  const el = (id) => document.getElementById(id);

  function emptyDB() {
    return {
      version: 2,
      products: DEFAULT_PRODUCTS.map((p) => ({ ...p })),
      purchases: [],
      sales: [],
      expenses: [],
      contacts: [],
      operators: [{ id: 'op-admin', name: 'Admin', role: 'Admin', pinHash: '' }],
      activeOperatorId: 'op-admin',
      settings: {
        name: '',
        phone: '',
        address: '',
        taxId: '',
        footer: 'Merci pour votre confiance.',
        currency: 'FCFA',
        theme: 'dark'
      },
      cloud: {
        url: '',
        anonKey: '',
        lastSync: ''
      }
    };
  }

  function genId(prefix = 'AG') {
    return prefix + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
  }

  function num(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function cleanZero(n) {
    return Math.abs(n) < EPS ? 0 : n;
  }

  function localDate(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function localMonth(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function csvCell(v) {
    let s = String(v ?? '');
    // Protection contre l'injection de formule Excel/LibreOffice (=, +, -, @, tab, CR)
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function currency() {
    return (db.settings && db.settings.currency) || 'FCFA';
  }

  function fmt(n) {
    const c = currency();
    const digits = (c === 'EUR' || c === 'USD' || c === 'GHS') ? 2 : 0;
    const val = cleanZero(digits ? num(n) : Math.round(num(n)));
    return new Intl.NumberFormat('fr-FR', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    }).format(val) + ' ' + c;
  }

  function qtyfmt(n) {
    return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(cleanZero(num(n)));
  }

  function fmtDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return escapeHtml(iso || '—');
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  // Hash léger (détournement visuel / écran PIN local, NON destiné à remplacer une auth serveur)
  function simpleHash(str) {
    if (!str) return '';
    let h = 2166136261;
    const s = 'AM_PIN:' + str;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function activeOperator() {
    const op = db.operators.find((o) => o.id === db.activeOperatorId);
    return op || db.operators[0] || { id: 'op-admin', name: 'Admin', role: 'Admin', pinHash: '' };
  }

  function normalizeDB(raw) {
    const base = emptyDB();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

    const purchases = Array.isArray(raw.purchases) ? raw.purchases : [];
    const sales = Array.isArray(raw.sales) ? raw.sales : [];
    const contacts = Array.isArray(raw.contacts) ? raw.contacts : [];
    const expenses = Array.isArray(raw.expenses) ? raw.expenses : [];
    const products = Array.isArray(raw.products) && raw.products.length ? raw.products : base.products;

    const productMap = new Map();
    products.forEach((p) => {
      const name = String(p?.name || '').trim();
      if (!name) return;
      productMap.set(name, {
        name,
        unit: String(p.unit || 'kg').trim() || 'kg',
        threshold: Math.max(0, num(p.threshold, 100))
      });
    });

    const normPurchases = purchases
      .filter((x) => x && typeof x === 'object')
      .map((x) => {
        const qty = Math.max(0, num(x.qty));
        const price = Math.max(0, num(x.price));
        const cost = Math.max(0, num(x.cost));
        const total = qty * price + cost;
        const rawPaid = x.paid !== undefined ? Math.max(0, Math.min(total, num(x.paid))) : total;
        const product = String(x.product || 'Autre').trim() || 'Autre';
        if (!productMap.has(product)) productMap.set(product, { name: product, unit: 'kg', threshold: 100 });
        const payments = Array.isArray(x.payments) && x.payments.length
          ? x.payments.map((pm) => ({
              id: String(pm.id || genId('PM')),
              date: String(pm.date || x.date || localDate()),
              amount: Math.max(0, num(pm.amount)),
              method: String(pm.method || 'Espèces'),
              note: String(pm.note || '')
            }))
          : (rawPaid > 0 ? [{
              id: genId('PM'),
              date: String(x.date || localDate()),
              amount: rawPaid,
              method: String(x.method || 'Espèces'),
              note: 'Paiement initial'
            }] : []);
        const paid = payments.reduce((a, pm) => a + pm.amount, 0);
        return {
          id: String(x.id || genId('AC')),
          date: /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : localDate(),
          product,
          supplier: String(x.supplier || '').trim(),
          qty,
          price,
          cost,
          paid: Math.min(total, paid),
          payments,
          method: String(x.method || 'Espèces'),
          note: String(x.note || '').trim(),
          operator: String(x.operator || 'Admin'),
          createdAt: Number(x.createdAt) || Date.now()
        };
      })
      .filter((x) => x.qty > 0);

    const normSales = sales
      .filter((x) => x && typeof x === 'object')
      .map((x) => {
        const qty = Math.max(0, num(x.qty));
        const price = Math.max(0, num(x.price));
        const total = qty * price;
        const rawPaid = x.paid !== undefined ? Math.max(0, Math.min(total, num(x.paid))) : total;
        const product = String(x.product || 'Autre').trim() || 'Autre';
        if (!productMap.has(product)) productMap.set(product, { name: product, unit: 'kg', threshold: 100 });
        const payments = Array.isArray(x.payments) && x.payments.length
          ? x.payments.map((pm) => ({
              id: String(pm.id || genId('PM')),
              date: String(pm.date || x.date || localDate()),
              amount: Math.max(0, num(pm.amount)),
              method: String(pm.method || 'Espèces'),
              note: String(pm.note || '')
            }))
          : (rawPaid > 0 ? [{
              id: genId('PM'),
              date: String(x.date || localDate()),
              amount: rawPaid,
              method: String(x.method || 'Espèces'),
              note: 'Encaissement initial'
            }] : []);
        const paid = payments.reduce((a, pm) => a + pm.amount, 0);
        return {
          id: String(x.id || genId('VT')),
          date: /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : localDate(),
          product,
          client: String(x.client || '').trim(),
          qty,
          price,
          paid: Math.min(total, paid),
          payments,
          method: String(x.method || 'Espèces'),
          note: String(x.note || '').trim(),
          operator: String(x.operator || 'Admin'),
          createdAt: Number(x.createdAt) || Date.now()
        };
      })
      .filter((x) => x.qty > 0);

    const normExpenses = expenses
      .filter((x) => x && typeof x === 'object')
      .map((x) => ({
        id: String(x.id || genId('DP')),
        date: /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : localDate(),
        category: String(x.category || 'Autre charge'),
        amount: Math.max(0, num(x.amount)),
        method: String(x.method || 'Espèces'),
        note: String(x.note || '').trim(),
        operator: String(x.operator || 'Admin'),
        createdAt: Number(x.createdAt) || Date.now()
      }))
      .filter((x) => x.amount > 0);

    const normContacts = contacts
      .filter((c) => c && typeof c === 'object' && String(c.name || '').trim())
      .map((c) => ({
        id: String(c.id || genId('CT')),
        name: String(c.name).trim(),
        type: String(c.type || 'Client'),
        phone: String(c.phone || '').trim(),
        location: String(c.location || '').trim(),
        note: String(c.note || '').trim()
      }));

    const operators = Array.isArray(raw.operators) && raw.operators.length
      ? raw.operators.filter((o) => o && o.name).map((o) => ({
          id: String(o.id || genId('OP')),
          name: String(o.name).trim(),
          role: String(o.role || 'Gestionnaire'),
          pinHash: String(o.pinHash || '')
        }))
      : base.operators;

    const settings = { ...base.settings, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) };
    const cloud = { ...base.cloud, ...(raw.cloud && typeof raw.cloud === 'object' ? raw.cloud : {}) };

    return {
      version: 2,
      products: [...productMap.values()],
      purchases: normPurchases,
      sales: normSales,
      expenses: normExpenses,
      contacts: normContacts,
      operators,
      activeOperatorId: operators.some((o) => o.id === raw.activeOperatorId) ? raw.activeOperatorId : operators[0].id,
      settings,
      cloud
    };
  }

  function loadDB() {
    try {
      const v2 = localStorage.getItem(STORAGE_KEY);
      if (v2) return normalizeDB(JSON.parse(v2));
      const v1 = localStorage.getItem(LEGACY_KEY);
      if (v1) {
        const migrated = normalizeDB(JSON.parse(v1));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
        return migrated;
      }
    } catch (e) {
      console.warn('Erreur lecture localStorage:', e);
    }
    return emptyDB();
  }

  function saveDB() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch (e) {
      toast("Impossible de sauvegarder : stockage local saturé.", 'error');
    }
    render();
  }

  function toast(message, type = 'success') {
    const box = el('toasts');
    const div = document.createElement('div');
    div.className = 'toast' + (type === 'error' ? ' error' : type === 'warn' ? ' warn' : '');
    div.textContent = message;
    box.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.25s ease';
      setTimeout(() => div.remove(), 260);
    }, 3400);
  }

  function openModal(id) {
    el(id).classList.add('show');
  }

  function closeModal(id) {
    el(id).classList.remove('show');
  }

  function askConfirm(title, message, onConfirm, okLabel = 'Confirmer') {
    el('confirmTitle').textContent = title;
    el('confirmMessage').textContent = message;
    el('confirmOkBtn').textContent = okLabel;
    confirmCallback = onConfirm;
    openModal('confirmModal');
  }

  function totalPurchase(p) {
    return num(p.qty) * num(p.price) + num(p.cost);
  }

  function totalSale(s) {
    return num(s.qty) * num(s.price);
  }

  function unitOf(productName) {
    const p = db.products.find((x) => x.name === productName);
    return p ? p.unit : 'kg';
  }

  function thresholdOf(productName) {
    const p = db.products.find((x) => x.name === productName);
    return p ? num(p.threshold, 100) : 100;
  }

  function paymentStatus(total, paid) {
    const remain = cleanZero(Math.max(0, total - paid));
    if (remain <= EPS) return { key: 'paid', label: 'Payée', cls: '' };
    if (paid > EPS) return { key: 'partial', label: 'Partielle', cls: 'gold' };
    return { key: 'unpaid', label: 'Impayée', cls: 'red' };
  }

  function purchaseStatus(total, paid) {
    const remain = cleanZero(Math.max(0, total - paid));
    if (remain <= EPS) return { key: 'paid', label: 'Payé', cls: '' };
    if (paid > EPS) return { key: 'partial', label: 'Partiel', cls: 'gold' };
    return { key: 'unpaid', label: 'Impayé', cls: 'red' };
  }

  /**
   * Moteur de calcul CMP chronologique (Coût Moyen Pondéré mobile).
   * Trie les achats et ventes par date (les achats avant les ventes le même jour)
   * afin que les achats ultérieurs ne modifient jamais rétroactivement la marge des ventes passées.
   */
  function computeLedger() {
    const events = [];
    db.purchases.forEach((p) => events.push({ kind: 'buy', date: p.date, createdAt: p.createdAt || 0, item: p }));
    db.sales.forEach((s) => events.push({ kind: 'sell', date: s.date, createdAt: s.createdAt || 0, item: s }));
    events.sort((a, b) => {
      const dc = a.date.localeCompare(b.date);
      if (dc !== 0) return dc;
      if (a.kind !== b.kind) return a.kind === 'buy' ? -1 : 1;
      return a.createdAt - b.createdAt;
    });

    const states = new Map();
    const getState = (name) => {
      if (!states.has(name)) {
        states.set(name, { qty: 0, value: 0, avg: 0, inQty: 0, outQty: 0, buyVal: 0, sellVal: 0, cogs: 0 });
      }
      return states.get(name);
    };

    db.products.forEach((p) => getState(p.name));

    const saleCogsMap = new Map();
    events.forEach((ev) => {
      const x = ev.item;
      const st = getState(x.product);
      if (ev.kind === 'buy') {
        const tot = totalPurchase(x);
        st.inQty += x.qty;
        st.buyVal += tot;
        st.qty = cleanZero(st.qty + x.qty);
        st.value = cleanZero(Math.max(0, st.value + tot));
        st.avg = st.qty > EPS ? st.value / st.qty : 0;
      } else {
        const unitCost = st.avg;
        const cogs = x.qty * unitCost;
        saleCogsMap.set(x.id, cogs);
        st.outQty += x.qty;
        st.sellVal += totalSale(x);
        st.cogs += cogs;
        st.qty = cleanZero(st.qty - x.qty);
        st.value = st.qty > EPS ? Math.max(0, st.qty * st.avg) : 0;
      }
    });

    return { states, saleCogsMap };
  }

  function productStock(product, excludePurchaseId = null, excludeSaleId = null) {
    const ins = db.purchases
      .filter((x) => x.product === product && x.id !== excludePurchaseId)
      .reduce((a, x) => a + x.qty, 0);
    const outs = db.sales
      .filter((x) => x.product === product && x.id !== excludeSaleId)
      .reduce((a, x) => a + x.qty, 0);
    return cleanZero(ins - outs);
  }

  function getPeriodRange() {
    const mode = el('rperiod') ? el('rperiod').value : 'all';
    const now = new Date();
    if (mode === 'month') {
      const from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { from, to: localDate(last) };
    }
    if (mode === 'lastmonth') {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0);
      return { from: localDate(start), to: localDate(end) };
    }
    if (mode === 'year') {
      return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` };
    }
    if (mode === 'custom') {
      return { from: el('rfrom').value || '', to: el('rto').value || '' };
    }
    return { from: '', to: '' };
  }

  function inRange(date, range) {
    if (range.from && date < range.from) return false;
    if (range.to && date > range.to) return false;
    return true;
  }

  function computeTotals(range = { from: '', to: '' }) {
    const { states, saleCogsMap } = computeLedger();
    const ps = db.purchases.filter((x) => inRange(x.date, range));
    const ss = db.sales.filter((x) => inRange(x.date, range));
    const es = db.expenses.filter((x) => inRange(x.date, range));

    const buys = ps.reduce((a, x) => a + totalPurchase(x), 0);
    const sales = ss.reduce((a, x) => a + totalSale(x), 0);
    const purchaseFees = ps.reduce((a, x) => a + num(x.cost), 0);
    const cogs = ss.reduce((a, x) => a + (saleCogsMap.get(x.id) || 0), 0);
    const genExpenses = es.reduce((a, x) => a + num(x.amount), 0);
    const debt = ss.reduce((a, x) => a + Math.max(0, totalSale(x) - num(x.paid)), 0);
    const payable = ps.reduce((a, x) => a + Math.max(0, totalPurchase(x) - num(x.paid)), 0);

    let stockQty = 0;
    let stockValue = 0;
    let lowCount = 0;
    const lowProducts = [];

    states.forEach((st, name) => {
      stockQty += Math.max(0, st.qty);
      stockValue += Math.max(0, st.value);
      const thr = thresholdOf(name);
      if (st.qty <= thr && (st.inQty > 0 || st.qty < 0)) {
        lowCount++;
        lowProducts.push({ name, qty: st.qty, unit: unitOf(name), thr });
      }
    });

    const gross = sales - cogs;
    const net = gross - genExpenses;

    return {
      buys, sales, purchaseFees, cogs, genExpenses, gross, net,
      debt, payable, stockQty: cleanZero(stockQty), stockValue,
      lowCount, lowProducts, states, saleCogsMap
    };
  }

  function table(headers, rows, emptyText = 'Aucune opération enregistrée pour le moment.') {
    if (!rows.length) {
      return `<div class="empty"><p>${escapeHtml(emptyText)}</p></div>`;
    }
    return `<div class="tablebox"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  }

  function applyTheme() {
    const theme = db.settings.theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    el('themeToggle').textContent = theme === 'light' ? '☾' : '◐';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'light' ? '#f3f6f4' : '#0e1915';
  }

  function populateSelects() {
    const prodNames = db.products.map((p) => p.name);
    const fillProdSelect = (id, keepEmpty = false) => {
      const s = el(id);
      if (!s) return;
      const prev = s.value;
      s.innerHTML = (keepEmpty ? '<option value="">Tous produits</option>' : '') +
        prodNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
      if ([...s.options].some((o) => o.value === prev)) s.value = prev;
    };

    fillProdSelect('pproduct');
    fillProdSelect('sproduct');
    fillProdSelect('pfilterProduct', true);
    fillProdSelect('sfilterProduct', true);

    const catSelect = el('efilterCat');
    const prevCat = catSelect.value;
    catSelect.innerHTML = '<option value="">Toutes catégories</option>' +
      EXPENSE_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    catSelect.value = prevCat;

    const supNames = [...new Set([
      ...db.contacts.filter((c) => c.type.includes('Fournisseur') || c.type.includes('fournisseur')).map((c) => c.name),
      ...db.purchases.map((p) => p.supplier).filter(Boolean)
    ])];
    el('suppliersList').innerHTML = supNames.map((n) => `<option value="${escapeHtml(n)}">`).join('');

    const cliNames = [...new Set([
      ...db.contacts.filter((c) => c.type.includes('Client')).map((c) => c.name),
      ...db.sales.map((s) => s.client).filter(Boolean)
    ])];
    el('clientsList').innerHTML = cliNames.map((n) => `<option value="${escapeHtml(n)}">`).join('');

    updatePurchasePreview();
    updateSalePreview();
  }

  function showPage(p) {
    if (!PAGE_LABELS[p]) p = 'dashboard';
    currentPage = p;
    document.querySelectorAll('.page').forEach((sec) => sec.classList.remove('active'));
    el('page-' + p).classList.add('active');
    document.querySelectorAll('.nav button, .mobile-nav button[data-page], .more-item[data-page]').forEach((b) => {
      b.classList.toggle('active', b.dataset.page === p);
    });
    const inMore = ['expenses', 'contacts', 'invoices', 'reports', 'settings'].includes(p);
    el('mobileMoreBtn').classList.toggle('active', inMore);
    el('pagetitle').textContent = PAGE_LABELS[p];
    el('crumb').textContent = PAGE_LABELS[p].toUpperCase();
    closeModal('moreModal');
    render();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function render() {
    applyTheme();
    const cur = currency();
    document.querySelectorAll('.currencyLabel').forEach((n) => { n.textContent = cur; });
    el('chartUnit').textContent = `Montants en ${cur}`;

    const op = activeOperator();
    el('sidebarOperator').textContent = `Opérateur : ${op.name}`;
    el('avatarBtn').textContent = op.name.slice(0, 2).toUpperCase();
    el('welcomeTitle').textContent = db.settings.name
      ? `Bienvenue, ${db.settings.name}`
      : 'Bienvenue sur AGRI MANAGER';

    populateSelects();

    const t = computeTotals();

    // Navigation badges
    const unpaidSalesCount = db.sales.filter((s) => totalSale(s) - s.paid > EPS).length;
    el('nav-debt-badge').textContent = unpaidSalesCount;
    el('nav-debt-badge').classList.toggle('hidden', unpaidSalesCount === 0);
    el('nav-stock-badge').textContent = t.lowCount;
    el('nav-stock-badge').classList.toggle('hidden', t.lowCount === 0);

    // Dashboard KPIs
    el('capital').textContent = fmt(t.buys);
    el('capitalSub').textContent = t.payable > EPS ? `Dettes fourn. : ${fmt(t.payable)}` : 'Achats + frais de transport';
    el('revenue').textContent = fmt(t.sales);
    el('revenueSub').textContent = `Créances clients : ${fmt(t.debt)}`;
    el('stockValueDash').textContent = fmt(t.stockValue);
    el('stockkg').textContent = `${qtyfmt(t.stockQty)} unités en magasin`;
    el('profit').textContent = fmt(t.net);
    el('profit').className = t.net < 0 ? 'negative' : t.net > 0 ? 'positive' : '';
    el('profitSub').textContent = `Marge brute ${fmt(t.gross)} − charges ${fmt(t.genExpenses)}`;
    el('stocklarge').textContent = qtyfmt(t.stockQty);

    // Dashboard alerts
    const alerts = [];
    if (t.lowProducts.length) {
      alerts.push(`<div class="alert-banner"><span>⚠ <b>Stock bas :</b> ${t.lowProducts.map((p) => `${escapeHtml(p.name)} (${qtyfmt(p.qty)} ${escapeHtml(p.unit)})`).join(', ')}</span><button class="btn sm gold" type="button" data-nav="stock">Voir les stocks</button></div>`);
    }
    if (unpaidSalesCount > 0) {
      alerts.push(`<div class="alert-banner" style="background:var(--blue-soft);border-color:color-mix(in srgb,var(--blue) 32%,transparent);color:var(--blue)"><span>◈ <b>${unpaidSalesCount} vente(s) en attente d'encaissement</b> — total à recouvrer : ${fmt(t.debt)}</span><button class="btn sm" type="button" data-nav="invoices">Gérer les factures</button></div>`);
    }
    el('dashAlerts').innerHTML = alerts.join('');

    // Dashboard mini stock bars
    const activeStocks = [...t.states.entries()].filter(([, st]) => st.inQty > 0 || st.qty > 0).sort((a, b) => b[1].qty - a[1].qty);
    const maxQty = Math.max(1, ...activeStocks.map(([, st]) => st.qty));
    el('stockStatusPill').textContent = t.lowCount > 0 ? `${t.lowCount} alerte(s)` : 'En direct';
    el('stockStatusPill').className = t.lowCount > 0 ? 'pill gold' : 'pill';
    el('stockMiniList').innerHTML = activeStocks.length
      ? activeStocks.slice(0, 5).map(([name, st]) => {
          const thr = thresholdOf(name);
          const pct = Math.min(100, Math.max(2, (st.qty / maxQty) * 100));
          const cls = st.qty <= 0 ? 'bad' : st.qty <= thr ? 'warn' : '';
          return `<div class="stock-mini-row"><span><b>${escapeHtml(name)}</b></span><span class="tabular muted">${qtyfmt(st.qty)} ${escapeHtml(unitOf(name))}</span><div class="progress ${cls}"><span style="width:${st.qty > 0 ? pct : 0}%"></span></div></div>`;
        }).join('')
      : '<div class="muted small">Enregistrez votre premier achat pour alimenter le stock.</div>';

    // Recent operations
    const recent = [
      ...db.purchases.map((x) => ({ type: 'Achat', cls: 'gold', date: x.date, label: `${x.product} · ${qtyfmt(x.qty)} ${unitOf(x.product)}`, party: x.supplier || '—', amount: totalPurchase(x) })),
      ...db.sales.map((x) => ({ type: 'Vente', cls: '', date: x.date, label: `${x.product} · ${qtyfmt(x.qty)} ${unitOf(x.product)}`, party: x.client || 'Comptant', amount: totalSale(x) })),
      ...db.expenses.map((x) => ({ type: 'Dépense', cls: 'red', date: x.date, label: x.category, party: x.note, amount: x.amount }))
    ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);

    el('recent').innerHTML = table(
      ['Type', 'Date', 'Désignation', 'Tiers / Note', 'Montant'],
      recent.map((x) => `<tr><td><span class="pill ${x.cls}">${x.type}</span></td><td class="tabular">${fmtDate(x.date)}</td><td>${escapeHtml(x.label)}</td><td>${escapeHtml(x.party)}</td><td class="tabular"><b>${fmt(x.amount)}</b></td></tr>`)
    );

    drawChart();
    renderPurchases();
    renderSales();
    renderExpenses();
    renderStock(t);
    renderContacts();
    renderInvoices();
    renderReports();
    renderSettings();
  }

  function drawChart() {
    const now = new Date();
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({
        key: localMonth(d),
        label: d.toLocaleDateString('fr-FR', { month: 'short' }),
        buy: 0,
        sell: 0
      });
    }
    months.forEach((m) => {
      m.buy = db.purchases.filter((x) => x.date.slice(0, 7) === m.key).reduce((a, x) => a + totalPurchase(x), 0);
      m.sell = db.sales.filter((x) => x.date.slice(0, 7) === m.key).reduce((a, x) => a + totalSale(x), 0);
    });
    const max = Math.max(1, ...months.flatMap((m) => [m.buy, m.sell]));
    el('chart').innerHTML = months.map((m) => {
      const bh = m.buy > 0 ? Math.max(3, (m.buy / max) * 94) : 1;
      const sh = m.sell > 0 ? Math.max(3, (m.sell / max) * 94) : 1;
      const tip = `${m.label} — Achats : ${fmt(m.buy)} | Ventes : ${fmt(m.sell)}`;
      return `<div class="barcol" title="${escapeHtml(tip)}"><div class="bargroup"><div class="bar" style="height:${bh}%"></div><div class="bar sell" style="height:${sh}%"></div></div></div>`;
    }).join('');
    el('chartLabels').innerHTML = months.map((m) => `<span>${escapeHtml(m.label)}</span>`).join('');
  }

  function renderPurchases() {
    const q = (el('psearch').value || '').toLowerCase().trim();
    const fp = el('pfilterProduct').value;
    const fs = el('pfilterStatus').value;

    const rows = db.purchases
      .filter((x) => {
        if (fp && x.product !== fp) return false;
        const tot = totalPurchase(x);
        const st = purchaseStatus(tot, x.paid);
        if (fs && st.key !== fs) return false;
        if (q && !`${x.id} ${x.product} ${x.supplier} ${x.note} ${x.operator}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((x) => {
        const tot = totalPurchase(x);
        const remain = Math.max(0, tot - x.paid);
        const st = purchaseStatus(tot, x.paid);
        const u = unitOf(x.product);
        return `<tr>
          <td class="tabular">${fmtDate(x.date)}</td>
          <td><b>${escapeHtml(x.product)}</b><div class="xs muted">${escapeHtml(x.supplier || '—')}</div></td>
          <td class="tabular">${qtyfmt(x.qty)} ${escapeHtml(u)}</td>
          <td class="tabular">${fmt(x.price)}<div class="xs muted">Frais: ${fmt(x.cost)}</div></td>
          <td class="tabular"><b>${fmt(tot)}</b></td>
          <td class="tabular">${fmt(x.paid)}${remain > EPS ? `<div class="xs negative">Reste: ${fmt(remain)}</div>` : ''}</td>
          <td><span class="pill ${st.cls}">${st.label}</span></td>
          <td class="actions-cell">
            ${remain > EPS ? `<button class="btn sm gold" type="button" data-action="pay-purchase" data-id="${escapeHtml(x.id)}">Payer</button>` : ''}
            <button class="btn sm" type="button" data-action="edit-purchase" data-id="${escapeHtml(x.id)}">Modifier</button>
            <button class="btn sm danger" type="button" data-action="del-purchase" data-id="${escapeHtml(x.id)}">Suppr.</button>
          </td>
        </tr>`;
      });

    el('purchasetable').innerHTML = table(
      ['Date', 'Produit / Fourn.', 'Quantité', 'Prix / Frais', 'Total', 'Payé', 'Statut', 'Actions'],
      rows,
      'Aucun achat ne correspond à votre recherche.'
    );
  }

  function renderSales() {
    const q = (el('ssearch').value || '').toLowerCase().trim();
    const fp = el('sfilterProduct').value;
    const fs = el('sfilterStatus').value;

    const rows = db.sales
      .filter((x) => {
        if (fp && x.product !== fp) return false;
        const tot = totalSale(x);
        const st = paymentStatus(tot, x.paid);
        if (fs && st.key !== fs) return false;
        if (q && !`${x.id} ${x.product} ${x.client} ${x.note} ${x.operator}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((x) => {
        const tot = totalSale(x);
        const remain = Math.max(0, tot - x.paid);
        const st = paymentStatus(tot, x.paid);
        const u = unitOf(x.product);
        return `<tr>
          <td class="tabular">${fmtDate(x.date)}<div class="xs muted">${escapeHtml(x.id)}</div></td>
          <td><b>${escapeHtml(x.product)}</b><div class="xs muted">${escapeHtml(x.client || 'Client comptant')}</div></td>
          <td class="tabular">${qtyfmt(x.qty)} ${escapeHtml(u)}</td>
          <td class="tabular">${fmt(x.price)}</td>
          <td class="tabular"><b>${fmt(tot)}</b></td>
          <td class="tabular">${fmt(x.paid)}${remain > EPS ? `<div class="xs negative">Reste: ${fmt(remain)}</div>` : ''}</td>
          <td><span class="pill ${st.cls}">${st.label}</span></td>
          <td class="actions-cell">
            ${remain > EPS ? `<button class="btn sm gold" type="button" data-action="pay-sale" data-id="${escapeHtml(x.id)}">Encaisser</button>` : ''}
            <button class="btn sm" type="button" data-action="invoice" data-id="${escapeHtml(x.id)}">Facture</button>
            <button class="btn sm" type="button" data-action="edit-sale" data-id="${escapeHtml(x.id)}">Modif.</button>
            <button class="btn sm danger" type="button" data-action="del-sale" data-id="${escapeHtml(x.id)}">Suppr.</button>
          </td>
        </tr>`;
      });

    el('salestable').innerHTML = table(
      ['Date', 'Produit / Client', 'Quantité', 'Prix', 'Total', 'Encaissé', 'Statut', 'Actions'],
      rows,
      'Aucune vente ne correspond à votre recherche.'
    );
  }

  function renderExpenses() {
    const q = (el('esearch').value || '').toLowerCase().trim();
    const fc = el('efilterCat').value;
    const filtered = db.expenses.filter((x) => {
      if (fc && x.category !== fc) return false;
      if (q && !`${x.category} ${x.note} ${x.operator}`.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => b.date.localeCompare(a.date));

    const sum = filtered.reduce((a, x) => a + x.amount, 0);
    el('expenseTotalLabel').textContent = fmt(sum);

    el('expensetable').innerHTML = table(
      ['Date', 'Catégorie', 'Description', 'Mode', 'Montant', 'Actions'],
      filtered.map((x) => `<tr>
        <td class="tabular">${fmtDate(x.date)}</td>
        <td><span class="pill gold">${escapeHtml(x.category)}</span></td>
        <td>${escapeHtml(x.note)}</td>
        <td>${escapeHtml(x.method)}</td>
        <td class="tabular"><b>${fmt(x.amount)}</b></td>
        <td class="actions-cell">
          <button class="btn sm" type="button" data-action="edit-expense" data-id="${escapeHtml(x.id)}">Modifier</button>
          <button class="btn sm danger" type="button" data-action="del-expense" data-id="${escapeHtml(x.id)}">Suppr.</button>
        </td>
      </tr>`),
      'Aucune dépense enregistrée.'
    );
  }

  function renderStock(t = computeTotals()) {
    el('stockProductCount').textContent = db.products.length;
    el('stockLowCount').textContent = `${t.lowCount} alerte(s) stock bas`;
    el('stocktotal2').textContent = qtyfmt(t.stockQty);
    el('stockvalue').textContent = fmt(t.stockValue);

    const stockRows = db.products.map((p) => {
      const st = t.states.get(p.name) || { qty: 0, inQty: 0, outQty: 0, avg: 0, value: 0 };
      const status = st.qty <= EPS
        ? { label: 'Rupture', cls: 'red' }
        : st.qty <= p.threshold
          ? { label: 'Stock bas', cls: 'gold' }
          : { label: 'OK', cls: '' };
      return `<tr>
        <td><b>${escapeHtml(p.name)}</b></td>
        <td class="tabular">${qtyfmt(st.inQty)} ${escapeHtml(p.unit)}</td>
        <td class="tabular">${qtyfmt(st.outQty)} ${escapeHtml(p.unit)}</td>
        <td class="tabular"><b>${qtyfmt(st.qty)} ${escapeHtml(p.unit)}</b></td>
        <td class="tabular">${fmt(st.avg)} / ${escapeHtml(p.unit)}</td>
        <td class="tabular">${fmt(st.value)}</td>
        <td><span class="pill ${status.cls}">${status.label}</span></td>
      </tr>`;
    });

    el('stocktable').innerHTML = table(
      ['Produit', 'Entrées', 'Sorties', 'Disponible', 'CMP unitaire', 'Valeur estimée', 'État'],
      stockRows
    );

    el('producttable').innerHTML = table(
      ['Produit', 'Unité', 'Seuil alerte', 'Actions'],
      db.products.map((p) => `<tr>
        <td><b>${escapeHtml(p.name)}</b></td>
        <td>${escapeHtml(p.unit)}</td>
        <td class="tabular">${qtyfmt(p.threshold)} ${escapeHtml(p.unit)}</td>
        <td class="actions-cell">
          <button class="btn sm" type="button" data-action="edit-product" data-name="${escapeHtml(p.name)}">Modifier</button>
          <button class="btn sm danger" type="button" data-action="del-product" data-name="${escapeHtml(p.name)}">Suppr.</button>
        </td>
      </tr>`)
    );
  }

  function renderContacts() {
    const q = (el('csearch').value || '').toLowerCase().trim();
    const ft = el('cfilterType').value;

    const list = db.contacts.filter((c) => {
      if (ft && c.type !== ft) return false;
      if (q && !`${c.name} ${c.phone} ${c.location} ${c.note}`.toLowerCase().includes(q)) return false;
      return true;
    });

    el('contacttable').innerHTML = table(
      ['Nom', 'Type', 'Téléphone', 'Localité', 'Solde (Créance / Dette)', 'Actions'],
      list.map((c) => {
        const lower = c.name.toLowerCase();
        const clientDebt = db.sales
          .filter((s) => s.client.toLowerCase() === lower)
          .reduce((a, s) => a + Math.max(0, totalSale(s) - s.paid), 0);
        const supPayable = db.purchases
          .filter((p) => p.supplier.toLowerCase() === lower)
          .reduce((a, p) => a + Math.max(0, totalPurchase(p) - p.paid), 0);
        const cleanTel = c.phone.replace(/[^+\d]/g, '');
        const waTel = c.phone.replace(/\D/g, '');
        const balanceHtml = [
          clientDebt > EPS ? `<div class="xs positive">À recevoir : ${fmt(clientDebt)}</div>` : '',
          supPayable > EPS ? `<div class="xs negative">À payer : ${fmt(supPayable)}</div>` : ''
        ].join('') || '<span class="muted xs">Soldé</span>';

        return `<tr>
          <td><b>${escapeHtml(c.name)}</b>${c.note ? `<div class="xs muted">${escapeHtml(c.note)}</div>` : ''}</td>
          <td><span class="pill ${c.type === 'Fournisseur' ? 'gold' : c.type === 'Client' ? '' : 'blue'}">${escapeHtml(c.type)}</span></td>
          <td>${c.phone ? `<a href="tel:${escapeHtml(cleanTel)}" style="color:var(--green);text-decoration:none">${escapeHtml(c.phone)}</a>` : '—'}</td>
          <td>${escapeHtml(c.location || '—')}</td>
          <td class="tabular">${balanceHtml}</td>
          <td class="actions-cell">
            ${waTel ? `<a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/${escapeHtml(waTel)}">WhatsApp</a>` : ''}
            <button class="btn sm" type="button" data-action="edit-contact" data-id="${escapeHtml(c.id)}">Modif.</button>
            <button class="btn sm danger" type="button" data-action="del-contact" data-id="${escapeHtml(c.id)}">Suppr.</button>
          </td>
        </tr>`;
      }),
      'Aucun contact enregistré. Ajoutez vos clients et fournisseurs pour l\'autocomplétion.'
    );
  }

  function renderInvoices() {
    const q = (el('isearch').value || '').toLowerCase().trim();
    const fs = el('ifilterStatus').value;

    const list = db.sales
      .filter((x) => {
        const st = paymentStatus(totalSale(x), x.paid);
        if (fs && st.key !== fs) return false;
        if (q && !`${x.id} ${x.client} ${x.product}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    el('invoicetable').innerHTML = table(
      ['Référence', 'Date', 'Client', 'Détail', 'Total', 'Reste', 'Statut', 'Action'],
      list.map((x) => {
        const tot = totalSale(x);
        const remain = Math.max(0, tot - x.paid);
        const st = paymentStatus(tot, x.paid);
        return `<tr>
          <td class="tabular"><b>${escapeHtml(x.id)}</b></td>
          <td class="tabular">${fmtDate(x.date)}</td>
          <td>${escapeHtml(x.client || 'Client comptant')}</td>
          <td>${escapeHtml(x.product)} · ${qtyfmt(x.qty)} ${escapeHtml(unitOf(x.product))}</td>
          <td class="tabular"><b>${fmt(tot)}</b></td>
          <td class="tabular ${remain > EPS ? 'negative' : 'muted'}">${fmt(remain)}</td>
          <td><span class="pill ${st.cls}">${st.label}</span></td>
          <td class="actions-cell">
            <button class="btn sm primary" type="button" data-action="invoice" data-id="${escapeHtml(x.id)}">Aperçu / PDF</button>
          </td>
        </tr>`;
      }),
      'Aucune facture disponible. Enregistrez une vente pour générer automatiquement sa facture.'
    );
  }

  function renderReports() {
    const mode = el('rperiod').value;
    el('rfrom').classList.toggle('hidden', mode !== 'custom');
    el('rto').classList.toggle('hidden', mode !== 'custom');

    const range = getPeriodRange();
    const t = computeTotals(range);

    el('rbuys').textContent = fmt(t.buys);
    el('rsales').textContent = fmt(t.sales);
    el('rcogs').textContent = fmt(t.cogs);
    el('rgross').textContent = fmt(t.gross);
    el('rgross').className = t.gross < 0 ? 'negative' : 'positive';
    el('rgenexp').textContent = fmt(t.genExpenses);
    el('rmargin').textContent = fmt(t.net);
    el('rmargin').className = t.net < 0 ? 'negative' : 'positive';
    el('rdebt').textContent = fmt(t.debt);
    el('rpayable').textContent = fmt(t.payable);
    el('rexpenses').textContent = fmt(t.purchaseFees);

    const perfRows = db.products.map((p) => {
      const pSales = db.sales.filter((s) => s.product === p.name && inRange(s.date, range));
      const pBuys = db.purchases.filter((b) => b.product === p.name && inRange(b.date, range));
      const qtySold = pSales.reduce((a, s) => a + s.qty, 0);
      const rev = pSales.reduce((a, s) => a + totalSale(s), 0);
      const cogs = pSales.reduce((a, s) => a + (t.saleCogsMap.get(s.id) || 0), 0);
      const buyQty = pBuys.reduce((a, b) => a + b.qty, 0);
      const margin = rev - cogs;
      const pct = rev > 0 ? (margin / rev) * 100 : 0;
      if (qtySold === 0 && buyQty === 0) return null;
      return `<tr>
        <td><b>${escapeHtml(p.name)}</b></td>
        <td class="tabular">${qtyfmt(buyQty)} ${escapeHtml(p.unit)}</td>
        <td class="tabular">${qtyfmt(qtySold)} ${escapeHtml(p.unit)}</td>
        <td class="tabular">${fmt(rev)}</td>
        <td class="tabular">${fmt(cogs)}</td>
        <td class="tabular ${margin < 0 ? 'negative' : 'positive'}"><b>${fmt(margin)}</b></td>
        <td class="tabular">${rev > 0 ? pct.toFixed(1) + ' %' : '—'}</td>
      </tr>`;
    }).filter(Boolean);

    el('reportdetail').innerHTML = table(
      ['Produit', 'Qté achetée', 'Qté vendue', 'Chiffre d\'affaires', 'Coût (CMP)', 'Marge brute', 'Taux'],
      perfRows,
      'Aucune donnée commerciale sur la période sélectionnée.'
    );
  }

  function renderSettings() {
    const s = db.settings;
    if (document.activeElement !== el('bizname')) el('bizname').value = s.name || '';
    if (document.activeElement !== el('bizphone')) el('bizphone').value = s.phone || '';
    if (document.activeElement !== el('bizaddress')) el('bizaddress').value = s.address || '';
    if (document.activeElement !== el('biztax')) el('biztax').value = s.taxId || '';
    if (document.activeElement !== el('bizfooter')) el('bizfooter').value = s.footer || '';
    el('bizcurrency').value = s.currency || 'FCFA';

    el('operatorsList').innerHTML = db.operators.map((o) => {
      const isActive = o.id === db.activeOperatorId;
      return `<div class="operator-row">
        <div>
          <b>${escapeHtml(o.name)}</b> <span class="pill ${isActive ? '' : 'blue'}">${escapeHtml(o.role)}</span>
          <div class="xs muted">${o.pinHash ? 'PIN local défini' : 'Sans code PIN'}${isActive ? ' · Actif' : ''}</div>
        </div>
        <div class="actions">
          ${!isActive ? `<button class="btn sm" type="button" data-action="switch-op" data-id="${escapeHtml(o.id)}">Activer</button>` : ''}
          ${db.operators.length > 1 ? `<button class="btn sm danger" type="button" data-action="del-op" data-id="${escapeHtml(o.id)}">Suppr.</button>` : ''}
        </div>
      </div>`;
    }).join('');

    if (document.activeElement !== el('cloudUrl')) el('cloudUrl').value = db.cloud.url || '';
    if (document.activeElement !== el('cloudKey')) el('cloudKey').value = db.cloud.anonKey || '';
    const configured = Boolean(db.cloud.url && db.cloud.anonKey);
    el('cloudStatusPill').textContent = configured ? 'Configuré (prêt)' : 'Local seul';
    el('cloudStatusPill').className = configured ? 'pill blue' : 'pill';
  }

  // Live form previews
  function updatePurchasePreview() {
    const product = el('pproduct').value;
    const u = unitOf(product);
    el('punitLabel').textContent = u;
    el('punitLabel2').textContent = u;
    const q = num(el('pqty').value);
    const pr = num(el('pprice').value);
    const c = num(el('pcost').value);
    const tot = q * pr + c;
    el('ptotal').textContent = fmt(tot);
    el('punitCost').textContent = q > 0 ? `${fmt(tot / q)} / ${u}` : `0 ${currency()}`;
  }

  function updateSalePreview() {
    const product = el('sproduct').value;
    const u = unitOf(product);
    const editId = el('seditId').value || null;
    const avail = productStock(product, null, editId);
    el('sunitLabel').textContent = u;
    el('sunitLabel2').textContent = u;
    el('saleStockBadge').textContent = `Disponible : ${qtyfmt(avail)} ${u}`;
    el('saleStockBadge').className = avail <= 0 ? 'pill red' : avail <= thresholdOf(product) ? 'pill gold' : 'pill';

    const q = num(el('sqty').value);
    const pr = num(el('sprice').value);
    const tot = q * pr;
    el('stotal').textContent = fmt(tot);
    const { states } = computeLedger();
    const st = states.get(product);
    const avg = st ? st.avg : 0;
    const margin = q * (pr - avg);
    el('smarginPreview').textContent = fmt(margin);
    el('smarginPreview').className = margin < 0 ? 'negative' : 'positive';
  }

  function resetPurchaseForm() {
    el('purchaseForm').reset();
    el('peditId').value = '';
    el('pdate').value = localDate();
    el('pcost').value = '0';
    el('purchaseFormTitle').textContent = 'Nouvel achat de produit agricole';
    el('purchaseSubmitBtn').textContent = "Enregistrer l'achat";
    el('purchaseCancelBtn').textContent = 'Effacer';
    updatePurchasePreview();
  }

  function resetSaleForm() {
    el('saleForm').reset();
    el('seditId').value = '';
    el('sdate').value = localDate();
    el('saleFormTitle').textContent = 'Enregistrer une vente';
    el('saleSubmitBtn').textContent = 'Valider la vente';
    el('saleCancelBtn').textContent = 'Effacer';
    updateSalePreview();
  }

  function resetExpenseForm() {
    el('expenseForm').reset();
    el('eeditId').value = '';
    el('edate').value = localDate();
    el('expenseFormTitle').textContent = 'Nouvelle dépense générale';
    el('expenseSubmitBtn').textContent = 'Enregistrer la dépense';
    el('expenseCancelBtn').textContent = 'Effacer';
  }

  // Invoice HTML builder (shared between modal preview & clean A4 print container)
  function buildInvoiceHtml(x) {
    const s = db.settings;
    const total = totalSale(x);
    const remain = cleanZero(Math.max(0, total - x.paid));
    const st = paymentStatus(total, x.paid);
    const u = unitOf(x.product);
    const stampLabel = st.key === 'paid' ? 'PAYÉE' : st.key === 'partial' ? 'PARTIELLE' : 'IMPAYÉE';
    const stampCls = st.key === 'paid' ? '' : st.key;

    const paymentsHtml = (x.payments || []).length
      ? `<div class="inv-payments">
          <b>Historique des versements :</b>
          <ul style="margin:6px 0 0;padding-left:18px">
            ${x.payments.map((pm) => `<li>${fmtDate(pm.date)} — <b>${fmt(pm.amount)}</b> (${escapeHtml(pm.method)})${pm.note ? ` · ${escapeHtml(pm.note)}` : ''}</li>`).join('')}
          </ul>
        </div>`
      : '';

    return `<div class="invoice-paper">
      <div class="inv-header">
        <div class="inv-brand">
          <img src="icons/icon-192.png" alt="Logo">
          <div>
            <h2>${escapeHtml(s.name || 'AGRI MANAGER')}</h2>
            <p>${escapeHtml(s.address || 'Gestion commerciale agricole')}${s.phone ? ` · ${escapeHtml(s.phone)}` : ''}</p>
            ${s.taxId ? `<p>ID fiscale / RCCM : ${escapeHtml(s.taxId)}</p>` : ''}
          </div>
        </div>
        <div class="inv-meta">
          <div class="inv-title">FACTURE</div>
          <div>Réf. : <b>${escapeHtml(x.id)}</b></div>
          <div>Date : ${fmtDate(x.date)}</div>
          <span class="inv-stamp ${stampCls}">${stampLabel}</span>
        </div>
      </div>

      <div class="inv-grid">
        <div>
          <div style="font-size:10px;text-transform:uppercase;color:#5a6e63;font-weight:700">Facturé à</div>
          <div style="font-size:15px;font-weight:700;margin-top:3px">${escapeHtml(x.client || 'Client comptant')}</div>
        </div>
        <div>
          <div style="font-size:10px;text-transform:uppercase;color:#5a6e63;font-weight:700">Référence / Observation</div>
          <div style="margin-top:3px">${escapeHtml(x.note || '—')}</div>
        </div>
      </div>

      <table class="inv-table">
        <thead>
          <tr><th>Produit</th><th>Quantité</th><th>Prix unitaire</th><th style="text-align:right">Montant</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><b>${escapeHtml(x.product)}</b></td>
            <td>${qtyfmt(x.qty)} ${escapeHtml(u)}</td>
            <td>${fmt(x.price)} / ${escapeHtml(u)}</td>
            <td style="text-align:right"><b>${fmt(total)}</b></td>
          </tr>
        </tbody>
      </table>

      <div class="inv-totals">
        <div class="grand"><span>Total TTC</span><span>${fmt(total)}</span></div>
        <div><span>Déjà encaissé</span><span>${fmt(x.paid)}</span></div>
        <div><span><b>Reste à payer</b></span><span style="color:${remain > EPS ? '#b42d2d' : '#16653e'}"><b>${fmt(remain)}</b></span></div>
      </div>

      ${paymentsHtml}

      <div class="inv-footer">
        <div>${escapeHtml(s.footer || 'Merci pour votre confiance.')}</div>
        <div style="text-align:right">Émise par : ${escapeHtml(x.operator || 'Admin')}<br>Signature / Cachet</div>
      </div>
    </div>`;
  }

  function openInvoice(ref) {
    const x = db.sales.find((s) => s.id === ref);
    if (!x) return;
    activeInvoiceRef = ref;
    const html = buildInvoiceHtml(x);
    el('invoicePreviewBody').innerHTML = html;
    el('print-root').innerHTML = html;
    el('invoiceModalTitle').textContent = `Facture ${x.id}`;
    const remain = totalSale(x) - x.paid;
    el('invoicePayBtn').classList.toggle('hidden', remain <= EPS);
    openModal('invoiceModal');
  }

  function openPaymentModal(kind, ref) {
    const list = kind === 'sale' ? db.sales : db.purchases;
    const item = list.find((x) => x.id === ref);
    if (!item) return;
    const total = kind === 'sale' ? totalSale(item) : totalPurchase(item);
    const remain = Math.max(0, total - item.paid);
    el('payKind').value = kind;
    el('payRef').value = ref;
    el('payDate').value = localDate();
    el('payAmount').value = Math.round(remain);
    el('payAmount').max = String(Math.max(1, remain));
    el('payNote').value = '';
    el('paymentModalTitle').textContent = kind === 'sale' ? `Encaisser — ${item.id}` : `Payer fournisseur — ${item.id}`;
    el('paymentSummary').innerHTML = `<b>${escapeHtml(item.product)}</b> (${escapeHtml(kind === 'sale' ? (item.client || 'Client comptant') : (item.supplier || 'Fournisseur'))})<br>Total : <b>${fmt(total)}</b> · Payé : <b>${fmt(item.paid)}</b> · Reste : <b>${fmt(remain)}</b>`;
    el('paymentHistory').innerHTML = (item.payments || []).length
      ? table(['Date', 'Montant', 'Mode', 'Note'], item.payments.slice().reverse().map((pm) =>
          `<tr><td class="tabular">${fmtDate(pm.date)}</td><td class="tabular"><b>${fmt(pm.amount)}</b></td><td>${escapeHtml(pm.method)}</td><td>${escapeHtml(pm.note || '—')}</td></tr>`
        ))
      : '<div class="muted small">Aucun versement enregistré.</div>';
    openModal('paymentModal');
  }

  function downloadBlob(content, filename, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportLedgerCSV() {
    const range = getPeriodRange();
    const rows = [['Type', 'Reference', 'Date', 'Produit / Categorie', 'Tiers', 'Quantite', 'Unite', 'Prix unitaire', 'Frais achat', 'Total', 'Paye', 'Reste', 'Mode', 'Note', 'Operateur']];
    db.purchases.filter((x) => inRange(x.date, range)).forEach((x) => {
      const tot = totalPurchase(x);
      rows.push(['Achat', x.id, x.date, x.product, x.supplier, x.qty, unitOf(x.product), x.price, x.cost, tot, x.paid, Math.max(0, tot - x.paid), x.method, x.note, x.operator]);
    });
    db.sales.filter((x) => inRange(x.date, range)).forEach((x) => {
      const tot = totalSale(x);
      rows.push(['Vente', x.id, x.date, x.product, x.client || 'Comptant', x.qty, unitOf(x.product), x.price, 0, tot, x.paid, Math.max(0, tot - x.paid), x.method, x.note, x.operator]);
    });
    db.expenses.filter((x) => inRange(x.date, range)).forEach((x) => {
      rows.push(['Depense', x.id, x.date, x.category, '', 1, '', x.amount, 0, x.amount, x.amount, 0, x.method, x.note, x.operator]);
    });
    const csv = '\ufeff' + rows.map((r) => r.map(csvCell).join(';')).join('\n');
    downloadBlob(csv, `agri-manager-journal-${localDate()}.csv`, 'text/csv;charset=utf-8');
    toast('Journal CSV exporté.');
  }

  function exportStockCSV() {
    const t = computeTotals();
    const rows = [['Produit', 'Unite', 'Entrees', 'Sorties', 'Disponible', 'CMP unitaire', 'Valeur estimee', 'Seuil alerte']];
    db.products.forEach((p) => {
      const st = t.states.get(p.name) || { inQty: 0, outQty: 0, qty: 0, avg: 0, value: 0 };
      rows.push([p.name, p.unit, st.inQty, st.outQty, st.qty, Math.round(st.avg), Math.round(st.value), p.threshold]);
    });
    const csv = '\ufeff' + rows.map((r) => r.map(csvCell).join(';')).join('\n');
    downloadBlob(csv, `agri-manager-stocks-${localDate()}.csv`, 'text/csv;charset=utf-8');
    toast('Stocks CSV exportés.');
  }

  function loadDemoData() {
    const d = (offset) => {
      const dt = new Date();
      dt.setDate(dt.getDate() - offset);
      return localDate(dt);
    };
    const p1 = { id: 'AC-DEMO1', date: d(55), product: 'Soja', supplier: 'Coopérative Kara Nord', qty: 3000, price: 330, cost: 45000, method: 'Espèces', note: 'Lot A - 60 sacs', operator: 'Admin', createdAt: 1 };
    p1.paid = totalPurchase(p1);
    p1.payments = [{ id: 'PM1', date: p1.date, amount: p1.paid, method: 'Espèces', note: 'Comptant' }];

    const p2 = { id: 'AC-DEMO2', date: d(40), product: 'Maïs', supplier: 'GIE Savanes', qty: 4500, price: 210, cost: 55000, method: 'TMoney / Mixx', note: 'Livraison entrepôt', operator: 'Admin', createdAt: 2 };
    p2.paid = 800000;
    p2.payments = [{ id: 'PM2', date: p2.date, amount: 800000, method: 'TMoney / Mixx', note: 'Avance fournisseur' }];

    const p3 = { id: 'AC-DEMO3', date: d(12), product: 'Riz', supplier: 'Rizerie Niamtougou', qty: 1500, price: 460, cost: 30000, method: 'Virement bancaire', note: 'Riz étuvé local', operator: 'Admin', createdAt: 3 };
    p3.paid = totalPurchase(p3);
    p3.payments = [{ id: 'PM3', date: p3.date, amount: p3.paid, method: 'Virement bancaire', note: 'Payé' }];

    const p4 = { id: 'AC-DEMO4', date: d(6), product: 'Soja', supplier: 'Coopérative Kara Nord', qty: 1000, price: 365, cost: 20000, method: 'Espèces', note: 'Lot B', operator: 'Admin', createdAt: 4 };
    p4.paid = totalPurchase(p4);
    p4.payments = [{ id: 'PM4', date: p4.date, amount: p4.paid, method: 'Espèces', note: 'Payé' }];

    const s1 = { id: 'VT-DEMO1', date: d(35), product: 'Soja', client: 'AgroExport Lomé', qty: 2000, price: 415, method: 'Virement bancaire', note: 'Contrat Export #14', operator: 'Admin', createdAt: 5 };
    s1.paid = totalSale(s1);
    s1.payments = [{ id: 'PM5', date: s1.date, amount: s1.paid, method: 'Virement bancaire', note: 'Règlement intégral' }];

    const s2 = { id: 'VT-DEMO2', date: d(18), product: 'Maïs', client: 'Moulin du Plateau', qty: 2800, price: 275, method: 'Flooz', note: 'Livraison partielle', operator: 'Admin', createdAt: 6 };
    s2.paid = 500000;
    s2.payments = [{ id: 'PM6', date: s2.date, amount: 500000, method: 'Flooz', note: '1er versement' }];

    const s3 = { id: 'VT-DEMO3', date: d(3), product: 'Riz', client: 'Boutique Étoile', qty: 1420, price: 560, method: 'Espèces', note: 'Vente comptant + crédit', operator: 'Admin', createdAt: 7 };
    s3.paid = 0;
    s3.payments = [];

    db.purchases = [p1, p2, p3, p4];
    db.sales = [s1, s2, s3];
    db.expenses = [
      { id: 'DP-DEMO1', date: d(28), category: 'Loyer / Stockage', amount: 45000, method: 'Espèces', note: 'Loyer magasin principal', operator: 'Admin', createdAt: 8 },
      { id: 'DP-DEMO2', date: d(15), category: "Main-d'œuvre / Manutention", amount: 22000, method: 'Espèces', note: 'Chargement/déchargement camions', operator: 'Admin', createdAt: 9 },
      { id: 'DP-DEMO3', date: d(5), category: 'Sacherie / Emballage', amount: 18500, method: 'TMoney / Mixx', note: 'Lot de 100 sacs vides', operator: 'Admin', createdAt: 10 }
    ];
    db.contacts = [
      { id: 'CT-D1', name: 'Coopérative Kara Nord', type: 'Fournisseur', phone: '+228 90 11 22 33', location: 'Kara', note: 'Soja et arachide' },
      { id: 'CT-D2', name: 'GIE Savanes', type: 'Fournisseur', phone: '+228 91 44 55 66', location: 'Dapaong', note: 'Maïs grain sec' },
      { id: 'CT-D3', name: 'AgroExport Lomé', type: 'Client', phone: '+228 92 77 88 99', location: 'Lomé', note: 'Paiement par virement' },
      { id: 'CT-D4', name: 'Moulin du Plateau', type: 'Client', phone: '+228 93 12 34 56', location: 'Atakpamé', note: 'Grossiste maïs' },
      { id: 'CT-D5', name: 'Boutique Étoile', type: 'Client', phone: '+228 99 00 11 22', location: 'Sokodé', note: 'Crédit 15 jours' }
    ];
    db.settings = {
      ...db.settings,
      name: 'AGRO TOGO SARL',
      phone: '+228 90 12 34 56',
      address: 'Kara / Lomé, Togo',
      taxId: 'NIF 1000458921 · RCCM TG-LOM 2026 B 0412'
    };
    saveDB();
    toast('Données de démonstration chargées !');
    showPage('dashboard');
  }

  // Event bindings
  document.querySelectorAll('.nav button[data-page], .mobile-nav button[data-page], .more-item[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => showPage(btn.dataset.page));
  });
  el('mobileMoreBtn').addEventListener('click', () => openModal('moreModal'));

  document.addEventListener('click', (e) => {
    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) return showPage(navBtn.dataset.nav);

    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) return closeModal(closeBtn.dataset.close);

    if (e.target.classList.contains('modalbg')) {
      e.target.classList.remove('show');
      return;
    }

    const actBtn = e.target.closest('[data-action]');
    if (!actBtn) return;
    const action = actBtn.dataset.action;
    const id = actBtn.dataset.id;
    const name = actBtn.dataset.name;

    if (action === 'invoice') return openInvoice(id);
    if (action === 'pay-sale') return openPaymentModal('sale', id);
    if (action === 'pay-purchase') return openPaymentModal('purchase', id);

    if (action === 'edit-purchase') {
      const x = db.purchases.find((p) => p.id === id);
      if (!x) return;
      el('peditId').value = x.id;
      el('pdate').value = x.date;
      el('pproduct').value = x.product;
      el('psupplier').value = x.supplier;
      el('pqty').value = x.qty;
      el('pprice').value = x.price;
      el('pcost').value = x.cost;
      el('ppaid').value = Math.round(x.paid);
      el('pmethod').value = x.method;
      el('pnote').value = x.note;
      el('purchaseFormTitle').textContent = `Modifier l'achat ${x.id}`;
      el('purchaseSubmitBtn').textContent = 'Enregistrer les modifications';
      el('purchaseCancelBtn').textContent = 'Annuler';
      updatePurchasePreview();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (action === 'del-purchase') {
      const x = db.purchases.find((p) => p.id === id);
      if (!x) return;
      const remainStock = productStock(x.product, x.id, null);
      if (remainStock < -EPS) {
        return toast(`Suppression bloquée : le stock de ${x.product} deviendrait négatif (${qtyfmt(remainStock)} ${unitOf(x.product)}).`, 'error');
      }
      return askConfirm('Supprimer cet achat ?', `L'achat ${x.id} (${qtyfmt(x.qty)} ${unitOf(x.product)} de ${x.product}) sera retiré du stock.`, () => {
        db.purchases = db.purchases.filter((p) => p.id !== id);
        saveDB();
        toast('Achat supprimé.');
      }, 'Supprimer');
    }

    if (action === 'edit-sale') {
      const x = db.sales.find((s) => s.id === id);
      if (!x) return;
      el('seditId').value = x.id;
      el('sdate').value = x.date;
      el('sproduct').value = x.product;
      el('sclient').value = x.client;
      el('sqty').value = x.qty;
      el('sprice').value = x.price;
      el('spaid').value = Math.round(x.paid);
      el('smethod').value = x.method;
      el('snote').value = x.note;
      el('saleFormTitle').textContent = `Modifier la vente ${x.id}`;
      el('saleSubmitBtn').textContent = 'Enregistrer les modifications';
      el('saleCancelBtn').textContent = 'Annuler';
      updateSalePreview();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (action === 'del-sale') {
      const x = db.sales.find((s) => s.id === id);
      if (!x) return;
      return askConfirm('Supprimer cette vente ?', `La vente ${x.id} (${qtyfmt(x.qty)} ${unitOf(x.product)} de ${x.product}) sera supprimée et la quantité remise en stock.`, () => {
        db.sales = db.sales.filter((s) => s.id !== id);
        saveDB();
        toast('Vente supprimée et stock restauré.');
      }, 'Supprimer');
    }

    if (action === 'edit-expense') {
      const x = db.expenses.find((e) => e.id === id);
      if (!x) return;
      el('eeditId').value = x.id;
      el('edate').value = x.date;
      el('ecategory').value = x.category;
      el('eamount').value = x.amount;
      el('emethod').value = x.method;
      el('enote').value = x.note;
      el('expenseFormTitle').textContent = 'Modifier la dépense';
      el('expenseSubmitBtn').textContent = 'Enregistrer';
      el('expenseCancelBtn').textContent = 'Annuler';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (action === 'del-expense') {
      return askConfirm('Supprimer cette dépense ?', 'Cette charge sera définitivement retirée du résultat net.', () => {
        db.expenses = db.expenses.filter((e) => e.id !== id);
        saveDB();
        toast('Dépense supprimée.');
      }, 'Supprimer');
    }

    if (action === 'edit-product') {
      const p = db.products.find((x) => x.name === name);
      if (!p) return;
      el('prodEditName').value = p.name;
      el('prodName').value = p.name;
      el('prodUnit').value = p.unit;
      el('prodThreshold').value = p.threshold;
      el('productModalTitle').textContent = `Modifier ${p.name}`;
      openModal('productModal');
      return;
    }

    if (action === 'del-product') {
      const used = db.purchases.some((p) => p.product === name) || db.sales.some((s) => s.product === name);
      if (used) return toast('Impossible de supprimer un produit lié à des achats ou ventes.', 'error');
      return askConfirm('Supprimer ce produit ?', `Retirer « ${name} » du catalogue ?`, () => {
        db.products = db.products.filter((p) => p.name !== name);
        saveDB();
        toast('Produit supprimé.');
      }, 'Supprimer');
    }

    if (action === 'edit-contact') {
      const c = db.contacts.find((x) => x.id === id);
      if (!c) return;
      el('ceditId').value = c.id;
      el('cname').value = c.name;
      el('ctype').value = c.type;
      el('cphone').value = c.phone;
      el('clocation').value = c.location;
      el('cnote').value = c.note;
      el('contactModalTitle').textContent = 'Modifier le contact';
      openModal('contactModal');
      return;
    }

    if (action === 'del-contact') {
      return askConfirm('Supprimer ce contact ?', 'Le contact sera retiré de votre répertoire (vos anciennes factures restent conservées).', () => {
        db.contacts = db.contacts.filter((c) => c.id !== id);
        saveDB();
        toast('Contact supprimé.');
      }, 'Supprimer');
    }

    if (action === 'switch-op') {
      db.activeOperatorId = id;
      saveDB();
      toast(`Opérateur actif : ${activeOperator().name}`);
      return;
    }

    if (action === 'del-op') {
      return askConfirm('Supprimer cet opérateur ?', 'Cet opérateur sera retiré de cet appareil.', () => {
        db.operators = db.operators.filter((o) => o.id !== id);
        if (db.activeOperatorId === id) db.activeOperatorId = db.operators[0].id;
        saveDB();
        toast('Opérateur supprimé.');
      }, 'Supprimer');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modalbg.show').forEach((m) => m.classList.remove('show'));
    }
  });

  el('confirmOkBtn').addEventListener('click', () => {
    closeModal('confirmModal');
    if (confirmCallback) {
      const fn = confirmCallback;
      confirmCallback = null;
      fn();
    }
  });

  // Theme & Lock
  el('themeToggle').addEventListener('click', () => {
    db.settings.theme = db.settings.theme === 'light' ? 'dark' : 'light';
    saveDB();
  });

  function openLockScreen() {
    el('unlockOp').innerHTML = db.operators.map((o) =>
      `<option value="${escapeHtml(o.id)}"${o.id === db.activeOperatorId ? ' selected' : ''}>${escapeHtml(o.name)} (${escapeHtml(o.role)})</option>`
    ).join('');
    el('unlockPin').value = '';
    el('lockScreen').classList.add('show');
  }
  el('lockBtn').addEventListener('click', openLockScreen);
  el('operatorSwitchBtn').addEventListener('click', openLockScreen);
  el('avatarBtn').addEventListener('click', openLockScreen);

  el('unlockForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const op = db.operators.find((o) => o.id === el('unlockOp').value);
    if (!op) return;
    if (op.pinHash && simpleHash(el('unlockPin').value) !== op.pinHash) {
      return toast('Code PIN incorrect.', 'error');
    }
    db.activeOperatorId = op.id;
    saveDB();
    el('lockScreen').classList.remove('show');
    toast(`Connecté en tant que ${op.name}.`);
  });

  // Purchase form
  ['pproduct', 'pqty', 'pprice', 'pcost'].forEach((id) => el(id).addEventListener('input', updatePurchasePreview));
  el('purchaseCancelBtn').addEventListener('click', resetPurchaseForm);
  el('purchaseForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = el('peditId').value;
    const qty = num(el('pqty').value);
    const price = num(el('pprice').value);
    const cost = Math.max(0, num(el('pcost').value));
    const total = qty * price + cost;
    const paidInput = el('ppaid').value.trim();
    const paid = paidInput === '' ? total : num(paidInput);

    if (qty <= 0 || price < 0 || paid < 0) return toast('Vérifiez les quantités et montants.', 'error');
    if (paid > total + EPS) return toast('Le montant payé dépasse le total de l\'achat.', 'error');

    const baseData = {
      date: el('pdate').value || localDate(),
      product: el('pproduct').value,
      supplier: el('psupplier').value.trim(),
      qty,
      price,
      cost,
      method: el('pmethod').value,
      note: el('pnote').value.trim(),
      operator: activeOperator().name
    };

    if (editId) {
      const idx = db.purchases.findIndex((p) => p.id === editId);
      if (idx === -1) return;
      const old = db.purchases[idx];
      // Vérifie que la baisse de quantité ne rend pas le stock négatif
      const delta = qty - old.qty;
      if (old.product === baseData.product) {
        if (productStock(old.product) + delta < -EPS) {
          return toast('Modification bloquée : stock résultant négatif.', 'error');
        }
      } else if (productStock(old.product, old.id, null) < -EPS) {
        return toast('Impossible de changer de produit : des ventes dépendent déjà de cet achat.', 'error');
      }
      const diff = paid - old.paid;
      const payments = [...(old.payments || [])];
      if (Math.abs(diff) > EPS) {
        payments.push({ id: genId('PM'), date: localDate(), amount: diff, method: baseData.method, note: 'Ajustement édition' });
      }
      db.purchases[idx] = { ...old, ...baseData, paid, payments: payments.filter((p) => p.amount > 0) };
      toast('Achat mis à jour.');
    } else {
      const item = {
        id: genId('AC'),
        ...baseData,
        paid,
        payments: paid > 0 ? [{ id: genId('PM'), date: baseData.date, amount: paid, method: baseData.method, note: 'Paiement initial' }] : [],
        createdAt: Date.now()
      };
      db.purchases.push(item);
      toast('Achat enregistré et stock actualisé.');
    }
    saveDB();
    resetPurchaseForm();
  });

  // Sale form
  ['sproduct', 'sqty', 'sprice'].forEach((id) => el(id).addEventListener('input', updateSalePreview));
  el('saleCancelBtn').addEventListener('click', resetSaleForm);
  el('saleForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = el('seditId').value || null;
    const product = el('sproduct').value;
    const qty = num(el('sqty').value);
    const price = num(el('sprice').value);
    const total = qty * price;
    const paidInput = el('spaid').value.trim();
    const paid = paidInput === '' ? total : num(paidInput);

    if (qty <= 0 || price < 0 || paid < 0) return toast('Vérifiez les quantités et montants.', 'error');
    const available = productStock(product, null, editId);
    if (qty > available + EPS) {
      return toast(`Stock insuffisant pour ${product}. Disponible : ${qtyfmt(available)} ${unitOf(product)}.`, 'error');
    }
    if (paid > total + EPS) return toast('Le montant encaissé ne peut pas dépasser le total.', 'error');

    const baseData = {
      date: el('sdate').value || localDate(),
      product,
      client: el('sclient').value.trim(),
      qty,
      price,
      method: el('smethod').value,
      note: el('snote').value.trim(),
      operator: activeOperator().name
    };

    if (editId) {
      const idx = db.sales.findIndex((s) => s.id === editId);
      if (idx === -1) return;
      const old = db.sales[idx];
      const diff = paid - old.paid;
      const payments = [...(old.payments || [])];
      if (Math.abs(diff) > EPS) {
        payments.push({ id: genId('PM'), date: localDate(), amount: diff, method: baseData.method, note: 'Ajustement édition' });
      }
      db.sales[idx] = { ...old, ...baseData, paid, payments: payments.filter((p) => p.amount > 0) };
      toast('Vente mise à jour.');
    } else {
      const item = {
        id: genId('VT'),
        ...baseData,
        paid,
        payments: paid > 0 ? [{ id: genId('PM'), date: baseData.date, amount: paid, method: baseData.method, note: 'Encaissement initial' }] : [],
        createdAt: Date.now()
      };
      db.sales.push(item);
      toast(`Vente ${item.id} enregistrée ! Facture disponible.`);
    }
    saveDB();
    resetSaleForm();
  });

  // Expense form
  el('expenseCancelBtn').addEventListener('click', resetExpenseForm);
  el('expenseForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = el('eeditId').value;
    const amount = num(el('eamount').value);
    if (amount <= 0) return toast('Montant invalide.', 'error');
    const data = {
      date: el('edate').value || localDate(),
      category: el('ecategory').value,
      amount,
      method: el('emethod').value,
      note: el('enote').value.trim(),
      operator: activeOperator().name
    };
    if (editId) {
      const idx = db.expenses.findIndex((x) => x.id === editId);
      if (idx !== -1) db.expenses[idx] = { ...db.expenses[idx], ...data };
      toast('Dépense mise à jour.');
    } else {
      db.expenses.push({ id: genId('DP'), ...data, createdAt: Date.now() });
      toast('Dépense enregistrée.');
    }
    saveDB();
    resetExpenseForm();
  });

  // Product modal
  const openNewProduct = () => {
    el('prodEditName').value = '';
    el('productForm').reset();
    el('prodThreshold').value = '100';
    el('productModalTitle').textContent = 'Nouveau produit';
    openModal('productModal');
  };
  el('addProductBtn').addEventListener('click', openNewProduct);
  el('quickAddProductP').addEventListener('click', openNewProduct);
  el('productForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const oldName = el('prodEditName').value;
    const name = el('prodName').value.trim();
    const unit = el('prodUnit').value;
    const threshold = Math.max(0, num(el('prodThreshold').value, 0));
    if (!name) return;

    if (oldName) {
      const p = db.products.find((x) => x.name === oldName);
      if (!p) return;
      if (name !== oldName && db.products.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
        return toast('Ce nom de produit existe déjà.', 'error');
      }
      p.name = name;
      p.unit = unit;
      p.threshold = threshold;
      if (name !== oldName) {
        db.purchases.forEach((x) => { if (x.product === oldName) x.product = name; });
        db.sales.forEach((x) => { if (x.product === oldName) x.product = name; });
      }
      toast('Produit mis à jour.');
    } else {
      if (db.products.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
        return toast('Ce produit existe déjà dans le catalogue.', 'error');
      }
      db.products.push({ name, unit, threshold });
      toast(`Produit « ${name} » ajouté.`);
    }
    closeModal('productModal');
    saveDB();
  });

  // Contact modal
  el('addContactBtn').addEventListener('click', () => {
    el('ceditId').value = '';
    el('contactForm').reset();
    el('contactModalTitle').textContent = 'Nouveau contact';
    openModal('contactModal');
  });
  el('contactForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = el('ceditId').value;
    const data = {
      name: el('cname').value.trim(),
      type: el('ctype').value,
      phone: el('cphone').value.trim(),
      location: el('clocation').value.trim(),
      note: el('cnote').value.trim()
    };
    if (!data.name) return;
    if (editId) {
      const idx = db.contacts.findIndex((c) => c.id === editId);
      if (idx !== -1) db.contacts[idx] = { ...db.contacts[idx], ...data };
      toast('Contact modifié.');
    } else {
      db.contacts.push({ id: genId('CT'), ...data });
      toast('Contact ajouté.');
    }
    closeModal('contactModal');
    saveDB();
  });

  // Payment modal
  el('payFullBtn').addEventListener('click', () => {
    const kind = el('payKind').value;
    const ref = el('payRef').value;
    const item = (kind === 'sale' ? db.sales : db.purchases).find((x) => x.id === ref);
    if (!item) return;
    const tot = kind === 'sale' ? totalSale(item) : totalPurchase(item);
    el('payAmount').value = Math.max(0, Math.round(tot - item.paid));
  });

  el('paymentForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const kind = el('payKind').value;
    const ref = el('payRef').value;
    const item = (kind === 'sale' ? db.sales : db.purchases).find((x) => x.id === ref);
    if (!item) return;
    const tot = kind === 'sale' ? totalSale(item) : totalPurchase(item);
    const remain = Math.max(0, tot - item.paid);
    const amount = num(el('payAmount').value);
    if (amount <= 0 || amount > remain + 1) {
      return toast(`Montant invalide. Reste dû : ${fmt(remain)}.`, 'error');
    }
    const finalAmt = Math.min(remain, amount);
    item.payments = item.payments || [];
    item.payments.push({
      id: genId('PM'),
      date: el('payDate').value || localDate(),
      amount: finalAmt,
      method: el('payMethod').value,
      note: el('payNote').value.trim()
    });
    item.paid = Math.min(tot, item.paid + finalAmt);
    saveDB();
    closeModal('paymentModal');
    if (activeInvoiceRef === ref && el('invoiceModal').classList.contains('show')) {
      openInvoice(ref);
    }
    toast('Versement enregistré.');
  });

  // Invoice actions
  el('invoicePrintBtn').addEventListener('click', () => {
    if (!activeInvoiceRef) return;
    window.print();
  });
  el('invoicePayBtn').addEventListener('click', () => {
    if (activeInvoiceRef) openPaymentModal('sale', activeInvoiceRef);
  });
  el('invoiceWhatsAppBtn').addEventListener('click', () => {
    const x = db.sales.find((s) => s.id === activeInvoiceRef);
    if (!x) return;
    const tot = totalSale(x);
    const remain = Math.max(0, tot - x.paid);
    const msg = [
      `*${db.settings.name || 'AGRI MANAGER'}* — Facture ${x.id}`,
      `Date : ${fmtDate(x.date)}`,
      `Client : ${x.client || 'Client comptant'}`,
      `Produit : ${x.product} (${qtyfmt(x.qty)} ${unitOf(x.product)} × ${fmt(x.price)})`,
      `Total : *${fmt(tot)}*`,
      `Payé : ${fmt(x.paid)}`,
      `Reste : *${fmt(remain)}*`
    ].join('\n');
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  });

  // Filters
  ['psearch', 'pfilterProduct', 'pfilterStatus'].forEach((id) => el(id).addEventListener('input', renderPurchases));
  ['ssearch', 'sfilterProduct', 'sfilterStatus'].forEach((id) => el(id).addEventListener('input', renderSales));
  ['esearch', 'efilterCat'].forEach((id) => el(id).addEventListener('input', renderExpenses));
  ['csearch', 'cfilterType'].forEach((id) => el(id).addEventListener('input', renderContacts));
  ['isearch', 'ifilterStatus'].forEach((id) => el(id).addEventListener('input', renderInvoices));
  ['rperiod', 'rfrom', 'rto'].forEach((id) => el(id).addEventListener('input', renderReports));

  // Reports CSV
  el('exportLedgerCsv').addEventListener('click', exportLedgerCSV);
  el('exportStockCsv').addEventListener('click', exportStockCSV);

  // Settings
  el('settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    db.settings = {
      ...db.settings,
      name: el('bizname').value.trim(),
      phone: el('bizphone').value.trim(),
      address: el('bizaddress').value.trim(),
      taxId: el('biztax').value.trim(),
      footer: el('bizfooter').value.trim() || 'Merci pour votre confiance.',
      currency: el('bizcurrency').value
    };
    saveDB();
    toast("Informations de l'entreprise enregistrées.");
  });

  // Operators
  el('addOperatorBtn').addEventListener('click', () => {
    el('operatorForm').reset();
    openModal('operatorModal');
  });
  el('operatorForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = el('opName').value.trim();
    const role = el('opRole').value;
    const pin = el('opPin').value.trim();
    if (!name) return;
    if (pin && !/^\d{4,6}$/.test(pin)) return toast('Le PIN doit contenir 4 à 6 chiffres.', 'error');
    const op = { id: genId('OP'), name, role, pinHash: pin ? simpleHash(pin) : '' };
    db.operators.push(op);
    db.activeOperatorId = op.id;
    closeModal('operatorModal');
    saveDB();
    toast(`Opérateur « ${name} » ajouté et activé.`);
  });

  // Cloud readiness
  el('cloudForm').addEventListener('submit', (e) => {
    e.preventDefault();
    db.cloud = {
      url: el('cloudUrl').value.trim().replace(/\/+$/, ''),
      anonKey: el('cloudKey').value.trim(),
      lastSync: db.cloud.lastSync || ''
    };
    saveDB();
    toast('Configuration cloud enregistrée.');
  });
  el('testCloudBtn').addEventListener('click', async () => {
    const url = el('cloudUrl').value.trim().replace(/\/+$/, '');
    const key = el('cloudKey').value.trim();
    if (!url || !key) return toast('Renseignez URL et clé publique d\'abord.', 'warn');
    try {
      const res = await fetch(`${url}/rest/v1/`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` }
      });
      if (res.ok || res.status === 401) {
        toast(`Serveur joignable (HTTP ${res.status}). Utilisez supabase-schema.sql pour créer les tables.`, res.ok ? 'success' : 'warn');
      } else {
        toast(`Réponse serveur : HTTP ${res.status}`, 'warn');
      }
    } catch (err) {
      toast('Impossible de joindre le serveur (hors ligne ou CORS).', 'error');
    }
  });
  el('exportCloudPayloadBtn').addEventListener('click', () => {
    const payload = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      organization: db.settings,
      products: db.products,
      contacts: db.contacts,
      purchases: db.purchases,
      sales: db.sales,
      expenses: db.expenses
    };
    downloadBlob(JSON.stringify(payload, null, 2), `agri-manager-sync-payload-${localDate()}.json`, 'application/json');
    toast('Payload JSON prêt pour import cloud.');
  });

  // Backup / Restore / Demo / Clear
  el('backupBtn').addEventListener('click', () => {
    downloadBlob(JSON.stringify(db, null, 2), `agri-manager-sauvegarde-${localDate()}.json`, 'application/json');
    toast('Sauvegarde JSON téléchargée.');
  });

  el('restorefile').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.purchases) || !Array.isArray(parsed.sales)) {
          throw new Error('Schema invalide');
        }
        db = normalizeDB(parsed);
        saveDB();
        toast('Sauvegarde restaurée et validée (compatible v1 & v2).');
      } catch (err) {
        toast('Fichier JSON de sauvegarde invalide.', 'error');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(f);
  });

  el('loadDemoBtn').addEventListener('click', () => {
    if (db.purchases.length || db.sales.length) {
      return askConfirm('Remplacer par les données de démo ?', 'Les opérations actuelles seront remplacées par des exemples réalistes au Togo (Soja, Maïs, Riz, créances). Pensez à exporter une sauvegarde avant.', loadDemoData, 'Charger démo');
    }
    loadDemoData();
  });

  el('clearDataBtn').addEventListener('click', () => {
    askConfirm('Effacer toutes les données ?', 'Cette action supprime définitivement toutes vos opérations locales sur cet appareil.', () => {
      db = emptyDB();
      saveDB();
      toast('Toutes les données ont été effacées.');
    }, 'Tout effacer');
  });

  // Init dates & status
  el('pdate').value = localDate();
  el('sdate').value = localDate();
  el('edate').value = localDate();
  el('today').textContent = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  function updateOnlineStatus() {
    const badge = el('online');
    if (navigator.onLine) {
      badge.textContent = '● Hors ligne prêt';
      badge.classList.remove('offline');
    } else {
      badge.textContent = '● Mode hors ligne';
      badge.classList.add('offline');
    }
  }
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  updateOnlineStatus();

  // Deep-link hash navigation for PWA shortcuts
  const initialHash = location.hash.replace('#', '');
  render();
  if (PAGE_LABELS[initialHash]) showPage(initialHash);

  // Register Service Worker
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
