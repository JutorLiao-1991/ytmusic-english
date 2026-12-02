/* 英文歌學習：匯入 YouTube Music 播放清單、逐句同步歌詞、點字查詢、單字本、聽寫填空 */
(() => {
'use strict';

/* ---------- 小工具 ---------- */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let toastTimer;
function toast(t) {
  let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = t; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}
const ICON_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
const ICON_SPK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 010 7"/></svg>';

const settings = () => store.get('settings', { ytKey: '', gmKey: '', gmModel: 'gemini-3.5-flash-lite' });

/* ---------- 畫面切換 ---------- */
function show(id) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
  if (id !== 'player' && player && player.pauseVideo) { try { player.pauseVideo(); } catch {} }
  if (id === 'home') renderHome();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-back]');
  if (b) show(b.dataset.back);
});

/* ---------- 解析連結與歌名 ---------- */
function parseListId(s) {
  s = (s || '').trim();
  const m = s.match(/[?&]list=([A-Za-z0-9_-]+)/);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{10,}$/.test(s)) return s;
  return '';
}
const NOISE = /(official|video|lyric|lyrics|audio|m\/?v|hd|hq|4k|visuali[sz]er|remaster(ed)?|explicit|clean|歌詞|中字|中英|字幕|翻譯|動態|版)/i;
function cleanSong(raw, channel) {
  let t = String(raw || '');
  t = t.replace(/\s*[\(\[【（「][^\)\]】）」]*[\)\]】）」]/g, (m) => (NOISE.test(m) || /feat|ft\./i.test(m) ? '' : m));
  t = t.replace(/\s*[|｜/].*$/, '');
  let artist = String(channel || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').replace(/\s*(official|channel|music)\s*$/i, '').trim();
  const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) { artist = m[1].trim(); t = m[2].trim(); }
  t = t.replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, '').replace(/["“”]/g, '').trim();
  artist = artist.replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, '').trim();
  return { track: t || String(raw || ''), artist };
}

/* ---------- 匯入播放清單 ---------- */
async function importWithKey(id, key) {
  const base = 'https://www.googleapis.com/youtube/v3/';
  const items = []; let page = '';
  do {
    const u = `${base}playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}` + (page ? `&pageToken=${page}` : '');
    const j = await (await fetch(u)).json();
    if (j.error) throw new Error(j.error.code === 404 ? '找不到這個播放清單，請確認是「公開」或「不公開」' : 'YouTube 回應：' + j.error.message);
    for (const it of j.items || []) {
      const s = it.snippet || {}; const vid = s.resourceId && s.resourceId.videoId;
      if (!vid || /^(Private|Deleted) video$/.test(s.title)) continue;
      items.push({ vid, raw: s.title, channel: s.videoOwnerChannelTitle || '' });
    }
    page = j.nextPageToken || '';
  } while (page && items.length < 500);
  for (let i = 0; i < items.length; i += 50) {
    const ids = items.slice(i, i + 50).map((x) => x.vid).join(',');
    const j = await (await fetch(`${base}videos?part=contentDetails&id=${ids}&key=${encodeURIComponent(key)}`)).json();
    const map = {}; for (const v of j.items || []) map[v.id] = isoDur(v.contentDetails.duration);
    for (const x of items.slice(i, i + 50)) x.dur = map[x.vid] || 0;
  }
  let title = '';
  try { const j = await (await fetch(`${base}playlists?part=snippet&id=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}`)).json(); title = j.items && j.items[0] ? j.items[0].snippet.title : ''; } catch {}
  return { title, items };
}
function isoDur(s) { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || ''); return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0; }

let ytReady;
function loadYT() {
  if (ytReady) return ytReady;
  ytReady = new Promise((res, rej) => {
    if (window.YT && window.YT.Player) return res();
    window.onYouTubeIframeAPIReady = () => res();
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.onerror = () => rej(new Error('YouTube 播放器載入失敗，請檢查網路'));
    document.head.appendChild(s);
  });
  return ytReady;
}

async function importNoKey(id, onMsg) {
  await loadYT();
  const box = document.createElement('div'); $('#hiddenPlayers').appendChild(box);
  const ids = await new Promise((res, rej) => {
    let done = false;
    const p = new YT.Player(box, {
      width: 320, height: 240,
      playerVars: { listType: 'playlist', list: id, playsinline: 1, autoplay: 0 },
      events: {
        onReady: async () => {
          for (let i = 0; i < 40 && !done; i++) {
            const pl = p.getPlaylist && p.getPlaylist();
            if (pl && pl.length) { done = true; res(pl.slice()); break; }
            await sleep(300);
          }
          if (!done) rej(new Error('讀不到這個播放清單：請確認是「公開」或「不公開」，或到設定填入 YouTube 金鑰'));
          try { p.destroy(); } catch {}
          box.remove();
        },
        onError: () => { if (!done) { done = true; rej(new Error('讀不到這個播放清單')); } },
      },
    });
  });
  const items = ids.map((vid) => ({ vid, raw: '', channel: '', dur: 0 }));
  let n = 0;
  const worker = async () => {
    while (true) {
      const x = items[n++]; if (!x) return;
      const j = await oembed('https://www.youtube.com/watch?v=' + x.vid);
      if (j) { x.raw = j.title || ''; x.channel = j.author_name || ''; }
      onMsg(`讀取歌名 ${Math.min(n, items.length)}／${items.length}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  let title = '';
  const pj = await oembed('https://www.youtube.com/playlist?list=' + id); if (pj) title = pj.title || '';
  return { title, items: items.filter((x) => x.raw) };
}
async function oembed(url) {
  const srcs = ['https://www.youtube.com/oembed?format=json&url=', 'https://noembed.com/embed?url='];
  for (const s of srcs) {
    try { const r = await fetch(s + encodeURIComponent(url)); if (!r.ok) continue; const j = await r.json(); if (j && j.title) return j; } catch {}
  }
  return null;
}

async function doImport(text) {
  const msg = $('#importMsg'); msg.classList.remove('err');
  const id = parseListId(text);
  if (!id) { msg.textContent = '看不出播放清單代碼，請貼上含有「list=」的連結'; msg.classList.add('err'); return; }
  if (['LM', 'LL', 'WL'].includes(id) || (id.startsWith('RD') && !id.startsWith('RDCLAK'))) {
    msg.textContent = '「喜歡的音樂」和自動合輯讀不到，請先把歌加進自己建立的播放清單'; msg.classList.add('err'); return;
  }
  const btn = $('#importBtn'); btn.disabled = true; msg.textContent = '匯入中…';
  try {
    const key = settings().ytKey;
    const r = key ? await importWithKey(id, key) : await importNoKey(id, (t) => { msg.textContent = t; });
    if (!r.items.length) throw new Error('這個播放清單沒有可播放的歌曲');
    const songs = r.items.map((x) => ({ vid: x.vid, raw: x.raw, dur: x.dur || 0, ...cleanSong(x.raw, x.channel) }));
    const pls = store.get('pls', []).filter((p) => p.id !== id);
    pls.unshift({ id, title: r.title || '匯入的播放清單', songs, at: Date.now() });
    store.set('pls', pls);
    msg.textContent = `已匯入 ${songs.length} 首`; $('#plInput').value = '';
    openPlaylist(id);
  } catch (e) { msg.textContent = e.message || '匯入失敗'; msg.classList.add('err'); }
  finally { btn.disabled = false; }
}

$('#importForm').addEventListener('submit', (e) => { e.preventDefault(); doImport($('#plInput').value); });
$('#pasteBtn').addEventListener('click', async () => {
  try { const t = await navigator.clipboard.readText(); $('#plInput').value = t; if (parseListId(t)) doImport(t); }
  catch { toast('無法讀取剪貼簿，請長按輸入框手動貼上'); $('#plInput').focus(); }
});

/* ---------- 首頁與歌單 ---------- */
function renderHome() {
  const s = settings();
  $('#modeNote').textContent = s.ytKey ? '使用你的 YouTube 金鑰讀取（含歌曲長度，歌詞比對較準）' : '目前免金鑰模式；到右上角設定填入 YouTube 金鑰，比對歌詞會更準';
  const pls = store.get('pls', []);
  $('#plList').innerHTML = pls.length ? pls.map((p) => `<li><button class="item" data-pl="${esc(p.id)}"><span class="t"><b>${esc(p.title)}</b><small>${p.songs.length} 首</small></span><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg></button></li>`).join('')
    : '<li class="empty">還沒有歌單。到 YouTube Music 的播放清單按「分享 → 複製連結」，再回來按「從剪貼簿貼上」。</li>';
}
$('#plList').addEventListener('click', (e) => { const b = e.target.closest('[data-pl]'); if (b) openPlaylist(b.dataset.pl); });

let cur = { pl: null, i: 0 };
function openPlaylist(id) {
  const pl = store.get('pls', []).find((p) => p.id === id); if (!pl) return;
  cur.pl = pl; $('#plTitle').textContent = pl.title; renderSongs(); show('songs');
}
function renderSongs() {
  const pl = cur.pl;
  $('#songList').innerHTML = pl.songs.map((s, i) => {
    const ly = store.get('ly:' + s.vid, null);
    const chip = ly ? (ly.none ? '<span class="chip off">無歌詞</span>' : ly.synced ? '<span class="chip">同步</span>' : '<span class="chip warn">純文字</span>') : '';
    return `<li><button class="item" data-i="${i}"><span class="n">${i + 1}</span><span class="t"><b>${esc(s.track)}</b><small>${esc(s.artist)}</small></span>${chip}</button></li>`;
  }).join('');
}
$('#songList').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) openSong(+b.dataset.i); });
$('#plMore').addEventListener('click', () => {
  dialog(`<h2>${esc(cur.pl.title)}</h2><div class="menu">
    <button class="btn" data-a="rename">重新命名</button>
    <button class="btn" data-a="del">從 App 移除這個歌單</button>
    <button class="btn ghost" data-a="close">取消</button></div>`, (a) => {
    if (a === 'rename') { renameDialog(); return false; }
    if (a === 'del') { store.set('pls', store.get('pls', []).filter((p) => p.id !== cur.pl.id)); show('home'); }
  });
});
function renameDialog() {
  dialog(`<h2>重新命名</h2><div class="field"><label for="rn">歌單名稱</label><input id="rn" value="${esc(cur.pl.title)}"></div><div class="row"><button class="btn ghost" data-a="close">取消</button><button class="btn pri" data-a="ok">儲存</button></div>`, (a) => {
    if (a !== 'ok') return;
    const v = $('#rn').value.trim(); if (!v) return false;
    const pls = store.get('pls', []); const p = pls.find((x) => x.id === cur.pl.id); p.title = v; store.set('pls', pls);
    cur.pl.title = v; $('#plTitle').textContent = v;
  });
}

/* ---------- 對話框 ---------- */
function dialog(html, onAction) {
  const d = $('#dlg'); d.innerHTML = `<div class="card" role="dialog" aria-modal="true">${html}</div>`; d.hidden = false;
  d.onclick = (e) => {
    if (e.target === d) { d.hidden = true; return; }
    const b = e.target.closest('[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (a === 'close') { d.hidden = true; return; }
    const keep = onAction && onAction(a, b);
    if (keep !== false) d.hidden = true;
  };
  const f = d.querySelector('input'); if (f) setTimeout(() => f.focus(), 50);
}
$('#openSettings').addEventListener('click', () => {
  const s = settings();
  dialog(`<h2>設定</h2>
    <div class="field"><label for="sYt">YouTube Data API 金鑰（選填）</label><input id="sYt" autocomplete="off" value="${esc(s.ytKey)}" placeholder="不填也能用"></div>
    <div class="field"><label for="sGm">Gemini API 金鑰（選填：中文解釋與整首翻譯）</label><input id="sGm" autocomplete="off" value="${esc(s.gmKey)}" placeholder="不填就只顯示英文解釋"></div>
    <div class="field"><label for="sMd">Gemini 模型</label><input id="sMd" autocomplete="off" value="${esc(s.gmModel)}"></div>
    <p class="note">金鑰只存在這支手機的瀏覽器裡，不會上傳到其他地方。</p>
    <div class="row"><button class="btn ghost" data-a="close">取消</button><button class="btn pri" data-a="ok">儲存</button></div>`, (a) => {
    if (a !== 'ok') return;
    store.set('settings', { ytKey: $('#sYt').value.trim(), gmKey: $('#sGm').value.trim(), gmModel: $('#sMd').value.trim() || 'gemini-3.5-flash-lite' });
    renderHome(); toast('已儲存');
  });
});

/* ---------- 歌詞 ---------- */
function parseLRC(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const times = []; const re = /\[(\d+):(\d+(?:\.\d+)?)\]/g; let m, last = 0;
    while ((m = re.exec(raw))) { times.push(+m[1] * 60 + +m[2]); last = re.lastIndex; }
    const t = raw.slice(last).trim();
    if (!times.length || !t) continue;
    for (const s of times) out.push({ t: s, text: t });
  }
  return out.sort((a, b) => a.t - b.t);
}
async function lrcSearch(params) {
  const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams(params));
  if (!r.ok) return [];
  return r.json();
}
function pickBest(arr, dur) {
  const ok = arr.filter((r) => !r.instrumental && (r.syncedLyrics || r.plainLyrics));
  if (!ok.length) return null;
  const score = (r) => (r.syncedLyrics ? 0 : 60) + (dur && r.duration ? Math.min(60, Math.abs(r.duration - dur)) : 15);
  return ok.sort((a, b) => score(a) - score(b))[0];
}
function toLy(r) {
  if (!r) return { none: true };
  if (r.syncedLyrics) { const lines = parseLRC(r.syncedLyrics); if (lines.length) return { synced: true, lines, src: r.id, name: r.trackName, artist: r.artistName }; }
  const lines = String(r.plainLyrics || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((text) => ({ t: null, text }));
  return lines.length ? { synced: false, lines, src: r.id, name: r.trackName, artist: r.artistName } : { none: true };
}
async function findLyrics(song, dur) {
  const tries = [];
  if (song.artist) tries.push({ track_name: song.track, artist_name: song.artist });
  tries.push({ q: (song.track + ' ' + (song.artist || '')).trim() });
  tries.push({ track_name: song.track });
  for (const p of tries) {
    try { const best = pickBest(await lrcSearch(p), dur); if (best) return toLy(best); } catch {}
  }
  return { none: true };
}

/* ---------- 播放器 ---------- */
let player = null, playerReady = null;
const st = { song: null, ly: null, tr: null, idx: -1, loop: false, speed: 1, stopAt: null, userScroll: 0, tab: 'lyr', pick: null };
const SPEEDS = [1, 0.75, 0.5];

async function ensurePlayer(vid) {
  await loadYT();
  if (player) { await playerReady; player.loadVideoById(vid); return; }
  playerReady = new Promise((res) => {
    player = new YT.Player('yt', {
      videoId: vid, width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, autoplay: 1, origin: location.origin },
      events: {
        onReady: () => { player.setPlaybackRate(st.speed); res(); },
        onStateChange: (e) => { updatePlayBtn(); if (e.data === 0) nextSong(); },
      },
    });
  });
}

async function openSong(i) {
  const pl = cur.pl; if (!pl || !pl.songs[i]) return;
  cur.i = i; const s = pl.songs[i]; st.song = s; st.idx = -1; st.loop = false; st.stopAt = null; st.pick = null;
  $('#npPl').textContent = '正在播放 · ' + pl.title;
  $('#npIdx').textContent = `第 ${i + 1}／${pl.songs.length} 首`;
  $('#npTitle').textContent = s.track; $('#npArtist').textContent = s.artist || '';
  $('#wordCard').hidden = true; updateLoopUI();
  show('player'); setTab(st.tab);
  ensurePlayer(s.vid).catch((e) => toast(e.message));
  await loadLyrics(false);
}
async function loadLyrics(force) {
  const s = st.song; const chip = $('#lyChip');
  st.ly = force ? null : store.get('ly:' + s.vid, null);
  st.tr = store.get('tr:' + s.vid, null);
  if (!st.ly) {
    chip.className = 'chip off'; chip.textContent = '尋找歌詞…'; $('#lyr').innerHTML = '<div class="empty">正在尋找歌詞…</div>';
    let dur = s.dur;
    if (!dur && player && player.getDuration) { for (let k = 0; k < 10 && !(dur = player.getDuration()); k++) await sleep(300); }
    st.ly = await findLyrics(s, dur);
    if (st.song !== s) return;
    store.set('ly:' + s.vid, st.ly);
  }
  renderLyrics(); renderSongsLater();
  if (!st.ly.none && !st.tr && settings().gmKey) translateSong(s);
}
let rsT; function renderSongsLater() { clearTimeout(rsT); rsT = setTimeout(renderSongs, 300); }

function wordsHTML(text, book) {
  return esc(text).replace(/[A-Za-z][A-Za-z'’]*/g, (w) => {
    const k = norm(w); const saved = book[k] ? ' saved' : '';
    return `<span class="w${saved}" data-w="${k}">${w}</span>`;
  });
}
function renderLyrics() {
  const chip = $('#lyChip'); const ly = st.ly; const box = $('#lyr');
  if (!ly || ly.none) {
    chip.className = 'chip off'; chip.textContent = '找不到歌詞';
    box.innerHTML = '<div class="empty">歌詞庫裡找不到這首歌。<button class="btn" id="manualLy" style="flex:none">手動搜尋歌詞</button></div>';
    return;
  }
  chip.className = ly.synced ? 'chip' : 'chip warn'; chip.textContent = ly.synced ? '逐句同步歌詞' : '純文字歌詞';
  const book = wb();
  box.innerHTML = ly.lines.map((l, i) => `<button class="ln${ly.synced ? '' : ' free'}" data-li="${i}"><span class="tx">${wordsHTML(l.text, book)}</span></button>`).join('');
  st.idx = -1; if (!ly.synced) $('#paneLyr').scrollTop = 0;
  highlight(true);
}
document.addEventListener('click', (e) => { if (e.target.closest('#manualLy')) manualSearch(); });

function activeIndex(t) {
  const L = st.ly && st.ly.synced ? st.ly.lines : null; if (!L) return -1;
  let lo = 0, hi = L.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (L[m].t <= t + 0.2) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}
function highlight(force) {
  const ly = st.ly; if (!ly || ly.none || !ly.synced) return;
  const t = player && player.getCurrentTime ? player.getCurrentTime() : 0;
  const i = activeIndex(t);
  if (i === st.idx && !force) return;
  st.idx = i;
  const els = $('#lyr').children;
  for (const el of els) { el.classList.remove('on', 'next'); const z = el.querySelector('.zh'); if (z) z.remove(); }
  const el = els[i];
  if (el) {
    el.classList.add('on');
    if (els[i + 1]) els[i + 1].classList.add('next');
    if (st.tr && st.tr[i]) { const z = document.createElement('span'); z.className = 'zh'; z.textContent = st.tr[i]; el.appendChild(z); }
    if (Date.now() - st.userScroll > 3000 && st.tab === 'lyr') {
      const pane = $('#paneLyr');
      pane.scrollTo({ top: el.offsetTop - pane.clientHeight * 0.28, behavior: 'smooth' });
    }
  }
  if (st.loop) updateLoopUI();
}
for (const ev of ['touchmove', 'wheel']) $('#paneLyr').addEventListener(ev, () => { st.userScroll = Date.now(); }, { passive: true });

$('#lyr').addEventListener('click', (e) => {
  const ln = e.target.closest('.ln'); if (!ln) return;
  const i = +ln.dataset.li; const w = e.target.closest('.w');
  if (w && (ln.classList.contains('on') || ln.classList.contains('free'))) { openWord(w.dataset.w, i, w); return; }
  if (st.ly.synced) { seekTo(st.ly.lines[i].t); st.userScroll = 0; }
});

/* 時間軸與控制 */
function seekTo(t) { if (!player || !player.seekTo) return; player.seekTo(Math.max(0, t), true); setTimeout(() => highlight(true), 120); }
function lineRange(i) {
  const L = st.ly.lines; const a = L[i].t; const b = L[i + 1] ? L[i + 1].t : (player.getDuration ? player.getDuration() : a + 5);
  return [a, b];
}
setInterval(() => {
  if (!player || !player.getCurrentTime || $('#player').hidden) return;
  const t = player.getCurrentTime(), d = player.getDuration ? player.getDuration() : 0;
  if (!seeking) { $('#seek').value = d ? Math.round((t / d) * 1000) : 0; }
  $('#tCur').textContent = fmt(t); $('#tDur').textContent = fmt(d);
  if (st.loop && st.ly && st.ly.synced && st.loopRange && t >= st.loopRange[1] - 0.05) seekTo(st.loopRange[0]);
  if (st.stopAt != null && t >= st.stopAt) { st.stopAt = null; player.pauseVideo(); }
  highlight(false);
}, 150);
let seeking = false;
$('#seek').addEventListener('input', () => { seeking = true; const d = player && player.getDuration ? player.getDuration() : 0; $('#tCur').textContent = fmt(($('#seek').value / 1000) * d); });
$('#seek').addEventListener('change', () => { const d = player && player.getDuration ? player.getDuration() : 0; seekTo(($('#seek').value / 1000) * d); seeking = false; });

function updatePlayBtn() {
  const playing = player && player.getPlayerState && player.getPlayerState() === 1;
  const b = $('#playBtn'); b.innerHTML = playing ? ICON_PAUSE : ICON_PLAY; b.setAttribute('aria-label', playing ? '暫停' : '播放');
}
updatePlayBtn();
$('#playBtn').addEventListener('click', () => {
  if (!player || !player.getPlayerState) return;
  player.getPlayerState() === 1 ? player.pauseVideo() : player.playVideo();
});
$('#speedBtn').addEventListener('click', () => {
  st.speed = SPEEDS[(SPEEDS.indexOf(st.speed) + 1) % SPEEDS.length];
  $('#speedBtn').textContent = st.speed + '×';
  if (player && player.setPlaybackRate) player.setPlaybackRate(st.speed);
});
$('#prevLine').addEventListener('click', () => {
  if (!st.ly || !st.ly.synced) return;
  const t = player.getCurrentTime(); let i = activeIndex(t);
  if (i >= 0 && t - st.ly.lines[i].t < 1.5) i--;
  seekTo(st.ly.lines[Math.max(0, i)].t); st.userScroll = 0;
  if (st.loop) setLoop(Math.max(0, i));
});
$('#nextLine').addEventListener('click', () => {
  if (!st.ly || !st.ly.synced) return;
  const i = Math.min(st.ly.lines.length - 1, activeIndex(player.getCurrentTime()) + 1);
  seekTo(st.ly.lines[i].t); st.userScroll = 0;
  if (st.loop) setLoop(i);
});
function setLoop(i) { st.loopIdx = i; st.loopRange = lineRange(i); updateLoopUI(); }
$('#loopBtn').addEventListener('click', () => {
  if (!st.ly || !st.ly.synced) { toast('這首歌沒有同步歌詞，無法單句循環'); return; }
  st.loop = !st.loop;
  if (st.loop) setLoop(Math.max(0, st.idx)); else updateLoopUI();
});
function updateLoopUI() {
  const b = $('#loopBtn'); b.classList.toggle('on', st.loop); b.setAttribute('aria-pressed', String(st.loop));
  $('#tLoop').textContent = st.loop && st.loopRange ? `循環第 ${st.loopIdx + 1} 句 ${fmt(st.loopRange[0])}～${fmt(st.loopRange[1])}` : '';
}
function nextSong() { if (cur.pl && cur.i + 1 < cur.pl.songs.length) openSong(cur.i + 1); }

$('#songMore').addEventListener('click', () => {
  dialog(`<h2>${esc(st.song.track)}</h2><div class="menu">
    <button class="btn" data-a="search">歌詞不對？手動搜尋</button>
    ${settings().gmKey ? '<button class="btn" data-a="tr">重新翻譯整首歌</button>' : ''}
    <button class="btn" data-a="prev">上一首</button>
    <button class="btn" data-a="next">下一首</button>
    <button class="btn ghost" data-a="close">取消</button></div>`, (a) => {
    if (a === 'search') { manualSearch(); return false; }
    if (a === 'tr') { store.del('tr:' + st.song.vid); st.tr = null; translateSong(st.song); }
    if (a === 'prev' && cur.i > 0) openSong(cur.i - 1);
    if (a === 'next') nextSong();
  });
});

function manualSearch() {
  const s = st.song;
  dialog(`<h2>搜尋歌詞</h2>
    <div class="field"><label for="msT">歌名</label><input id="msT" value="${esc(s.track)}"></div>
    <div class="field"><label for="msA">歌手</label><input id="msA" value="${esc(s.artist)}"></div>
    <div class="row"><button class="btn ghost" data-a="close">取消</button><button class="btn pri" data-a="go">搜尋</button></div>
    <div class="res" id="msRes"></div>`, (a, b) => {
    if (a === 'go') {
      const q = { track_name: $('#msT').value.trim() }; const ar = $('#msA').value.trim(); if (ar) q.artist_name = ar;
      $('#msRes').innerHTML = '<p class="note">搜尋中…</p>';
      lrcSearch(q).then((arr) => {
        arr = arr.filter((r) => !r.instrumental && (r.syncedLyrics || r.plainLyrics)).slice(0, 15); window.__msArr = arr;
        $('#msRes').innerHTML = arr.length ? arr.map((r, i) => `<button data-a="pick" data-k="${i}"><b>${esc(r.trackName)}</b><br><small>${esc(r.artistName)} · ${fmt(r.duration)} · ${r.syncedLyrics ? '同步' : '純文字'}</small></button>`).join('') : '<p class="note">找不到，換個寫法試試（例如去掉括號）</p>';
      }).catch(() => { $('#msRes').innerHTML = '<p class="note">連線失敗，請稍後再試</p>'; });
      return false;
    }
    if (a === 'pick') {
      const r = window.__msArr[+b.dataset.k]; st.ly = toLy(r); store.set('ly:' + s.vid, st.ly);
      store.del('tr:' + s.vid); st.tr = null; renderLyrics(); renderSongsLater();
      if (settings().gmKey) translateSong(s);
    }
  });
}

/* ---------- Gemini ---------- */
async function gemini(prompt) {
  const s = settings(); if (!s.gmKey) throw new Error('no key');
  const u = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.gmModel)}:generateContent?key=${encodeURIComponent(s.gmKey)}`;
  const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  const txt = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  return JSON.parse(txt);
}
async function translateSong(s) {
  const ly = st.ly; if (!ly || ly.none) return;
  try {
    const lines = ly.lines.map((l, i) => `${i + 1}. ${l.text}`).join('\n');
    const arr = await gemini(`把下面英文歌詞逐行翻成自然的台灣正體中文，給學英文的學生看。俚語、黑話、雙關要照歌詞真正的意思翻（例如 pot 指大麻就翻大麻），不要照字面直譯。只回傳 JSON 字串陣列，長度必須是 ${ly.lines.length}，順序對應每一行。\n\n${lines}`);
    if (Array.isArray(arr) && st.song === s) { st.tr = arr.map(String); store.set('tr:' + s.vid, st.tr); highlight(true); }
  } catch (e) { console.warn(e); }
}

/* ---------- 查單字 ---------- */
function norm(w) { return String(w).toLowerCase().replace(/’/g, "'").replace(/^'+|'+$/g, '').replace(/'s$/, ''); }
function candidates(w) {
  const c = [w];
  const add = (x) => { if (x && x.length > 1 && !c.includes(x)) c.push(x); };
  if (w.endsWith("in'")) add(w.slice(0, -1) + 'g');
  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('es')) add(w.slice(0, -2));
  if (w.endsWith('s')) add(w.slice(0, -1));
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('ed')) { add(w.slice(0, -2)); add(w.slice(0, -1)); if (/(.)\1ed$/.test(w)) add(w.slice(0, -3)); }
  if (w.endsWith('ing')) { add(w.slice(0, -3)); add(w.slice(0, -3) + 'e'); if (/(.)\1ing$/.test(w)) add(w.slice(0, -4)); }
  if (w.endsWith('er')) add(w.slice(0, -2));
  if (w.endsWith('est')) add(w.slice(0, -3));
  if (w.endsWith('ly')) add(w.slice(0, -2));
  return c;
}
async function dictLookup(w) {
  const k = 'dict:' + w; const c = store.get(k, null); if (c) return c;
  for (const x of candidates(w)) {
    try {
      const r = await fetch('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(x));
      if (!r.ok) continue;
      const j = await r.json(); const e = j[0];
      const ph = (e.phonetics || []).find((p) => p.text) || {}; const au = (e.phonetics || []).find((p) => p.audio) || {};
      const senses = [];
      for (const en of j) for (const m of en.meanings || []) {
        if (senses.length >= 3) break;
        senses.push({ pos: m.partOfSpeech, def: (m.definitions[0] || {}).definition || '' });
      }
      const out = { head: e.word, phon: e.phonetic || ph.text || '', audio: au.audio || '', senses };
      store.set(k, out); return out;
    } catch {}
  }
  return null;
}
/* 離線英漢字典（ECDICT，已轉成台灣繁體、依首字母分檔，用到才下載） */
const shardCache = {};
function shard(ch) {
  const k = /[a-z]/.test(ch) ? ch : '_';
  if (!shardCache[k]) shardCache[k] = fetch('dict/' + k + '.json?v=1').then((r) => { if (!r.ok) throw 0; return r.json(); }).catch(() => { delete shardCache[k]; return null; });
  return shardCache[k];
}
const firstCh = (w) => (w.replace(/^'+/, '')[0] || '_');
async function ecEntry(x) {
  const sh = await shard(firstCh(x)); if (!sh) return null;
  const e = sh.e[x]; if (e) return { own: Array.isArray(e) ? e[0] : e, lemma: Array.isArray(e) ? e[1] : null };
  if (sh.f[x]) return { own: null, lemma: sh.f[x] };
  return null;
}
async function ecLookup(w) {
  for (const x of candidates(w)) {
    const hit = await ecEntry(x); if (!hit) continue;
    let lemmaZh = null;
    if (hit.lemma) { const le = await ecEntry(hit.lemma); lemmaZh = le && le.own; }
    let own = hit.own;
    if (own && (own.startsWith('[') || /的(過去式|過去分詞|現在分詞|複數|第三人稱)/.test(own)) && lemmaZh) own = null;
    return { word: x, own, lemma: hit.lemma, lemmaZh };
  }
  return null;
}
const ecHTML = (t) => esc(t).replace(/\n/g, '<br>');

async function zhLookup(w, line, song) {
  const k = 'zh2:' + w + '|' + line; const c = store.get(k, null); if (c) return c;
  const out = await gemini(`你是給台灣學生的英文老師，熟悉流行歌詞裡的俚語、黑話與雙關。
歌曲：${song.track}（${song.artist || '歌手不明'}）
歌詞這一句：「${line}」
學生點的字：「${w}」

請判斷這個字在這一句裡真正的意思。歌詞常用課本以外的意思，例如 pot 在課本是「鍋子」，在歌詞裡常指「大麻」；fire 可能是「很讚」；ride 可能指「車子」。如果這個字屬於片語或慣用語（例如 hit me up、pull up），以整個片語來解釋。
用台灣正體中文，只回傳 JSON：
{"lemma":"原形","ipa":"美式音標","zh":"課本常見詞性與中文意思，例如：名 鍋子；壺","inLine":"這個字在這句的意思（簡短）","special":true或false（這句的意思是否不同於課本常見意思，例如俚語、黑話、比喻、雙關）,"note":"special 為 true 時，說明這個用法的由來或語氣（一句話）；否則空字串","phrase":"所屬片語，沒有就空字串","lineZh":"整句自然的中文翻譯"}`);
  store.set(k, out); return out;
}
function speak(word, audio) {
  if (audio) { const a = new Audio(audio); a.play().catch(() => tts(word)); return; }
  tts(word);
}
function tts(w) { try { const u = new SpeechSynthesisUtterance(w); u.lang = 'en-US'; u.rate = 0.9; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch {} }

async function openWord(w, li, el) {
  if (!w) return;
  document.querySelectorAll('.w.pick').forEach((x) => x.classList.remove('pick'));
  if (el) el.classList.add('pick');
  const line = st.ly.lines[li].text;
  st.pick = { w, li, line };
  const card = $('#wordCard'); card.hidden = false;
  card.innerHTML = `<div class="hd"><div class="hw"><b>${esc(w)}</b><span>查詢中…</span></div><button class="icon" data-act="close" aria-label="關閉">✕</button></div>`;
  const [d, z, ec] = await Promise.all([dictLookup(w), settings().gmKey ? zhLookup(w, line, st.song).catch(() => null) : Promise.resolve(null), ecLookup(w)]);
  if (!st.pick || st.pick.w !== w) return;
  const ecText = ec ? (ec.lemmaZh || ec.own || '') : '';
  const head = (z && z.lemma) || (ec && ec.lemma) || (d && d.head) || w;
  const phon = (d && d.phon) || (z && z.ipa) || '';
  st.pick.data = { head, phon, audio: d && d.audio, zh: ecText || (z && z.zh) || '', inLine: z && z.inLine, special: !!(z && z.special), note: z && z.note, phrase: z && z.phrase, lineZh: z && z.lineZh, def: d && d.senses && d.senses[0] ? `${d.senses[0].pos} ${d.senses[0].def}` : '' };
  const inBook = !!wb()[norm(head)] || !!wb()[w];
  card.innerHTML = `
    <div class="hd"><div class="hw"><b>${esc(head)}</b>${phon ? `<span>${esc(phon)}</span>` : ''}${head !== w ? `<span>（歌詞中：${esc(w)}）</span>` : ''}</div>
      <div class="row" style="flex:none"><button class="icon" data-act="say" aria-label="播放發音">${ICON_SPK}</button><button class="icon" data-act="close" aria-label="關閉"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div></div>
    ${z && z.special ? `<div class="special"><span class="tag">歌詞特殊用法</span><p class="zh"><b>${esc(z.phrase || head)}</b>＝${esc(z.inLine)}</p>${z.note ? `<p class="ctx">${esc(z.note)}</p>` : ''}</div>` : ''}
    ${ec && ec.lemmaZh ? `<div class="ec"><span class="tag">原形 ${esc(ec.lemma)}</span><p class="zh">${ecHTML(ec.lemmaZh)}</p>${ec.own ? `<p class="ctx">${esc(w)} 本身：${ecHTML(ec.own)}</p>` : ''}</div>` : ''}
    ${ec && !ec.lemmaZh && ec.own ? `<div class="ec"><p class="${z && z.special ? 'ctx' : 'zh'}">${z && z.special ? '課本意思：' : ''}${ecHTML(ec.own)}</p></div>` : ''}
    ${!ec && z && z.zh ? `<p class="${z.special ? 'ctx' : 'zh'}">${z.special ? '課本意思：' : ''}${esc(z.zh)}</p>` : ''}
    ${z && z.inLine && !z.special ? `<p class="ctx">本句用法：${z.phrase ? esc(z.phrase) + '＝' : ''}${esc(z.inLine)}</p>` : ''}
    ${z && z.lineZh ? `<p class="ctx">整句：${esc(z.lineZh)}</p>` : ''}
    ${!z && !ec && d ? `<ol>${d.senses.map((s) => `<li><i>${esc(s.pos)}</i> ${esc(s.def)}</li>`).join('')}</ol>` : ''}
    ${!z && !d && !ec ? '<p class="ctx">字典裡找不到這個字（可能是縮寫或口語）。</p>' : ''}
    ${!settings().gmKey ? '<p class="ctx">字典只列出課本意思。到設定填入 Gemini 金鑰，會再判斷這句裡真正的意思（俚語、黑話）。</p>' : ''}
    <div class="row"><button class="btn pri" data-act="add" ${inBook ? 'disabled' : ''}>${inBook ? '已在單字本' : '加入單字本'}</button><button class="btn ghost" data-act="known">已經會了</button></div>`;
}
$('#wordCard').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b || !st.pick) return;
  const a = b.dataset.act, p = st.pick, d = p.data || {};
  if (a === 'close') { closeCard(); }
  if (a === 'say') speak(d.head || p.w, d.audio);
  if (a === 'add') {
    const book = wb(); const key = norm(d.head || p.w);
    book[key] = { w: d.head || p.w, form: p.w, phon: d.phon || '', zh: d.zh || '', inLine: d.inLine || '', special: d.special, note: d.note || '', phrase: d.phrase || '', def: d.def || '', line: p.line, lineZh: d.lineZh || '', song: st.song.track, vid: st.song.vid, t: st.ly.lines[p.li].t, at: Date.now(), due: Date.now(), iv: 0 };
    setWb(book); toast('已加入單字本'); closeCard(); refreshSaved();
  }
  if (a === 'known') {
    const book = wb(); delete book[norm(d.head || p.w)]; delete book[p.w]; setWb(book);
    const kn = store.get('known', {}); kn[p.w] = 1; store.set('known', kn); toast('好，之後不再提示'); closeCard(); refreshSaved();
  }
});
function closeCard() { $('#wordCard').hidden = true; st.pick = null; document.querySelectorAll('.w.pick').forEach((x) => x.classList.remove('pick')); }
function refreshSaved() { const book = wb(); document.querySelectorAll('#lyr .w').forEach((el) => el.classList.toggle('saved', !!book[el.dataset.w])); updateWbTab(); }

/* ---------- 單字本 ---------- */
const wb = () => store.get('wb', {});
function setWb(b) { store.set('wb', b); updateWbTab(); }
function updateWbTab() { const n = Object.keys(wb()).length; $('#wbTab').textContent = n ? `單字本 ${n}` : '單字本'; }
updateWbTab();
const IV = [0, 1, 3, 7, 14, 30, 60];
let review = null;
function renderWb() {
  const pane = $('#paneWb'); const book = wb(); const list = Object.values(book).sort((a, b) => a.due - b.due);
  if (!list.length) { pane.innerHTML = '<div class="empty">還沒有單字。播放時點目前那句歌詞裡的字，按「加入單字本」。</div>'; return; }
  if (review) return renderReview();
  const due = list.filter((x) => x.due <= Date.now());
  pane.innerHTML = `<div class="wb">
    <div class="card"><b>今天要複習 ${due.length} 個</b><p class="note">共 ${list.length} 個單字。記得的字會隔越久才出現。</p>
      <button class="btn pri" data-wb="start" ${due.length ? '' : 'disabled'}>開始複習</button></div>
    ${list.map((x) => `<div class="wi"><div class="h"><b>${esc(x.w)}</b><span class="row" style="flex:none"><button class="mini" data-wb="say" data-k="${esc(norm(x.w))}" aria-label="播放 ${esc(x.w)} 發音">發音</button><button class="mini" data-wb="del" data-k="${esc(norm(x.w))}">刪除</button></span></div>
      ${x.special ? `<span><span class="tag">歌詞用法</span> ${esc(x.phrase || x.w)}＝${esc(x.inLine)}</span>` : ''}
      ${x.zh ? `<span>${esc(x.zh.split('\n').slice(0, 2).join('；'))}</span>` : x.def ? `<small>${esc(x.def)}</small>` : ''}
      <small>「${esc(x.line)}」 · ${esc(x.song)}</small></div>`).join('')}</div>`;
}
function renderReview() {
  const pane = $('#paneWb'); const x = review.list[review.i];
  if (!x) { review = null; toast('今天的複習完成了'); renderWb(); return; }
  const blank = esc(x.line).replace(new RegExp(`\\b${x.form.replace(/[^A-Za-z']/g, '')}\\b`, 'i'), '＿＿＿');
  pane.innerHTML = `<div class="flash"><small class="note">${review.i + 1}／${review.list.length}</small>
    <div class="big">${esc(x.w)}</div><p class="msg">「${review.show ? esc(x.line) : blank}」</p>
    ${review.show ? `${x.special ? `<p class="msg"><span class="tag">歌詞用法</span> ${esc(x.phrase || x.w)}＝${esc(x.inLine)}</p>` : ''}<p class="msg">${esc((x.zh || x.def || '').split('\n').slice(0, 3).join('；'))}</p>${x.lineZh ? `<p class="note">${esc(x.lineZh)}</p>` : ''}
      <div class="row"><button class="btn" data-wb="no">忘了</button><button class="btn pri" data-wb="yes">記得</button></div>`
    : `<div class="row"><button class="btn" data-wb="say" data-k="${esc(norm(x.w))}">聽發音</button><button class="btn pri" data-wb="flip">看答案</button></div>`}
    <button class="btn ghost" data-wb="stop">結束複習</button></div>`;
}
$('#paneWb').addEventListener('click', (e) => {
  const b = e.target.closest('[data-wb]'); if (!b) return;
  const a = b.dataset.wb; const book = wb();
  if (a === 'say') { const x = book[b.dataset.k]; if (x) speak(x.w); return; }
  if (a === 'del') { delete book[b.dataset.k]; setWb(book); renderWb(); refreshSaved(); return; }
  if (a === 'start') { review = { list: Object.values(book).filter((x) => x.due <= Date.now()).sort((p, q) => p.due - q.due), i: 0, show: false }; }
  if (a === 'flip') review.show = true;
  if (a === 'yes' || a === 'no') {
    const x = review.list[review.i]; const k = norm(x.w); const y = book[k];
    if (y) { y.iv = a === 'yes' ? Math.min(IV.length - 1, y.iv + 1) : 0; y.due = Date.now() + IV[y.iv] * 86400000 - 3600000; setWb(book); }
    review.i++; review.show = false;
  }
  if (a === 'stop') review = null;
  renderWb();
});

/* ---------- 聽寫填空 ---------- */
const STOP = new Set('the a an and or but to of in on at for with from by is am are was were be been being i you he she it we they me him her us them my your his its our their this that these those do does did not no so as if then than just oh yeah ooh ah na la hey uh baby gonna wanna gotta can will would could should have has had all up down out over what when where who why how there here too very'.split(' '));
let cz = null;
function buildCloze() {
  const ly = st.ly; if (!ly || ly.none) return null;
  const book = wb();
  return ly.lines.map((l, i) => {
    const ws = (l.text.match(/[A-Za-z][A-Za-z'’]*/g) || []).filter((w) => w.length >= 4 && !STOP.has(norm(w)));
    if (!ws.length) return { i, ans: null };
    const pref = ws.filter((w) => book[norm(w)]);
    const pool = pref.length ? pref : ws.sort((a, b) => b.length - a.length).slice(0, 3);
    return { i, ans: pool[Math.floor(Math.random() * pool.length)], got: null };
  });
}
function renderCloze() {
  const pane = $('#paneCz');
  if (!st.ly || st.ly.none) { pane.innerHTML = '<div class="empty">這首歌沒有歌詞，無法練習。</div>'; return; }
  if (!cz || cz.vid !== st.song.vid) cz = { vid: st.song.vid, items: buildCloze() };
  const its = cz.items.filter((x) => x.ans); const ok = its.filter((x) => x.got === true).length;
  pane.innerHTML = `<div class="cz"><div class="row" style="align-items:center"><p class="msg" style="flex:1">答對 ${ok}／${its.length}${st.ly.synced ? '　按左邊鍵播放那一句' : ''}</p><button class="mini" data-cz="new">重新出題</button></div>
  ${cz.items.map((x) => {
    const l = st.ly.lines[x.i];
    if (!x.ans) return `<div class="cl">${st.ly.synced ? `<button class="rd" data-cz="play" data-i="${x.i}" aria-label="播放第 ${x.i + 1} 句">${ICON_PLAY}</button>` : ''}<p>${esc(l.text)}</p></div>`;
    const idx = l.text.indexOf(x.ans);
    const before = esc(l.text.slice(0, idx)), after = esc(l.text.slice(idx + x.ans.length));
    const cls = x.got === true ? 'ok' : x.got === false ? 'no' : '';
    return `<div class="cl">${st.ly.synced ? `<button class="rd" data-cz="play" data-i="${x.i}" aria-label="播放第 ${x.i + 1} 句">${ICON_PLAY}</button>` : ''}<p>${before}<input class="${cls}" data-ci="${x.i}" aria-label="第 ${x.i + 1} 句填空" autocapitalize="off" autocomplete="off" spellcheck="false" value="${x.got === true ? esc(x.ans) : esc(x.typed || '')}" ${x.got === true ? 'readonly' : ''} size="${Math.max(4, x.ans.length)}">${after}</p></div>`;
  }).join('')}</div>`;
}
$('#paneCz').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cz]'); if (!b) return;
  if (b.dataset.cz === 'new') { cz = null; renderCloze(); return; }
  if (b.dataset.cz === 'play') { const [a, z] = lineRange(+b.dataset.i); seekTo(a); st.stopAt = z; player.playVideo(); }
});
$('#paneCz').addEventListener('change', (e) => {
  const inp = e.target.closest('input[data-ci]'); if (!inp) return;
  const x = cz.items.find((y) => y.i === +inp.dataset.ci); x.typed = inp.value;
  x.got = norm(inp.value.trim()) === norm(x.ans);
  if (!x.got) toast('再聽一次看看'); renderCloze();
});

/* ---------- 分頁 ---------- */
function setTab(t) {
  st.tab = t;
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  $('#paneLyr').hidden = t !== 'lyr'; $('#paneWb').hidden = t !== 'wb'; $('#paneCz').hidden = t !== 'cz';
  if (t !== 'lyr') closeCard();
  if (t === 'wb') renderWb();
  if (t === 'cz') renderCloze();
  if (t === 'lyr') highlight(true);
}
document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });

/* ---------- 啟動 ---------- */
renderHome();
const q = new URLSearchParams(location.search).get('list');
if (q) { $('#plInput').value = 'list=' + q; doImport('list=' + q); }
})();
