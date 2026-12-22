// Deal map: properties, contacts and activity on Google Maps, saved in Firebase.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, collection, doc, setDoc, getDoc, deleteDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const CFG = window.DEAL_MAP_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STAGES = ['Lead', 'Contacted', 'Interested', 'Underwriting', 'LOI', 'Under contract', 'Closed', 'Dead'];
// Stage colors chosen for red-weak (protan) vision: blues, yellows and greys at clearly different
// lightness, and every pin also carries a letter, so stages never depend on color alone.
const SC = { 'Lead': '#8c8c8c', 'Contacted': '#7cc4f2', 'Interested': '#1f6fd1', 'Underwriting': '#0a2a66', 'LOI': '#f2c200', 'Under contract': '#8a6a00', 'Closed': '#111111', 'Dead': '#dcdcdc' };
const SG = { 'Lead': 'L', 'Contacted': 'C', 'Interested': 'I', 'Underwriting': 'U', 'LOI': 'O', 'Under contract': 'K', 'Closed': '✓', 'Dead': '×' };
const lightBg = c => { const n = parseInt(String(c).slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150 };
const TYPES = ['Self Storage', 'Industrial', 'Flex', 'Retail', 'Office', 'Land', 'Multifamily', 'Mixed use', 'Hospitality', 'Other'];
const ROLES = ['Owner', 'Broker', 'Tenant', 'Lender', 'Attorney', 'Other'];
const KINDS = ['Call', 'Email', 'Text', 'Meeting', 'Note'];

const P = new Map(), C = new Map(), N = new Map(), PR = new Map();
let OS = {}; // outreach settings: your info and letter templates
let BB = {}; // buy box settings
const loaded = { properties: false, contacts: false, notes: false, prospects: false };
let fdb = null, gmap = null, Marker = null, Pin = null, geocoder = null, infoWin = null, searchMarker = null, tmpPin = null, pending = false;
const pinMarkers = new Map();
const ui = { tab: 'props', view: 'list', sel: null, selC: null, sort: 'score', f: { q: '', stage: '', type: '', tag: '', due: false }, picking: false, imp: null, from: null, draft: null, linkTo: null, osel: new Set(), of: { status: '', due: false }, letterKind: 'first' };

/* ---------- helpers ---------- */
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') };
const fmtDate = s => { if (!s) return ''; const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00') : new Date(s); return isNaN(d) ? s : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) };
const fmtStamp = s => { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' }) };
const rid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { if (v === '' || v == null) return null; const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isFinite(n) ? n : null };
const money = n => n == null ? '' : '$' + Math.round(n).toLocaleString();
const hasPin = p => typeof p.lat === 'number' && typeof p.lng === 'number' && isFinite(p.lat) && isFinite(p.lng);
const isDue = p => p.followUp && p.followUp <= today() && !['Closed', 'Dead'].includes(p.stage);
const https = u => /^https:\/\//i.test(u || '') ? u : (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(u || '') ? 'https://' + u : null);
const digits = s => String(s || '').replace(/\D/g, '').slice(-10);
const tagsOf = s => [...new Set(String(s || '').split(/[,;|]/).map(t => t.trim()).filter(Boolean))];
function dist(a, b, c, d) { const R = 6371000, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r, h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)) }
function nearDupe(lat, lng, skip) { for (const p of P.values()) { if (p.id === skip || !hasPin(p)) continue; if (dist(lat, lng, p.lat, p.lng) <= 60) return p } return null }
function status(msg, kind) { const s = $('#status'); s.textContent = msg || ''; s.className = kind || '' }
function flash(msg) { status(msg); setTimeout(() => { if ($('#status').textContent === msg) status('') }, 4000) }
const gmUrl = p => hasPin(p) ? 'https://www.google.com/maps/search/?api=1&query=' + p.lat + ',' + p.lng : null;
const svUrl = p => hasPin(p) ? 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + p.lat + ',' + p.lng : null;

/* ---------- Firebase ---------- */
const missing = [];
if (!CFG.googleMapsApiKey || /PASTE/.test(CFG.googleMapsApiKey)) missing.push('Google Maps API key');
if (!CFG.firebase || !CFG.firebase.apiKey || /PASTE/.test(CFG.firebase.apiKey)) missing.push('Firebase config');
if (missing.length) { $('#gateMsg').innerHTML = '<span class="err">config.js still needs: ' + esc(missing.join(', ')) + '.</span> Open config.js in GitHub, paste the values, and commit.'; $('#bSignIn').hidden = true }

let auth = null;
if (!missing.length) {
  const app = initializeApp(CFG.firebase);
  auth = getAuth(app);
  fdb = getFirestore(app);
  onAuthStateChanged(auth, user => {
    if (user) { $('#gate').hidden = true; $('#who').textContent = user.email || ''; startData(); loadMap() }
    else { $('#gate').hidden = false; stopData() }
  });
}
$('#bSignIn').onclick = async () => {
  const prov = new GoogleAuthProvider(); prov.setCustomParameters({ prompt: 'select_account' });
  try { await signInWithPopup(auth, prov) }
  catch (e) { if (e && /popup/.test(e.code || '')) await signInWithRedirect(auth, prov); else $('#gateMsg').innerHTML = '<span class="err">Sign-in failed: ' + esc(e.message || e) + '</span>' }
};
$('#bOut').onclick = () => auth && signOut(auth);

let unsubs = [];
function startData() {
  if (unsubs.length) return;
  unsubs.push(onSnapshot(doc(fdb, 'settings', 'buybox'), d => { BB = d.exists() ? d.data() : {}; renderProspects(); refresh() }, () => { }));
  unsubs.push(onSnapshot(doc(fdb, 'settings', 'outreach'), d => { OS = d.exists() ? d.data() : {}; if (ui.tab === 'outreach' && ui.view === 'list') renderPanel() }, () => { }));
  for (const [col, store] of [['properties', P], ['contacts', C], ['notes', N], ['prospects', PR]]) {
    unsubs.push(onSnapshot(collection(fdb, col), s => {
      store.clear(); s.forEach(d => store.set(d.id, { ...d.data(), id: d.id }));
      loaded[col] = true; if (col === 'prospects') { renderProspects(); if (ui.tab === 'prospects' && ui.view === 'list') renderPanel(); return } refresh();
      if (col === 'properties' && !startData.fitted && P.size && gmap) { startData.fitted = 1; fitPins() }
    }, e => {
      loaded[col] = true;
      if (e.code === 'permission-denied') { status('This Google account doesn\u2019t have access. Sign out and use the account named in the Firestore rules.', 'err') }
      else status('Couldn\u2019t load ' + col + ': ' + e.message, 'err');
      refresh();
    }));
  }
}
function stopData() { unsubs.forEach(u => u()); unsubs = []; P.clear(); C.clear(); N.clear() }
const clean = o => JSON.parse(JSON.stringify(o));
async function put(col, obj) { await setDoc(doc(fdb, col, obj.id), clean(obj)) }
async function del(col, id) { await deleteDoc(doc(fdb, col, id)) }
function fail(e) { status('Couldn\u2019t save: ' + ((e && e.message) || e), 'err') }

/* ---------- Google Maps ---------- */
function bootMaps() {
  // Google's official loader snippet
  (g => { var h, a, k, p = "The Google Maps JavaScript API", c = "google", l = "importLibrary", q = "__ib__", m = document, b = window; b = b[c] || (b[c] = {}); var d = b.maps || (b.maps = {}), r = new Set, e = new URLSearchParams, u = () => h || (h = new Promise(async (f, n) => { await (a = m.createElement("script")); e.set("libraries", [...r] + ""); for (k in g) e.set(k.replace(/[A-Z]/g, t => "_" + t[0].toLowerCase()), g[k]); e.set("callback", c + ".maps." + q); a.src = `https://maps.${c}apis.com/maps/api/js?` + e; d[q] = f; a.onerror = () => h = n(Error(p + " could not load.")); a.nonce = m.querySelector("script[nonce]")?.nonce || ""; m.head.append(a) })); d[l] ? console.warn(p + " only loads once. Ignoring:", g) : d[l] = (f, ...n) => r.add(f) && u().then(() => d[l](f, ...n)) })({ key: CFG.googleMapsApiKey, v: "weekly" });
}
async function loadMap() {
  if (gmap) return;
  try {
    bootMaps();
    const { Map, InfoWindow } = await google.maps.importLibrary('maps');
    ({ AdvancedMarkerElement: Marker, PinElement: Pin } = await google.maps.importLibrary('marker'));
    const opts = { center: { lat: 42.6, lng: -112.6 }, zoom: 7, mapId: CFG.mapId || 'DEMO_MAP_ID', mapTypeControl: true, mapTypeControlOptions: { position: google.maps.ControlPosition.TOP_RIGHT }, streetViewControl: true, fullscreenControl: true, clickableIcons: true, gestureHandling: 'greedy' };
    if (google.maps.ColorScheme) opts.colorScheme = google.maps.ColorScheme.FOLLOW_SYSTEM;
    gmap = new Map($('#map'), opts);
    infoWin = new InfoWindow({ headerDisabled: true });
    // put "Fit pins" in Google's own control row so it never covers Map/Satellite
    const fit = $('#bFit');
    Object.assign(fit.style, { margin: '10px', background: '#fff', color: '#111', border: '0', borderRadius: '2px', boxShadow: 'rgba(0,0,0,.3) 0 1px 4px -1px', height: '40px', minHeight: '40px', padding: '0 14px', fontSize: '15px', fontWeight: '500', cursor: 'pointer' });
    gmap.controls[google.maps.ControlPosition.TOP_RIGHT].push(fit);
    setupParcels(fit.style.cssText);
    setupProspects(fit.style.cssText);
    try { const { Geocoder } = await google.maps.importLibrary('geocoding'); geocoder = new Geocoder() } catch (e) { geocoder = null }
    gmap.addListener('click', async e => {
      if (ui.picking && e.latLng) { e.stop && e.stop(); placePin(e.latLng.lat(), e.latLng.lng()); return }
      if (e.placeId) { // a business or place on Google's map: offer to add it
        e.stop && e.stop();
        try { const { Place } = await google.maps.importLibrary('places'); const pl = new Place({ id: e.placeId }); await pl.fetchFields({ fields: ['displayName', 'formattedAddress', 'location', 'addressComponents', 'nationalPhoneNumber', 'websiteURI', 'types'] }); showFound(pl, true) } catch (x) { }
      }
    });
    gmap.addListener('rightclick', e => { if (e.latLng) newProp(e.latLng.lat(), e.latLng.lng()) });
    $('#mapNote').textContent = 'Search above, click any business, or right-click the map to add a property';
    setupSearch();
    renderPins(); if (P.size && !startData.fitted) { startData.fitted = 1; fitPins() }
  } catch (e) {
    $('#mapNote').textContent = 'Google Maps didn\u2019t load. Check the API key and its website restriction in config.js.';
  }
}
function fitPins() {
  if (!gmap) return; const pts = filtered().filter(hasPin); if (!pts.length) return;
  if (pts.length === 1) { gmap.setCenter({ lat: pts[0].lat, lng: pts[0].lng }); gmap.setZoom(14); return }
  const b = new google.maps.LatLngBounds(); pts.forEach(p => b.extend({ lat: p.lat, lng: p.lng })); gmap.fitBounds(b, 50);
}
$('#bFit').onclick = fitPins;

function pinEl(color, selected, glyph) {
  const pin = new Pin({ background: color, borderColor: selected ? '#111111' : 'rgba(0,0,0,.45)', glyphColor: lightBg(color) ? '#111111' : '#ffffff', scale: selected ? 1.4 : 1.1 });
  if (glyph) { const g = document.createElement('span'); g.textContent = glyph; Object.assign(g.style, { font: '800 13px "Hanken Grotesk",sans-serif', color: lightBg(color) ? '#111' : '#fff' }); pin.glyph = g }
  return pin.element || pin;
}
function renderPins() {
  if (!gmap || !Marker) return;
  const want = new Set(filtered().filter(hasPin).map(p => p.id));
  for (const [id, m] of pinMarkers) if (!want.has(id)) { m.map = null; pinMarkers.delete(id) }
  for (const id of want) {
    const p = P.get(id), sel = id === ui.sel, key = [p.lat, p.lng, p.stage, sel, p.name].join('|');
    const old = pinMarkers.get(id);
    if (old && old._k === key) continue;
    if (old) old.map = null;
    const m = new Marker({ position: { lat: p.lat, lng: p.lng }, title: p.name + (p.city ? ' · ' + p.city : ''), content: pinEl(SC[p.stage] || SC.Lead, sel, SG[p.stage] || 'L'), zIndex: sel ? 1000 : 1, gmpClickable: true });
    m._k = key; m.addListener('click', () => openProp(id, false));
    pinMarkers.set(id, m);
  }
  // Group nearby pins into numbered circles; the selected pin always shows on its own.
  const all = [...pinMarkers.entries()];
  if (window.markerClusterer) {
    if (!pinCluster) pinCluster = new markerClusterer.MarkerClusterer({ map: gmap, renderer: clusterRenderer('#111111') });
    pinCluster.clearMarkers(true);
    all.forEach(([id, m]) => { m.map = id === ui.sel ? gmap : null });
    pinCluster.addMarkers(all.filter(([id]) => id !== ui.sel).map(e => e[1]));
  } else all.forEach(([, m]) => { m.map = gmap });
}
let pinCluster = null;
function clusterRenderer(color) {
  return { render: ({ count, position }) => {
    const d = document.createElement('div'), size = Math.round(30 + Math.min(18, Math.log10(count) * 12));
    d.textContent = count;
    Object.assign(d.style, { width: size + 'px', height: size + 'px', borderRadius: '50%', background: color, color: '#fff', border: '3px solid #fff', boxShadow: '0 1px 4px rgba(0,0,0,.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', font: '700 13px "Hanken Grotesk",sans-serif' });
    return new Marker({ position, content: d, zIndex: 500 + count });
  } };
}

/* ---------- parcel layer (free state data: Utah and Colorado) ---------- */
const UT_COUNTIES = [["Summit",40.548,-111.651,41.252,-110],["SanJuan",36.998,-111.349,38.5,-109.041],["Daggett",40.663,-110,41,-109.048],["Morgan",40.78,-111.877,41.374,-111.224],["Cache",41.369,-112.164,41.999,-111.403],["Davis",40.769,-112.494,41.153,-111.74],["Piute",38.146,-112.519,38.512,-111.766],["Utah",39.777,-112.214,40.577,-110.857],["Sanpete",39.032,-112.017,39.813,-111.249],["Wayne",38.15,-111.848,38.51,-109.885],["Emery",38.5,-111.306,39.704,-109.989],["Garfield",37.536,-112.688,38.154,-109.928],["Beaver",38.147,-114.052,38.573,-112.336],["Iron",37.475,-114.052,38.149,-112.465],["BoxElder",41,-114.041,42.001,-111.877],["Uintah",39.462,-110.039,40.859,-109.048],["Washington",37,-114.052,37.618,-112.9],["Duchesne",39.806,-110.904,40.834,-109.978],["Juab",39.315,-114.048,40.011,-111.586],["Millard",38.573,-114.052,39.554,-112.013],["Sevier",38.502,-112.519,39.046,-111.299],["Tooele",39.904,-114.048,41.077,-112.146],["Carbon",39.469,-111.249,39.813,-109.885],["Grand",38.5,-110.161,39.498,-109.052],["Rich",41.143,-111.511,42.002,-111.044],["Wasatch",39.9,-111.622,40.691,-110.893],["SaltLake",40.414,-112.261,40.922,-111.554],["Weber",41.077,-112.494,41.426,-111.421],["Kane",37,-112.9,37.543,-110.646]];
const PARCEL_SRC = [
  // Utah publishes one service per county (Parcels_<County>_LIR, with tax-roll details);
  // if a county has no _LIR service, its basic Parcels_<County> layer (lines, ID, address) is used.
  ...UT_COUNTIES.map(([n, s, w, nn, e]) => ({ st: 'UT', label: n + ' County parcels', box: [s, w, nn, e], max: 2000, fields: '*',
    url: 'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_' + n + '_LIR/FeatureServer/0',
    fallback: 'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_' + n + '/FeatureServer/0' })),
  { st: 'CO', label: 'Colorado parcels', box: [36.99, -109.06, 41.01, -102.04], max: 1000, idKey: 'parcel_id',
    url: 'https://gis.colorado.gov/Public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/MapServer/0',
    fields: 'parcel_id,countyName,situsAdd,sitAddCty,sitAddZip,owner,owner2,ownerAdd,ownAddCty,ownAddStt,ownAddZip,landAcres,zoningCode,zoningDesc,landUseDsc,saleDate,salePrice,apprValTot,asedValTot' }
];
const PARCEL_ZOOM = 16;
let parcelLayer = null, parcelsOn = false, parcelTimer = null, parcelReq = 0;
function setupParcels(btnCss) {
  const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Parcels'; btn.style.cssText = btnCss; btn.id = 'bParcels';
  btn.setAttribute('aria-pressed', 'false');
  btn.onclick = () => { parcelsOn = !parcelsOn; btn.setAttribute('aria-pressed', String(parcelsOn)); btn.style.background = parcelsOn ? '#ffe600' : '#fff'; if (!parcelsOn) { clearParcels(); parcelNote() } else loadParcels() };
  gmap.controls[google.maps.ControlPosition.TOP_RIGHT].push(btn);
  parcelLayer = new google.maps.Data({ map: gmap });
  parcelLayer.setStyle(f => ({ strokeColor: '#ffd400', strokeWeight: f.getProperty('_hover') ? 3 : 1.4, fillColor: '#ffd400', fillOpacity: f.getProperty('_hover') ? 0.25 : 0.06, clickable: true, zIndex: 1 }));
  parcelLayer.addListener('mouseover', e => e.feature.setProperty('_hover', true));
  parcelLayer.addListener('mouseout', e => e.feature.setProperty('_hover', false));
  parcelLayer.addListener('click', e => { if (ui.picking) { placePin(e.latLng.lat(), e.latLng.lng()); return } showParcel(e.feature, e.latLng) });
  parcelLayer.addListener('rightclick', e => newProp(e.latLng.lat(), e.latLng.lng()));
  gmap.addListener('idle', () => { if (!parcelsOn) return; clearTimeout(parcelTimer); parcelTimer = setTimeout(loadParcels, 350) });
}
function parcelNote(msg) { $('#mapNote').textContent = msg || 'Search above, click any business, or right-click the map to add a property' }
function clearParcels() { if (parcelLayer) parcelLayer.forEach(f => parcelLayer.remove(f)) }
async function loadParcels() {
  if (!parcelsOn || !gmap) return;
  if (gmap.getZoom() < PARCEL_ZOOM) { clearParcels(); parcelNote('Zoom in closer to see parcels'); return }
  const b = gmap.getBounds(); if (!b) return;
  const ne = b.getNorthEast(), sw = b.getSouthWest(), box = [sw.lat(), sw.lng(), ne.lat(), ne.lng()];
  const srcs = PARCEL_SRC.filter(s => box[0] < s.box[2] && box[2] > s.box[0] && box[1] < s.box[3] && box[3] > s.box[1]);
  if (!srcs.length) { clearParcels(); parcelNote('Parcels are available in Utah and Colorado so far'); return }
  const req = ++parcelReq; parcelNote('Loading parcels…');
  const got = [];
  for (const s of srcs) {
    const q = new URLSearchParams({ where: '1=1', geometry: [box[1], box[0], box[3], box[2]].join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: s.fields, outSR: '4326', returnGeometry: 'true', f: 'geojson', resultRecordCount: String(s.max) });
    let ok = false;
    for (const u of [s.url, s.fallback].filter(Boolean)) {
      try {
        const r = await fetch(u + '/query?' + q); const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'query failed');
        (j.features || []).forEach(f => { f.properties = { ...(f.properties || {}), _src: s.st }; got.push(f) });
        ok = true; break;
      } catch (e) { console.warn(s.label, u, e) }
    }
    if (!ok && req === parcelReq) parcelNote('Couldn\u2019t load ' + s.label + ' right now');
  }
  if (req !== parcelReq) return;
  clearParcels(); parcelLayer.addGeoJson({ type: 'FeatureCollection', features: got });
  parcelNote(got.length ? got.length + ' parcels · click one for county records' : 'No parcel data here (this county may not share it)');
}
const pv = (f, k) => { const v = f.getProperty(k); return v == null || v === '' || v === 0 && /YR|CNT/.test(k) ? '' : v };
const usd = v => { const n = num(v); return n == null || n === 0 ? '' : '$' + Math.round(n).toLocaleString() };
function parcelFacts(f) {
  const st = f.getProperty('_src');
  if (st === 'UT') {
    const yr = pv(f, 'BUILT_YR'), eff = pv(f, 'EFFBUILT_YR');
    return { st, id: pv(f, 'PARCEL_ID'), county: pv(f, 'COUNTY_NAME') || pv(f, 'County'), address: pv(f, 'PARCEL_ADD'), city: pv(f, 'PARCEL_CITY'), acres: num(pv(f, 'PARCEL_ACRES')), sf: num(pv(f, 'BLDG_SQFT')), yearBuilt: yr, value: num(pv(f, 'TOTAL_MKT_VALUE')),
      rows: [['Property class', pv(f, 'PROP_CLASS')], ['Year built', yr + (eff && eff !== yr ? ' (effective ' + eff + ')' : '')], ['Building SF', pv(f, 'BLDG_SQFT') ? Number(pv(f, 'BLDG_SQFT')).toLocaleString() : ''], ['Floors', pv(f, 'FLOORS_CNT')], ['Housing units', pv(f, 'HOUSE_CNT')], ['Construction', pv(f, 'CONST_MATERIAL')], ['Acres', pv(f, 'PARCEL_ACRES') ? Number(pv(f, 'PARCEL_ACRES')).toFixed(2) : ''], ['Market value', usd(pv(f, 'TOTAL_MKT_VALUE'))], ['Land value', usd(pv(f, 'LAND_MKT_VALUE'))], ['Parcel ID', pv(f, 'PARCEL_ID')]],
      flags: [] };
  }
  const own = [pv(f, 'owner'), pv(f, 'owner2')].filter(Boolean).join(' & '), ownSt = String(pv(f, 'ownAddStt') || '').toUpperCase(), ownCity = String(pv(f, 'ownAddCty') || ''), siteCity = String(pv(f, 'sitAddCty') || '');
  const flags = [];
  if (ownSt && !/^(CO|COLORADO)$/.test(ownSt)) flags.push('Out-of-state owner');
  else if (ownCity && siteCity && ownCity.toLowerCase() !== siteCity.toLowerCase()) flags.push('Owner lives elsewhere');
  const mail = [pv(f, 'ownerAdd'), [ownCity, [ownSt, pv(f, 'ownAddZip')].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');
  return { st, id: pv(f, 'parcel_id'), county: pv(f, 'countyName'), address: pv(f, 'situsAdd'), city: siteCity, zip: pv(f, 'sitAddZip'), acres: num(pv(f, 'landAcres')), value: num(pv(f, 'apprValTot')), owner: own, ownerMail: mail, lastSale: [pv(f, 'saleDate'), usd(pv(f, 'salePrice'))].filter(Boolean).join(' · '),
    rows: [['Owner', own], ['Owner mailing', mail], ['Land use', pv(f, 'landUseDsc')], ['Zoning', [pv(f, 'zoningCode'), pv(f, 'zoningDesc')].filter(Boolean).join(' · ')], ['Acres', pv(f, 'landAcres') ? Number(pv(f, 'landAcres')).toFixed(2) : ''], ['Last sale', [pv(f, 'saleDate'), usd(pv(f, 'salePrice'))].filter(Boolean).join(' · ')], ['Appraised value', usd(pv(f, 'apprValTot'))], ['Assessed value', usd(pv(f, 'asedValTot'))], ['Parcel ID', pv(f, 'parcel_id')]],
    flags };
}
function showParcel(f, latLng) {
  const x = parcelFacts(f), lat = latLng.lat(), lng = latLng.lng();
  const el = document.createElement('div'); el.className = 'iw'; el.style.maxWidth = '300px';
  const b = document.createElement('b'); b.textContent = x.address || 'Parcel ' + (x.id || ''); el.appendChild(b);
  const sm = document.createElement('small'); sm.textContent = [x.city, x.county ? x.county + ' County' : '', x.st].filter(Boolean).join(', '); el.appendChild(sm);
  if (x.flags.length) { const fl = document.createElement('div'); fl.textContent = x.flags.join(' · '); Object.assign(fl.style, { background: '#ffe600', color: '#111', padding: '2px 6px', fontSize: '13px', fontWeight: '600', margin: '0 0 6px', display: 'inline-block' }); el.appendChild(fl) }
  const dl = document.createElement('div'); Object.assign(dl.style, { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px', fontSize: '13.5px', margin: '0 0 8px' });
  for (const [k, v] of x.rows) { if (!v) continue; const a = document.createElement('span'); a.textContent = k; a.style.color = '#666'; const c = document.createElement('span'); c.textContent = v; c.style.overflowWrap = 'anywhere'; dl.append(a, c) }
  el.appendChild(dl);
  const dupe = nearDupe(lat, lng);
  const btn = document.createElement('button'); btn.type = 'button';
  if (dupe) { btn.textContent = 'Open ' + dupe.name; btn.onclick = () => { infoWin.close(); openProp(dupe.id, true) } }
  else btn.textContent = 'Add to Deal map', btn.onclick = () => {
    infoWin.close();
    const tags = [...x.flags]; if (x.yearBuilt && +x.yearBuilt < 1990) tags.push('Built before 1990');
    ui.draft = { stage: 'Lead', name: x.address || 'Parcel ' + x.id, address: x.address || '', city: x.city || '', state: x.st, zip: x.zip || '', county: String(x.county || '').replace(/ County$/i, ''), lat, lng, acres: x.acres, sf: x.sf || null, tags, source: x.st === 'UT' ? 'Utah parcel records' : 'Colorado parcel records',
      parcel: { id: x.id || '', yearBuilt: x.yearBuilt || '', value: x.value, lastSale: x.lastSale || '', owner: x.owner || '', ownerMail: x.ownerMail || '', asOf: today() } };
    ui.tab = 'props'; go('pform'); showTmp(lat, lng);
  };
  el.appendChild(btn);
  infoWin.setContent(withClose(el)); infoWin.setPosition(latLng); infoWin.open({ map: gmap });
}

/* place search on the map */
async function setupSearch() {
  const box = $('#placeSearch');
  try {
    const places = await google.maps.importLibrary('places');
    if (!places.PlaceAutocompleteElement) throw 0;
    const ac = new places.PlaceAutocompleteElement({});
    ac.setAttribute('placeholder', 'Search Google Maps');
    box.appendChild(ac);
    const handle = async place => {
      await place.fetchFields({ fields: ['displayName', 'formattedAddress', 'location', 'addressComponents', 'nationalPhoneNumber', 'websiteURI', 'types', 'googleMapsURI'] });
      showFound(place);
    };
    ac.addEventListener('gmp-select', e => { if (e.placePrediction) handle(e.placePrediction.toPlace()) });
    ac.addEventListener('gmp-placeselect', e => { if (e.place) handle(e.place) });
  } catch (e) {
    box.innerHTML = '<input type="search" placeholder="Place search unavailable (enable Places API (New))" disabled style="background:#fff;color:#555">';
  }
}
function comps(list) {
  const get = (t, short) => { const c = (list || []).find(x => (x.types || []).includes(t)); return c ? (short ? (c.shortText || c.short_name) : (c.longText || c.long_name)) : '' };
  const street = [get('street_number'), get('route')].filter(Boolean).join(' ');
  return { address: street, city: get('locality') || get('postal_town') || get('sublocality') || get('administrative_area_level_3'), state: get('administrative_area_level_1', true), zip: get('postal_code'), county: get('administrative_area_level_2').replace(/ County$/, '') };
}
function showFound(place, noZoom) {
  const loc = place.location; if (!loc) return;
  const lat = typeof loc.lat === 'function' ? loc.lat() : loc.lat, lng = typeof loc.lng === 'function' ? loc.lng() : loc.lng;
  const c = comps(place.addressComponents);
  const name = place.displayName || c.address || place.formattedAddress || 'New property';
  const isAddr = (place.types || []).some(t => /street_address|premise|subpremise|route|geocode/.test(t)) && !(place.types || []).includes('establishment');
  const pre = { name: isAddr ? (c.address || name) : name, address: c.address || (place.formattedAddress || '').split(',')[0], city: c.city, state: c.state, zip: c.zip, county: c.county, lat, lng, phone: place.nationalPhoneNumber || '', website: place.websiteURI || '', source: 'Google Maps search' };
  if (!noZoom) { gmap.panTo({ lat, lng }); if (gmap.getZoom() < 15) gmap.setZoom(16) }
  if (searchMarker) searchMarker.map = null;
  searchMarker = new Marker({ map: gmap, position: { lat, lng }, content: pinEl('#ffffff', false, '★'), zIndex: 2000, gmpClickable: true });
  const dupe = nearDupe(lat, lng);
  const el = document.createElement('div'); el.className = 'iw';
  const b = document.createElement('b'); b.textContent = name; el.appendChild(b);
  const sm = document.createElement('small'); sm.textContent = place.formattedAddress || ''; el.appendChild(sm);
  const btn = document.createElement('button'); btn.type = 'button';
  if (dupe) { btn.textContent = 'Open ' + dupe.name; btn.onclick = () => { infoWin.close(); clearFound(); openProp(dupe.id, true) } }
  else { btn.textContent = 'Add to Deal map'; btn.onclick = () => { infoWin.close(); clearFound(); ui.draft = { stage: 'Lead', ...pre }; ui.tab = 'props'; go('pform'); showTmp(lat, lng) } }
  el.appendChild(btn);
  if (dupe) { const n = document.createElement('small'); n.style.margin = '8px 0 0'; n.textContent = 'Already on your map.'; el.appendChild(n) }
  infoWin.setContent(withClose(el)); infoWin.open({ map: gmap, anchor: searchMarker });
  searchMarker.addListener('click', () => infoWin.open({ map: gmap, anchor: searchMarker }));
}
// Every map popup gets a close (✕) button in its top-right corner.
function withClose(el) {
  const wrap = document.createElement('div'); wrap.style.position = 'relative'; wrap.style.paddingTop = '6px';
  const x = document.createElement('button'); x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', 'Close');
  Object.assign(x.style, { position: 'absolute', top: '-4px', right: '-6px', width: '36px', height: '36px', minHeight: '36px', padding: '0', border: '0', background: 'transparent', color: '#111', font: '700 20px/1 "Hanken Grotesk",sans-serif', cursor: 'pointer' });
  x.onclick = () => infoWin.close();
  el.style.paddingRight = '28px';
  wrap.append(el, x); return wrap;
}
function clearFound() { if (searchMarker) { searchMarker.map = null; searchMarker = null } }

/* ---------- filters & lists ---------- */
function filtered() {
  const f = ui.f, q = f.q.trim().toLowerCase();
  return [...P.values()].filter(p => {
    if (f.stage && p.stage !== f.stage) return false;
    if (f.type && p.type !== f.type) return false;
    if (f.tag && !(p.tags || []).includes(f.tag)) return false;
    if (f.due && !isDue(p)) return false;
    if (q) { const hay = [p.name, p.address, p.city, p.state, p.county, p.zip, p.type, (p.tags || []).join(' '), ...(p.contactIds || []).map(i => (C.get(i)?.name || '') + ' ' + (C.get(i)?.company || ''))].join(' ').toLowerCase(); if (!hay.includes(q)) return false }
    return true
  })
}
function sorted(list) { const s = ui.sort; if (s === 'score') { const m = new Map(list.map(p => [p.id, scoreOf(p, false).score])); return list.sort((a, b) => m.get(b.id) - m.get(a.id)) } return list.sort((a, b) => s === 'name' ? (a.name || '').localeCompare(b.name || '') : s === 'follow' ? (a.followUp || '9999').localeCompare(b.followUp || '9999') : s === 'stage' ? STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) : (b.updatedAt || '').localeCompare(a.updatedAt || '')) }
function renderPipe() {
  const counts = {}; for (const p of P.values()) counts[p.stage] = (counts[p.stage] || 0) + 1;
  $('#pipe').innerHTML = STAGES.map(s => '<button type="button" data-s="' + esc(s) + '" style="--c:' + SC[s] + '" class="' + (ui.f.stage === s ? 'on' : '') + '" aria-pressed="' + (ui.f.stage === s) + '"><b>' + (counts[s] || 0) + '</b><span>' + esc(SG[s]) + ' · ' + esc(s) + '</span></button>').join('');
}
$('#pipe').onclick = e => { const b = e.target.closest('button'); if (!b) return; ui.f.stage = ui.f.stage === b.dataset.s ? '' : b.dataset.s; ui.view = 'list'; ui.tab = 'props'; refresh(); renderPanel(true) };
function renderFilters() {
  const types = [...new Set([...P.values()].map(p => p.type).filter(Boolean))].sort(), tags = [...new Set([...P.values()].flatMap(p => p.tags || []))].sort();
  const fill = (sel, first, arr, key) => { if (ui.f[key] && !arr.includes(ui.f[key])) ui.f[key] = ''; sel.innerHTML = '<option value="">' + first + '</option>' + arr.map(t => '<option' + (t === ui.f[key] ? ' selected' : '') + '>' + esc(t) + '</option>').join('') };
  fill($('#fType'), 'All types', types, 'type'); fill($('#fTag'), 'All tags', tags, 'tag');
}
function renderSum() {
  if (!loaded.properties) return;
  const all = P.size, due = [...P.values()].filter(isDue).length, nop = [...P.values()].filter(p => !hasPin(p)).length;
  $('#sum').textContent = all ? all + ' propert' + (all === 1 ? 'y' : 'ies') + ' · ' + C.size + ' contact' + (C.size === 1 ? '' : 's') + (due ? ' · ' + due + ' follow-up' + (due === 1 ? '' : 's') + ' due' : '') + (nop ? ' · ' + nop + ' without a pin' : '') : 'Add a property, search the map, or import a CSV to start.';
}

const body = $('#pbody');
function renderPanel(force) {
  const a = document.activeElement;
  if (!force && ['pform', 'cform', 'import', 'letters', 'loi', 'form', 'osettings', 'buybox'].includes(ui.view)) return;
  if (!force && a && body.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { pending = true; return }
  pending = false;
  $('#tProps').classList.toggle('on', ui.tab === 'props'); $('#tCons').classList.toggle('on', ui.tab === 'contacts'); $('#tOut').classList.toggle('on', ui.tab === 'outreach'); $('#tPros').classList.toggle('on', ui.tab === 'prospects');
  const v = ui.view;
  body.innerHTML = v === 'prop' ? propHTML() : v === 'contact' ? contactHTML() : v === 'pform' ? pformHTML() : v === 'cform' ? cformHTML() : v === 'import' ? importHTML() : v === 'letters' ? lettersHTML() : v === 'loi' ? loiHTML() : v === 'form' ? formHTML() : v === 'osettings' ? osettingsHTML() : v === 'buybox' ? buyboxHTML() : ui.tab === 'prospects' ? prosHTML() : ui.tab === 'contacts' ? clistHTML() : ui.tab === 'outreach' ? outHTML() : plistHTML();
  if (v === 'pform') wirePform();
}
body.addEventListener('focusout', () => setTimeout(() => { if (pending && !(body.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) renderPanel() }, 0));

function plistHTML() {
  if (!loaded.properties) return '<p class="hint">Loading…</p>';
  if (!P.size) return '<div class="empty"><h2>No properties yet</h2><p>Search Google Maps above the map and click "Add to Deal map", right-click anywhere on the map, or import a CSV.</p><div class="acts"><button class="pri" type="button" data-act="add">Add property</button><button type="button" data-act="import">Import CSV</button></div></div>';
  const list = sorted(filtered());
  const head = '<div class="listhead"><span>' + list.length + ' of ' + P.size + ' shown</span><select id="sort" aria-label="Sort">' + [['score', 'Deal score'], ['updated', 'Recently updated'], ['name', 'Name'], ['stage', 'Stage'], ['follow', 'Follow-up date']].map(([k, t]) => '<option value="' + k + '"' + (ui.sort === k ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>';
  if (!list.length) return head + '<p class="hint">Nothing matches these filters.</p>';
  return head + list.slice(0, 500).map(p => '<button class="row" type="button" data-p="' + esc(p.id) + '" style="--c:' + (SC[p.stage] || SC.Lead) + '"><span class="dot"></span><span><b>' + esc(p.name) + '</b><small>' + esc([p.city, p.state].filter(Boolean).join(', ') || p.address || '') + (p.type ? ' · ' + esc(p.type) : '') + '</small></span><span class="r">' + scBadge(scoreOf(p, false).score) + ' ' + esc(p.stage) + (p.followUp ? '<br><span class="' + (isDue(p) ? 'due' : '') + '">Follow up ' + esc(fmtDate(p.followUp)) + '</span>' : '') + (hasPin(p) ? '' : '<br><span class="nopin">No pin</span>') + '</span></button>').join('') + (list.length > 500 ? '<p class="hint">Showing the first 500. Narrow with search or filters.</p>' : '');
}
function clistHTML() {
  if (!loaded.contacts) return '<p class="hint">Loading…</p>';
  if (!C.size) return '<div class="empty"><h2>No contacts yet</h2><p>Owners, brokers and anyone else tied to a deal. Link them to properties to keep their calls in one place.</p><div class="acts"><button class="pri" type="button" data-act="contact">Add contact</button></div></div>';
  const q = ui.f.q.trim().toLowerCase();
  const list = [...C.values()].filter(c => !q || [c.name, c.company, c.phone, c.email, c.role, (c.tags || []).join(' ')].join(' ').toLowerCase().includes(q)).sort((a, b) => (a.name || a.company || '').localeCompare(b.name || b.company || ''));
  return '<div class="listhead"><span>' + list.length + ' contact' + (list.length === 1 ? '' : 's') + '</span></div>' + list.map(c => { const n = propsOf(c.id).length; return '<button class="row" type="button" data-c="' + esc(c.id) + '" style="--c:var(--ink)"><span class="dot"></span><span><b>' + esc(c.name || c.company || 'Unnamed') + '</b><small>' + esc([c.name ? c.company : '', c.role, c.phone].filter(Boolean).join(' · ')) + '</small></span><span class="r">' + n + ' propert' + (n === 1 ? 'y' : 'ies') + '</span></button>' }).join('');
}
const propsOf = cid => [...P.values()].filter(p => (p.contactIds || []).includes(cid));
const notesOf = (k, id) => [...N.values()].filter(n => n[k] === id).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
function notesHTML(list) { return list.length ? list.map(n => '<div class="note"><div class="m"><span><b>' + esc(n.kind || 'Note') + '</b> · ' + esc(fmtStamp(n.at)) + '</span><button class="lnk" type="button" data-delnote="' + esc(n.id) + '">Delete</button></div><p>' + esc(n.text) + '</p></div>').join('') : '<p class="hint">No activity logged yet.</p>' }
function noteForm(withFollow) { return '<div class="nf"><label>Type<select id="nKind">' + KINDS.map(k => '<option>' + k + '</option>').join('') + '</select></label>' + (withFollow ? '<label>Next follow-up<input type="date" id="nFollow"></label>' : '<span></span>') + '<label class="full">What happened<textarea id="nText" placeholder="Talked to owner, open to selling next year…"></textarea></label><div class="full"><button class="pri" type="button" data-act="savenote">Log it</button></div></div>' }

function propHTML() {
  const p = P.get(ui.sel); if (!p) return '<p class="hint">This property was deleted.</p><button type="button" data-act="back">Back to list</button>';
  const web = https(p.website), addr = [p.address, [p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');
  const gm = gmUrl(p) || (addr ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(addr) : null), sv = svUrl(p);
  const links = [gm ? '<a href="' + esc(gm) + '" target="_blank" rel="noopener">Google Maps</a>' : '', sv ? '<a href="' + esc(sv) + '" target="_blank" rel="noopener">Street View</a>' : ''].filter(Boolean).join(' · ');
  const kv = [['Type', esc(p.type)], ['County', esc(p.county ? p.county + (p.state ? ', ' + p.state : '') : '')], ['Phone', esc(p.phone)], ['Website', web ? '<a href="' + esc(web) + '" target="_blank" rel="noopener">' + esc(p.website) + '</a>' : esc(p.website)], ['Units', p.units != null ? esc(p.units) : ''], ['Acres', p.acres != null ? esc(p.acres) : ''], ['Building SF', p.sf != null ? esc(Number(p.sf).toLocaleString()) : ''], ['Price', esc(money(p.price))], ['Follow-up', p.followUp ? '<span class="' + (isDue(p) ? 'due' : '') + '">' + esc(fmtDate(p.followUp)) + '</span>' : ''], ['Parcel ID', esc(p.parcel && p.parcel.id)], ['Year built', esc(p.parcel && p.parcel.yearBuilt)], ['County value', esc(p.parcel && p.parcel.value ? money(p.parcel.value) : '')], ['Last sale', esc(p.parcel && p.parcel.lastSale)], ['Source', esc(p.source)], ['Tags', (p.tags || []).length ? '<span class="tags">' + p.tags.map(t => '<span>' + esc(t) + '</span>').join('') + '</span>' : ''], ['Open in', links]].filter(x => x[1]);
  const linked = (p.contactIds || []).map(i => C.get(i)).filter(Boolean);
  const others = [...C.values()].filter(c => !(p.contactIds || []).includes(c.id)).sort((a, b) => (a.name || a.company || '').localeCompare(b.name || b.company || ''));
  return '<button class="lnk back" type="button" data-act="back">← All properties</button>' +
    '<div class="dh"><div><h2>' + esc(p.name) + '</h2><div class="addr">' + esc(addr || 'No address') + (hasPin(p) ? '' : ' · <span class="nopin">No pin</span>') + '</div></div><button type="button" data-act="editp">Edit</button></div>' +
    '<div class="stagesel" style="--c:' + (SC[p.stage] || SC.Lead) + '"><label>Stage<select id="qStage">' + STAGES.map(s => '<option' + (s === p.stage ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></label></div>' +
    '<dl class="kv">' + kv.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('') + '</dl>' +
    scoreHTML(p) +
    '<h3>Contacts</h3>' + (linked.length ? linked.map(c => '<div class="cl"><span><button class="lnk" type="button" data-c="' + esc(c.id) + '" style="padding:0;min-height:0;font-weight:600">' + esc(c.name || c.company) + '</button><small>' + esc([c.role, c.phone, c.email].filter(Boolean).join(' · ')) + '</small></span><button class="lnk" type="button" data-unlink="' + esc(c.id) + '">Unlink</button></div>').join('') : '<p class="hint">No contacts linked.</p>') +
    '<div class="inl">' + (others.length ? '<select id="linkSel" aria-label="Contact to link"><option value="">Link an existing contact…</option>' + others.map(c => '<option value="' + esc(c.id) + '">' + esc(c.name || c.company) + (c.name && c.company ? ' (' + esc(c.company) + ')' : '') + '</option>').join('') + '</select><button type="button" data-act="link">Link</button>' : '') + '<button type="button" data-act="newcon">New contact</button></div>' +
    outreachSectionHTML(p) +
    '<h3>Activity</h3>' + noteForm(true) + notesHTML(notesOf('pid', p.id)) +
    '<h3>Remove</h3><button class="danger" type="button" data-act="delp">Delete this property</button>';
}
function contactHTML() {
  const c = C.get(ui.selC); if (!c) return '<p class="hint">This contact was deleted.</p><button type="button" data-act="back">Back</button>';
  const props = propsOf(c.id);
  const kv = [['Company', esc(c.company)], ['Role', esc(c.role)], ['Phone', esc(c.phone)], ['Email', esc(c.email)], ['Address', esc(c.address)], ['Tags', (c.tags || []).length ? '<span class="tags">' + c.tags.map(t => '<span>' + esc(t) + '</span>').join('') + '</span>' : '']].filter(x => x[1]);
  return '<button class="lnk back" type="button" data-act="back">← ' + (ui.from ? 'Back to property' : 'All contacts') + '</button>' +
    '<div class="dh"><div><h2>' + esc(c.name || c.company || 'Unnamed') + '</h2></div><button type="button" data-act="editc">Edit</button></div>' +
    '<dl class="kv">' + kv.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('') + '</dl>' +
    '<h3>Properties</h3>' + (props.length ? props.map(p => '<button class="row" type="button" data-p="' + esc(p.id) + '" style="--c:' + (SC[p.stage] || SC.Lead) + '"><span class="dot"></span><span><b>' + esc(p.name) + '</b><small>' + esc([p.city, p.state].filter(Boolean).join(', ')) + '</small></span><span class="r">' + esc(p.stage) + '</span></button>').join('') : '<p class="hint">Not linked to any property. Open a property and use Link.</p>') +
    '<h3>Activity</h3>' + noteForm(false) + notesHTML(notesOf('cid', c.id)) +
    '<h3>Remove</h3><button class="danger" type="button" data-act="delc">Delete this contact</button>';
}

/* ---------- forms ---------- */
const F = (id, label, val, type, x) => '<label' + (x && x.full ? ' class="full"' : '') + '>' + label + '<input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val ?? '') + '"' + (x && x.list ? ' list="' + x.list + '"' : '') + (x && x.ph ? ' placeholder="' + esc(x.ph) + '"' : '') + (type === 'number' ? ' step="any" inputmode="decimal"' : '') + '></label>';
function pformHTML() {
  const p = ui.draft || {};
  return '<div class="form"><h2>' + (p.id ? 'Edit property' : 'New property') + '</h2><div class="grid2">' +
    F('fName', 'Name', p.name, 'text', { full: 1, ph: 'Valley Self Storage' }) +
    '<label>Stage<select id="fStage">' + STAGES.map(s => '<option' + (s === (p.stage || 'Lead') ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></label>' +
    F('fTypeIn', 'Property type', p.type, 'text', { list: 'typeList', ph: 'Self Storage' }) +
    '<datalist id="typeList">' + [...new Set([...TYPES, ...[...P.values()].map(x => x.type).filter(Boolean)])].map(t => '<option value="' + esc(t) + '">').join('') + '</datalist>' +
    F('fAddr', 'Street address', p.address, 'text', { full: 1 }) + F('fCity', 'City', p.city) + F('fState', 'State', p.state) + F('fZip', 'ZIP', p.zip) + F('fCounty', 'County', p.county) +
    '<div class="full" style="border-top:1px solid var(--line);padding-top:10px;margin-top:4px"><b style="font-size:15px">Pin location</b><p class="hint">Pick it on the map, or paste a Google Maps link or "lat, lng". Empty address fields fill in from the pin.</p></div>' +
    F('fLat', 'Latitude', p.lat, 'number') + F('fLng', 'Longitude', p.lng, 'number') +
    F('fPaste', 'Paste Google Maps link or coordinates', '', 'text', { full: 1, ph: '41.6816, -111.823' }) +
    '<div class="full inl" style="margin-top:0"><button type="button" id="bPick">Pick on map</button></div><div class="full" id="dupe"></div>' +
    F('fPhone', 'Phone', p.phone, 'tel') + F('fWeb', 'Website', p.website, 'url') + F('fUnits', 'Units', p.units, 'number') + F('fAcres', 'Acres', p.acres, 'number') + F('fSf', 'Building SF', p.sf, 'number') + F('fPrice', 'Price ($)', p.price, 'number') + F('fFollow', 'Follow-up date', p.followUp, 'date') +
    '<div class="full"><b style="font-size:15px">Quick tags</b><div class="qtags" style="margin-top:6px">' + QUICK_TAGS.map(t => '<button type="button" data-qtag="' + esc(t) + '" class="' + ((p.tags || []).includes(t) ? 'on' : '') + '">' + esc(t) + '</button>').join('') + '</div></div>' +
    F('fTags', 'Tags (comma separated)', (p.tags || []).join(', '), 'text', { full: 1, ph: 'Cache Valley, off-market' }) + F('fSource', 'Source', p.source, 'text', { full: 1, ph: 'Drive-by, broker, scan…' }) +
    (!p.id ? '<div class="full" style="border-top:1px solid var(--line);padding-top:10px;margin-top:4px"><b style="font-size:15px">Owner (optional)</b><p class="hint">' + (p.parcel && p.parcel.id && p.state === 'UT' ? 'Utah records don\u2019t include owners. <button class="lnk" type="button" data-act="countyrec" style="padding:0;min-height:0">Open the county record</button> (copies the parcel ID), then fill these in.' : 'Saved as a contact linked to this property, ready for letters.') + '</p></div>' +
      F('fOwnName', 'Owner name', p.parcel && p.parcel.owner || '', 'text', { ph: 'Jane Smith or Smith Family Trust' }) + F('fOwnAddr', 'Owner mailing address', p.parcel && p.parcel.ownerMail || '', 'text', { ph: '55 Oak Ave, Sandy, UT 84070' }) : '') +
    '</div><div class="acts"><button class="pri" type="button" data-act="savep">Save property</button><button type="button" data-act="cancel">Cancel</button></div></div>';
}
function wirePform() {
  const chk = () => { const la = num($('#fLat').value), ln = num($('#fLng').value), d = $('#dupe'); if (la == null || ln == null) { d.innerHTML = ''; showTmp(null); return } showTmp(la, ln); const x = nearDupe(la, ln, ui.draft && ui.draft.id); d.innerHTML = x ? '<div class="warn">Within 60 m of ' + esc(x.name) + '. Check it isn\u2019t the same property.</div>' : '' };
  $('#fLat').addEventListener('input', chk); $('#fLng').addEventListener('input', chk);
  $('#fPaste').addEventListener('input', e => { const v = e.target.value; const m = v.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || v.match(/[?&]q(?:uery)?=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) || v.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || v.match(/^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/); if (m) placePin(+m[1], +m[2], true) });
  $('#bPick').onclick = () => { ui.picking = true; status('Click the map where the property is. Press Esc to cancel.', 'pick'); if (innerWidth <= 860) $('#mapWrap').scrollIntoView({ behavior: 'smooth' }) };
  chk();
}
function showTmp(la, ln) {
  if (tmpPin) { tmpPin.map = null; tmpPin = null }
  if (la == null || !gmap || !Marker) return;
  tmpPin = new Marker({ map: gmap, position: { lat: la, lng: ln }, content: pinEl('#ffffff', true, '+'), zIndex: 3000 });
}
function placePin(la, ln, fromPaste) {
  ui.picking = false; status('');
  if (ui.view !== 'pform') return;
  $('#fLat').value = la.toFixed(6); $('#fLng').value = ln.toFixed(6);
  $('#fLat').dispatchEvent(new Event('input'));
  if (geocoder) geocoder.geocode({ location: { lat: la, lng: ln } }).then(r => {
    const res = (r.results || [])[0]; if (!res || ui.view !== 'pform') return;
    const c = comps(res.address_components);
    [['fAddr', c.address], ['fCity', c.city], ['fState', c.state], ['fZip', c.zip], ['fCounty', c.county]].forEach(([id, v]) => { const el = $('#' + id); if (el && !el.value && v) el.value = v });
    if ($('#fName') && !$('#fName').value && c.address) $('#fName').value = c.address;
  }).catch(() => { });
  if (fromPaste && gmap) { gmap.panTo({ lat: la, lng: ln }); if (gmap.getZoom() < 15) gmap.setZoom(16) }
  else if (innerWidth <= 860) $('#panel').scrollIntoView({ behavior: 'smooth' });
}
addEventListener('keydown', e => { if (e.key === 'Escape') { if (ui.picking) { ui.picking = false; status('') } else if (infoWin) infoWin.close() } });

function cformHTML() {
  const c = ui.draft || {};
  return '<div class="form"><h2>' + (c.id ? 'Edit contact' : 'New contact') + '</h2>' + (ui.linkTo && P.get(ui.linkTo) ? '<p class="hint" style="margin:-8px 0 12px">Will be linked to ' + esc(P.get(ui.linkTo).name) + '.</p>' : '') + '<div class="grid2">' +
    F('cName', 'Name', c.name, 'text', { ph: 'Jane Smith' }) + F('cCo', 'Company', c.company, 'text', { ph: 'Smith Family LLC' }) +
    '<label>Role<select id="cRole">' + ROLES.map(r => '<option' + (r === (c.role || 'Owner') ? ' selected' : '') + '>' + r + '</option>').join('') + '</select></label>' + F('cPhone', 'Phone', c.phone, 'tel') +
    F('cEmail', 'Email', c.email, 'email', { full: 1 }) + F('cAddr', 'Mailing address', c.address, 'text', { full: 1 }) + F('cTags', 'Tags (comma separated)', (c.tags || []).join(', '), 'text', { full: 1 }) +
    '</div><div class="acts"><button class="pri" type="button" data-act="savec">Save contact</button><button type="button" data-act="cancel">Cancel</button></div></div>';
}

/* ---------- navigation ---------- */
function refresh() { renderPipe(); renderFilters(); renderSum(); renderPins(); renderPanel() }
function go(view) { ui.view = view; renderPanel(true); body.scrollTop = 0 }
function openProp(id, fly) { ui.sel = id; ui.tab = 'props'; ui.from = null; renderPins(); go('prop'); const p = P.get(id); if (fly !== false && p && hasPin(p) && gmap) { gmap.panTo({ lat: p.lat, lng: p.lng }); if (gmap.getZoom() < 14) gmap.setZoom(15) } if (innerWidth <= 860 && fly === false) $('#panel').scrollIntoView({ behavior: 'smooth' }) }
function openContact(id) { ui.from = ui.view === 'prop' ? ui.sel : null; ui.selC = id; go('contact') }
function newProp(la, ln) { ui.draft = { stage: 'Lead' }; ui.tab = 'props'; go('pform'); if (la != null) placePin(la, ln) }
function cancelForm() {
  if (ui.view === 'letters') { if (ui.letterBack === 'prop') go('prop'); else { ui.tab = 'outreach'; go('list') } return }
  if (ui.view === 'loi' || ui.view === 'form') { go('prop'); return }
  if (ui.view === 'osettings') { ui.tab = 'outreach'; go('list'); return }
  if (ui.view === 'buybox') { go(ui.bbBack === 'prop' ? 'prop' : 'list'); return }
  showTmp(null); ui.picking = false; status(''); const d = ui.draft; ui.draft = null; ui.imp = null;
  if (ui.view === 'cform') { if (d && d.id) { ui.selC = d.id; go('contact') } else if (ui.linkTo) { ui.sel = ui.linkTo; ui.linkTo = null; go('prop') } else go('list') }
  else if (ui.view === 'pform' && d && d.id) { ui.sel = d.id; go('prop') } else go('list')
}
$('#tProps').onclick = () => { ui.tab = 'props'; go('list') };
$('#tCons').onclick = () => { ui.tab = 'contacts'; go('list') };
$('#tOut').onclick = () => { ui.tab = 'outreach'; go('list') };
$('#tPros').onclick = () => { ui.tab = 'prospects'; go('list') };
$('#bAdd').onclick = () => newProp();
$('#bContact').onclick = () => { ui.linkTo = null; ui.draft = { role: 'Owner' }; go('cform') };
$('#bImport').onclick = () => $('#file').click();
$('#q').addEventListener('input', e => { ui.f.q = e.target.value; renderPins(); if (ui.view === 'list') renderPanel(true) });
$('#fType').onchange = e => { ui.f.type = e.target.value; ui.view = 'list'; refresh(); renderPanel(true) };
$('#fTag').onchange = e => { ui.f.tag = e.target.value; ui.view = 'list'; refresh(); renderPanel(true) };
$('#fDue').onchange = e => { ui.f.due = e.target.checked; ui.view = 'list'; ui.tab = 'props'; refresh(); renderPanel(true) };

body.addEventListener('click', async e => {
  const t = e.target.closest('[data-p],[data-c],[data-pr],[data-qtag],[data-act],[data-unlink],[data-delnote]'); if (!t) return;
  if (t.dataset.pr) { const x = PR.get(t.dataset.pr); if (x && gmap) { if (!prospectsOn) { prospectsOn = true; renderProspects() } gmap.panTo({ lat: x.lat, lng: x.lng }); if (gmap.getZoom() < 16) gmap.setZoom(17); showProspect(x.id); if (innerWidth <= 860) $('#mapWrap').scrollIntoView({ behavior: 'smooth' }) } return }
  if (t.dataset.qtag) { const inp = $('#fTags'), tags = tagsOf(inp.value), q = t.dataset.qtag, i = tags.indexOf(q); i >= 0 ? tags.splice(i, 1) : tags.push(q); inp.value = tags.join(', '); t.classList.toggle('on', i < 0); return }
  if (t.dataset.p) { openProp(t.dataset.p, true); return }
  if (t.dataset.c) { openContact(t.dataset.c); return }
  if (t.dataset.delnote) { if (t.dataset.armed) { try { await del('notes', t.dataset.delnote) } catch (x) { fail(x) } } else { t.dataset.armed = 1; t.textContent = 'Confirm delete' } return }
  if (t.dataset.unlink) { const p = { ...P.get(ui.sel) }; p.contactIds = (p.contactIds || []).filter(i => i !== t.dataset.unlink); p.updatedAt = new Date().toISOString(); try { await put('properties', p) } catch (x) { fail(x) } return }
  const a = t.dataset.act;
  if (a === 'back') { if (ui.view === 'contact' && ui.from) { ui.sel = ui.from; ui.from = null; go('prop') } else go('list'); return }
  if (a === 'add') { newProp(); return }
  if (a === 'import' || a === 'pickfile') { $('#file').click(); return }
  if (a === 'contact') { ui.linkTo = null; ui.draft = { role: 'Owner' }; go('cform'); return }
  if (a === 'cancel') { cancelForm(); return }
  if (a === 'editp') { ui.draft = { ...P.get(ui.sel) }; go('pform'); return }
  if (a === 'editc') { ui.draft = { ...C.get(ui.selC) }; ui.linkTo = null; go('cform'); return }
  if (a === 'newcon') { ui.linkTo = ui.sel; ui.draft = { role: 'Owner' }; go('cform'); return }
  if (a === 'link') { const id = $('#linkSel').value; if (!id) return; const p = { ...P.get(ui.sel) }; p.contactIds = [...new Set([...(p.contactIds || []), id])]; p.updatedAt = new Date().toISOString(); try { await put('properties', p) } catch (x) { fail(x) } return }
  if (a === 'savenote') {
    const text = $('#nText').value.trim(), fu = $('#nFollow') ? $('#nFollow').value : ''; if (!text && !fu) return; t.disabled = true;
    try {
      const now = new Date().toISOString();
      if (text) await put('notes', { id: rid('n'), kind: $('#nKind').value, text, at: now, pid: ui.view === 'prop' ? ui.sel : null, cid: ui.view === 'contact' ? ui.selC : null });
      if (ui.view === 'prop') { const p = { ...P.get(ui.sel) }; if (fu) p.followUp = fu; p.updatedAt = now; await put('properties', p) }
      document.activeElement.blur(); renderPanel(true);
    } catch (x) { fail(x) } t.disabled = false; return
  }
  if (a === 'delp') { if (!t.dataset.armed) { t.dataset.armed = 1; t.textContent = 'Click again to delete for good'; return } const id = ui.sel; try { for (const n of notesOf('pid', id)) await del('notes', n.id); await del('properties', id); ui.sel = null; go('list') } catch (x) { fail(x) } return }
  if (a === 'delc') { if (!t.dataset.armed) { t.dataset.armed = 1; t.textContent = 'Click again to delete for good'; return } const id = ui.selC; try { for (const p of propsOf(id)) await put('properties', { ...p, contactIds: p.contactIds.filter(i => i !== id) }); for (const n of notesOf('cid', id)) await del('notes', n.id); await del('contacts', id); ui.selC = null; ui.tab = 'contacts'; go('list') } catch (x) { fail(x) } return }
  if (a === 'savep') {
    const d = ui.draft || {}; const name = $('#fName').value.trim(); if (!name) { status('Give the property a name.', 'err'); $('#fName').focus(); return }
    const now = new Date().toISOString();
    const p = { ...d, id: d.id || rid('p'), name, stage: $('#fStage').value, type: $('#fTypeIn').value.trim(), address: $('#fAddr').value.trim(), city: $('#fCity').value.trim(), state: $('#fState').value.trim().toUpperCase(), zip: $('#fZip').value.trim(), county: $('#fCounty').value.trim(), lat: num($('#fLat').value), lng: num($('#fLng').value), phone: $('#fPhone').value.trim(), website: $('#fWeb').value.trim(), units: num($('#fUnits').value), acres: num($('#fAcres').value), sf: num($('#fSf').value), price: num($('#fPrice').value), followUp: $('#fFollow').value, tags: tagsOf($('#fTags').value), source: $('#fSource').value.trim(), contactIds: d.contactIds || [], createdAt: d.createdAt || now, updatedAt: now };
    t.disabled = true;
    try {
      const ownName = $('#fOwnName') ? $('#fOwnName').value.trim() : '', ownAddr = $('#fOwnAddr') ? $('#fOwnAddr').value.trim() : '';
      if (!d.id && ownName && !(p.contactIds || []).length) { // new property: save the owner as a contact
        const key = ownName.toLowerCase(); let c = [...C.values()].find(x => (x.name || x.company || '').toLowerCase() === key);
        const company = /\b(llc|inc|trust|corp|company|lp|ltd|partners|properties|holdings|estate)\b/i.test(ownName);
        if (!c) { c = { id: rid('c'), name: company ? '' : ownName, company: company ? ownName : '', role: 'Owner', phone: '', email: '', address: ownAddr, tags: d.parcel ? ['From parcel records'] : [], createdAt: now, updatedAt: now }; await put('contacts', c) }
        else if (ownAddr && !c.address) { c = { ...c, address: ownAddr, updatedAt: now }; await put('contacts', c) }
        p.contactIds = [c.id];
      }
      await put('properties', p);
      if (!d.id && d.prospectId) await setDoc(doc(fdb, 'prospects', d.prospectId), { status: 'added', propertyId: p.id }, { merge: true });
      showTmp(null); ui.draft = null; flash('Saved ' + p.name + '.'); openProp(p.id, true)
    } catch (x) { fail(x); t.disabled = false } return
  }
  if (a === 'savec') {
    const d = ui.draft || {}; const name = $('#cName').value.trim(), co = $('#cCo').value.trim(); if (!name && !co) { status('Give the contact a name or company.', 'err'); return }
    const now = new Date().toISOString(); const c = { ...d, id: d.id || rid('c'), name, company: co, role: $('#cRole').value, phone: $('#cPhone').value.trim(), email: $('#cEmail').value.trim(), address: $('#cAddr').value.trim(), tags: tagsOf($('#cTags').value), createdAt: d.createdAt || now, updatedAt: now };
    t.disabled = true;
    try { await put('contacts', c); if (ui.linkTo && P.get(ui.linkTo)) { const p = { ...P.get(ui.linkTo) }; p.contactIds = [...new Set([...(p.contactIds || []), c.id])]; p.updatedAt = now; await put('properties', p); ui.sel = ui.linkTo; ui.linkTo = null; ui.draft = null; go('prop') } else { ui.draft = null; ui.selC = c.id; ui.tab = 'contacts'; go('contact') } } catch (x) { fail(x); t.disabled = false } return
  }
  if (a === 'doimport') { runImport(t); return }
  if (a === 'buybox') { ui.bbBack = ui.view; go('buybox'); return }
  if (a === 'bbhere') { if (gmap) { const c = gmap.getCenter(); BB = { ...BB, home: { lat: c.lat(), lng: c.lng() } }; const keep = { max: $('#bMax').value, miles: $('#bMiles').value, name: $('#bHome').value, min: $('#bMin').value, dots: $('#bDots').value }; renderPanel(true); $('#bMax').value = keep.max; $('#bMiles').value = keep.miles; $('#bHome').value = keep.name; $('#bMin').value = keep.min; $('#bDots').value = keep.dots } return }
  if (a === 'savebuybox') {
    const types = [...body.querySelectorAll('[data-bbt]')].filter(i => i.checked).map(i => i.dataset.bbt);
    const nb = { maxPrice: num($('#bMax').value) || 1000000, maxMiles: num($('#bMiles').value) || 60, minScore: Math.max(0, Math.min(100, num($('#bMin').value) ?? 60)), maxDots: Math.max(25, Math.min(2000, num($('#bDots').value) || 300)), types, homeName: $('#bHome').value.trim() || 'Home', home: bb().home, updatedAt: new Date().toISOString() };
    try { await setDoc(doc(fdb, 'settings', 'buybox'), nb); BB = nb; flash('Buy box saved. Scores updated.'); prospectKey = ''; renderProspects(); go(ui.bbBack === 'prop' ? 'prop' : 'list') } catch (x) { fail(x) } return
  }
  if (a === 'countyrec') { const p = ui.view === 'pform' ? ui.draft : P.get(ui.sel); if (p && p.parcel) openCounty(p.county, p.parcel.id); return }
  if (a === 'newowner') { ui.linkTo = ui.sel; ui.draft = { role: 'Owner' }; go('cform'); return }
  if (await outreachAction(a, t)) return;
});
body.addEventListener('change', async e => {
  if (e.target.id === 'sort') { ui.sort = e.target.value; renderPanel(true); return }
  if (e.target.id === 'qStage') { const p = { ...P.get(ui.sel) }; p.stage = e.target.value; p.updatedAt = new Date().toISOString(); e.target.blur(); try { await put('properties', p) } catch (x) { fail(x) } }
});

/* ---------- CSV import / export ---------- */
function parseCSV(t) {
  t = t.replace(/^\uFEFF/, ''); const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) { const c = t[i]; if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++ } else q = false } else f += c } else if (c === '"') q = true; else if (c === ',') { row.push(f); f = '' } else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = '' } else f += c }
  if (f !== '' || row.length) { row.push(f); rows.push(row) } return rows.filter(r => r.some(x => x.trim()))
}
const ALIAS = { name: ['name', 'propertyname', 'property', 'businessname', 'facilityname', 'title', 'displayname'], address: ['address', 'street', 'streetaddress', 'address1', 'propertyaddress', 'siteaddress'], full: ['fulladdress', 'formattedaddress'], city: ['city', 'locality', 'town'], state: ['state', 'st', 'province', 'region'], zip: ['zip', 'zipcode', 'postalcode', 'postal', 'zip5'], county: ['county'], lat: ['latitude', 'lat'], lng: ['longitude', 'lng', 'lon', 'long'], phone: ['phone', 'phonenumber', 'tel', 'telephone', 'businessphone'], website: ['website', 'url', 'websiteuri', 'web'], type: ['type', 'propertytype', 'assettype', 'usetype'], stage: ['stage', 'status', 'category', 'pipeline', 'dealstage'], tags: ['tags', 'tag', 'labels'], source: ['source', 'leadsource'], acres: ['acres', 'acreage', 'landacres', 'lotacres'], sf: ['sf', 'sqft', 'squarefeet', 'buildingsf', 'rentablesf', 'gba', 'nra', 'buildingsize'], price: ['price', 'askingprice', 'listprice', 'saleprice'], followUp: ['followup', 'followupdate', 'nextfollowup'], note: ['notes', 'note', 'comments', 'description', 'lastactivity'], maps: ['mapsurl', 'googlemaps', 'mapurl', 'googlemapsurl'], ext: ['placeid', 'externalid', 'extid', 'parcelid', 'apn'], owner: ['ownername', 'owner', 'contactname', 'contact'], ownerco: ['ownercompany', 'ownerentity', 'owningentity'], ownerphone: ['ownerphone', 'contactphone'], owneremail: ['owneremail', 'email', 'contactemail'], owneraddr: ['owneraddress', 'mailingaddress', 'owneraddr'] };
const LABEL = { name: 'Name', address: 'Street', full: 'Full address', city: 'City', state: 'State', zip: 'ZIP', county: 'County', lat: 'Latitude', lng: 'Longitude', phone: 'Phone', website: 'Website', type: 'Type', stage: 'Stage', tags: 'Tags', source: 'Source', acres: 'Acres', sf: 'Building SF', price: 'Price', followUp: 'Follow-up', note: 'Note', maps: 'Maps link', ext: 'Outside ID', owner: 'Owner name', ownerco: 'Owner company', ownerphone: 'Owner phone', owneremail: 'Owner email', owneraddr: 'Owner address' };
$('#file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const rows = parseCSV(await f.text()); if (rows.length < 2) { status('That file has no rows to import.', 'err'); return }
  const hdr = rows[0].map(h => h.toLowerCase().replace(/[^a-z0-9]/g, '')), map = {};
  for (const k in ALIAS) { const i = hdr.findIndex(h => ALIAS[k].includes(h)); if (i >= 0) map[k] = i }
  if (hdr.includes('company') && hdr.includes('role') && !hdr.includes('latitude')) { importContacts(rows); return } // a contacts export
  ui.imp = { file: f.name, head: rows[0], rows: rows.slice(1), map }; ui.tab = 'props'; ui.view = 'import'; analyze(); body.scrollTop = 0
});
function impRecords() {
  const { rows, map } = ui.imp, g = (r, k) => map[k] != null ? (r[map[k]] || '').trim() : '';
  return rows.map(r => { const o = {}; for (const k in map) o[k] = g(r, k); o.lat = num(o.lat); o.lng = num(o.lng); if (o.lat != null && (Math.abs(o.lat) > 90 || o.lng == null || Math.abs(o.lng) > 180)) { o.lat = o.lng = null } if (!o.address && o.full) o.address = o.full.split(',')[0]; if (!o.name) o.name = o.address || o.ownerco || o.owner || ''; return o }).filter(o => o.name)
}
function analyze() {
  const recs = impRecords(), ext = new Set([...P.values()].map(p => p.extId).filter(Boolean)), seen = []; let dup = 0, pins = 0;
  for (const o of recs) { o.skip = false; if (o.ext && ext.has(o.ext)) o.skip = 'same ID'; else if (o.lat != null) { pins++; const d = nearDupe(o.lat, o.lng); if (d) o.skip = 'near ' + d.name; else if (seen.some(s => dist(o.lat, o.lng, s[0], s[1]) <= 60)) o.skip = 'repeat in file'; seen.push([o.lat, o.lng]) } if (o.skip) dup++ }
  ui.imp.recs = recs; ui.imp.dup = dup; ui.imp.pins = pins; renderPanel(true)
}
function importHTML() {
  const m = ui.imp; if (!m) return ''; const recs = m.recs || [];
  const found = Object.keys(m.map), unused = m.head.filter((h, i) => !Object.values(m.map).includes(i));
  return '<div class="form"><h2>Import ' + esc(m.file) + '</h2>' +
    '<p style="margin:0 0 6px"><b style="font-size:24px">' + recs.length + '</b> properties found · ' + m.pins + ' with coordinates · ' + m.dup + (m.dup === 1 ? ' looks like a duplicate' : ' look like duplicates') + '</p>' +
    (m.map.name == null && m.map.address == null ? '<div class="warn">No name or address column found. Columns need headers like name, address, city, state, latitude, longitude.</div>' : '') +
    '<div class="map-list">' + found.map(k => '<span>' + esc(LABEL[k]) + '</span><span>' + esc(m.head[m.map[k]]) + '</span>').join('') + '</div>' +
    (unused.length ? '<p class="hint">Not imported: ' + esc(unused.join(', ')) + '</p>' : '') +
    '<div class="grid2" style="margin-top:12px"><label>Stage for new rows' + (m.map.stage != null ? ' (when the file\u2019s stage doesn\u2019t match)' : '') + '<select id="iStage">' + STAGES.map(s => '<option>' + s + '</option>').join('') + '</select></label>' +
    F('iType', 'Property type' + (m.map.type != null ? ' (when blank)' : ''), '', 'text', { list: 'typeList2', ph: 'Self Storage' }) + '<datalist id="typeList2">' + TYPES.map(t => '<option value="' + t + '">').join('') + '</datalist>' +
    F('iTags', 'Add tags to every row', '', 'text', { full: 1, ph: 'Scan Jan 2027' }) + F('iSource', 'Source', m.map.source != null ? '' : 'CSV import: ' + m.file, 'text', { full: 1 }) +
    '<label class="full" style="display:flex;gap:8px;align-items:center;color:var(--ink);font-size:15px"><input type="checkbox" id="iDedupe" checked style="width:18px;min-height:0;margin:0"> Skip duplicates (same ID, or within 60 m of a pin)</label></div>' +
    (recs.length ? '<div class="scroll"><table class="prev"><thead><tr><th>Name</th><th>City</th><th>State</th><th>Pin</th><th>Import?</th></tr></thead><tbody>' + recs.slice(0, 8).map(o => '<tr><td>' + esc(o.name) + '</td><td>' + esc(o.city) + '</td><td>' + esc(o.state) + '</td><td>' + (o.lat != null ? 'Yes' : 'No') + '</td><td>' + (o.skip ? 'Skip: ' + esc(o.skip) : 'Yes') + '</td></tr>').join('') + '</tbody></table></div>' + (recs.length > 8 ? '<p class="hint">…and ' + (recs.length - 8) + ' more.</p>' : '') : '') +
    '<div id="iProg" style="margin-top:12px"></div><div class="acts"><button class="pri" type="button" data-act="doimport"' + (recs.length ? '' : ' disabled') + '>Import</button><button type="button" data-act="cancel">Cancel</button><button type="button" class="lnk" data-act="pickfile">Choose another file</button></div></div>';
}
async function runImport(btn) {
  const m = ui.imp, dedupe = $('#iDedupe').checked, stage = $('#iStage').value, type = $('#iType').value.trim(), extra = tagsOf($('#iTags').value), src = $('#iSource').value.trim();
  const todo = m.recs.filter(o => !(dedupe && o.skip)); if (!todo.length) { flash('Nothing new to import.'); return }
  btn.disabled = true; const prog = $('#iProg'); prog.innerHTML = '<progress max="' + todo.length + '" value="0"></progress><p class="hint" id="iMsg">Starting…</p>';
  const cByPhone = new Map(), cByName = new Map(); for (const c of C.values()) { if (digits(c.phone).length === 10) cByPhone.set(digits(c.phone), c.id); if (c.name || c.company) cByName.set((c.name || c.company).toLowerCase(), c.id) }
  let n = 0, made = 0, cons = 0, stop = null;
  const one = async o => {
    try {
      const now = new Date().toISOString(); let cid = null;
      if (o.owner || o.ownerco || o.ownerphone || o.owneremail) {
        const ph = digits(o.ownerphone), key = (o.owner || o.ownerco || '').toLowerCase(); cid = (ph.length === 10 && cByPhone.get(ph)) || (key && cByName.get(key)) || null;
        if (!cid) { cid = rid('c'); if (ph.length === 10) cByPhone.set(ph, cid); if (key) cByName.set(key, cid); await put('contacts', { id: cid, name: o.owner || '', company: o.ownerco || '', role: 'Owner', phone: o.ownerphone || '', email: o.owneremail || '', address: o.owneraddr || '', tags: extra, createdAt: now, updatedAt: now }); cons++ }
      }
      const st = STAGES.find(s => s.toLowerCase() === (o.stage || '').toLowerCase()) || stage;
      const p = { id: rid('p'), name: o.name.slice(0, 200), stage: st, type: o.type || type, address: o.address || '', city: o.city || '', state: (o.state || '').toUpperCase().slice(0, 20), zip: o.zip || '', county: (o.county || '').replace(/ County$/i, ''), lat: o.lat, lng: o.lng, phone: o.phone || '', website: o.website || '', acres: num(o.acres), sf: num(o.sf), price: num(o.price), followUp: /^\d{4}-\d{2}-\d{2}$/.test(o.followUp || '') ? o.followUp : '', tags: [...new Set([...tagsOf(o.tags), ...extra])], source: o.source || src, extId: o.ext || '', contactIds: cid ? [cid] : [], createdAt: now, updatedAt: now };
      await put('properties', p); made++;
      const nt = [o.note, o.maps && https(o.maps) ? 'Google Maps: ' + o.maps : ''].filter(Boolean).join('\n');
      if (nt) await put('notes', { id: rid('n'), kind: 'Note', text: nt, at: now, pid: p.id, cid: null });
    } catch (e) { stop = stop || e; return }
    n++; const pg = prog.querySelector('progress'); if (pg) { pg.value = n; $('#iMsg').textContent = n + ' of ' + todo.length + ' saved' }
  };
  for (let i = 0; i < todo.length && !stop; i += 8) await Promise.all(todo.slice(i, i + 8).map(one));
  if (stop) { status('Import stopped after ' + made + ' properties: ' + (stop.message || stop), 'err'); btn.disabled = false; return }
  ui.imp = null; flash('Imported ' + made + ' propert' + (made === 1 ? 'y' : 'ies') + (cons ? ' and ' + cons + ' contact' + (cons === 1 ? '' : 's') : '') + '.'); go('list'); setTimeout(fitPins, 800);
}
async function importContacts(rows) {
  const h = rows[0].map(x => x.toLowerCase().replace(/[^a-z0-9]/g, '')), ix = k => h.indexOf(k);
  const have = new Set([...C.values()].map(c => (c.name + '|' + c.company + '|' + digits(c.phone)).toLowerCase()));
  let made = 0;
  for (const r of rows.slice(1)) {
    const g = k => ix(k) >= 0 ? (r[ix(k)] || '').trim() : '';
    const c = { id: rid('c'), name: g('name'), company: g('company'), role: g('role') || 'Owner', phone: g('phone'), email: g('email'), address: g('address'), tags: tagsOf(g('tags')), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    if (!c.name && !c.company) continue; const key = (c.name + '|' + c.company + '|' + digits(c.phone)).toLowerCase(); if (have.has(key)) continue; have.add(key);
    try { await put('contacts', c); made++ } catch (e) { fail(e); return }
  }
  flash('Imported ' + made + ' contact' + (made === 1 ? '' : 's') + '. Link them to properties from each property page.'); ui.tab = 'contacts'; go('list');
}

const cell = v => { v = v == null ? '' : String(v); if (/^[=+@]/.test(v) || /^-[^\d.]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v };
const toCSV = (h, rows) => [h.join(','), ...rows.map(r => r.map(cell).join(','))].join('\r\n');
function propsCSV() {
  const h = ['name', 'stage', 'property_type', 'address', 'city', 'state', 'zip', 'county', 'latitude', 'longitude', 'phone', 'website', 'acres', 'building_sf', 'price', 'follow_up', 'tags', 'source', 'owner_name', 'owner_company', 'owner_phone', 'owner_email', 'last_activity', 'created', 'updated', 'id'];
  return toCSV(h, sorted([...P.values()]).map(p => { const c = C.get((p.contactIds || [])[0]) || {}; const ln = notesOf('pid', p.id)[0]; return [p.name, p.stage, p.type, p.address, p.city, p.state, p.zip, p.county, p.lat, p.lng, p.phone, p.website, p.acres, p.sf, p.price, p.followUp, (p.tags || []).join('; '), p.source, c.name, c.company, c.phone, c.email, ln ? fmtStamp(ln.at) + ' ' + ln.kind + ': ' + ln.text : '', p.createdAt, p.updatedAt, p.id] }))
}
function consCSV() { return toCSV(['name', 'company', 'role', 'phone', 'email', 'address', 'tags', 'properties', 'id'], [...C.values()].map(c => [c.name, c.company, c.role, c.phone, c.email, c.address, (c.tags || []).join('; '), propsOf(c.id).map(p => p.name).join('; '), c.id])) }
$('#bExport').onclick = () => {
  const isC = ui.tab === 'contacts', data = isC ? consCSV() : propsCSV(), name = (isC ? 'contacts' : 'properties') + '-' + today() + '.csv';
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'text/csv' })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

/* ---------- prospects layer (Utah small-multifamily parcel scan) ---------- */
let prospectsOn = false, prospectBtn = null, prospectCluster = null, prospectKey = '';
function setupProspects(btnCss) {
  prospectBtn = document.createElement('button'); prospectBtn.type = 'button'; prospectBtn.style.cssText = btnCss; prospectBtn.id = 'bProspects';
  prospectBtn.onclick = () => { prospectsOn = !prospectsOn; renderProspects() };
  gmap.controls[google.maps.ControlPosition.TOP_RIGHT].push(prospectBtn);
  renderProspects();
}
const openProspects = () => [...PR.values()].filter(x => x.status !== 'dismissed' && x.status !== 'added' && typeof x.lat === 'number');
// Only prospects that fit the buy box (distance, price) and score at least minScore, best first, capped.
function bestProspects() {
  const b = bb(), out = [];
  for (const x of openProspects()) {
    if (x.value && x.value > b.maxPrice) continue;
    if (!x.value || x.value < 50000 || (x.valuePerUnit && x.valuePerUnit < 20000)) continue; // bad county record
    if (/office|retail|industrial/i.test(x.propClass || '')) continue; // not an apartment building
    if (dist(b.home.lat, b.home.lng, x.lat, x.lng) / 1609.34 > b.maxMiles) continue;
    const s = scoreOf(x, true).score; if (s >= b.minScore) out.push({ x, s });
  }
  out.sort((a, c) => c.s - a.s);
  return { list: out.slice(0, b.maxDots), total: out.length, all: openProspects().length };
}
const scoreColor = n => n >= 70 ? '#08306b' : n >= 55 ? '#2b7bc4' : '#a9d3f0';
function renderProspects() {
  if (!prospectBtn || !gmap || !Marker) return;
  const best = bestProspects(), list = best.list.map(r => r.x);
  prospectBtn.textContent = 'Prospects' + (best.total ? ' (' + (best.total > list.length ? 'top ' + list.length : list.length) + ')' : '');
  prospectBtn.title = best.total + ' prospects fit your buy box and score ' + bb().minScore + '+ (of ' + best.all + ' found). The map shows the best ' + list.length + '.';
  prospectBtn.style.background = prospectsOn ? '#cfe6fb' : '#fff';
  prospectBtn.setAttribute('aria-pressed', String(prospectsOn));
  if (!prospectCluster && window.markerClusterer) prospectCluster = new markerClusterer.MarkerClusterer({ map: gmap, renderer: clusterRenderer('#2b7bc4') });
  const key = prospectsOn + '|' + list.length + '|' + JSON.stringify(BB) + '|' + list.reduce((a, x) => a + String(x.hash || x.id).length, 0);
  if (key === prospectKey) return; prospectKey = key;
  if (prospectCluster) prospectCluster.clearMarkers();
  (renderProspects.loose || []).forEach(m => m.map = null); renderProspects.loose = [];
  if (!prospectsOn) return;
  const ms = best.list.map(({ x, s: sc }) => {
    const d = document.createElement('div'), z = 12 + Math.round(sc / 20) * 2;
    Object.assign(d.style, { width: z + 'px', height: z + 'px', borderRadius: '50%', background: scoreColor(sc), border: '2px solid #fff', boxShadow: '0 0 0 1px rgba(0,0,0,.25)', cursor: 'pointer' });
    const m = new Marker({ position: { lat: x.lat, lng: x.lng }, content: d, title: (x.address || 'Parcel') + ' · score ' + sc, zIndex: sc, gmpClickable: true });
    m.addListener('click', () => showProspect(x.id));
    return m;
  });
  if (prospectCluster) prospectCluster.addMarkers(ms); else { ms.forEach(m => m.map = gmap); renderProspects.loose = ms }
}
function showProspect(id, latLng) {
  const x = PR.get(id); if (!x) return;
  const el = document.createElement('div'); el.className = 'iw'; el.style.maxWidth = '300px';
  const b = document.createElement('b'); b.textContent = x.address || 'Parcel ' + x.parcelId; el.appendChild(b);
  const sm = document.createElement('small'); sm.textContent = [x.city, (x.county || '').replace(/([a-z])([A-Z])/g, '$1 $2') + ' County', 'UT'].filter(Boolean).join(', '); el.appendChild(sm);
  const tag = document.createElement('div'); tag.textContent = x.units + ' units · built ' + (x.yearBuilt || '?');
  Object.assign(tag.style, { background: '#cfe6fb', color: '#08306b', padding: '2px 6px', fontSize: '13px', fontWeight: '600', margin: '0 0 6px', display: 'inline-block' }); el.appendChild(tag);
  const dl = document.createElement('div'); Object.assign(dl.style, { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px', fontSize: '13.5px', margin: '0 0 8px' });
  const rows = [['County value', usd(x.value)], ['Value per unit', usd(x.valuePerUnit)], ['Building SF', x.sf ? Number(x.sf).toLocaleString() : ''], ['Effective year', x.effYearBuilt && x.effYearBuilt !== x.yearBuilt ? x.effYearBuilt : ''], ['Floors', x.floors || ''], ['Acres', x.acres ? Number(x.acres).toFixed(2) : ''], ['Class', x.propClass], ['Construction', x.construction], ['Parcel ID', x.parcelId]];
  for (const [k, v] of rows) { if (!v) continue; const a = document.createElement('span'); a.textContent = k; a.style.color = '#666'; const c = document.createElement('span'); c.textContent = v; dl.append(a, c) }
  el.appendChild(dl);
  const sc = scoreOf(x, true).score, scl = document.createElement('div');
  scl.textContent = 'Deal score ' + sc; Object.assign(scl.style, { display: 'inline-block', background: scoreColor(sc), color: '#fff', fontWeight: '700', fontSize: '13px', padding: '2px 8px', margin: '0 6px 6px 0', borderRadius: '3px' });
  el.insertBefore(scl, tag);
  const look = document.createElement('button'); look.type = 'button'; look.textContent = 'County record (find the owner)';
  Object.assign(look.style, { display: 'block', background: '#fff', color: '#111', borderColor: '#bbb', margin: '0 0 8px' });
  look.onclick = () => openCounty(x.county, x.parcelId); el.appendChild(look);
  const row = document.createElement('div'); row.style.display = 'flex'; row.style.gap = '6px';
  const add = document.createElement('button'); add.type = 'button'; add.textContent = 'Add to Deal map';
  add.onclick = () => {
    infoWin.close();
    ui.draft = { stage: 'Lead', name: x.address || 'Parcel ' + x.parcelId, address: x.address || '', city: x.city || '', state: 'UT', county: (x.county || '').replace(/([a-z])([A-Z])/g, '$1 $2'), lat: x.lat, lng: x.lng, type: 'Multifamily', units: x.units, sf: x.sf || null, acres: x.acres || null,
      tags: ['Small MF', 'Parcel scan'], source: 'Utah parcel scan', parcel: { id: x.parcelId, yearBuilt: x.yearBuilt || '', value: x.value || null, lastSale: '', owner: '', ownerMail: '', asOf: today() }, prospectId: x.id };
    ui.tab = 'props'; go('pform'); showTmp(x.lat, x.lng);
  };
  const no = document.createElement('button'); no.type = 'button'; no.textContent = 'Not interested';
  Object.assign(no.style, { background: '#fff', color: '#111', borderColor: '#bbb' });
  no.onclick = async () => { infoWin.close(); try { await setDoc(doc(fdb, 'prospects', x.id), { status: 'dismissed' }, { merge: true }) } catch (e) { fail(e) } };
  row.append(add, no); el.appendChild(row);
  infoWin.setContent(withClose(el)); infoWin.setPosition(latLng || { lat: x.lat, lng: x.lng }); infoWin.open({ map: gmap });
}

/* ---------- county records (owner lookup) ---------- */
const COUNTY_PAGES = {
  saltlake: 'https://apps.saltlakecounty.gov/assessor/new/query.cfm',
  utah: 'https://www.utahcounty.gov/LandRecords/SerialEntryForm.asp',
  davis: 'https://www.daviscountyutah.gov/property-search',
  weber: 'https://webercountyutah.gov/parcelsearch/'
};
async function openCounty(county, parcelId) {
  const k = String(county || '').toLowerCase().replace(/[^a-z]/g, '').replace(/county$/, '');
  const url = COUNTY_PAGES[k] || 'https://www.google.com/search?q=' + encodeURIComponent(String(county || '').replace(/([a-z])([A-Z])/g, '$1 $2') + ' County Utah parcel ' + parcelId);
  let copied = false;
  try { if (parcelId) { await navigator.clipboard.writeText(String(parcelId)); copied = true } } catch (e) { }
  window.open(url, '_blank', 'noopener');
  flash(parcelId ? (copied ? 'Parcel ID ' + parcelId + ' copied. Paste it into the county search.' : 'Search the county site for parcel ' + parcelId + '.') : 'Opened the county property search.');
}

/* ---------- buy box and deal score ---------- */
const BB_TYPES = ['2–4 units', '5–20 units', 'Self storage', 'Small retail / flex'];
const BB_DEFAULT = { maxPrice: 1000000, maxMiles: 60, minScore: 60, maxDots: 300, types: BB_TYPES, home: { lat: 40.6105, lng: -111.887 }, homeName: 'Midvale' };
const bb = () => ({ ...BB_DEFAULT, ...BB, home: { ...BB_DEFAULT.home, ...(BB.home || {}) } });
function catOf(type, units) {
  const t = String(type || '').toLowerCase();
  if (/storage/.test(t)) return 'Self storage';
  if (/retail|flex|industrial|office|warehouse|mixed|hospitality/.test(t)) return 'Small retail / flex';
  if (/multi|apart|duplex|plex|residential/.test(t) || units >= 2) return units >= 5 ? '5–20 units' : '2–4 units';
  return '';
}
function scoreOf(x, isProspect) {
  const b = bb(), parts = []; let s;
  const price = isProspect ? x.value : (x.price || (x.parcel && x.parcel.value) || null);
  if (!price) s = 12; else if (price <= b.maxPrice * 0.85) s = 25; else if (price >= b.maxPrice * 1.2) s = 0; else s = Math.round(25 * (b.maxPrice * 1.2 - price) / (b.maxPrice * 0.35));
  parts.push(['Price vs. your max', s, 25, price ? money(price) + (isProspect || !x.price ? ' county value' : '') : 'no price yet']);
  if (typeof x.lat === 'number' && typeof x.lng === 'number') {
    const m = dist(b.home.lat, b.home.lng, x.lat, x.lng) / 1609.34, mx = b.maxMiles;
    s = m <= mx * 0.4 ? 20 : m <= mx ? Math.round(20 - 10 * (m - mx * 0.4) / (mx * 0.6)) : m <= mx * 2 ? Math.round(10 * (mx * 2 - m) / mx) : 0;
    parts.push(['Distance', s, 20, Math.round(m) + ' mi from ' + b.homeName]);
  } else parts.push(['Distance', 5, 20, 'no pin']);
  const units = num(x.units), cat = catOf(isProspect ? 'Multifamily' : x.type, units);
  s = cat ? (b.types.includes(cat) ? 10 : 0) : 5; parts.push(['Property type', s, 10, cat || 'type not set']);
  const yr = num(isProspect ? x.yearBuilt : ((x.parcel && x.parcel.yearBuilt) || x.yearBuilt));
  s = !yr ? 5 : yr <= 1960 ? 15 : yr <= 1980 ? Math.round(15 - 5 * (yr - 1960) / 20) : yr <= 1995 ? Math.round(10 - 10 * (yr - 1980) / 15) : 0;
  parts.push(['Older building', s, 15, yr ? 'built ' + yr : 'year unknown']);
  if (cat === '2–4 units' || cat === '5–20 units') {
    const vpu = isProspect ? x.valuePerUnit : (price && units ? price / units : null);
    s = !vpu ? 5 : vpu <= 175000 ? 10 : vpu >= 325000 ? 0 : Math.round(10 * (325000 - vpu) / 150000);
    parts.push(['Value per unit', s, 10, vpu ? money(vpu) + ' per unit' : 'unknown']);
  } else parts.push(['Value per unit', 5, 10, 'not used for this type']);
  const tags = (x.tags || []).join(' ').toLowerCase(); let o;
  if (/out-of-state|lives elsewhere/.test(tags)) { s = 10 }
  else if (!isProspect && (o = owner(x)) && o.address) { const a = splitAddr(o.address); s = a.state && x.state && a.state !== String(x.state).toUpperCase() ? 10 : a.city && x.city && a.city.toLowerCase() !== String(x.city).toLowerCase() ? 8 : 2 }
  else s = 3;
  parts.push(['Tired owner', s, 10, s >= 8 ? 'owner lives elsewhere' : s === 2 ? 'owner is local' : 'owner unknown']);
  s = /low rating|closed|vacant|deferred|boarded|for lease|tired landscaping/.test(tags) ? 10 : 3;
  parts.push(['Poorly run or vacant', s, 10, s === 10 ? 'signs flagged' : 'nothing flagged yet']);
  return { score: Math.max(0, Math.min(100, parts.reduce((a, p) => a + p[1], 0))), parts };
}
const scBadge = n => '<span class="sc" style="--s:' + scoreColor(n) + '" title="Deal score">' + n + '</span>';
function scoreHTML(p) {
  const r = scoreOf(p, false);
  return '<h3>Deal score ' + scBadge(r.score) + '</h3><div class="parts">' + r.parts.map(([k, v, mx, why]) => '<span>' + esc(k) + '</span><i><b style="width:' + Math.round(100 * v / mx) + '%"></b></i><small>' + v + '/' + mx + ' · ' + esc(why) + '</small>').join('') + '</div><button class="lnk" type="button" data-act="buybox">Edit your buy box</button>';
}
function buyboxHTML() {
  const b = bb();
  return '<div class="form"><h2>Your buy box</h2><p class="hint" style="margin:-8px 0 12px">Every property and prospect gets a 0–100 deal score from these. Price 25, distance 20, older building 15, type 10, value per unit 10, tired owner 10, poorly run or vacant 10.</p><div class="grid2">' +
    F('bMax', 'Max price ($)', b.maxPrice, 'number') + F('bMiles', 'Max distance (miles)', b.maxMiles, 'number') +
    F('bMin', 'Show prospects scoring at least', b.minScore, 'number') + F('bDots', 'Most prospects to show at once', b.maxDots, 'number') +
    '<div class="full"><b style="font-size:15px">Property types you buy</b><div class="qtags" style="margin-top:6px">' + BB_TYPES.map(t => '<label style="display:flex;gap:6px;align-items:center;color:var(--ink);font-size:15px;font-weight:500;border:1px solid var(--line);border-radius:4px;padding:6px 10px"><input type="checkbox" data-bbt="' + esc(t) + '" style="width:18px;min-height:0;margin:0"' + (b.types.includes(t) ? ' checked' : '') + '> ' + esc(t) + '</label>').join('') + '</div></div>' +
    F('bHome', 'Home base name', b.homeName, 'text') + '<div><p class="hint" style="margin:22px 0 0">Distance is measured from ' + esc(b.homeName) + ' (' + b.home.lat.toFixed(3) + ', ' + b.home.lng.toFixed(3) + ').</p><button class="lnk" type="button" data-act="bbhere">Use the map\u2019s center as home</button></div>' +
    '</div><div class="acts"><button class="pri" type="button" data-act="savebuybox">Save</button><button type="button" data-act="cancel">Back</button></div></div>';
}
function prosHTML() {
  if (!loaded.prospects) return '<p class="hint">Loading…</p>';
  const best = bestProspects(), all = best.list;
  if (!best.all) return '<div class="empty"><h2>No prospects yet</h2><p>The nightly parcel scan adds small, older apartment buildings from Utah county records here. Dismissed and added ones drop off the list.</p></div>';
  const q = ui.f.q.trim().toLowerCase(), list = q ? all.filter(({ x }) => [x.address, x.city, x.county, x.parcelId].join(' ').toLowerCase().includes(q)) : all;
  return (!all.length ? '<p class="hint">None of the ' + best.all.toLocaleString() + ' prospects fit your buy box at a score of ' + bb().minScore + '+. Lower the minimum score in your buy box.</p>' : '') + '<div class="listhead"><span>' + (best.total > all.length ? 'Top ' + all.length + ' of ' : '') + best.total.toLocaleString() + ' that fit your buy box (score ' + bb().minScore + '+), best first</span><button class="lnk" type="button" data-act="buybox">Buy box</button></div>' +
    list.slice(0, 300).map(({ x, s }) => '<button class="row" type="button" data-pr="' + esc(x.id) + '" style="grid-template-columns:44px minmax(0,1fr) auto"><span>' + scBadge(s) + '</span><span><b>' + esc(x.address || 'Parcel ' + x.parcelId) + '</b><small>' + esc([x.city, (x.county || '').replace(/([a-z])([A-Z])/g, '$1 $2') + ' County'].filter(Boolean).join(', ')) + '</small></span><span class="r">' + esc(x.units) + ' units · ' + esc(x.yearBuilt || '?') + '<br>' + esc(usd(x.value)) + '</span></button>').join('') +
    (list.length > 300 ? '<p class="hint">Showing the top 300. Search above to find others.</p>' : '');
}

/* ---------- drive-by: add a property where you're standing ---------- */
const QUICK_TAGS = ['Vacant', 'Deferred maintenance', 'For lease sign', 'Tired landscaping', 'Boarded up'];
$('#bHere').onclick = () => {
  if (!navigator.geolocation) { status('This browser can\u2019t share your location.', 'err'); return }
  status('Finding your location…');
  navigator.geolocation.getCurrentPosition(pos => {
    status(''); const la = pos.coords.latitude, ln = pos.coords.longitude;
    newProp(la, ln); if ($('#fSource')) $('#fSource').value = 'Drive-by';
    if (gmap) { gmap.setCenter({ lat: la, lng: ln }); gmap.setZoom(18) }
  }, err => status('Couldn\u2019t get your location (' + err.message + '). Allow location access for this site and try again.', 'err'), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
};

/* ---------- outreach: tracker, letters, LOI, mailing list ---------- */
const OSTAT = ['Not contacted', 'Letter sent', 'Following up', 'Responded', 'Interested', 'Offer sent', 'Not now', 'Not interested', 'Do not contact'];
const NO_MAIL = ['Not interested', 'Do not contact'];
const ostat = p => (p.outreach && p.outreach.status) || 'Not contacted';
const owner = p => (p.contactIds || []).map(i => C.get(i)).find(c => c && (c.role || 'Owner') === 'Owner') || (p.contactIds || []).map(i => C.get(i)).find(Boolean) || null;
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') };
const touchDue = p => p.outreach && p.outreach.nextTouch && p.outreach.nextTouch <= today() && !NO_MAIL.includes(ostat(p));
function splitAddr(a) {
  const s = String(a || '').trim(); const m = s.match(/^(.*?),\s*([^,]+?),?\s+([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?)\s*(?:,?\s*(USA|United States))?$/);
  if (m) return { street: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] };
  const i = s.indexOf(','); return i > 0 ? { street: s.slice(0, i).trim(), city: s.slice(i + 1).trim(), state: '', zip: '' } : { street: s, city: '', state: '', zip: '' };
}
const DEFAULT_LETTER = `{{date}}

{{owner_name}}
{{owner_mailing}}

Re: {{property_address}}, {{property_city}}

Dear {{owner_greeting}},

My name is {{your_name}}, and I'm a local real estate investor based in {{your_city}}. I'm writing because I'm interested in buying your property at {{property_address}}.

If you have ever thought about selling, I would like to talk. Buying directly from me means no listing commissions, a timeline that works for you, and I'm comfortable purchasing the property as-is.

There is no pressure and no obligation. If you're open to a conversation, you can reach me at {{your_phone}} or {{your_email}}.

Thank you for your time,

{{your_name}}
{{your_phone}}
{{your_email}}`;
const DEFAULT_FOLLOWUP = `{{date}}

{{owner_name}}
{{owner_mailing}}

Re: {{property_address}}, {{property_city}}

Dear {{owner_greeting}},

I wrote to you a few weeks ago about {{property_address}} and wanted to follow up in case the timing is better now.

I'm still interested in buying the property directly from you, as-is, on a timeline that suits you. If selling is something you'd consider now or in the future, I'd be glad to hear from you at {{your_phone}} or {{your_email}}.

Best regards,

{{your_name}}`;
function fillTpl(tpl, p, c) {
  const nm = c ? (c.name || c.company || '') : '';
  const first = c && c.name ? c.name.trim().split(/\s+/)[0] : '';
  const looksPerson = c && c.name && !/\b(llc|inc|trust|corp|company|co\.|lp|ltd|partners|properties|holdings|estate)\b/i.test(c.name);
  const ma = c ? splitAddr(c.address) : null;
  const v = {
    date: new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }),
    owner_name: nm || 'Property Owner', owner_greeting: looksPerson ? first : (nm || 'Property Owner'),
    owner_mailing: ma ? [ma.street, [ma.city, [ma.state, ma.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join('\n') : '',
    property_name: p.name || '', property_address: p.address || p.name || '', property_city: p.city || '', property_state: p.state || '', units: p.units != null ? String(p.units) : '',
    your_name: OS.name || '', your_company: OS.company || '', your_phone: OS.phone || '', your_email: OS.email || '', your_city: String(OS.city || '').split(',')[0].trim(), your_address: [OS.street, OS.city].filter(Boolean).join(', ')
  };
  return String(tpl || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => k in v ? v[k] : m);
}
function printWindow(title, pagesHTML) {
  const w = window.open('', '_blank');
  if (!w) { status('Your browser blocked the new tab. Allow pop-ups for this site and try again.', 'err'); return false }
  w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>@page{size:letter;margin:0.9in}body{margin:0;font:11.5pt/1.5 Georgia,"Times New Roman",serif;color:#111;background:#fff}.pg{white-space:pre-wrap;page-break-after:always;max-width:6.7in;margin:0 auto;padding:24px 0}.pg:last-child{page-break-after:auto}.bar{position:sticky;top:0;background:#f3f3f1;border-bottom:1px solid #ccc;padding:10px 16px;font:14px system-ui,sans-serif;display:flex;gap:12px;align-items:center}.bar button{font:inherit;padding:8px 14px;cursor:pointer}h1{font-size:16pt;text-align:center;margin:0 0 18px}table{border-collapse:collapse;width:100%;white-space:normal}td{vertical-align:top;padding:6px 8px;border-bottom:1px solid #ddd}td:first-child{width:32%;font-weight:bold}@media print{.bar{display:none}.pg{padding:0}}</style></head><body><div class="bar"><button onclick="print()">Print or save as PDF</button><span>' + esc(title) + '</span></div>' + pagesHTML + '</body></html>');
  w.document.close(); return true;
}
function outList() {
  const f = ui.of;
  return sorted(filtered()).filter(p => (!f.status || ostat(p) === f.status) && (!f.due || touchDue(p)));
}
function outHTML() {
  if (!loaded.properties) return '<p class="hint">Loading…</p>';
  const all = [...P.values()], counts = {}; all.forEach(p => counts[ostat(p)] = (counts[ostat(p)] || 0) + 1);
  const due = all.filter(touchDue).length, list = outList(), sel = [...ui.osel].filter(id => P.has(id));
  const noInfo = !OS.name ? '<div class="warn" style="margin:0 0 10px">Add your name, phone and email under <b>Your info and letters</b> before making letters.</div>' : '';
  return noInfo + '<div class="inl" style="margin:0 0 10px"><button type="button" data-act="osettings">Your info and letters</button><button type="button" data-act="mkletters"' + (sel.length ? '' : ' disabled') + '>Make letters (' + sel.length + ')</button><button type="button" data-act="exportmail">Mailing list (' + (sel.length || 'all') + ')</button><button type="button" data-act="marksent"' + (sel.length ? '' : ' disabled') + '>Mark letter sent</button></div>' +
    '<div class="inl" style="margin:0 0 8px"><select id="oStatF" aria-label="Outreach status"><option value="">All statuses (' + all.length + ')</option>' + OSTAT.map(s => '<option' + (ui.of.status === s ? ' selected' : '') + ' value="' + esc(s) + '">' + esc(s) + ' (' + (counts[s] || 0) + ')</option>').join('') + '</select>' +
    '<label style="display:flex;gap:6px;align-items:center;color:var(--ink);font-size:15px;font-weight:500;white-space:nowrap;flex:none"><input type="checkbox" id="oDueF" style="width:18px;min-height:0;margin:0"' + (ui.of.due ? ' checked' : '') + '> Next touch due (' + due + ')</label></div>' +
    '<div class="listhead"><label style="display:flex;gap:6px;align-items:center;font-weight:500"><input type="checkbox" id="oAll" style="width:18px;min-height:0;margin:0"' + (list.length && list.every(p => ui.osel.has(p.id)) ? ' checked' : '') + '> Select all shown (' + list.length + ')</label><span>' + sel.length + ' selected</span></div>' +
    (list.length ? list.slice(0, 500).map(p => {
      const c = owner(p), st = ostat(p), o = p.outreach || {};
      return '<div class="row" style="cursor:default;grid-template-columns:22px minmax(0,1fr) auto;--c:' + (SC[p.stage] || SC.Lead) + '"><input type="checkbox" data-osel="' + esc(p.id) + '" aria-label="Select ' + esc(p.name) + '" style="width:18px;min-height:0;margin:4px 0 0"' + (ui.osel.has(p.id) ? ' checked' : '') + '>' +
        '<span><button class="lnk" type="button" data-p="' + esc(p.id) + '" style="padding:0;min-height:0;font-weight:600;text-align:left">' + esc(p.name) + '</button><small>' + esc([p.city, p.state].filter(Boolean).join(', ')) + ' · ' + (c ? esc(c.name || c.company) + (c.address ? '' : ' · <span class="due">no mailing address</span>') : '<span class="due">no owner yet</span>') + '</small></span>' +
        '<span class="r">' + esc(st) + (o.touches ? '<br>' + o.touches + ' touch' + (o.touches === 1 ? '' : 'es') : '') + (o.nextTouch ? '<br><span class="' + (touchDue(p) ? 'due' : '') + '">Next ' + esc(fmtDate(o.nextTouch)) + '</span>' : '') + '</span></div>';
    }).join('') : '<p class="hint">Nothing matches. Clear the filters above or the search and filters at the top.</p>');
}
function outreachSectionHTML(p) {
  const o = p.outreach || {}, c = owner(p);
  return '<h3>Outreach</h3>' +
    (c ? '<p class="hint" style="margin:0 0 8px">Owner: <b style="color:var(--ink)">' + esc(c.name || c.company) + '</b>' + (c.address ? ' · ' + esc(c.address) : ' · <span class="due">add a mailing address to this contact</span>') + '</p>' : '<p class="hint" style="margin:0 0 8px"><span class="due">No owner linked yet.</span></p><div class="inl" style="margin:0 0 10px"><button type="button" data-act="newowner">Add owner</button>' + (p.parcel && p.parcel.id && p.state === 'UT' ? '<button type="button" data-act="countyrec">County record</button>' : '') + '</div>') +
    '<div class="grid2" style="margin:0"><label>Status<select id="oStatus">' + OSTAT.map(s => '<option' + (s === ostat(p) ? ' selected' : '') + '>' + esc(s) + '</option>').join('') + '</select></label>' +
    '<label>Next touch<input type="date" id="oNext" value="' + esc(o.nextTouch || '') + '"></label></div>' +
    '<p class="hint">' + (o.touches ? o.touches + ' touch' + (o.touches === 1 ? '' : 'es') + ', last on ' + esc(fmtDate(o.lastTouch)) : 'No letters or calls logged yet.') + '</p>' +
    '<div class="inl"><button type="button" data-act="ologletter">Log letter sent</button><button type="button" data-act="ologcall">Log call</button><button type="button" data-act="mkletter1">Make letter</button><button type="button" data-act="mkloi">Draft LOI</button><button type="button" data-act="mkform">Contracts</button></div>';
}
async function logTouch(p, kind, text) {
  const now = new Date().toISOString(), o = { ...(p.outreach || {}) };
  o.touches = (o.touches || 0) + 1; o.lastTouch = today(); o.nextTouch = addDays(num(OS.cadence) || 30);
  if (kind === 'Letter') o.status = o.touches > 1 && ['Letter sent', 'Following up'].includes(o.status) ? 'Following up' : (['Not contacted', undefined, ''].includes(o.status) ? 'Letter sent' : o.status);
  await put('notes', { id: rid('n'), kind, text: text || (kind === 'Letter' ? 'Letter #' + o.touches + ' mailed to the owner.' : 'Called the owner.'), at: now, pid: p.id, cid: owner(p) ? owner(p).id : null });
  await put('properties', { ...p, outreach: o, updatedAt: now });
}
function lettersHTML() {
  const ids = ui.letterIds || [], ps = ids.map(i => P.get(i)).filter(Boolean);
  const ok = ps.filter(p => { const c = owner(p); return c && c.address && !NO_MAIL.includes(ostat(p)) });
  const skip = ps.filter(p => !ok.includes(p));
  return '<div class="form"><h2>Make letters</h2>' +
    '<p style="margin:0 0 8px"><b style="font-size:24px">' + ok.length + '</b> letter' + (ok.length === 1 ? '' : 's') + ' ready</p>' +
    (skip.length ? '<p class="hint">Skipped ' + skip.length + ': ' + esc(skip.slice(0, 6).map(p => p.name).join(', ')) + (skip.length > 6 ? '…' : '') + '. They need an owner contact with a mailing address, or are marked Not interested / Do not contact.</p>' : '') +
    '<div class="grid2" style="margin-top:10px"><label>Letter<select id="lKind"><option value="first"' + (ui.letterKind === 'first' ? ' selected' : '') + '>First letter</option><option value="followup"' + (ui.letterKind === 'followup' ? ' selected' : '') + '>Follow-up letter</option></select></label></div>' +
    '<p class="hint">Opens a printable page in a new tab, one letter per page. Print it or save it as a PDF. Edit the wording under <b>Your info and letters</b>.</p>' +
    '<div class="acts"><button class="pri" type="button" data-act="openletters"' + (ok.length ? '' : ' disabled') + '>Open letters</button><button type="button" data-act="marksentL"' + (ok.length ? '' : ' disabled') + '>Mark these ' + ok.length + ' as sent</button><button type="button" data-act="cancel">Back</button></div></div>';
}
function loiHTML() {
  const p = P.get(ui.sel); if (!p) return '<p class="hint">Pick a property first.</p>';
  const c = owner(p), d = ui.loi || {};
  return '<div class="form"><h2>Draft LOI</h2><p class="hint" style="margin:-8px 0 12px">' + esc(p.name) + (c ? ' · seller ' + esc(c.name || c.company) : '') + '</p><div class="grid2">' +
    F('xBuyer', 'Buyer (you or your entity)', d.buyer ?? (OS.company || OS.name || ''), 'text', { full: 1 }) +
    F('xSeller', 'Seller', d.seller ?? (c ? (c.name || c.company) : ''), 'text', { full: 1 }) +
    F('xPrice', 'Purchase price ($)', d.price ?? (p.price || ''), 'number') + F('xEarnest', 'Earnest money ($)', d.earnest ?? '', 'number') +
    F('xDD', 'Due diligence (days)', d.dd ?? 30, 'number') + F('xClose', 'Close within (days after due diligence)', d.close ?? 30, 'number') +
    '<label class="full">Financing<select id="xFin">' + ['Cash', 'Conventional bank loan', 'Residential loan (2–4 units)', 'SBA loan', 'Seller financing', 'Assumption of existing loan'].map(o => '<option' + (o === d.fin ? ' selected' : '') + '>' + o + '</option>').join('') + '</select></label>' +
    F('xExpire', 'Offer good for (days)', d.expire ?? 7, 'number') +
    '<label class="full">Other terms<textarea id="xOther" placeholder="Seller to provide rent roll, leases, 2 years of operating statements and utility bills within 5 days of acceptance.">' + esc(d.other ?? '') + '</textarea></label>' +
    '</div><div class="warn">An LOI is usually non-binding, but have a real estate attorney review yours before you send it, especially the first one.</div>' +
    '<div class="acts"><button class="pri" type="button" data-act="openloi">Open LOI</button><button type="button" data-act="cancel">Back</button></div></div>';
}
/* ---------- contracts: fill the Utah CCIM PSAs, the state REPC and the CCIM addendum ---------- */
// Each blank form is loaded once from your computer and kept in your private Firestore (settings/<doc>),
// not in this public repo. Positions are PDF points from the TOP of the page (US Letter, 612 x 792).
// T = text blanks [page, x, underlineTop, maxWidth]; B = checkboxes [page, bracket x0, bracket bottom].
const longDate = s => { if (!s) return ''; const d = new Date(s + 'T12:00:00'); return isNaN(d) ? s : d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) };
const usdTxt = n => n === '' || n == null || isNaN(+n) ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const PSA_LAND = {
  T: {
    refDate: [0, 182, 165, 364], seller: [0, 120, 184, 432], sStreet: [0, 332, 198, 222], sCity: [0, 346, 213, 210], sContact: [0, 297, 227, 258],
    buyer: [0, 118, 246, 432], bStreet: [0, 332, 261, 222], bCity: [0, 346, 275, 210], bContact: [0, 297, 289, 258],
    desc: [0, 272, 309, 290], addr: [0, 167, 323, 396], city: [0, 148, 337, 132], county: [0, 328, 337, 93], zip: [0, 477, 337, 72], parcel: [0, 226, 351, 333],
    deedOther: [0, 472, 428, 72], price: [0, 185, 467, 370], earnest: [0, 237, 486, 108], depOther: [0, 61, 515, 140],
    ddSeller: [0, 320, 577, 145], ddDue: [0, 320, 597, 145], ddSettle: [0, 320, 616, 145],
    sAgent: [0, 256, 636, 294], bAgent: [0, 253, 655, 294], titleCo: [0, 270, 675, 278],
    addOther: [1, 146, 98, 400], expires: [8, 402, 176, 90],
    bPrint1: [8, 276, 239, 212], bEntity: [8, 58, 347, 195], bEntityType: [8, 158, 406, 285], bSigner: [8, 190, 501, 260], bTitle: [8, 177, 548, 275]
  },
  B: {
    srcTitle: [0, 118.9, 381.3], srcSurvey: [0, 118.9, 395.6], deedGeneral: [0, 124.9, 429.3], deedSpecial: [0, 274.9, 429.3], deedOther: [0, 421.9, 429.3],
    polStandard: [0, 172.9, 448.8], polExtended: [0, 314.6, 448.8], emWire: [0, 424.1, 487.8], emCheck: [0, 514.9, 487.8],
    depBroker: [0, 233.6, 502.1], depTitle: [0, 346.1, 502.1], depOther: [0, 513.4, 502.1], medDo: [0, 229.1, 695.6], medDont: [0, 269.6, 695.6],
    addAre: [1, 216.4, 43.1], addAreNot: [1, 263.6, 43.1], addSellerFin: [1, 58.9, 85.8], addFinCont: [1, 160.9, 85.8], addAlta: [1, 296.6, 85.8], addAssume: [1, 388.9, 85.8], addOtherBox: [1, 533.6, 85.8]
  },
  cover: [0, 250, 644, 90, 10.4] // hides a pre-typed buyer's agent on an un-cleaned copy, stopping above the underline
};
const PSA_COMM = {
  T: {
    refDate: [0, 182, 153, 364], seller: [0, 120, 173, 432], sStreet: [0, 332, 187, 222], sCity: [0, 346, 201, 210], sContact: [0, 297, 216, 258],
    buyer: [0, 118, 235, 432], bStreet: [0, 332, 249, 222], bCity: [0, 346, 264, 210], bContact: [0, 297, 278, 258],
    desc: [0, 272, 298, 290], addr: [0, 167, 312, 396], city: [0, 148, 326, 132], county: [0, 328, 326, 93], zip: [0, 477, 326, 72], parcel: [0, 226, 340, 333],
    deedOther: [0, 460, 417, 72], price: [0, 185, 456, 358], earnest: [0, 237, 475, 108], depOther: [0, 61, 504, 140],
    ddSeller: [0, 320, 566, 145], ddDue: [0, 320, 585, 145], ddSettle: [0, 320, 605, 145],
    sAgent: [0, 256, 624, 294], bAgent: [0, 253, 644, 294], titleCo: [0, 270, 663, 278],
    addOther: [1, 162, 98, 390], expires: [8, 402, 221, 90],
    bPrint1: [8, 276, 284, 212], bEntity: [8, 58, 392, 195], bEntityType: [8, 158, 440, 285], bSigner: [8, 190, 535, 260], bTitle: [8, 177, 582, 275]
  },
  B: {
    srcTitle: [0, 118.9, 370.1], srcSurvey: [0, 118.9, 384.3], deedGeneral: [0, 112.9, 418.1], deedSpecial: [0, 262.9, 418.1], deedOther: [0, 409.9, 418.1],
    polStandard: [0, 172.9, 437.6], polExtended: [0, 314.6, 437.6], emWire: [0, 424.1, 476.6], emCheck: [0, 514.9, 476.6],
    depBroker: [0, 233.6, 490.8], depTitle: [0, 346.1, 490.8], depOther: [0, 513.4, 490.8], medDo: [0, 229.1, 684.3], medDont: [0, 269.6, 684.3],
    addAre: [1, 216.4, 43.1], addAreNot: [1, 263.6, 43.1], addSellerFin: [1, 58.9, 85.8], addFinCont: [1, 166.9, 85.8], addAlta: [1, 308.6, 85.8], addAssume: [1, 406.9, 85.8], addOtherBox: [1, 58.9, 100.1]
  },
  cover: [0, 250, 632.6, 90, 10.4]
};
const REPC = {
  T: {
    refDate: [0, 65, 87, 108], buyer: [0, 278, 87, 183], seller: [0, 94, 102, 183], addr: [0, 88, 116, 408], city: [0, 34, 130, 87], county: [0, 169, 130, 72], zip: [0, 321, 130, 33], taxId: [0, 404, 130, 108],
    price: [0, 441, 202, 136], earnest: [0, 41, 239, 72], loan: [0, 41, 259, 72], sellerFin: [0, 41, 294, 72], otherFin: [0, 41, 312, 72], otherFinDesc: [0, 176, 312, 192], cash: [0, 41, 339, 72], total: [0, 41, 357, 72],
    brokPct: [0, 470, 399, 47], brokAmt: [0, 210, 413, 127], closingCost: [0, 445, 438, 123], warrantyMax: [0, 40, 483, 47], finPct: [0, 249, 551, 18], saleAddr: [0, 369, 586, 163],
    ddSeller: [0, 216, 645, 183], ddDue: [0, 216, 662, 183], ddAppraisal: [0, 216, 679, 183], ddFinance: [0, 216, 696, 183], ddSettle: [0, 216, 714, 183],
    emForm: [1, 343, 41, 228], addNums: [1, 394, 129, 147], inclOther: [1, 318, 327, 175], excluded: [1, 34, 384, 480], assessOther: [1, 310, 519, 176], feeOther: [1, 34, 631, 213],
    holdover: [2, 40, 382, 57], discOther: [3, 111, 114, 408],
    sAgent: [5, 102, 555, 147], sAgentLic: [5, 254, 569, 147], sBrok: [5, 110, 583, 147], sBrokLic: [5, 251, 597, 147],
    bAgent: [5, 103, 612, 152], bAgentLic: [5, 254, 626, 150], bBrok: [5, 111, 640, 186], bBrokLic: [5, 252, 654, 151],
    expTime: [6, 70, 51, 71], expires: [6, 278, 51, 147]
  },
  B: {
    loanConv: [0, 410.6, 269.7], loanFha: [0, 498.4, 269.7], loanVa: [0, 552.4, 269.7], loanUsda: [0, 51.4, 280.2],
    warrantyWill: [0, 338.6, 460.2], warrantyWont: [0, 376.9, 460.2],
    condDD: [0, 56.6, 517.2], condAppraisal: [0, 56.6, 527.7], condFinance: [0, 55.9, 538.2], fin50: [0, 67.9, 551.7], finOther: [0, 234.4, 551.7], condSale: [0, 62.6, 573.4],
    possRecord: [0, 214.1, 731.7], possHours: [0, 296.6, 731.7], possDays: [0, 418.9, 731.7],
    emTitle: [1, 232.9, 63.4], addAre: [1, 121.9, 116.7], addAreNot: [1, 158.6, 116.7], addNumsBox: [1, 268.1, 130.2],
    inclWashers: [1, 375.4, 314.7], inclDryers: [1, 426.4, 314.7], inclFridges: [1, 469.1, 314.7], inclEv: [1, 535.9, 314.7], inclOtherBox: [1, 242.6, 328.2], ppAre: [1, 338.6, 349.9], ppAreNot: [1, 373.9, 349.9],
    assessSeller: [1, 530.6, 505.9], assessBuyer: [1, 568.9, 505.9], assessSplit: [1, 57.4, 519.4], assessOtherBox: [1, 232.1, 519.4],
    feeSeller: [1, 226.1, 617.7], feeBuyer: [1, 264.4, 617.7], feeSplit: [1, 302.6, 617.7], feeOtherBox: [1, 473.6, 617.7],
    sAgentRepSeller: [5, 305.6, 555.4], sAgentRepBoth: [5, 343.9, 555.4], sBrokRepSeller: [5, 307.1, 583.9], sBrokRepBoth: [5, 345.4, 583.9],
    bAgentRepBuyer: [5, 310.9, 612.4], bAgentRepBoth: [5, 349.1, 612.4], bBrokRepBuyer: [5, 346.9, 640.9], bBrokRepBoth: [5, 385.1, 640.9],
    intRelative: [5, 376.5, 677.7], intLicensed: [5, 160.9, 688.2], expAm: [6, 144.4, 52.2], expPm: [6, 172.9, 52.2]
  },
  bOff: [2.3, 2.2, 7.5] // the REPC's brackets are smaller than the CCIM forms'
};
const ADD = {
  T: { num: [0, 290, 60, 66], psaDate: [0, 166, 90, 86], prop: [0, 34, 116, 443], deadline: [0, 335, 387, 117], signer: [0, 281, 428, 205] },
  B: { isAdd: [0, 91.1, 77.9], isCounter: [0, 183.4, 77.9] },
  lines: [161, 176, 191, 206, 221, 236, 251, 266, 281, 296], lineX: 34, lineW: 539, lastW: 259
};
const FORMS = {
  psaComm: { title: 'PSA: Commercial / multifamily', short: 'Commercial PSA', doc: 'formPsaComm', kind: 'psa', map: PSA_COMM, file: 'PSA Commercial - blank.pdf' },
  psaLand: { title: 'PSA: Unimproved land', short: 'Land PSA', doc: 'formPsaLand', kind: 'psa', map: PSA_LAND, file: 'PSA Unimproved Land - blank.pdf' },
  repc: { title: 'REPC (state form, best for 1\u20134 units)', short: 'REPC', doc: 'formRepc', kind: 'repc', map: REPC, file: 'REPC - blank.pdf' },
  addendum: { title: 'Addendum / Counteroffer to a PSA', short: 'Addendum', doc: 'formAddendum', kind: 'add', map: ADD, file: 'Addendum Counteroffer - blank.pdf' }
};
const blanks = {}; // formId -> { b64, name }
const blankOf = fid => blanks[fid] || null;
async function loadBlank(fid) {
  if (blanks[fid]) return blanks[fid];
  try { const s = await getDoc(doc(fdb, 'settings', FORMS[fid].doc)); if (s.exists() && s.data().b64) blanks[fid] = { b64: s.data().b64, name: s.data().name || FORMS[fid].short } } catch (x) { }
  return blanks[fid] || null;
}
async function saveBlank(fid, file) {
  if (!file || !/pdf$/i.test(file.type || file.name)) throw new Error('Choose the PDF file.');
  if (file.size > 700000) throw new Error('That PDF is too large to store (over 700 KB).');
  const buf = new Uint8Array(await file.arrayBuffer()); let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  await setDoc(doc(fdb, 'settings', FORMS[fid].doc), { b64, name: file.name, uploadedAt: new Date().toISOString() });
  blanks[fid] = { b64, name: file.name }; flash('Saved the blank ' + FORMS[fid].short + '. You won\u2019t need to load it again.');
}
function defaultForm(p) {
  if (p.units && p.units <= 4) return 'repc';
  if (/land|lot|vacant/i.test([p.type, (p.tags || []).join(' ')].join(' ')) && !p.units && !p.sf) return 'psaLand';
  return 'psaComm';
}
// --- small form-building helpers: every input carries data-k so readForm() can collect it ---
const fI = (k, label, v, type, x) => '<label' + (x && x.full ? ' class="full"' : '') + '>' + label + '<input data-k="' + k + '" type="' + (type || 'text') + '" value="' + esc(v ?? '') + '"' + (x && x.ph ? ' placeholder="' + esc(x.ph) + '"' : '') + (type === 'number' ? ' step="any" inputmode="decimal"' : '') + '></label>';
const fS = (k, label, cur, opts, full) => '<label' + (full ? ' class="full"' : '') + '>' + label + '<select data-k="' + k + '">' + opts.map(([v, t]) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>';
const fC = (k, label, on) => '<label style="display:flex;gap:8px;align-items:center;font-weight:normal"><input data-k="' + k + '" type="checkbox"' + (on ? ' checked' : '') + ' style="width:auto;min-height:0">' + label + '</label>';
const fT = (k, label, v, ph) => '<label class="full">' + label + '<textarea data-k="' + k + '" style="min-height:160px"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>' + esc(v ?? '') + '</textarea></label>';
const fH = t => '<b class="full" style="font-size:15px;margin-top:6px">' + t + '</b>';
const fBox = inner => '<div class="full">' + inner + '</div>';
function readForm() { const d = {}; document.querySelectorAll('#panel [data-k]').forEach(el => { d[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value.trim() }); return d }
function sellerBits(p) { const c = owner(p), ma = c ? splitAddr(c.address) : null; return { c, name: c ? (c.company && c.name ? c.company : (c.name || c.company)) : '', street: ma ? ma.street : '', city: ma ? [ma.city, [ma.state, ma.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '', contact: c ? [c.phone, c.email].filter(Boolean).join(', ') : '' } }
// --- PSA (land and commercial share fields) ---
function psaDefaults(p) {
  const s = sellerBits(p), ent = !!OS.company, land = false;
  return {
    refDate: today(), seller: s.name, sStreet: s.street, sCity: s.city, sContact: s.contact,
    buyer: OS.company || OS.name || '', bStreet: OS.street || '', bCity: OS.city || '', bContact: [OS.phone, OS.email].filter(Boolean).join(', '),
    desc: [p.name && p.name !== p.address ? p.name : '', p.units ? p.units + ' units' : '', p.acres ? p.acres + ' acres' : ''].filter(Boolean).join(', '),
    addr: p.address || '', city: p.city || '', county: p.county || '', zip: p.zip || '', parcel: (p.parcel && p.parcel.id) || '',
    src: 'srcTitle', deed: 'deedGeneral', deedOther: '', pol: 'polStandard', price: p.price || '', earnest: '', em: 'emWire', dep: 'depTitle', depOther: '',
    ddSeller: addDays(10), ddDue: addDays(30), ddSettle: addDays(60), sAgent: '', bAgent: '', titleCo: '', med: 'medDo',
    addSellerFin: false, addFinCont: false, addAlta: false, addAssume: false, addOtherBox: false, addOther: '', expires: addDays(3),
    ent: ent ? 'e' : 'i', bEntityType: ent ? 'Utah limited liability company' : '', bSigner: OS.name || '', bTitle: ent ? 'Manager' : '', land
  };
}
function psaBody(d) {
  return '<div class="grid2">' +
    fH('Parties') + fI('refDate', 'Reference date', d.refDate, 'date') + '<span></span>' +
    fI('seller', 'Seller', d.seller, 'text', { full: 1 }) + fI('sStreet', 'Seller notice street', d.sStreet) + fI('sCity', 'Seller city, state ZIP', d.sCity) + fI('sContact', 'Seller fax / email', d.sContact, 'text', { full: 1 }) +
    fI('buyer', 'Buyer (you or your entity)', d.buyer, 'text', { full: 1 }) + fI('bStreet', 'Buyer notice street', d.bStreet) + fI('bCity', 'Buyer city, state ZIP', d.bCity) + fI('bContact', 'Buyer fax / email', d.bContact, 'text', { full: 1 }) +
    fH('Property') + fI('desc', 'Name / general description', d.desc, 'text', { full: 1 }) + fI('addr', 'Address', d.addr, 'text', { full: 1 }) + fI('city', 'City', d.city) + fI('county', 'County', d.county) + fI('zip', 'ZIP', d.zip) + fI('parcel', 'County tax parcel #', d.parcel) +
    fS('src', 'Legal description from', d.src, [['srcTitle', 'Title commitment'], ['srcSurvey', 'Survey']]) +
    fS('deed', 'Deed', d.deed, [['deedGeneral', 'General warranty deed'], ['deedSpecial', 'Special warranty deed'], ['deedOther', 'Other']]) + fI('deedOther', 'Other deed (if Other)', d.deedOther) +
    fS('pol', 'Title policy', d.pol, [['polStandard', 'Standard coverage'], ['polExtended', 'Extended coverage']]) +
    fH('Money and dates') + fI('price', 'Purchase price ($)', d.price, 'number') + fI('earnest', 'Earnest money ($)', d.earnest, 'number') +
    fS('em', 'Earnest money form', d.em, [['emWire', 'Wire transfer'], ['emCheck', 'Buyer\u2019s check']]) +
    fS('dep', 'Deposited with', d.dep, [['depTitle', 'Title company / escrow agent'], ['depBroker', 'Buyer\u2019s brokerage'], ['depOther', 'Other']]) + fI('depOther', 'Other depository (if Other)', d.depOther) +
    fI('ddSeller', 'Seller disclosure deadline', d.ddSeller, 'date') + fI('ddDue', 'Due diligence deadline', d.ddDue, 'date') + fI('ddSettle', 'Settlement deadline', d.ddSettle, 'date') + fI('expires', 'Offer expires (5 PM MT)', d.expires, 'date') +
    fH('Agents, title, terms') + fI('sAgent', 'Seller\u2019s agent / brokerage', d.sAgent) + fI('bAgent', 'Buyer\u2019s agent / brokerage', d.bAgent, 'text', { ph: 'None' }) + fI('titleCo', 'Title company / escrow agent', d.titleCo, 'text', { full: 1 }) +
    fS('med', 'Mediation', d.med, [['medDo', 'Do elect to mediate'], ['medDont', 'Do not elect to mediate']]) +
    fBox('<span style="font-size:13px">Addenda attached (leave all unchecked for none)</span>' + fC('addSellerFin', 'Seller financing', d.addSellerFin) + fC('addFinCont', 'Financing contingency', d.addFinCont) + fC('addAlta', 'ALTA survey', d.addAlta) + fC('addAssume', 'Assumption of financing', d.addAssume) + fC('addOtherBox', 'Other', d.addOtherBox)) +
    fI('addOther', 'Other addendum name', d.addOther, 'text', { full: 1, ph: 'Addendum No. 1' }) +
    fH('Buyer signature block') + fS('ent', 'Buying as', d.ent, [['i', 'An individual'], ['e', 'An entity (LLC, etc.)']], true) +
    fI('bEntityType', 'Entity state and type (if entity)', d.bEntityType, 'text', { full: 1, ph: 'Utah limited liability company' }) + fI('bSigner', 'Signer name', d.bSigner) + fI('bTitle', 'Signer title (if entity)', d.bTitle) + '</div>';
}
function psaFill(d, w) {
  const t = w.t, b = w.b;
  t('refDate', longDate(d.refDate)); t('seller', d.seller); t('sStreet', d.sStreet); t('sCity', d.sCity); t('sContact', d.sContact);
  t('buyer', d.buyer); t('bStreet', d.bStreet); t('bCity', d.bCity); t('bContact', d.bContact);
  t('desc', d.desc); t('addr', d.addr); t('city', d.city); t('county', d.county); t('zip', d.zip); t('parcel', d.parcel);
  b(d.src); b(d.deed); if (d.deed === 'deedOther') t('deedOther', d.deedOther); b(d.pol);
  t('price', usdTxt(d.price)); t('earnest', usdTxt(d.earnest)); b(d.em); b(d.dep); if (d.dep === 'depOther') t('depOther', d.depOther);
  t('ddSeller', longDate(d.ddSeller)); t('ddDue', longDate(d.ddDue)); t('ddSettle', longDate(d.ddSettle));
  t('sAgent', d.sAgent); t('bAgent', d.bAgent || 'None'); t('titleCo', d.titleCo); b(d.med);
  const adds = ['addSellerFin', 'addFinCont', 'addAlta', 'addAssume', 'addOtherBox'].filter(k => d[k]);
  b(adds.length ? 'addAre' : 'addAreNot'); adds.forEach(b); if (d.addOtherBox) t('addOther', d.addOther);
  t('expires', longDate(d.expires));
  if (d.ent === 'e') { t('bEntity', d.buyer); t('bEntityType', d.bEntityType); t('bSigner', d.bSigner); t('bTitle', d.bTitle) } else t('bPrint1', d.bSigner || d.buyer);
}
// --- REPC ---
function repcDefaults(p) {
  const s = sellerBits(p);
  return {
    refDate: today(), buyer: OS.company || OS.name || '', seller: s.name, addr: p.address || '', city: p.city || '', county: p.county || '', zip: p.zip || '', taxId: (p.parcel && p.parcel.id) || '',
    price: p.price || '', earnest: '', loan: '', loanConv: false, loanFha: false, loanVa: false, loanUsda: false, sellerFin: '', otherFin: '', otherFinDesc: '',
    brokPct: '', brokAmt: '', closingCost: '', warranty: 'warrantyWont', warrantyMax: '',
    condDD: true, condAppraisal: false, condFinance: false, finSplit: 'fin50', finPct: '', condSale: false, saleAddr: '',
    ddSeller: addDays(7), ddDue: addDays(21), ddAppraisal: addDays(28), ddFinance: addDays(35), ddSettle: addDays(45), poss: 'possRecord',
    emForm: 'wire transfer', emTitle: true, adds: 'addAreNot', addNums: '',
    inclWashers: false, inclDryers: false, inclFridges: false, inclEv: false, inclOtherBox: false, inclOther: '', pp: 'ppAreNot', excluded: '',
    assess: 'assessSeller', assessOther: '', fee: 'feeSeller', feeOther: '', holdover: '', discOther: '',
    sAgent: '', sAgentLic: '', sAgentRep: 'sAgentRepSeller', sBrok: '', sBrokLic: '', sBrokRep: 'sBrokRepSeller',
    bAgent: '', bAgentLic: '', bAgentRep: 'bAgentRepBuyer', bBrok: '', bBrokLic: '', bBrokRep: 'bBrokRepBuyer', intRelative: false, intLicensed: false,
    expires: addDays(3), expTime: '5:00', expAmPm: 'expPm'
  };
}
function repcBody(d) {
  const party = (k, v) => fS(k, 'Who pays', v, [[k + 'Seller', 'Seller'], [k + 'Buyer', 'Buyer'], [k + 'Split', 'Split equally'], [k + 'OtherBox', 'Other']]);
  return '<div class="grid2">' +
    fH('Parties and property') + fI('refDate', 'Offer reference date', d.refDate, 'date') + '<span></span>' +
    fI('buyer', 'Buyer (you or your entity)', d.buyer, 'text', { full: 1 }) + fI('seller', 'Seller', d.seller, 'text', { full: 1 }) +
    fI('addr', 'Street address', d.addr, 'text', { full: 1 }) + fI('city', 'City', d.city) + fI('county', 'County', d.county) + fI('zip', 'ZIP', d.zip) + fI('taxId', 'Tax ID (parcel) no.', d.taxId) +
    fH('1. Price and payment') + fI('price', 'Purchase price ($)', d.price, 'number') + fI('earnest', '(a) Earnest money ($)', d.earnest, 'number') + fI('loan', '(b) New loan ($)', d.loan, 'number') +
    fBox('<span style="font-size:13px">Loan type</span>' + fC('loanConv', 'Conventional', d.loanConv) + fC('loanFha', 'FHA', d.loanFha) + fC('loanVa', 'VA', d.loanVa) + fC('loanUsda', 'USDA', d.loanUsda)) +
    fI('sellerFin', '(c) Seller financing ($)', d.sellerFin, 'number') + fI('otherFin', '(d) Other ($)', d.otherFin, 'number') + fI('otherFinDesc', 'Other source (if any)', d.otherFinDesc, 'text', { full: 1, ph: 'HELOC, hard money loan, bridge loan…' }) +
    '<p class="hint full" style="margin:0">(e) Cash at settlement and the total are worked out for you from the lines above.</p>' +
    fH('2. Seller contributions') + fI('brokPct', 'Seller pays buyer\u2019s brokerage (%)', d.brokPct, 'number') + fI('brokAmt', '\u2026 plus ($)', d.brokAmt, 'number') + fI('closingCost', 'Seller pays toward closing costs ($)', d.closingCost, 'number') +
    fS('warranty', 'Home warranty', d.warranty, [['warrantyWont', 'Will not be included'], ['warrantyWill', 'Will be included']]) + fI('warrantyMax', 'Warranty up to ($)', d.warrantyMax, 'number') +
    fH('3. Buyer conditions') + fBox(fC('condDD', 'Due diligence condition', d.condDD) + fC('condAppraisal', 'Appraisal condition', d.condAppraisal) + fC('condFinance', 'Financing condition', d.condFinance) + fC('condSale', 'Subject to sale of buyer\u2019s property', d.condSale)) +
    fS('finSplit', 'If you cancel under the financing condition, seller keeps', d.finSplit, [['fin50', '50% of the earnest money'], ['finOther', 'Another % (below)']]) + fI('finPct', 'Other %', d.finPct, 'number') +
    fI('saleAddr', 'Address of the property you\u2019re selling (if that condition is checked)', d.saleAddr, 'text', { full: 1 }) +
    fH('4. Deadlines') + fI('ddSeller', 'Seller disclosure', d.ddSeller, 'date') + fI('ddDue', 'Due diligence', d.ddDue, 'date') + fI('ddAppraisal', 'Appraisal', d.ddAppraisal, 'date') + fI('ddFinance', 'Financing', d.ddFinance, 'date') + fI('ddSettle', 'Settlement', d.ddSettle, 'date') +
    fS('poss', 'Possession', d.poss, [['possRecord', 'Upon recording'], ['possHours', 'Hours after recording'], ['possDays', 'Calendar days after recording']]) +
    fH('5\u20136. Earnest money and addenda') + fI('emForm', 'Earnest money form', d.emForm, 'text', { ph: 'wire transfer' }) + fBox(fC('emTitle', 'Deposit it with a title insurance company (attach that addendum)', d.emTitle)) +
    fS('adds', 'Addenda', d.adds, [['addAreNot', 'There are no addenda'], ['addAre', 'There are addenda']]) + fI('addNums', 'Addendum numbers', d.addNums, 'text', { ph: '1, 2' }) +
    fH('7. Included and excluded items') + fBox(fC('inclWashers', 'Washers', d.inclWashers) + fC('inclDryers', 'Dryers', d.inclDryers) + fC('inclFridges', 'Refrigerators', d.inclFridges) + fC('inclEv', 'EV charging equipment', d.inclEv) + fC('inclOtherBox', 'Other (below)', d.inclOtherBox)) +
    fI('inclOther', 'Other included items', d.inclOther, 'text', { full: 1 }) + fS('pp', 'Other personal property by separate agreement', d.pp, [['ppAreNot', 'None'], ['ppAre', 'Yes, there is some']], true) +
    fI('excluded', 'Excluded items', d.excluded, 'text', { full: 1 }) +
    fH('8\u20139. Assessments, fees, holdover') + fS('assess', 'Special assessments', d.assess, [['assessSeller', 'Seller'], ['assessBuyer', 'Buyer'], ['assessSplit', 'Split equally'], ['assessOtherBox', 'Other']]) + fI('assessOther', 'If other, explain', d.assessOther) +
    party('fee', d.fee).replace('Who pays', 'Change-of-ownership fees') + fI('feeOther', 'If other, explain', d.feeOther) + fI('holdover', 'Holdover fee per day ($, $300 minimum)', d.holdover, 'number') +
    fI('discOther', '11(m) Other seller disclosures', d.discOther, 'text', { full: 1, ph: 'Rent roll, leases, 2 years of operating statements' }) +
    fH('28. Agents') + fI('sAgent', 'Seller\u2019s agent', d.sAgent) + fI('sAgentLic', 'License #', d.sAgentLic) + fS('sAgentRep', 'Represents', d.sAgentRep, [['sAgentRepSeller', 'Seller'], ['sAgentRepBoth', 'Both (limited agent)']]) + '<span></span>' +
    fI('sBrok', 'Seller\u2019s brokerage', d.sBrok) + fI('sBrokLic', 'License #', d.sBrokLic) + fS('sBrokRep', 'Represents', d.sBrokRep, [['sBrokRepSeller', 'Seller'], ['sBrokRepBoth', 'Both (limited agent)']]) + '<span></span>' +
    fI('bAgent', 'Your agent (blank if none)', d.bAgent) + fI('bAgentLic', 'License #', d.bAgentLic) + fS('bAgentRep', 'Represents', d.bAgentRep, [['bAgentRepBuyer', 'Buyer'], ['bAgentRepBoth', 'Both (limited agent)']]) + '<span></span>' +
    fI('bBrok', 'Your agent\u2019s brokerage', d.bBrok) + fI('bBrokLic', 'License #', d.bBrokLic) + fS('bBrokRep', 'Represents', d.bBrokRep, [['bBrokRepBuyer', 'Buyer'], ['bBrokRepBoth', 'Both (limited agent)']]) + '<span></span>' +
    fH('29\u201330. Disclosure and deadline') + fBox(fC('intRelative', 'Buyer is a relative of an agent or broker in this deal', d.intRelative) + fC('intLicensed', 'Buyer is a licensed Utah agent or broker', d.intLicensed)) +
    fI('expTime', 'Offer expires at (time)', d.expTime, 'text', { ph: '5:00' }) + fS('expAmPm', 'AM / PM', d.expAmPm, [['expPm', 'PM'], ['expAm', 'AM']]) + fI('expires', 'Offer expires on', d.expires, 'date') + '</div>';
}
function repcFill(d, w) {
  const t = w.t, b = w.b, n = v => +v || 0;
  const cash = n(d.price) - n(d.earnest) - n(d.loan) - n(d.sellerFin) - n(d.otherFin);
  t('refDate', longDate(d.refDate)); t('buyer', d.buyer); t('seller', d.seller); t('addr', d.addr); t('city', d.city); t('county', d.county); t('zip', d.zip); t('taxId', d.taxId);
  t('price', usdTxt(d.price)); t('earnest', usdTxt(d.earnest)); t('loan', usdTxt(d.loan)); ['loanConv', 'loanFha', 'loanVa', 'loanUsda'].forEach(k => d[k] && b(k));
  t('sellerFin', usdTxt(d.sellerFin)); t('otherFin', usdTxt(d.otherFin)); t('otherFinDesc', d.otherFinDesc);
  if (d.price) { t('cash', usdTxt(Math.max(0, cash))); t('total', usdTxt(d.price)) }
  t('brokPct', d.brokPct); t('brokAmt', usdTxt(d.brokAmt)); t('closingCost', usdTxt(d.closingCost)); b(d.warranty); if (d.warranty === 'warrantyWill') t('warrantyMax', usdTxt(d.warrantyMax));
  ['condDD', 'condAppraisal', 'condFinance', 'condSale'].forEach(k => d[k] && b(k));
  if (d.condFinance) { b(d.finSplit); if (d.finSplit === 'finOther') t('finPct', d.finPct) }
  if (d.condSale) t('saleAddr', d.saleAddr);
  t('ddSeller', longDate(d.ddSeller)); t('ddDue', longDate(d.ddDue)); t('ddAppraisal', longDate(d.ddAppraisal)); t('ddFinance', longDate(d.ddFinance)); t('ddSettle', longDate(d.ddSettle)); b(d.poss);
  t('emForm', d.emForm); if (d.emTitle) b('emTitle'); b(d.adds); if (d.adds === 'addAre' && d.addNums) { b('addNumsBox'); t('addNums', d.addNums) }
  ['inclWashers', 'inclDryers', 'inclFridges', 'inclEv', 'inclOtherBox'].forEach(k => d[k] && b(k)); if (d.inclOtherBox) t('inclOther', d.inclOther); b(d.pp); t('excluded', d.excluded);
  b(d.assess); if (d.assess === 'assessOtherBox') t('assessOther', d.assessOther); b(d.fee); if (d.fee === 'feeOtherBox') t('feeOther', d.feeOther);
  t('holdover', usdTxt(d.holdover)); t('discOther', d.discOther);
  t('sAgent', d.sAgent); t('sAgentLic', d.sAgentLic); if (d.sAgent) b(d.sAgentRep); t('sBrok', d.sBrok); t('sBrokLic', d.sBrokLic); if (d.sBrok) b(d.sBrokRep);
  t('bAgent', d.bAgent); t('bAgentLic', d.bAgentLic); if (d.bAgent) b(d.bAgentRep); t('bBrok', d.bBrok); t('bBrokLic', d.bBrokLic); if (d.bBrok) b(d.bBrokRep);
  if (d.intRelative) b('intRelative'); if (d.intLicensed) b('intLicensed');
  t('expTime', d.expTime); b(d.expAmPm); t('expires', longDate(d.expires));
}
// --- Addendum / Counteroffer ---
function addDefaults(p) {
  const prev = p.psa || {};
  return { num: '1', type: 'isAdd', psaDate: prev.refDate || '', prop: [p.address || p.name, p.city].filter(Boolean).join(', ') + (prev.parcel || (p.parcel && p.parcel.id) ? ' (parcel ' + (prev.parcel || p.parcel.id) + ')' : ''), terms: '', deadline: addDays(3), signer: OS.name || '' };
}
function addBody(d) {
  return '<div class="grid2">' + fI('num', 'Addendum / counteroffer no.', d.num) + fS('type', 'This is an', d.type, [['isAdd', 'Addendum'], ['isCounter', 'Counteroffer']]) +
    fI('psaDate', 'Reference date of the PSA it changes', d.psaDate, 'date') + '<span></span>' + fI('prop', 'Property', d.prop, 'text', { full: 1 }) +
    fT('terms', 'Terms (what this addendum changes or adds)', d.terms, '1. The Due Diligence Deadline is extended to March 1, 2027.\n2. Seller shall credit Buyer $5,000 at Settlement for roof repairs.') +
    '<p class="hint full" style="margin:-4px 0 0">About 10 lines fit on the form. Anything longer goes on an attached continuation page.</p>' +
    fI('deadline', 'Other side has until 5 PM MT on', d.deadline, 'date') + fI('signer', 'Your printed name', d.signer) + '</div>';
}
function addFill(d, w) {
  const t = w.t, b = w.b, M = ADD;
  t('num', d.num); b(d.type); t('psaDate', longDate(d.psaDate)); t('prop', d.prop); t('deadline', longDate(d.deadline)); t('signer', d.signer);
  const size = 9.5, wrap = (text, width) => {
    const out = []; String(text || '').split(/\r?\n/).forEach(par => {
      let line = ''; par.split(/\s+/).filter(Boolean).forEach(word => { const tryL = line ? line + ' ' + word : word; if (w.font.widthOfTextAtSize(tryL, size) > width && line) { out.push(line); line = word } else line = tryL });
      out.push(line);
    }); return out;
  };
  const lines = wrap(d.terms, M.lineW), slots = M.lines.length;
  const fits = lines.length <= slots && (lines.length < slots || w.font.widthOfTextAtSize(lines[slots - 1], size) <= M.lastW);
  const onForm = fits ? lines : lines.slice(0, slots - 1);
  onForm.forEach((ln, i) => w.raw(0, M.lineX, M.lines[i], ln, size));
  if (!fits) {
    w.raw(0, M.lineX, M.lines[slots - 1], '(Continued on the attached page.)', size);
    let rest = lines.slice(slots - 1), pg = null, y = 0;
    const head = () => { pg = w.addPage(); y = 60; w.rawOn(pg, M.lineX, y, 'Addendum / Counteroffer No. ' + (d.num || '') + ' \u2014 continued', 11, true); y += 14; w.rawOn(pg, M.lineX, y, d.prop || '', 9.5); y += 24 };
    head(); rest.forEach(ln => { if (y > 730) head(); w.rawOn(pg, M.lineX, y, ln, size); y += 14 });
    y += 24; if (y > 700) head();
    w.rawOn(pg, M.lineX, y, 'Seller\u2019s Initials ________   Date ________        Buyer\u2019s Initials ________   Date ________', 9.5);
  }
}
const KIND = {
  psa: { defaults: psaDefaults, body: psaBody, fill: psaFill, key: 'psa', note: d => 'Filled a PSA: ' + money(num(d.price)) + ', due diligence by ' + longDate(d.ddDue) + ', settlement by ' + longDate(d.ddSettle) + '.' },
  repc: { defaults: repcDefaults, body: repcBody, fill: repcFill, key: 'repc', note: d => 'Filled a REPC: ' + money(num(d.price)) + ', due diligence by ' + longDate(d.ddDue) + ', settlement by ' + longDate(d.ddSettle) + '.' },
  add: { defaults: addDefaults, body: addBody, fill: addFill, key: 'addendum', note: d => 'Filled ' + (d.type === 'isCounter' ? 'counteroffer' : 'addendum') + ' No. ' + (d.num || '') + '.' }
};
function formData(p, fid) {
  const k = KIND[FORMS[fid].kind], saved = { ...(p[k.key] || {}) };
  if (Array.isArray(saved.adds) && k.key === 'psa') { saved.adds.forEach(a => saved[a] = true); delete saved.adds } // older saves
  if (k.key === 'psa' && typeof saved.entity === 'boolean') { saved.ent = saved.entity ? 'e' : 'i'; delete saved.entity }
  return { ...k.defaults(p), ...saved, ...((ui.fd && ui.fd.fid === fid) ? ui.fd.d : {}) };
}
function formHTML() {
  const p = P.get(ui.sel); if (!p) return '<p class="hint">Pick a property first.</p>';
  const fid = ui.formId || defaultForm(p), F0 = FORMS[fid], k = KIND[F0.kind], d = formData(p, fid), bl = blankOf(fid);
  const tabs = '<div class="inl" style="margin:0 0 12px;flex-wrap:wrap">' + Object.entries(FORMS).map(([id, f]) => '<button type="button" data-act="pickform" data-f="' + id + '"' + (id === fid ? ' class="pri"' : '') + '>' + esc(f.short) + '</button>').join('') + '</div>';
  const blank = bl ? '<p class="hint">Blank form loaded: <b>' + esc(bl.name) + '</b>. <button class="lnk" type="button" data-act="formreload" style="padding:0;min-height:0">Replace it</button></p>'
    : '<div class="warn" style="margin-bottom:12px"><b>One-time step:</b> choose the blank <b>' + esc(F0.file) + '</b> from your computer. It\u2019s kept in your private database, not on your public site.<br><input id="formFile" type="file" accept="application/pdf" style="margin-top:8px"></div>';
  return '<div class="form"><h2>Contracts</h2><p class="hint" style="margin:-8px 0 12px">' + esc(p.name) + '</p>' + tabs +
    '<h3 style="margin:0 0 8px">' + esc(F0.title) + '</h3>' + blank + k.body(d) +
    '<div class="warn">This fills in the blanks only; the form\u2019s own wording isn\u2019t changed. A signed contract is binding, so have an attorney or your agent review it before you sign or send it. Signatures and signing dates are left for you.</div>' +
    '<div class="acts"><button class="pri" type="button" data-act="openform">Download filled ' + esc(F0.short) + '</button><button type="button" data-act="saveform">Save terms</button><button type="button" data-act="cancel">Back</button></div></div>';
}
async function buildForm(fid, d) {
  const { PDFDocument, StandardFonts, rgb } = await import('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm');
  const F0 = FORMS[fid], M = F0.map, bytes = Uint8Array.from(atob(blankOf(fid).b64), ch => ch.charCodeAt(0));
  const pdf = await PDFDocument.load(bytes), font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = pdf.getPages(), H = pg => pages[pg].getHeight(), ink = rgb(0.05, 0.1, 0.45);
  const w = {
    font,
    t: (key, value) => {
      const s = String(value ?? '').replace(/\s+/g, ' ').trim(); if (!s || !M.T[key]) return;
      const [pg, x, top, wd] = M.T[key]; if (!pages[pg]) return;
      let size = 10; while (size > 6 && font.widthOfTextAtSize(s, size) > wd) size -= 0.5;
      pages[pg].drawText(s, { x, y: H(pg) - top + 2.5, size, font, color: ink });
    },
    b: key => { const bx = M.B[key], o = M.bOff || [3.6, 3.2, 9]; if (!bx || !pages[bx[0]]) return; pages[bx[0]].drawText('X', { x: bx[1] + o[0], y: H(bx[0]) - bx[2] + o[1], size: o[2], font: bold, color: ink }) },
    raw: (pg, x, top, s, size) => pages[pg].drawText(String(s), { x, y: H(pg) - top + 2.5, size: size || 10, font, color: ink }),
    addPage: () => pdf.addPage([612, 792]),
    rawOn: (page, x, top, s, size, isBold) => page.drawText(String(s), { x, y: 792 - top, size: size || 10, font: isBold ? bold : font, color: isBold ? rgb(0, 0, 0) : ink })
  };
  if (M.cover) { const [pg, x, top, wd, h] = M.cover; pages[pg].drawRectangle({ x, y: H(pg) - top - h, width: wd, height: h, color: rgb(1, 1, 1) }) }
  KIND[F0.kind].fill(d, w);
  return await pdf.save();
}
function osettingsHTML() {
  const o = OS;
  return '<div class="form"><h2>Your info and letters</h2><p class="hint" style="margin:-8px 0 12px">Used to fill in your letters and LOIs. Merge fields: {{owner_name}}, {{owner_greeting}}, {{owner_mailing}}, {{property_address}}, {{property_city}}, {{units}}, {{date}}, {{your_name}}, {{your_company}}, {{your_phone}}, {{your_email}}, {{your_city}}.</p><div class="grid2">' +
    F('sName', 'Your name', o.name, 'text') + F('sCompany', 'Company or entity (optional)', o.company, 'text') +
    F('sStreet', 'Return street address', o.street, 'text', { full: 1 }) + F('sCity', 'City, state ZIP', o.city, 'text', { full: 1, ph: 'Midvale, UT 84047' }) +
    F('sPhone', 'Phone', o.phone, 'tel') + F('sEmail', 'Email', o.email, 'email') +
    F('sCadence', 'Days between touches', o.cadence || 30, 'number') +
    '<label class="full">First letter<textarea id="sLetter" style="min-height:280px">' + esc(o.letter || DEFAULT_LETTER) + '</textarea></label>' +
    '<label class="full">Follow-up letter<textarea id="sFollow" style="min-height:220px">' + esc(o.followup || DEFAULT_FOLLOWUP) + '</textarea></label>' +
    '</div><p class="hint">The starting wording is a plain template. Rewrite it in your own voice; owners respond to letters that sound like a real person.</p>' +
    '<div class="acts"><button class="pri" type="button" data-act="saveosettings">Save</button><button type="button" data-act="cancel">Back</button></div></div>';
}
function mailingCSV(ps) {
  const rows = [], seen = new Set();
  for (const p of ps) {
    const c = owner(p); if (!c || !c.address || NO_MAIL.includes(ostat(p))) continue;
    const key = p.id; if (seen.has(key)) continue; seen.add(key);
    const a = splitAddr(c.address);
    rows.push([c.name || '', c.company || '', a.street, a.city, a.state, a.zip, c.address, p.name, p.address, p.city, p.state, p.units ?? '', ostat(p), (p.outreach && p.outreach.touches) || 0, p.id]);
  }
  return { rows: rows.length, csv: toCSV(['owner_name', 'owner_company', 'mail_street', 'mail_city', 'mail_state', 'mail_zip', 'mail_full', 'property_name', 'property_address', 'property_city', 'property_state', 'units', 'outreach_status', 'letters_and_calls', 'property_id'], rows) };
}
async function outreachAction(a, t) {
  const p = P.get(ui.sel);
  if (a === 'osettings') { go('osettings'); return true }
  if (a === 'saveosettings') {
    const o = { name: $('#sName').value.trim(), company: $('#sCompany').value.trim(), street: $('#sStreet').value.trim(), city: $('#sCity').value.trim(), phone: $('#sPhone').value.trim(), email: $('#sEmail').value.trim(), cadence: num($('#sCadence').value) || 30, letter: $('#sLetter').value, followup: $('#sFollow').value, updatedAt: new Date().toISOString() };
    try { await setDoc(doc(fdb, 'settings', 'outreach'), o); OS = o; flash('Saved your info and letters.'); ui.tab = 'outreach'; go('list') } catch (x) { fail(x) } return true;
  }
  if (a === 'mkletters') { ui.letterIds = [...ui.osel].filter(id => P.has(id)); ui.letterBack = 'list'; go('letters'); return true }
  if (a === 'mkletter1') { ui.letterIds = [ui.sel]; ui.letterBack = 'prop'; go('letters'); return true }
  if (a === 'openletters' || a === 'marksentL') {
    ui.letterKind = $('#lKind').value;
    const ps = (ui.letterIds || []).map(i => P.get(i)).filter(Boolean).filter(x => { const c = owner(x); return c && c.address && !NO_MAIL.includes(ostat(x)) });
    if (a === 'openletters') {
      const tpl = ui.letterKind === 'followup' ? (OS.followup || DEFAULT_FOLLOWUP) : (OS.letter || DEFAULT_LETTER);
      const ret = [OS.name, OS.company, OS.street, OS.city].filter(Boolean).join('\n');
      printWindow((ui.letterKind === 'followup' ? 'Follow-up letters' : 'Letters') + ' (' + ps.length + ')', ps.map(x => '<div class="pg">' + (ret ? '<div style="margin-bottom:28px">' + esc(ret) + '</div>' : '') + esc(fillTpl(tpl, x, owner(x))) + '</div>').join(''));
    } else {
      t.disabled = true; try { for (const x of ps) await logTouch(P.get(x.id) || x, 'Letter', (ui.letterKind === 'followup' ? 'Follow-up letter' : 'First letter') + ' mailed to the owner.'); flash('Logged ' + ps.length + ' letter' + (ps.length === 1 ? '' : 's') + ' as sent.'); ui.osel.clear(); if (ui.letterBack === 'prop') go('prop'); else { ui.tab = 'outreach'; go('list') } } catch (x) { fail(x); t.disabled = false }
    }
    return true;
  }
  if (a === 'marksent') { ui.letterIds = [...ui.osel].filter(id => P.has(id)); ui.letterBack = 'list'; go('letters'); return true }
  if (a === 'exportmail') {
    const ps = ui.osel.size ? [...ui.osel].map(i => P.get(i)).filter(Boolean) : outList();
    const m = mailingCSV(ps); if (!m.rows) { status('No owners with mailing addresses in this list. Add owner contacts with mailing addresses first.', 'err'); return true }
    const el = document.createElement('a'); el.href = URL.createObjectURL(new Blob([m.csv], { type: 'text/csv' })); el.download = 'mailing-list-' + today() + '.csv'; document.body.appendChild(el); el.click(); el.remove();
    flash('Exported ' + m.rows + ' owner' + (m.rows === 1 ? '' : 's') + (ps.length > m.rows ? '. ' + (ps.length - m.rows) + ' skipped (no mailing address, or marked not to contact).' : '.')); return true;
  }
  if (a === 'ologletter' && p) { t.disabled = true; try { await logTouch(p, 'Letter') } catch (x) { fail(x) } t.disabled = false; return true }
  if (a === 'ologcall' && p) { t.disabled = true; try { await logTouch(p, 'Call') } catch (x) { fail(x) } t.disabled = false; return true }
  if (a === 'mkloi') { ui.loi = null; go('loi'); return true }
  if (a === 'mkform') { ui.fd = null; ui.formId = null; const p0 = P.get(ui.sel); if (p0) await loadBlank(defaultForm(p0)); go('form'); return true }
  if (a === 'pickform') { const fid = t.dataset.f; ui.fd = null; ui.formId = fid; await loadBlank(fid); go('form'); return true }
  if (a === 'formreload') { const fid = ui.formId || defaultForm(p); ui.fd = { fid, d: readForm() }; delete blanks[fid]; go('form'); return true }
  if ((a === 'saveform' || a === 'openform') && p) {
    const fid = ui.formId || defaultForm(p), K = KIND[FORMS[fid].kind], d = { ...formData(p, fid), ...readForm() }; ui.fd = { fid, d };
    const f = $('#formFile'); if (f && f.files && f.files[0]) { try { await saveBlank(fid, f.files[0]) } catch (x) { status(x.message || String(x), 'err'); return true } }
    try { await put('properties', { ...p, [K.key]: d, updatedAt: new Date().toISOString() }) } catch (x) { fail(x); return true }
    if (a === 'saveform') { flash('Saved the ' + FORMS[fid].short + ' terms for this property.'); go('form'); return true }
    if (!blankOf(fid)) { status('Choose the blank ' + FORMS[fid].file + ' first (top of this form).', 'err'); return true }
    t.disabled = true;
    try {
      const out = await buildForm(fid, d);
      const el = document.createElement('a'); el.href = URL.createObjectURL(new Blob([out], { type: 'application/pdf' }));
      el.download = FORMS[fid].short + ' - ' + String(p.address || p.name || 'property').replace(/[^\w .-]/g, '').trim() + '.pdf'; document.body.appendChild(el); el.click(); el.remove();
      await put('notes', { id: rid('n'), kind: 'Note', text: K.note(d), at: new Date().toISOString(), pid: p.id, cid: owner(p) ? owner(p).id : null });
      flash('Downloaded the filled ' + FORMS[fid].short + '.'); go('form');
    } catch (x) { fail(x) }
    t.disabled = false; return true;
  }
  if (a === 'openloi' && p) {
    const d = { buyer: $('#xBuyer').value.trim(), seller: $('#xSeller').value.trim(), price: $('#xPrice').value, earnest: $('#xEarnest').value, dd: $('#xDD').value, close: $('#xClose').value, fin: $('#xFin').value, expire: $('#xExpire').value, other: $('#xOther').value.trim() };
    ui.loi = d;
    const addr = [p.address, p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const rows = [['Buyer', d.buyer], ['Seller', d.seller || 'Owner of record'], ['Property', addr + (p.units ? ' (' + p.units + ' units)' : '') + (p.parcel && p.parcel.id ? ', parcel ' + p.parcel.id : '')],
      ['Purchase price', money(num(d.price))], ['Earnest money', d.earnest ? money(num(d.earnest)) + ', deposited with a mutually agreed title company within 3 business days of a signed purchase agreement' : ''],
      ['Financing', d.fin], ['Due diligence', d.dd + ' days after the signed purchase agreement and receipt of seller documents, to review the property, title, leases and financials. Buyer may cancel for any reason during this period and receive the earnest money back.'],
      ['Closing', 'Within ' + d.close + ' days after due diligence ends.'], ['Seller documents', d.other || 'Rent roll, current leases, two years of operating statements, utility bills and any service contracts.'],
      ['Closing costs', 'Split according to local custom.'], ['Expiration', 'This letter expires ' + d.expire + ' days from the date below if not signed by both parties.']].filter(r => r[1]);
    const html = '<div class="pg" style="white-space:normal"><p>' + esc(new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })) + '</p><h1>Letter of Intent to Purchase</h1><p>This letter sets out the main terms under which ' + esc(d.buyer || 'Buyer') + ' proposes to buy the property below.</p><table>' + rows.map(r => '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td></tr>').join('') + '</table>' +
      '<p style="margin-top:18px"><b>Non-binding.</b> This letter is an expression of interest only. It does not create a binding agreement, and neither party is bound until both sign a definitive purchase agreement.</p>' +
      '<table style="margin-top:40px;table-layout:fixed"><tr><td style="border:0;font-weight:normal;width:50%">Buyer<br><br>______________________________<br>' + esc(d.buyer) + '<br>Date: ____________</td><td style="border:0;font-weight:normal;width:50%">Seller<br><br>______________________________<br>' + esc(d.seller || 'Owner of record') + '<br>Date: ____________</td></tr></table></div>';
    printWindow('LOI · ' + p.name, html);
    try { await put('notes', { id: rid('n'), kind: 'Note', text: 'Drafted an LOI: ' + money(num(d.price)) + ', ' + d.fin + ', ' + d.dd + '-day due diligence.', at: new Date().toISOString(), pid: p.id, cid: owner(p) ? owner(p).id : null }) } catch (x) { }
    return true;
  }
  return false;
}
body.addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset && t.dataset.osel) { t.checked ? ui.osel.add(t.dataset.osel) : ui.osel.delete(t.dataset.osel); renderPanel(true); return }
  if (t.id === 'oAll') { outList().forEach(p => t.checked ? ui.osel.add(p.id) : ui.osel.delete(p.id)); renderPanel(true); return }
  if (t.id === 'oStatF') { ui.of.status = t.value; renderPanel(true); return }
  if (t.id === 'oDueF') { ui.of.due = t.checked; renderPanel(true); return }
  const p = P.get(ui.sel); if (!p) return;
  if (t.id === 'oStatus') { t.blur(); try { await put('properties', { ...p, outreach: { ...(p.outreach || {}), status: t.value }, updatedAt: new Date().toISOString() }) } catch (x) { fail(x) } }
  if (t.id === 'oNext') { try { await put('properties', { ...p, outreach: { ...(p.outreach || {}), nextTouch: t.value }, updatedAt: new Date().toISOString() }) } catch (x) { fail(x) } }
});

/* ---------- start ---------- */
renderPipe(); renderPanel(true);
