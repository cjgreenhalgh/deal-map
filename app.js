// Deal map: properties, contacts and activity on Google Maps, saved in Firebase.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, collection, doc, setDoc, deleteDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const CFG = window.DEAL_MAP_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STAGES = ['Lead', 'Contacted', 'Interested', 'Underwriting', 'LOI', 'Under contract', 'Closed', 'Dead'];
const SC = { 'Lead': '#55554f', 'Contacted': '#2f6fdc', 'Interested': '#0e9aa7', 'Underwriting': '#7b4fd6', 'LOI': '#e07b00', 'Under contract': '#d1342b', 'Closed': '#111111', 'Dead': '#b5b5ae' };
const TYPES = ['Self Storage', 'Industrial', 'Flex', 'Retail', 'Office', 'Land', 'Multifamily', 'Mixed use', 'Hospitality', 'Other'];
const ROLES = ['Owner', 'Broker', 'Tenant', 'Lender', 'Attorney', 'Other'];
const KINDS = ['Call', 'Email', 'Text', 'Meeting', 'Note'];

const P = new Map(), C = new Map(), N = new Map();
const loaded = { properties: false, contacts: false, notes: false };
let fdb = null, gmap = null, Marker = null, Pin = null, geocoder = null, infoWin = null, searchMarker = null, tmpPin = null, pending = false;
const pinMarkers = new Map();
const ui = { tab: 'props', view: 'list', sel: null, selC: null, sort: 'updated', f: { q: '', stage: '', type: '', tag: '', due: false }, picking: false, imp: null, from: null, draft: null, linkTo: null };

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
  for (const [col, store] of [['properties', P], ['contacts', C], ['notes', N]]) {
    unsubs.push(onSnapshot(collection(fdb, col), s => {
      store.clear(); s.forEach(d => store.set(d.id, { ...d.data(), id: d.id }));
      loaded[col] = true; refresh();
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
    infoWin = new InfoWindow();
    // put "Fit pins" in Google's own control row so it never covers Map/Satellite
    const fit = $('#bFit');
    Object.assign(fit.style, { margin: '10px', background: '#fff', color: '#111', border: '0', borderRadius: '2px', boxShadow: 'rgba(0,0,0,.3) 0 1px 4px -1px', height: '40px', minHeight: '40px', padding: '0 14px', fontSize: '15px', fontWeight: '500', cursor: 'pointer' });
    gmap.controls[google.maps.ControlPosition.TOP_RIGHT].push(fit);
    setupParcels(fit.style.cssText);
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
  const pin = new Pin({ background: color, borderColor: selected ? '#ffe600' : 'rgba(0,0,0,.35)', glyphColor: '#ffffff', scale: selected ? 1.35 : 1 });
  if (glyph) pin.glyph = glyph;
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
    const m = new Marker({ map: gmap, position: { lat: p.lat, lng: p.lng }, title: p.name + (p.city ? ' · ' + p.city : ''), content: pinEl(SC[p.stage] || SC.Lead, sel), zIndex: sel ? 1000 : 1, gmpClickable: true });
    m._k = key; m.addListener('click', () => openProp(id, false));
    pinMarkers.set(id, m);
  }
}

/* ---------- parcel layer (free state data: Utah and Colorado) ---------- */
const PARCEL_SRC = [
  { st: 'UT', label: 'Utah parcels', box: [36.99, -114.06, 42.01, -109.04], max: 2000, idKey: 'PARCEL_ID',
    url: 'https://services1.arcgis.com/99lidPhWCzftIe9K/ArcGIS/rest/services/Parcels_Utah_LIR/FeatureServer/0',
    fields: 'PARCEL_ID,COUNTY_NAME,PARCEL_ADD,PARCEL_CITY,TOTAL_MKT_VALUE,LAND_MKT_VALUE,PARCEL_ACRES,PROP_CLASS,HOUSE_CNT,BLDG_SQFT,FLOORS_CNT,BUILT_YR,EFFBUILT_YR,CONST_MATERIAL,CURRENT_ASOF' },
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
    try {
      const r = await fetch(s.url + '/query?' + q); const j = await r.json();
      if (j.error) throw new Error(j.error.message || 'query failed');
      (j.features || []).forEach(f => { f.properties = { ...(f.properties || {}), _src: s.st }; got.push(f) });
    } catch (e) { if (req === parcelReq) parcelNote('Couldn\u2019t load ' + s.label + ' right now'); console.warn(s.label, e) }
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
    return { st, id: pv(f, 'PARCEL_ID'), county: pv(f, 'COUNTY_NAME'), address: pv(f, 'PARCEL_ADD'), city: pv(f, 'PARCEL_CITY'), acres: num(pv(f, 'PARCEL_ACRES')), sf: num(pv(f, 'BLDG_SQFT')), yearBuilt: yr, value: num(pv(f, 'TOTAL_MKT_VALUE')),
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
  infoWin.setContent(el); infoWin.setPosition(latLng); infoWin.open({ map: gmap });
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
  searchMarker = new Marker({ map: gmap, position: { lat, lng }, content: pinEl('#ffe600', false), zIndex: 2000, gmpClickable: true });
  const dupe = nearDupe(lat, lng);
  const el = document.createElement('div'); el.className = 'iw';
  const b = document.createElement('b'); b.textContent = name; el.appendChild(b);
  const sm = document.createElement('small'); sm.textContent = place.formattedAddress || ''; el.appendChild(sm);
  const btn = document.createElement('button'); btn.type = 'button';
  if (dupe) { btn.textContent = 'Open ' + dupe.name; btn.onclick = () => { infoWin.close(); clearFound(); openProp(dupe.id, true) } }
  else { btn.textContent = 'Add to Deal map'; btn.onclick = () => { infoWin.close(); clearFound(); ui.draft = { stage: 'Lead', ...pre }; ui.tab = 'props'; go('pform'); showTmp(lat, lng) } }
  el.appendChild(btn);
  if (dupe) { const n = document.createElement('small'); n.style.margin = '8px 0 0'; n.textContent = 'Already on your map.'; el.appendChild(n) }
  infoWin.setContent(el); infoWin.open({ map: gmap, anchor: searchMarker });
  searchMarker.addListener('click', () => infoWin.open({ map: gmap, anchor: searchMarker }));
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
function sorted(list) { const s = ui.sort; return list.sort((a, b) => s === 'name' ? (a.name || '').localeCompare(b.name || '') : s === 'follow' ? (a.followUp || '9999').localeCompare(b.followUp || '9999') : s === 'stage' ? STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) : (b.updatedAt || '').localeCompare(a.updatedAt || '')) }
function renderPipe() {
  const counts = {}; for (const p of P.values()) counts[p.stage] = (counts[p.stage] || 0) + 1;
  $('#pipe').innerHTML = STAGES.map(s => '<button type="button" data-s="' + esc(s) + '" style="--c:' + SC[s] + '" class="' + (ui.f.stage === s ? 'on' : '') + '" aria-pressed="' + (ui.f.stage === s) + '"><b>' + (counts[s] || 0) + '</b><span>' + esc(s) + '</span></button>').join('');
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
  if (!force && ['pform', 'cform', 'import'].includes(ui.view)) return;
  if (!force && a && body.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { pending = true; return }
  pending = false;
  $('#tProps').classList.toggle('on', ui.tab === 'props'); $('#tCons').classList.toggle('on', ui.tab === 'contacts');
  const v = ui.view;
  body.innerHTML = v === 'prop' ? propHTML() : v === 'contact' ? contactHTML() : v === 'pform' ? pformHTML() : v === 'cform' ? cformHTML() : v === 'import' ? importHTML() : ui.tab === 'contacts' ? clistHTML() : plistHTML();
  if (v === 'pform') wirePform();
}
body.addEventListener('focusout', () => setTimeout(() => { if (pending && !(body.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) renderPanel() }, 0));

function plistHTML() {
  if (!loaded.properties) return '<p class="hint">Loading…</p>';
  if (!P.size) return '<div class="empty"><h2>No properties yet</h2><p>Search Google Maps above the map and click "Add to Deal map", right-click anywhere on the map, or import a CSV.</p><div class="acts"><button class="pri" type="button" data-act="add">Add property</button><button type="button" data-act="import">Import CSV</button></div></div>';
  const list = sorted(filtered());
  const head = '<div class="listhead"><span>' + list.length + ' of ' + P.size + ' shown</span><select id="sort" aria-label="Sort">' + [['updated', 'Recently updated'], ['name', 'Name'], ['stage', 'Stage'], ['follow', 'Follow-up date']].map(([k, t]) => '<option value="' + k + '"' + (ui.sort === k ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>';
  if (!list.length) return head + '<p class="hint">Nothing matches these filters.</p>';
  return head + list.slice(0, 500).map(p => '<button class="row" type="button" data-p="' + esc(p.id) + '" style="--c:' + (SC[p.stage] || SC.Lead) + '"><span class="dot"></span><span><b>' + esc(p.name) + '</b><small>' + esc([p.city, p.state].filter(Boolean).join(', ') || p.address || '') + (p.type ? ' · ' + esc(p.type) : '') + '</small></span><span class="r">' + esc(p.stage) + (p.followUp ? '<br><span class="' + (isDue(p) ? 'due' : '') + '">Follow up ' + esc(fmtDate(p.followUp)) + '</span>' : '') + (hasPin(p) ? '' : '<br><span class="nopin">No pin</span>') + '</span></button>').join('') + (list.length > 500 ? '<p class="hint">Showing the first 500. Narrow with search or filters.</p>' : '');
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
  const kv = [['Type', esc(p.type)], ['County', esc(p.county ? p.county + (p.state ? ', ' + p.state : '') : '')], ['Phone', esc(p.phone)], ['Website', web ? '<a href="' + esc(web) + '" target="_blank" rel="noopener">' + esc(p.website) + '</a>' : esc(p.website)], ['Acres', p.acres != null ? esc(p.acres) : ''], ['Building SF', p.sf != null ? esc(Number(p.sf).toLocaleString()) : ''], ['Price', esc(money(p.price))], ['Follow-up', p.followUp ? '<span class="' + (isDue(p) ? 'due' : '') + '">' + esc(fmtDate(p.followUp)) + '</span>' : ''], ['Parcel ID', esc(p.parcel && p.parcel.id)], ['Year built', esc(p.parcel && p.parcel.yearBuilt)], ['County value', esc(p.parcel && p.parcel.value ? money(p.parcel.value) : '')], ['Last sale', esc(p.parcel && p.parcel.lastSale)], ['Source', esc(p.source)], ['Tags', (p.tags || []).length ? '<span class="tags">' + p.tags.map(t => '<span>' + esc(t) + '</span>').join('') + '</span>' : ''], ['Open in', links]].filter(x => x[1]);
  const linked = (p.contactIds || []).map(i => C.get(i)).filter(Boolean);
  const others = [...C.values()].filter(c => !(p.contactIds || []).includes(c.id)).sort((a, b) => (a.name || a.company || '').localeCompare(b.name || b.company || ''));
  return '<button class="lnk back" type="button" data-act="back">← All properties</button>' +
    '<div class="dh"><div><h2>' + esc(p.name) + '</h2><div class="addr">' + esc(addr || 'No address') + (hasPin(p) ? '' : ' · <span class="nopin">No pin</span>') + '</div></div><button type="button" data-act="editp">Edit</button></div>' +
    '<div class="stagesel" style="--c:' + (SC[p.stage] || SC.Lead) + '"><label>Stage<select id="qStage">' + STAGES.map(s => '<option' + (s === p.stage ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></label></div>' +
    '<dl class="kv">' + kv.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('') + '</dl>' +
    '<h3>Contacts</h3>' + (linked.length ? linked.map(c => '<div class="cl"><span><button class="lnk" type="button" data-c="' + esc(c.id) + '" style="padding:0;min-height:0;font-weight:600">' + esc(c.name || c.company) + '</button><small>' + esc([c.role, c.phone, c.email].filter(Boolean).join(' · ')) + '</small></span><button class="lnk" type="button" data-unlink="' + esc(c.id) + '">Unlink</button></div>').join('') : '<p class="hint">No contacts linked.</p>') +
    '<div class="inl">' + (others.length ? '<select id="linkSel" aria-label="Contact to link"><option value="">Link an existing contact…</option>' + others.map(c => '<option value="' + esc(c.id) + '">' + esc(c.name || c.company) + (c.name && c.company ? ' (' + esc(c.company) + ')' : '') + '</option>').join('') + '</select><button type="button" data-act="link">Link</button>' : '') + '<button type="button" data-act="newcon">New contact</button></div>' +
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
    F('fPhone', 'Phone', p.phone, 'tel') + F('fWeb', 'Website', p.website, 'url') + F('fAcres', 'Acres', p.acres, 'number') + F('fSf', 'Building SF', p.sf, 'number') + F('fPrice', 'Price ($)', p.price, 'number') + F('fFollow', 'Follow-up date', p.followUp, 'date') +
    F('fTags', 'Tags (comma separated)', (p.tags || []).join(', '), 'text', { full: 1, ph: 'Cache Valley, off-market' }) + F('fSource', 'Source', p.source, 'text', { full: 1, ph: 'Drive-by, broker, scan…' }) +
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
  tmpPin = new Marker({ map: gmap, position: { lat: la, lng: ln }, content: pinEl('#ffe600', true), zIndex: 3000 });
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
addEventListener('keydown', e => { if (e.key === 'Escape' && ui.picking) { ui.picking = false; status('') } });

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
  showTmp(null); ui.picking = false; status(''); const d = ui.draft; ui.draft = null; ui.imp = null;
  if (ui.view === 'cform') { if (d && d.id) { ui.selC = d.id; go('contact') } else if (ui.linkTo) { ui.sel = ui.linkTo; ui.linkTo = null; go('prop') } else go('list') }
  else if (ui.view === 'pform' && d && d.id) { ui.sel = d.id; go('prop') } else go('list')
}
$('#tProps').onclick = () => { ui.tab = 'props'; go('list') };
$('#tCons').onclick = () => { ui.tab = 'contacts'; go('list') };
$('#bAdd').onclick = () => newProp();
$('#bContact').onclick = () => { ui.linkTo = null; ui.draft = { role: 'Owner' }; go('cform') };
$('#bImport').onclick = () => $('#file').click();
$('#q').addEventListener('input', e => { ui.f.q = e.target.value; renderPins(); if (ui.view === 'list') renderPanel(true) });
$('#fType').onchange = e => { ui.f.type = e.target.value; ui.view = 'list'; refresh(); renderPanel(true) };
$('#fTag').onchange = e => { ui.f.tag = e.target.value; ui.view = 'list'; refresh(); renderPanel(true) };
$('#fDue').onchange = e => { ui.f.due = e.target.checked; ui.view = 'list'; ui.tab = 'props'; refresh(); renderPanel(true) };

body.addEventListener('click', async e => {
  const t = e.target.closest('[data-p],[data-c],[data-act],[data-unlink],[data-delnote]'); if (!t) return;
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
    const p = { ...d, id: d.id || rid('p'), name, stage: $('#fStage').value, type: $('#fTypeIn').value.trim(), address: $('#fAddr').value.trim(), city: $('#fCity').value.trim(), state: $('#fState').value.trim().toUpperCase(), zip: $('#fZip').value.trim(), county: $('#fCounty').value.trim(), lat: num($('#fLat').value), lng: num($('#fLng').value), phone: $('#fPhone').value.trim(), website: $('#fWeb').value.trim(), acres: num($('#fAcres').value), sf: num($('#fSf').value), price: num($('#fPrice').value), followUp: $('#fFollow').value, tags: tagsOf($('#fTags').value), source: $('#fSource').value.trim(), contactIds: d.contactIds || [], createdAt: d.createdAt || now, updatedAt: now };
    t.disabled = true;
    try {
      if (!d.id && d.parcel && d.parcel.owner && !(p.contactIds || []).length) { // new property from a parcel: add the owner as a contact
        const key = d.parcel.owner.toLowerCase(); let c = [...C.values()].find(x => (x.name || x.company || '').toLowerCase() === key);
        if (!c) { c = { id: rid('c'), name: '', company: d.parcel.owner, role: 'Owner', phone: '', email: '', address: d.parcel.ownerMail || '', tags: ['From parcel records'], createdAt: now, updatedAt: now }; await put('contacts', c) }
        p.contactIds = [c.id];
      }
      await put('properties', p); showTmp(null); ui.draft = null; flash('Saved ' + p.name + '.'); openProp(p.id, true)
    } catch (x) { fail(x); t.disabled = false } return
  }
  if (a === 'savec') {
    const d = ui.draft || {}; const name = $('#cName').value.trim(), co = $('#cCo').value.trim(); if (!name && !co) { status('Give the contact a name or company.', 'err'); return }
    const now = new Date().toISOString(); const c = { ...d, id: d.id || rid('c'), name, company: co, role: $('#cRole').value, phone: $('#cPhone').value.trim(), email: $('#cEmail').value.trim(), address: $('#cAddr').value.trim(), tags: tagsOf($('#cTags').value), createdAt: d.createdAt || now, updatedAt: now };
    t.disabled = true;
    try { await put('contacts', c); if (ui.linkTo && P.get(ui.linkTo)) { const p = { ...P.get(ui.linkTo) }; p.contactIds = [...new Set([...(p.contactIds || []), c.id])]; p.updatedAt = now; await put('properties', p); ui.sel = ui.linkTo; ui.linkTo = null; ui.draft = null; go('prop') } else { ui.draft = null; ui.selC = c.id; ui.tab = 'contacts'; go('contact') } } catch (x) { fail(x); t.disabled = false } return
  }
  if (a === 'doimport') { runImport(t); return }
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

/* ---------- start ---------- */
renderPipe(); renderPanel(true);
