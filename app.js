'use strict';
const $ = s => document.querySelector(s);
const load = (k, d) => {
  try {
    const raw = localStorage.getItem(k);
    return raw ? JSON.parse(raw) : d;
  } catch {
    return d;
  }
};


const BUNDLE_PROMO = { qty: 3, price: 5000 };

const DEFAULT_PRODUCTS = [
  { id: 'seed_bonte_matcha', name: 'Bonte Matcha', cost: 13000, price: 15000, isi: 20, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_esse_apple', name: 'Esse Apple Mint / Mango', cost: 38000, price: 0, isi: 20, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_ttbh_jambu', name: 'TTBH Jambu', cost: 27500, price: 0, isi: 16, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_ttbh_semangka', name: 'TTBH Semangka', cost: 27500, price: 0, isi: 16, stick: 2500, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_ttbh_mild', name: 'TTBH Mild', cost: 26000, price: 0, isi: 16, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_smith_cola', name: 'Smith Cola', cost: 13500, price: 0, isi: 20, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_smith_black_matcha', name: 'Smith Black Matcha', cost: 0, price: 18000, isi: 16, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_lacoste', name: 'Lacoste', cost: 11600, price: 0, isi: 16, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_luxio_mangga', name: 'Luxio Mangga', cost: 19000, price: 0, isi: 16, stick: 2500, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_luxio_blueberry', name: 'Luxio Blueberry', cost: 19200, price: 20000, isi: 16, stick: 0, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_humer_mangga', name: 'Humer Mangga', cost: 13100, price: 0, isi: 20, stick: 1000, stockPacks: 0, stockSticks: 0 },
  { id: 'seed_marllong', name: 'Marllong', cost: 12900, price: 15000, isi: 20, stick: 3000, stockPacks: 0, stockSticks: 0 }
];

const db = load('rr_db', { prod: {}, tx: {}, seeded: false });
let queue = load('rr_queue', []);
let cfg = load('rr_cfg', { url: '', token: '' });

// Normalisasi queue lama agar setiap item punya opId unik, status, attempts, dan error
queue = Array.isArray(queue) ? queue.map(item => ({
  opId: item.opId || `${item.type}_${item.data?.id || uid()}_${Date.now()}`,
  type: item.type,
  data: item.data,
  status: 'pending',
  attempts: item.attempts || 0,
  lastError: item.lastError || '',
  updatedAt: item.updatedAt || Date.now()
})) : [];

let cart = [];
let heldCart = []; // Jual + Bonus satu keranjang, Restock terpisah
let txMode = 'sale'; // 'sale' | 'bonus' | 'restock'
let pay = 'Cash';
let isPaid = true;
let range = 'day';
let busy = false;
let searchQuery = '';

const rp = n => 'Rp' + Math.round(Number(n) || 0).toLocaleString('id-ID');
const num = n => (+(Number(n) || 0).toFixed(2)).toLocaleString('id-ID');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const dayKey = t => {
  const d = new Date(t);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
};
const products = () => Object.values(db.prod).filter(p => !p.deleted).sort((a, b) => a.name.localeCompare(b.name));

function persist() {
  try {
    localStorage.setItem('rr_db', JSON.stringify(db));
    localStorage.setItem('rr_queue', JSON.stringify(queue));
  } catch {
    alert('Penyimpanan HP penuh. Unduh CSV sebagai cadangan.');
  }
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 2400);
}

// Deduplikasi antrean berdasarkan (type + data.id): update terbaru menimpa antrean yang belum terkirim
function enqueueOp(type, data) {
  const key = `${type}:${data.id}`;
  const idx = queue.findIndex(q => `${q.type}:${q.data.id}` === key);
  const entry = {
    opId: `${type}_${data.id}_${uid()}`,
    type,
    data,
    status: 'pending',
    attempts: 0,
    lastError: '',
    updatedAt: Date.now()
  };
  if (idx >= 0) queue[idx] = entry;
  else queue.push(entry);
}

function commit(type, data, skipSync = false) {
  db[type][data.id] = data;
  enqueueOp(type, data);
  persist();
  render();
  if (!skipSync) sync();
}

function seedDefaultProducts(force = false) {
  if (db.seeded && !force) return;
  let added = 0;
  DEFAULT_PRODUCTS.forEach(item => {
    const exists = Object.values(db.prod).some(p => !p.deleted && p.name.toLowerCase() === item.name.toLowerCase());
    if (!exists) {
      db.prod[item.id] = { ...item, deleted: false };
      enqueueOp('prod', db.prod[item.id]);
      added++;
    }
  });
  db.seeded = true;
  persist();
  if (force) {
    render();
    sync();
    toast(added ? `${added} produk default ditambahkan` : 'Semua produk default sudah ada');
  }
}

// Manajemen stok fisik: konversi total batang agar pecah bungkus otomatis akurat
function adjustStock(pid, deltaPacks, deltaSticks) {
  const p = db.prod[pid];
  if (!p) return;
  const isi = Math.max(1, Number(p.isi) || 16);
  const currentTotalSticks = (Number(p.stockPacks) || 0) * isi + (Number(p.stockSticks) || 0);
  const changeSticks = (Number(deltaPacks) || 0) * isi + (Number(deltaSticks) || 0);
  const nextTotal = Math.max(0, currentTotalSticks + changeSticks);
  p.stockPacks = Math.floor(nextTotal / isi);
  p.stockSticks = nextTotal % isi;
  enqueueOp('prod', p);
}

async function sync(forceRetryFailed = false) {
  if (forceRetryFailed) {
    queue.forEach(q => {
      if (q.status === 'failed') {
        q.status = 'pending';
        q.lastError = '';
      }
    });
    persist();
  }
  updateHeaderBadges();
  if (busy || !cfg.url || !navigator.onLine) return;

  const pendingItems = queue.filter(q => q.status === 'pending');

  busy = true;
  updateHeaderBadges();

  try {
    let first = true; // selalu hubungi server sekali, walau antrean kosong, untuk mengambil data
    while (true) {
      const batch = queue.filter(q => q.status === 'pending').slice(0, 25);
      if (!batch.length && !first) break;
      first = false;

      batch.forEach(q => { q.status = 'syncing'; });
      updateHeaderBadges();
      renderQueueModal();

      const payload = {
        token: cfg.token,
        ops: batch.map(q => ({ opId: q.opId, type: q.type, data: q.data }))
      };

      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25000)
      });

      if (!res.ok) throw new Error(`HTTP ${res.status} (${res.statusText || 'Server Error'})`);

      let out;
      try {
        out = await res.json();
      } catch {
        throw new Error('Respons server bukan JSON valid (cek deployment Apps Script)');
      }

      if (!out || out.ok === false) {
        throw new Error(out?.error || 'Apps Script menolak permintaan');
      }

      const doneIds = new Set(batch.map(b => b.opId));
      queue = queue.filter(q => !doneIds.has(q.opId));

      if (Array.isArray(out.prod)) out.prod.forEach(p => { if (p?.id) db.prod[p.id] = p; });
      if (Array.isArray(out.tx)) out.tx.forEach(t => { if (t?.id) db.tx[t.id] = t; });

      // Pertahankan perubahan lokal yang belum sempat terkirim
      queue.forEach(q => { db[q.type][q.data.id] = q.data; });
      persist();
    }
    render();
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? 'Waktu koneksi habis (timeout 25d)' : (err?.message || 'Gagal terhubung ke server');
    queue.forEach(q => {
      if (q.status === 'syncing' || q.status === 'pending') {
        q.status = 'failed';
        q.attempts = (q.attempts || 0) + 1;
        q.lastError = msg;
        q.updatedAt = Date.now();
      }
    });
    persist();
    window.lastSyncError = msg;
    if (!queue.length) toast('Gagal mengambil data: ' + msg);
  } finally {
    busy = false;
    updateHeaderBadges();
    renderQueueModal();
  }
}

function updateHeaderBadges() {
  const netEl = $('#netBadge');
  const qEl = $('#queueBadge');
  const online = navigator.onLine;

  netEl.textContent = online ? 'Online' : 'Offline';
  netEl.className = `badge ${online ? 'online' : 'offline'}`;

  const totalQ = queue.length;
  const failedCount = queue.filter(q => q.status === 'failed').length;

  if (!cfg.url) {
    qEl.textContent = totalQ ? `Lokal (${totalQ} antre)` : 'Mode Lokal';
    qEl.className = 'badge queue';
  } else if (busy) {
    qEl.textContent = `Sinkron (${totalQ})…`;
    qEl.className = 'badge queue pending';
  } else if (failedCount > 0) {
    qEl.textContent = `Gagal (${failedCount} antre)`;
    qEl.className = 'badge queue error';
  } else if (totalQ > 0) {
    qEl.textContent = `Antre (${totalQ})`;
    qEl.className = 'badge queue pending';
  } else {
    qEl.textContent = 'Tersinkron';
    qEl.className = 'badge queue synced';
  }
}

function renderQueueModal() {
  const modal = $('#syncModal');
  if (modal.hidden) return;
  const total = queue.length;
  const failed = queue.filter(q => q.status === 'failed').length;
  $('#syncSummaryText').textContent = !cfg.url
    ? 'URL Google Apps Script belum diisi di tab Produk. Data tersimpan aman di perangkat ini.'
    : total === 0
      ? 'Semua data produk dan transaksi sudah tersinkron dengan Google Sheets.'
      : `Total ${total} item dalam antrean (${failed} gagal). Sistem otomatis melakukan deduplikasi agar tidak double-post.`;

  $('#queueList').innerHTML = queue.map(q => {
    const label = q.type === 'prod'
      ? `Produk: ${q.data.name}`
      : `Transaksi (${q.data.mode || 'sale'}): ${rp(q.data.total || 0)}`;
    const stText = q.status === 'failed' ? `Gagal (${q.attempts}x)` : q.status === 'syncing' ? 'Mengirim…' : 'Menunggu';
    return `<li>
      <div>
        <b>${esc(label)}</b> <span class="tag">${stText}</span>
        ${q.lastError ? `<div class="err-text">${esc(q.lastError)}</div>` : ''}
      </div>
      <button type="button" class="btn-xs ghost" data-retry-one="${esc(q.opId)}">Kirim</button>
    </li>`;
  }).join('') || '<li><small>Antrean kosong.</small></li>';
}

function updateCalcPreview() {
  const cost = Number($('#fCost').value) || 0;
  const isi = Math.max(1, Number($('#fIsi').value) || 1);
  const price = Number($('#fPrice').value) || 0;
  const stick = Number($('#fStick').value) || 0;

  const costPerStick = cost / isi;
  const marginPack = price > 0 ? price - cost : null;
  const marginStick = stick > 0 ? stick - costPerStick : null;

  $('#calcPreview').innerHTML = `
    <div>Modal / batang: <b>${cost > 0 ? rp(costPerStick) : '-'}</b></div>
    <div>Untung / bungkus: <b>${marginPack !== null ? rp(marginPack) : '-'}</b></div>
    <div>Untung / batang: <b>${marginStick !== null ? rp(marginStick) : '-'}</b></div>
    <div>Total ecer 1 bks: <b>${stick > 0 ? rp(stick * isi) : '-'}</b></div>
  `;
}

function render() {
  const q = searchQuery.toLowerCase().trim();
  const list = products().filter(p => !q || p.name.toLowerCase().includes(q));

  $('#quick').innerHTML = list.map(p => {
    const packs = Number(p.stockPacks) || 0;
    const sticks = Number(p.stockSticks) || 0;
    const hasStock = packs > 0 || sticks > 0;
    const totalPacksEq = packs + (sticks / Math.max(1, Number(p.isi) || 16));
    const isLow = hasStock && totalPacksEq <= 2;
    const stockText = `${packs} bks${sticks ? ` + ${sticks} btg` : ''}`;
    const priceLabel = txMode === 'restock'
      ? `Modal ${rp(p.cost)}`
      : txMode === 'bonus'
        ? `Modal ${rp(p.cost)}`
        : (p.price > 0 ? rp(p.price) : 'Set harga bks');
    const stickLabel = txMode === 'sale'
      ? (p.stick > 0 ? `+ Batang ${rp(p.stick)}` : `+ Batang (${rp(p.cost / (p.isi || 16))})`)
      : `+ 1 Batang`;

    return `<div class="pack ${!hasStock && txMode !== 'restock' ? 'out-stock' : ''} ${isLow ? 'low-stock' : ''}">
      <button type="button" class="big" data-add="${esc(p.id)}" data-unit="bks">
        <span class="pname">${esc(p.name)}</span>
        <div>
          <div class="pprice">${priceLabel}</div>
          <span class="stock-pill">${stockText}</span>
        </div>
      </button>
      <div class="row" style="gap:0;border-top:1px dashed var(--line)">
        <button type="button" class="stick" style="border-top:0" data-add="${esc(p.id)}" data-unit="btg">${stickLabel}</button>
        ${txMode === 'sale' ? `<button type="button" class="stick" style="border-top:0;border-left:1px dashed var(--line);text-align:right;color:var(--gold)" data-add-bundle="${esc(p.id)}">3 btg Rp5rb</button>` : ''}
      </div>
    </div>`;
  }).join('') || `<div class="empty-state"><p class="mute-sm">Produk tidak ditemukan untuk "${esc(searchQuery)}".</p><button type="button" class="btn-sm ghost mt-8" id="resetSearchBtn">Reset Pencarian</button></div>`;

  $('#plist').innerHTML = products().map(p => {
    const isi = Math.max(1, Number(p.isi) || 16);
    const cStick = (Number(p.cost) || 0) / isi;
    const mPack = p.price > 0 ? rp(p.price - p.cost) : '-';
    const mStick = p.stick > 0 ? rp(p.stick - cStick) : '-';
    return `<li>
      <div>
        <b>${esc(p.name)}</b> <span class="tag">${isi} btg</span>
        <small>Modal: ${rp(p.cost)} (${rp(cStick)}/btg) · Jual: ${p.price ? rp(p.price) : '-'} / ${p.stick ? rp(p.stick) + '/btg' : '-'}</small>
        <small>Untung: ${mPack}/bks · ${mStick}/btg · <b>Stok: ${p.stockPacks || 0} bks ${p.stockSticks || 0} btg</b></small>
      </div>
      <div class="row" style="flex:0 0 auto">
        <button type="button" class="btn-sm" data-edit="${esc(p.id)}">Ubah</button>
        <button type="button" class="btn-sm ghost" data-del="${esc(p.id)}">Hapus</button>
      </div>
    </li>`;
  }).join('') || '<li><small>Belum ada produk.</small></li>';

  renderCart();
  renderRekap();
  updateHeaderBadges();
  renderQueueModal();
}

function renderCart() {
  $('#cartBox').hidden = !cart.length;
  const restock = txMode === 'restock';
  const hasSale = cart.some(i => !i.bonus);
  $('#cartTitle').textContent = restock ? 'Catat Restock Barang (+)' : 'Keranjang Jual + Bonus';
  $('#saleFields').hidden = restock || !hasSale;
  $('#noteField').hidden = !restock && hasSale;

  $('#cart').innerHTML = cart.map((i, idx) => {
    const isSale = !restock && !i.bonus;
    const unitPrice = isSale ? i.price : i.cost;
    return `<li>
      <div>
        <b>${esc(i.name)}</b> ${i.bonus ? '<span class="tag bonus">Bonus</span>' : ''}
        <div class="unit-switch" role="group" aria-label="Satuan">
          <button type="button" class="unit-btn ${i.unit === 'bks' ? 'on' : ''}" data-unit-idx="${idx}" data-set-unit="bks">Bungkus</button>
          <button type="button" class="unit-btn ${i.unit === 'btg' ? 'on' : ''}" data-unit-idx="${idx}" data-set-unit="btg">Per batang</button>
        </div>
        <small>${isSale ? 'Subtotal' : 'Nilai Modal'}: ${rp(unitPrice * i.qty)}</small>
      </div>
      <button type="button" class="qty" data-q="${idx}" data-d="-1" aria-label="Kurangi">−</button>
      <input type="number" class="qty-input" data-qty-input="${idx}" inputmode="numeric" min="0" step="1" value="${i.qty}" aria-label="Jumlah ${esc(i.name)}">
      <button type="button" class="qty" data-q="${idx}" data-d="1" aria-label="Tambah">+</button>
    </li>`;
  }).join('');

  const sumVal = cart.reduce((s, i) => s + (restock || i.bonus ? i.cost : i.price) * i.qty, 0);
  const paidSum = cart.reduce((s, i) => s + (i.bonus ? 0 : i.price * i.qty), 0);
  const btnLabel = restock
    ? `Simpan Restock (${rp(sumVal)})`
    : !hasSale
      ? `Simpan Bonus / Sampel (${rp(sumVal)})`
      : `Simpan ${cart.some(i => i.bonus) ? 'Jual + Bonus' : 'Penjualan'} (${rp(paidSum)})`;
  $('#save').textContent = btnLabel;
}

function filteredTx() {
  const now = new Date();
  let from = dayKey(now), to = from;
  if (range === 'week') {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7);
    from = dayKey(d);
  }
  if (range === 'month') from = from.slice(0, 8) + '01';
  if (range === 'custom') {
    from = $('#from').value || '0000-00-00';
    to = $('#to').value || '9999-99-99';
  }
  return Object.values(db.tx)
    .filter(t => !t.deleted && dayKey(t.ts) >= from && dayKey(t.ts) <= to)
    .sort((a, b) => b.ts - a.ts);
}

function renderRekap() {
  const rows = filteredTx();
  const sum = {
    omzet: 0,
    modalTerpakai: 0,
    labaBersih: 0,
    packsSold: 0,
    Cash: 0,
    TF: 0,
    belumLunas: 0
  };
  const brands = {};
  const buyers = {};

  rows.forEach(t => {
    const mode = t.mode || 'sale';
    if (mode === 'restock') return; // Restock menambah stok, tidak masuk omzet/beban harian

    const txTotal = Number(t.total) || 0;
    const txCost = Number(t.totalCost) || t.items.reduce((s, i) => s + (Number(i.cost) || 0) * i.qty, 0);

    if (mode === 'sale') {
      sum.omzet += txTotal;
      sum.modalTerpakai += txCost;
      if (t.pay === 'Cash' || t.pay === 'Tunai') sum.Cash += txTotal;
      if (t.pay === 'TF' || t.pay === 'QRIS') sum.TF += txTotal;
      if (t.paid === false) sum.belumLunas += txTotal;

      const buyerName = (t.buyer && t.buyer.trim()) ? t.buyer.trim() : 'Tanpa nama';
      const bKey = buyerName.toLowerCase();
      if (!buyers[bKey]) buyers[bKey] = { name: buyerName, count: 0, total: 0, unpaid: 0 };
      buyers[bKey].count += 1;
      buyers[bKey].total += txTotal;
      if (t.paid === false) buyers[bKey].unpaid += txTotal;
    } else if (mode === 'bonus') {
      // Bonus/sampel: omzet 0, modal tetap terpakai sehingga mengurangi laba bersih
      sum.modalTerpakai += txCost;
    }

    t.items.forEach(i => {
      const packs = Number(i.packs) || 0;
      if (mode === 'sale') sum.packsSold += packs;
      const b = brands[i.pid] ||= { name: i.name, soldPacks: 0, bonusPacks: 0, omzet: 0 };
      if (mode === 'sale') {
        b.soldPacks += packs;
        b.omzet += (Number(i.price) || 0) * i.qty;
      } else if (mode === 'bonus') {
        b.bonusPacks += packs;
      }
    });
  });

  sum.labaBersih = sum.omzet - sum.modalTerpakai;

  const stat = (label, val) => `<div><small>${label}</small>${val}</div>`;
  $('#summary').innerHTML = `
    <small>Total Omzet Penjualan</small>
    <p class="total">${rp(sum.omzet)}</p>
    <div class="stats">
      ${stat('Modal Terpakai', rp(sum.modalTerpakai))}
      ${stat('Laba Bersih', rp(sum.labaBersih))}
      ${stat('Terjual (Bks)', num(sum.packsSold))}
      ${stat('Cash', rp(sum.Cash))}
      ${stat('Transfer (TF)', rp(sum.TF))}
      ${stat('Belum Lunas', rp(sum.belumLunas))}
    </div>
  `;

  $('#buyersList').innerHTML = Object.values(buyers)
    .sort((a, b) => b.total - a.total)
    .map(b => `<li>
      <div>
        <b>${esc(b.name)}</b>
        <small>${b.count} transaksi${b.unpaid > 0 ? ` · <span style="color:#ff8a92">Belum lunas ${rp(b.unpaid)}</span>` : ' · Lunas'}</small>
      </div>
      <b>${rp(b.total)}</b>
    </li>`).join('') || '<li><small>Belum ada data pembeli pada periode ini.</small></li>';

  $('#brands').innerHTML = Object.values(brands)
    .sort((a, b) => (b.soldPacks + b.bonusPacks) - (a.soldPacks + a.bonusPacks))
    .map(b => `<li>
      <div>
        <b>${esc(b.name)}</b>
        <small>Terjual: ${num(b.soldPacks)} bks${b.bonusPacks > 0 ? ` · Sampel: ${num(b.bonusPacks)} bks` : ''}</small>
      </div>
      <b>${rp(b.omzet)}</b>
    </li>`).join('') || '<li><small>Belum ada pergerakan produk.</small></li>';

  $('#history').innerHTML = rows.slice(0, 60).map(t => {
    const mode = t.mode || 'sale';
    const timeStr = new Date(t.ts).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
    const itemsStr = t.items.map(i => `${i.qty} ${i.unit} ${esc(i.name)}`).join(', ');
    const badge = mode === 'bonus'
      ? '<span class="tag bonus">Bonus</span>'
      : mode === 'restock'
        ? '<span class="tag restock">Restock</span>'
        : (t.paid === false ? '<span class="tag unpaid">Belum Lunas</span>' : '');
    const meta = mode === 'sale'
      ? `${timeStr} · ${esc(t.pay)} · ${esc(t.buyer || 'Tanpa nama')}`
      : `${timeStr}${t.buyer ? ' · ' + esc(t.buyer) : ''}`;

    return `<li>
      <div>
        ${badge}<span>${itemsStr}</span>
        <small>${meta}</small>
      </div>
      <div class="row" style="flex:0 0 auto">
        <b>${mode === 'restock' ? '+' + num(t.items.reduce((s, i) => s + i.packs, 0)) + ' bks' : rp(t.total)}</b>
        ${mode === 'sale' && t.paid === false ? `<button type="button" class="btn-xs" data-mark-paid="${esc(t.id)}">Lunasi</button>` : ''}
        <button type="button" class="btn-xs ghost" data-edit-tx="${esc(t.id)}">Ubah</button>
        <button type="button" class="btn-xs ghost" data-void="${esc(t.id)}">Batal</button>
      </div>
    </li>`;
  }).join('') || '<li><small>Belum ada riwayat transaksi.</small></li>';
}

async function exportCSV() {
  const cell = v => {
    let s = String(v ?? '');
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const rows = [['ID', 'Tanggal', 'Jam', 'Tipe', 'Metode', 'Status', 'Pembeli/Catatan', 'Merk', 'Satuan', 'Qty', 'Harga', 'Modal', 'Omzet', 'Profit']];
  filteredTx().forEach(t => {
    const mode = t.mode || 'sale';
    t.items.forEach(i => {
      const omzet = mode === 'sale' ? i.price * i.qty : 0;
      const modal = Math.round(i.cost * i.qty);
      const profit = mode === 'restock' ? 0 : omzet - modal;
      rows.push([
        t.id, dayKey(t.ts), new Date(t.ts).toLocaleTimeString('id-ID'),
        mode, t.pay || '-', t.paid === false ? 'Belum Lunas' : 'Lunas',
        t.buyer || 'Tanpa nama', i.name, i.unit, i.qty,
        i.price, Math.round(i.cost), omzet, profit
      ]);
    });
  });
  const name = `rekap-rokok-${dayKey(Date.now())}.csv`;
  const file = new File(['\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n')], name, { type: 'text/csv' });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => { });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

document.addEventListener('change', e => {
  const inp = e.target.closest('input[data-qty-input]');
  if (!inp) return;
  const idx = Number(inp.dataset.qtyInput);
  const item = cart[idx];
  if (!item) return;
  const val = parseInt(inp.value, 10);
  if (!Number.isFinite(val) || val <= 0) {
    cart.splice(idx, 1);
  } else {
    item.qty = item.promo ? Math.ceil(val / BUNDLE_PROMO.qty) * BUNDLE_PROMO.qty : val;
  }
  renderCart();
});

document.addEventListener('keydown', e => {
  const inp = e.target.closest('input[data-qty-input]');
  if (!inp) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    inp.blur();
  }
});

// Event Listeners
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  const markSeg = () => b.parentNode.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));

  if (d.tab) {
    markSeg();
    document.querySelectorAll('main > section').forEach(s => s.hidden = s.id !== d.tab);
    render();
    scrollTo(0, 0);
  }

  if (d.mode) {
    if ((d.mode === 'restock') !== (txMode === 'restock')) [cart, heldCart] = [heldCart, cart];
    txMode = d.mode;
    markSeg();
    render();
  }

  if (d.add) {
    const p = db.prod[d.add];
    if (!p) return;
    const isBtg = d.unit === 'btg';
    const isi = Math.max(1, Number(p.isi) || 16);
    const unitCost = isBtg ? (Number(p.cost) || 0) / isi : (Number(p.cost) || 0);
    const unitPrice = isBtg ? (Number(p.stick) || Math.ceil(unitCost / 500) * 500) : (Number(p.price) || 0);

    if (txMode === 'sale' && unitPrice <= 0) {
      toast(`Harga ${isBtg ? 'batang' : 'bungkus'} ${p.name} belum diatur`);
      return;
    }

    const existing = cart.find(i => i.pid === p.id && i.unit === d.unit && !i.promo && !!i.bonus === (txMode === 'bonus'));
    if (existing) existing.qty++;
    else {
      cart.push({
        pid: p.id,
        bonus: txMode === 'bonus',
        name: p.name,
        unit: d.unit,
        qty: 1,
        price: unitPrice,
        cost: unitCost,
        isi
      });
    }
    renderCart();
  }


  if (d.addBundle) {
    const p = db.prod[d.addBundle];
    if (!p) return;
    const isi = Math.max(1, Number(p.isi) || 16);
    const unitCost = (Number(p.cost) || 0) / isi;
    const bundleUnitPrice = BUNDLE_PROMO.price / BUNDLE_PROMO.qty;
    const existing = cart.find(i => i.pid === p.id && i.unit === 'btg' && i.promo === '3for5k' && !i.bonus);
    if (existing) existing.qty += BUNDLE_PROMO.qty;
    else {
      cart.push({
        pid: p.id,
        name: `${p.name} (Paket 3 btg)`,
        unit: 'btg',
        qty: BUNDLE_PROMO.qty,
        price: bundleUnitPrice,
        cost: unitCost,
        isi,
        promo: '3for5k'
      });
    }
    renderCart();
  }

  if (d.setUnit) {
    const idx = Number(d.unitIdx);
    const item = cart[idx];
    const prod = item && db.prod[item.pid];
    if (item && prod) {
      const targetUnit = d.setUnit === 'btg' ? 'btg' : 'bks';
      const isi = Math.max(1, Number(prod.isi) || 16);
      const unitCost = targetUnit === 'btg' ? (Number(prod.cost) || 0) / isi : (Number(prod.cost) || 0);
      const unitPrice = targetUnit === 'btg'
        ? (Number(prod.stick) || Math.ceil(unitCost / 500) * 500)
        : (Number(prod.price) || 0);
      if (txMode !== 'restock' && !item.bonus && unitPrice <= 0) {
        toast(`Harga ${targetUnit === 'btg' ? 'per batang' : 'bungkus'} ${prod.name} belum diatur`);
        return;
      }
      const sameRow = cart.findIndex((row, rIdx) => rIdx !== idx && row.pid === item.pid && row.unit === targetUnit && !row.promo && !!row.bonus === !!item.bonus);
      delete item.promo;
      item.name = prod.name;
      item.unit = targetUnit;
      item.price = unitPrice;
      item.cost = unitCost;
      item.isi = isi;
      if (sameRow >= 0) {
        cart[sameRow].qty += item.qty;
        cart.splice(idx, 1);
      }
      renderCart();
    }
  }

  if (d.q !== undefined) {
    const idx = Number(d.q);
    cart[idx].qty += Number(d.d) * (cart[idx].promo ? BUNDLE_PROMO.qty : 1);
    if (cart[idx].qty < 1) cart.splice(idx, 1);
    renderCart();
  }

  if (d.pay) {
    pay = d.pay;
    markSeg();
  }

  if (d.r) {
    range = d.r;
    markSeg();
    $('#custom').hidden = range !== 'custom';
    renderRekap();
  }

  if (d.markPaid) {
    const tx = db.tx[d.markPaid];
    if (tx) {
      commit('tx', { ...tx, paid: true });
      toast('Status diubah menjadi Lunas');
    }
  }

  if (d.void && confirm('Batalkan transaksi ini? Stok akan dikembalikan.')) {
    const tx = db.tx[d.void];
    if (tx && !tx.deleted) {
      const mode = tx.mode || 'sale';
      tx.items.forEach(i => {
        const sign = mode === 'restock' ? -1 : 1;
        adjustStock(i.pid, i.unit === 'bks' ? sign * i.qty : 0, i.unit === 'btg' ? sign * i.qty : 0);
      });
      commit('tx', { ...tx, deleted: true });
      toast('Transaksi dibatalkan & stok dipulihkan');
    }
  }

  if (d.del && confirm('Hapus produk ini dari daftar?')) {
    commit('prod', { ...db.prod[d.del], deleted: true });
    toast('Produk dihapus');
  }

  if (d.edit) {
    const p = db.prod[d.edit];
    const f = $('#pform').elements;
    ['id', 'name', 'price', 'cost', 'stick', 'isi', 'stockPacks', 'stockSticks'].forEach(k => {
      f[k].value = p[k] ?? '';
    });
    updateCalcPreview();
    scrollTo(0, 0);
  }

  if (d.retryOne) {
    const item = queue.find(q => q.opId === d.retryOne);
    if (item) {
      item.status = 'pending';
      item.lastError = '';
      persist();
      sync();
    }
  }
});

$('#paidToggle').onclick = () => {
  isPaid = !isPaid;
  const btn = $('#paidToggle');
  btn.textContent = isPaid ? 'Lunas' : 'Belum Lunas';
  btn.className = `status-pill ${isPaid ? 'lunas' : 'belum'}`;
};

$('#clearCart').onclick = () => {
  cart = [];
  renderCart();
};

$('#save').onclick = () => {
  if (!cart.length) return;
  const restock = txMode === 'restock';
  const name = $('#buyer').value.trim();
  const note = $('#txNote').value.trim();
  const hasSale = cart.some(i => !i.bonus);
  const groups = restock
    ? [['restock', cart]]
    : [['sale', cart.filter(i => !i.bonus)], ['bonus', cart.filter(i => i.bonus)]].filter(g => g[1].length);

  const txs = groups.map(([mode, rows]) => {
    const sale = mode === 'sale';
    const items = rows.map(({ isi, bonus, ...i }) => ({
      ...i,
      packs: i.unit === 'btg' ? i.qty / isi : i.qty
    }));
    const total = sale ? items.reduce((s, i) => s + i.price * i.qty, 0) : 0;
    const totalCost = items.reduce((s, i) => s + i.cost * i.qty, 0);

    // Potong atau tambah stok fisik
    items.forEach(i => {
      const sign = mode === 'restock' ? 1 : -1;
      adjustStock(i.pid, i.unit === 'bks' ? sign * i.qty : 0, i.unit === 'btg' ? sign * i.qty : 0);
    });

    return {
      id: uid(),
      ts: Date.now(),
      mode,
      pay: sale ? pay : '-',
      paid: sale ? isPaid : true,
      buyer: sale ? (name || 'Tanpa nama') : (mode === 'bonus' && hasSale ? name : note),
      items,
      total,
      totalCost,
      profit: sale ? total - totalCost : mode === 'bonus' ? -totalCost : 0
    };
  });

  cart = [];
  pay = 'Cash';
  isPaid = true;
  document.querySelectorAll('#pay button').forEach(x => x.classList.toggle('on', x.dataset.pay === pay));
  $('#paidToggle').textContent = 'Lunas';
  $('#paidToggle').className = 'status-pill lunas';
  $('#buyer').value = '';
  $('#txNote').value = '';
  txs.forEach(t => commit('tx', t));
  toast(restock ? 'Stok berhasil ditambah' : 'Transaksi tersimpan');
};

$('#pform').onsubmit = e => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const v = Object.fromEntries(fd);
  const name = v.name.trim();
  const cost = Math.max(0, Number(v.cost) || 0);
  const price = Math.max(0, Number(v.price) || 0);
  const stick = Math.max(0, Number(v.stick) || 0);
  const isi = Math.max(1, Math.round(Number(v.isi) || 16));
  const stockPacks = Math.max(0, Math.round(Number(v.stockPacks) || 0));
  const stockSticks = Math.max(0, Math.round(Number(v.stockSticks) || 0));

  if (!name) return toast('Nama merk wajib diisi');

  commit('prod', {
    id: v.id || uid(),
    name,
    cost,
    price,
    stick,
    isi,
    stockPacks,
    stockSticks,
    deleted: false
  });

  e.target.reset();
  e.target.elements.id.value = '';
  e.target.elements.isi.value = '16';
  updateCalcPreview();
  toast('Produk & stok tersimpan');
};

$('#pform').onreset = e => {
  setTimeout(() => {
    e.target.elements.id.value = '';
    updateCalcPreview();
  }, 0);
};

['#fCost', '#fIsi', '#fPrice', '#fStick'].forEach(sel => {
  $(sel).addEventListener('input', updateCalcPreview);
});

$('#cfg').onsubmit = e => {
  e.preventDefault();
  cfg = Object.fromEntries(new FormData(e.target));
  cfg.url = cfg.url.trim();
  cfg.token = cfg.token.trim();
  localStorage.setItem('rr_cfg', JSON.stringify(cfg));
  toast('Pengaturan Sheets disimpan');
  sync(true);
};

$('#queueBadge').onclick = () => {
  const modal = $('#syncModal');
  modal.hidden = !modal.hidden;
  renderQueueModal();
};
$('#closeSyncModal').onclick = () => { $('#syncModal').hidden = true; };
$('#retryAllBtn').onclick = () => { toast('Mencoba mengirim ulang antrean...'); sync(true); };
$('#clearSyncedBtn').onclick = () => {
  queue.forEach(q => { if (q.status === 'failed') { q.status = 'pending'; q.lastError = ''; } });
  persist();
  updateHeaderBadges();
  renderQueueModal();
  toast('Status error direset ke antrean');
};

$('#seedBtn').onclick = () => seedDefaultProducts(true);
$('#searchProd').oninput = e => { searchQuery = e.target.value; render(); };
$('#from').onchange = $('#to').onchange = renderRekap;
$('#csv').onclick = exportCSV;

$('#cfg').elements.url.value = cfg.url || '';
$('#cfg').elements.token.value = cfg.token || '';

addEventListener('online', () => { updateHeaderBadges(); sync(true); });
addEventListener('offline', updateHeaderBadges);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    updateHeaderBadges();
    sync(true);
  }
});
setInterval(() => sync(true), 30000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });

updateCalcPreview();
render();
sync(true);
const PARTNER_KEY = 'rr_partner_photo';
function applyPartnerPhoto() {
  const custom = localStorage.getItem(PARTNER_KEY);
  const src = custom || 'partner-192.png';
  const bg = `url('${custom || 'partner-bg.jpg'}')`;
  const av = $('#partnerAvatar');
  const pv = $('#partnerPreview');
  const layer = $('.bg-photo-layer');
  if (av) { av.src = src; av.style.display = ''; }
  if (pv) { pv.src = src; pv.style.display = ''; }
  if (layer) layer.style.backgroundImage = bg;
  document.documentElement.style.setProperty('--partner-bg', bg);
}
$('#partnerPhotoInput')?.addEventListener('change', e => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const imgEl = new Image();
    imgEl.onload = () => {
      const c = document.createElement('canvas');
      c.width = 512; c.height = 512;
      const ctx = c.getContext('2d');
      const side = Math.min(imgEl.width, imgEl.height);
      const sx = (imgEl.width - side) / 2;
      const sy = Math.min(imgEl.height - side, Math.max(0, (imgEl.height - side) * 0.55));
      ctx.drawImage(imgEl, sx, sy, side, side, 0, 0, 512, 512);
      try {
        localStorage.setItem(PARTNER_KEY, c.toDataURL('image/jpeg', 0.85));
        applyPartnerPhoto();
        toast('Foto tampilan diperbarui');
      } catch {
        toast('Ukuran foto terlalu besar untuk disimpan');
      }
    };
    imgEl.src = reader.result;
  };
  reader.readAsDataURL(file);
});
$('#resetPartnerPhoto')?.addEventListener('click', () => {
  localStorage.removeItem(PARTNER_KEY);
  if ($('#partnerPhotoInput')) $('#partnerPhotoInput').value = '';
  applyPartnerPhoto();
  toast('Kembali ke foto bawaan');
});
applyPartnerPhoto();

const THEME_KEY = 'rr_theme';
function applyTheme(t) {
  const valid = ['emerald', 'blue', 'amber', 'plum', 'mono'];
  const picked = valid.includes(t) ? t : 'emerald';
  document.documentElement.setAttribute('data-theme', picked);
  try { localStorage.setItem(THEME_KEY, picked); } catch { }
  document.querySelectorAll('[data-theme-pick]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.themePick === picked);
  });
}
document.addEventListener('click', e => {
  const chip = e.target.closest('[data-theme-pick]');
  if (chip) {
    applyTheme(chip.dataset.themePick);
    toast(`Tema ${chip.textContent.trim()} aktif`);
  }
  if (e.target.closest('#resetSearchBtn')) {
    searchQuery = '';
    const inp = $('#searchProd');
    if (inp) inp.value = '';
    render();
  }
});
applyTheme(localStorage.getItem(THEME_KEY) || 'emerald');

// Tombol lihat/sembunyikan token
(() => {
  const inp = $('#cfg').elements.token;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ghost btn-sm';
  btn.style.margin = '0 0 10px';
  btn.textContent = 'Lihat Token';
  btn.onclick = () => {
    const hidden = inp.type === 'password';
    inp.type = hidden ? 'text' : 'password';
    btn.textContent = hidden ? 'Sembunyikan Token' : 'Lihat Token';
  };
  inp.closest('label').after(btn);
})();

// Ubah transaksi yang sudah tersimpan (stok ikut disesuaikan)
function openEditTx(id) {
  const t = db.tx[id];
  if (!t) return;
  const mode = t.mode || 'sale';
  const sale = mode === 'sale';
  const dlg = document.createElement('dialog');
  dlg.className = 'card edit-dlg';
  dlg.innerHTML = `<form method="dialog">
    <h3>Ubah Transaksi</h3>
    ${t.items.map((i, x) => `<p><b>${esc(i.name)} (${i.unit})</b></p>
      <div class="row">
        <label>Jumlah<input name="q${x}" type="number" min="0" step="1" required value="${i.qty}"></label>
        ${sale ? `<label>Harga satuan<input name="p${x}" type="number" min="0" step="any" required value="${i.price}"></label>` : ''}
      </div>`).join('')}
    <label>${sale ? 'Nama pembeli' : 'Catatan'}<input name="buyer" value="${esc(t.buyer || '')}"></label>
    ${sale ? `<div class="row">
      <label>Bayar<select name="pay"><option>Cash</option><option ${t.pay === 'TF' ? 'selected' : ''}>TF</option></select></label>
      <label>Status<select name="paid"><option value="1">Lunas</option><option value="0" ${t.paid === false ? 'selected' : ''}>Belum Lunas</option></select></label>
    </div>` : ''}
    <small>Jumlah 0 = barang dihapus dari transaksi.</small>
    <button value="save" class="main">Simpan Perubahan</button>
    <button value="cancel" class="ghost" formnovalidate>Tutup</button>
  </form>`;
  document.body.append(dlg);
  dlg.onclose = () => {
    const f = dlg.querySelector('form').elements;
    const old = db.tx[id];
    if (dlg.returnValue === 'save' && old && !old.deleted) {
      const items = old.items.map((i, x) => {
        const qty = Number(f['q' + x].value) || 0;
        return { ...i, qty, price: sale ? Number(f['p' + x].value) || 0 : i.price, packs: i.qty ? i.packs / i.qty * qty : 0 };
      });
      if (!items.some(i => i.qty > 0)) {
        toast('Untuk menghapus semua, pakai tombol Batal');
      } else {
        const sign = mode === 'restock' ? 1 : -1;
        items.forEach((i, x) => {
          const diff = sign * (i.qty - old.items[x].qty);
          if (diff) adjustStock(i.pid, i.unit === 'bks' ? diff : 0, i.unit === 'btg' ? diff : 0);
        });
        const kept = items.filter(i => i.qty > 0);
        const total = sale ? Math.round(kept.reduce((s, i) => s + i.price * i.qty, 0)) : 0;
        const totalCost = kept.reduce((s, i) => s + i.cost * i.qty, 0);
        commit('tx', {
          ...old, items: kept, total, totalCost,
          profit: sale ? total - totalCost : mode === 'bonus' ? -totalCost : 0,
          buyer: f.buyer.value.trim() || (sale ? 'Tanpa nama' : ''),
          pay: sale ? f.pay.value : old.pay,
          paid: sale ? f.paid.value === '1' : old.paid
        });
        toast('Transaksi diubah');
      }
    }
    dlg.remove();
  };
  dlg.showModal();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-edit-tx]');
  if (b) openEditTx(b.dataset.editTx);
});

// Tampilkan penyebab gagal sinkron saat badge diklik
$('#queueBadge').addEventListener('click', () => {
  const err = window.lastSyncError || queue.find(q => q.lastError)?.lastError;
  if (queue.length && err) alert('Penyebab gagal: ' + err);
});

// Tab Payment: foto pilihan di perangkat, kalau tidak ada pakai qris.png
(() => {
  const KEY = 'qrisPhoto', img = $('#qrisImg'), empty = $('#qrisEmpty');
  const show = () => {
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch { }
    img.hidden = false;
    empty.hidden = true;
    img.src = saved || 'qris.png';
  };
  img.onerror = () => { img.hidden = true; empty.hidden = false; };
  $('#qrisInput').onchange = e => {
    const file = e.target.files[0];
    if (!file) return;
    const pic = new Image();
    pic.onload = () => {
      const k = Math.min(1, 1200 / Math.max(pic.width, pic.height));
      const c = document.createElement('canvas');
      c.width = Math.round(pic.width * k);
      c.height = Math.round(pic.height * k);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(pic, 0, 0, c.width, c.height);
      URL.revokeObjectURL(pic.src);
      try { localStorage.setItem(KEY, c.toDataURL('image/jpeg', 0.92)); show(); toast('Foto QRIS disimpan'); }
      catch { toast('Penyimpanan penuh, foto gagal disimpan'); }
    };
    pic.onerror = () => toast('File bukan gambar yang bisa dibaca');
    pic.src = URL.createObjectURL(file);
    e.target.value = '';
  };
  $('#qrisReset').onclick = () => { try { localStorage.removeItem(KEY); } catch { } show(); };
  show();
})();