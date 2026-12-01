import { bufferLimit, estimateDownload, megabytes } from './buffer.mjs';
import { extensionRequest } from '../import/extension.mjs';
import { loadHistory } from '../import/nict.mjs';
import { preparePlayback } from './playback.mjs';
import { FrameStore } from '../export/frames.mjs';
import { attachExports } from '../export/actions.mjs';
import { tcrAcknowledgement } from '../providers/jma.mjs';
import { discover, products, getProduct, isJma } from '../providers/catalogue.mjs';
import { observationStatus } from '../core/metadata.mjs';
import { createSequence } from '../core/sequence.mjs';

const $ = id => document.getElementById(id);
const controls = ['previous', 'play', 'next', 'timeline', 'zoom-in', 'zoom-out', 'fit'];
const cache = new Map();
const store = new FrameStore();
const link = new URL(location.href);
const requestedRegion = link.searchParams.get('region');
const sat = link.searchParams.get('satellite');
$('satellite').value = ['goes19','meteosat9'].includes(sat) ? sat : 'himawari9';
const requestedBand = link.searchParams.get('product');
const initialRegion = requestedRegion === 'australia' ? 'australia' : 'full-disc';
const initialBand = ['b13', 'b08', 'trm'].includes(requestedBand) ? requestedBand : 'trm';
let product = getProduct(`jma.himawari9.${initialRegion}.${initialBand}`);
$('region').value = initialRegion;
const linkWarnings = [];
if (requestedRegion && !['full-disc', 'australia'].includes(requestedRegion)) linkWarnings.push('Unknown region in link. Showing Full disc.');
if (requestedBand && !products.some(p=>p.satelliteId===$('satellite').value && p.band===requestedBand)) linkWarnings.push('Unknown product in link. Showing True Color Reproduction.');
if (linkWarnings.length) {
  $('link-status').textContent = linkWarnings.join(' ');
  $('link-status').hidden = false;
}
function updateLink() {
  const url = new URL(location.href);
  url.searchParams.set('satellite', $('satellite').value);
  url.searchParams.set('region', $('region').value);
  url.searchParams.set('product', product.band.toLowerCase());
  history.replaceState(null, '', url);
  url.searchParams.delete('embed');
  $('standalone').href = url.href;
}
let catalogue = [], sequence, index = 0, playing = false, timer, request, revision = 0;
let frameDelay = 250;
let playback, preparing, preparationRevision = 0;
let estimateJob, estimatePromise, estimate;
function sizeStatus(){ $('download-size').textContent=estimate ? `${estimate.exact ? 'Images' : 'Est. images'} ${megabytes(estimate.bytes)} / ${$('buffer-limit').value} MB${estimate.bytes>Number($('buffer-limit').value)*1000000 ? ' · choose fewer hours or raise Buffer' : ''}` : 'Download size unknown'; }
$('buffer-limit').onchange=()=>{stop();playback?.close();playback=undefined;try{store.limitBytes=bufferLimit($('buffer-limit').value);$('buffer-limit').setCustomValidity('');sizeStatus();}catch(e){$('buffer-limit').setCustomValidity(e.message);$('buffer-limit').reportValidity();}};
let zoom = 1, panX = 0, panY = 0, drag;
const format = value => new Date(value).toISOString().replace('T', ' ').replace(':00.000Z', ' UTC');
const setStatus = text => { $('status').textContent = text; $('status').classList.toggle('sr-only', text === 'Image loaded.' || text.startsWith('Playing')); };
const playIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 4 12 8-12 8z"/></svg>';
const pauseIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>';

function stop() {
  playing = false; clearTimeout(timer);
  preparing?.abort(); preparing = undefined; preparationRevision++; $('cancel').hidden = true;
  $('play').innerHTML = playIcon;
  $('play').setAttribute('aria-label', 'Play observations');
}
function transform() { for (const id of ['image','playback-image']) $(id).style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`; }
function fit() { zoom = 1; panX = panY = 0; transform(); }
function clearImage() {
  $('playback-image').hidden = true;
  document.querySelectorAll('[data-export]').forEach(button => { button.disabled = true; });
  $('image').hidden = true; $('image').removeAttribute('src'); $('placeholder').hidden = false;
  $('observation').textContent = 'Not loaded'; $('observation').removeAttribute('datetime');
  $('age').textContent = ''; $('dimensions').textContent = '';
  for (const id of ['zoom-in', 'zoom-out', 'fit']) $(id).disabled = true;
}
function fail(error) {
  stop(); clearImage(); $('placeholder').textContent = 'Image unavailable';
  $('error').textContent = error; $('error').hidden = false; $('retry').hidden = false;
  setStatus('Loading stopped.');
}
function begin() {
  request?.abort(); request = new AbortController(); revision++;
  $('error').hidden = $('retry').hidden = true; $('cancel').hidden = false;
  return { signal: request.signal, token: revision };
}
function remember(id, url) {
  cache.set(id, url);
  while (cache.size > 12) { const key = cache.keys().next().value; URL.revokeObjectURL(cache.get(key)); cache.delete(key); }
}
async function show(next) {
  if (!sequence) return false;
  const { signal, token } = begin();
  index = Math.max(0, Math.min(next, sequence.frames.length - 1));
  const frame = sequence.frames[index];
  $('timeline').value = index; $('timeline').setAttribute('aria-valuetext', format(frame.observedAt));
  $('position').textContent = `${index + 1} / ${sequence.frames.length}`;
  clearImage(); $('placeholder').textContent = 'Loading image…';
  setStatus(`Loading observation ${index + 1} of ${sequence.frames.length}…`);
  try {
    // Do not reuse a stale catalogue to request a mutable rolling URL.
    if (!sequence.local && isJma(product) && Date.now() - Date.parse(frame.discoveredAt) > 300000) throw new Error('Observation list has expired. Refresh before loading more images.');
    let url = cache.get(frame.id);
    if (!url) {
      const entry = await store.get(frame, signal);
      const blob = entry.blob;
      if (token !== revision) return false;
      url = URL.createObjectURL(blob); remember(frame.id, url);
    } else { cache.delete(frame.id); cache.set(frame.id, url); }
    const decoded = new Image(); decoded.src = url; await decoded.decode();
    if (token !== revision) return false;
    if (!decoded.naturalWidth || !decoded.naturalHeight) throw new Error('The image could not be decoded.');
    $('image').src = url; $('image').hidden = false; $('placeholder').hidden = true;
    $('observation').textContent = format(frame.observedAt); $('observation').dateTime = frame.observedAt;
    const age = observationStatus(frame.observedAt, { now: new Date().toISOString(), staleAfterMs: 1800000 });
    const minutes = Math.max(0, Math.floor(age.ageMs / 60000));
    $('age').textContent = sequence.local ? 'Historical' : age.state === 'future' ? 'Catalogue time is in the future' : `${age.state === 'stale' ? 'Older observation · ' : ''}${minutes} min ago`;
    $('dimensions').textContent = `${decoded.naturalWidth} × ${decoded.naturalHeight} px`;
    for (const id of ['zoom-in', 'zoom-out', 'fit']) $(id).disabled = false;
    document.querySelectorAll('[data-export]').forEach(button => { button.disabled = false; });
    setStatus(playing ? 'Playing observations. Gaps are skipped.' : 'Image loaded.');
    return true;
  } catch (error) {
    if (token === revision && error.name !== 'AbortError') {
      const cached = cache.get(frame.id); if (cached) { URL.revokeObjectURL(cached); cache.delete(frame.id); }
      fail(error.message === 'Failed to fetch' ? 'Could not reach the image provider. Check your connection and retry.' : error.message);
    }
    return false;
  } finally { if (token === revision) $('cancel').hidden = true; }
}
let appliedHours;
async function selectWindow() {
  stop(); playback?.close(); playback = undefined;
  if (!catalogue.length) return;
  exportActions();
  const endIndex = Number($('end-at').value), end = catalogue[endIndex].observedAt;
  const availableStart = catalogue[0].scanStartAt || new Date(Date.parse(catalogue[0].observedAt)-product.expectedIntervalMs).toISOString();
  const maxHours = (Date.parse(end) - Date.parse(availableStart)) / 3600000;
  $('hour-presets').replaceChildren(...['All available', ...[1, 3, 6, 12, 18, 24].filter(hours => hours <= maxHours).map(String)].map((value, i) => {
    const option = document.createElement('button'); option.type = 'button'; option.role = 'option'; option.id = 'hour-option-' + i; option.tabIndex = -1;
    option.dataset.value = value; option.textContent = value === 'All available' ? value : value + ' h'; option.setAttribute('aria-selected', String(value === $('hours').value));
    option.onclick = () => chooseHours(value); return option;
  }));
  const input = $('hours'), all = input.value.trim() === 'All available', hours = Number(input.value);
  input.setCustomValidity(!all && (!Number.isFinite(hours) || hours < 1 || hours > maxHours) ? `Choose 1 to ${Math.floor(maxHours * 100) / 100} hours, or All available.` : '');
  if (!input.checkValidity()) { input.reportValidity(); return; }
  appliedHours = input.value;
  const start = all ? availableStart : new Date(Date.parse(end) - hours * 3600000).toISOString();
  const selected = catalogue.slice(0, endIndex + 1).filter(frame => frame.observedAt > start);
  $('duration-limit').textContent = `${selected.length} frames · ${maxHours.toFixed(1)} h available`;

  if(selected.length>144)throw Error('Choose fewer hours; the selection limit is 144 frames.');
  sequence = createSequence({ product, frames: selected, start,
    end: selected.at(-1).observedAt, maxFrames: 144, grid: { kind: 'source-raster', width: product.coverage.sourceWidth || 550, height: product.coverage.sourceHeight || 550, fit: 'contain' }, gapPolicy: 'skip' });
  await displaySequence();
}
async function displaySequence() {
  estimateJob?.abort();estimate=undefined;const current=sequence;const job=new AbortController();estimateJob=job;
  $('timeline').max = sequence.frames.length - 1;
  $('frame-marks').replaceChildren(...sequence.frames.map(() => document.createElement('span')));
  $('frame-ticks').replaceChildren(...sequence.frames.map((frame, i) => { const option = document.createElement('option'); option.value = i; option.label = format(frame.observedAt); return option; }));
  $('start-time').textContent = format(sequence.frames[0].observedAt);
  $('end-time').textContent = format(sequence.frames.at(-1).observedAt);
  $('gaps').textContent = sequence.local && sequence.missing?.length ? `${sequence.missing.length} missing observations · skipped` : sequence.gaps.length ? `${sequence.gaps.length} gap${sequence.gaps.length === 1 ? '' : 's'} · skipped in playback` : '';
  controls.forEach(id => { $(id).disabled = false; });
  await show(sequence.frames.length - 1);
  $('download-size').textContent='Estimating download…';
  estimatePromise=estimateDownload(current,store,job.signal).then(result=>{if(sequence===current&&!job.signal.aborted){estimate=result;sizeStatus();}}).catch(()=>{if(sequence===current&&!job.signal.aborted)sizeStatus();});
}
async function refresh() {
  estimateJob?.abort();estimate=undefined;$('download-size').textContent='';
  stop(); playback?.close(); playback = undefined; sequence = undefined; catalogue = [];
  exportActions();
  $('end-at').disabled = true; $('end-at').replaceChildren();
  store.clear();
  for (const url of cache.values()) URL.revokeObjectURL(url); cache.clear();
  const { signal, token } = begin(); clearImage(); fit();
  controls.forEach(id => { $(id).disabled = true; }); $('hours').disabled = true; $('hours-toggle').disabled = true; hoursMenu(false);
  $('position').textContent = 'No observations'; $('gaps').textContent = '';
  $('start-time').textContent = $('end-time').textContent = ''; $('frame-marks').replaceChildren();
  $('placeholder').textContent = 'Loading observations…'; setStatus('Discovering observations…');
  try {
    const discovered = await discover({ signal, product });
    if (token !== revision) return;
    catalogue = discovered;
    $('end-at').replaceChildren(...catalogue.map((frame, i) => { const option = document.createElement('option'); option.value = i; option.textContent = format(frame.observedAt); return option; }).reverse());
    $('end-at').value = catalogue.length - 1; $('end-at').disabled = false;
    $('hours').disabled = false; $('hours-toggle').disabled = false; $('hours').value = 'All available';
    await selectWindow();
  } catch (error) {
    if (token === revision && error.name !== 'AbortError') fail(`Could not load observations. ${error.message} Refresh or retry.`);
  } finally { if (token === revision) $('cancel').hidden = true; }
}
function tick() {
  if (!playing || !playback) return;
  index = (index + 1) % playback.frames.length;
  const { entry, bitmap } = playback.frames[index], frame = entry.frame;
  const canvas = $('playback-image');
  if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) { canvas.width = bitmap.width; canvas.height = bitmap.height; }
  canvas.getContext('2d').drawImage(bitmap, 0, 0); canvas.hidden = false; $('image').hidden = true; $('placeholder').hidden = true;
  $('observation').textContent = format(frame.observedAt); $('observation').dateTime = frame.observedAt;
  $('timeline').value = index; $('timeline').setAttribute('aria-valuetext', format(frame.observedAt));
  $('position').textContent = `${index + 1} / ${sequence.frames.length}`;
  const age = observationStatus(frame.observedAt, { now: new Date().toISOString(), staleAfterMs: 1800000 });
  $('age').textContent = sequence.local ? 'Historical' : age.state === 'future' ? 'Catalogue time is in the future' : `${age.state === 'stale' ? 'Older observation · ' : ''}${Math.max(0, Math.floor(age.ageMs / 60000))} min ago`;
  $('dimensions').textContent = `${entry.width} × ${entry.height} px`;
  timer = setTimeout(tick, frameDelay);
}
$('play').onclick = async () => {
  if (playing || preparing) { stop(); setStatus('Playback paused.'); return; }
  request?.abort(); revision++; $('error').hidden = true;
  const current = sequence;
  const controller = new AbortController(); preparing = controller; const token = ++preparationRevision;
  $('cancel').hidden = false;
  try {
    store.limitBytes=bufferLimit($('buffer-limit').value);
    setStatus('Buffering observations…');
    await estimatePromise; controller.signal.throwIfAborted();
    if(estimate?.exact && estimate.bytes>store.limitBytes)throw Error('Images exceed the buffer limit. Choose fewer hours or raise Buffer.');
    if (!playback) {
      const ready = await preparePlayback(current, store, controller.signal, setStatus);
      if (token !== preparationRevision) { ready.close(); return; }
      playback = ready;
    }
    playing = true; $('play').innerHTML = pauseIcon; $('play').setAttribute('aria-label', 'Pause observations');
    setStatus('Playing buffered observations. Gaps are skipped.');
    timer = setTimeout(tick, frameDelay);
  } catch (error) {
    if (token === preparationRevision) { setStatus(error.name === 'AbortError' ? 'Buffering cancelled.' : 'Playback could not start.'); if (error.name !== 'AbortError') { $('error').textContent = error.message; $('error').hidden = false; } }
  } finally { if (token === preparationRevision) { preparing = undefined; $('cancel').hidden = true; } }
};
$('previous').onclick = () => { stop(); show(index - 1); };
$('next').onclick = () => { stop(); show(index + 1); };
$('timeline').oninput = () => { stop(); show(Number($('timeline').value)); };
let hourIndex = -1;
function hoursMenu(open) {
  $('hour-presets').hidden = !open;
  $('hours').setAttribute('aria-expanded', String(open)); $('hours-toggle').setAttribute('aria-expanded', String(open));
  if (!open) { $('hours').removeAttribute('aria-activedescendant'); hourIndex = -1; }
}
function chooseHours(value) { $('hours').value = value; hoursMenu(false); $('hours').focus(); selectWindow(); }
$('hours-toggle').onclick = () => hoursMenu($('hour-presets').hidden);
$('hours').onkeydown = event => {
  const options = [...$('hour-presets').children];
  if (event.key === 'Escape') { hoursMenu(false); return; }
  if (['ArrowDown', 'ArrowUp'].includes(event.key) && options.length) {
    event.preventDefault(); hoursMenu(true); hourIndex = (hourIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    $('hours').setAttribute('aria-activedescendant', options[hourIndex].id); options.forEach((option, i) => option.classList.toggle('highlighted', i === hourIndex));
  } else if (event.key === 'Enter') { event.preventDefault(); if (!$('hour-presets').hidden && hourIndex >= 0) chooseHours(options[hourIndex].dataset.value); else { hoursMenu(false); selectWindow(); } }
};
document.addEventListener('pointerdown', event => { if (!event.target.closest('.hours-combo')) hoursMenu(false); });
$('hours').onchange = () => { if ($('hours').value !== appliedHours) selectWindow(); };
$('fps').onchange = () => { frameDelay = 1000 / Number($('fps').value); };
$('refresh').onclick = refresh;
$('retry').onclick = () => sequence ? show(index) : refresh();
$('cancel').onclick = () => { if (preparing) { estimateJob?.abort(); stop(); setStatus('Buffering cancelled.'); return; } request?.abort(); revision++; stop(); clearImage(); $('cancel').hidden = true; $('placeholder').textContent = 'Loading cancelled'; setStatus('Loading cancelled.'); $('retry').hidden = false; };
$('fit').onclick = fit;
function changeZoom(delta) { zoom = Math.max(1, Math.min(4, zoom + delta)); if (zoom === 1) panX = panY = 0; transform(); }
$('zoom-in').onclick = () => changeZoom(.5); $('zoom-out').onclick = () => changeZoom(-.5);
$('viewport').onkeydown = event => {
  if ($('image').hidden && $('playback-image').hidden) return;
  const steps = { ArrowLeft: [30, 0], ArrowRight: [-30, 0], ArrowUp: [0, 30], ArrowDown: [0, -30] };
  if (['+', '=', '-','0', ...Object.keys(steps)].includes(event.key)) {
    event.preventDefault();
    if (event.key === '0') fit(); else if (steps[event.key]) { panX += steps[event.key][0]; panY += steps[event.key][1]; transform(); } else changeZoom(event.key === '-' ? -.5 : .5);
  }
};
$('viewport').onpointerdown = event => { if (event.target.closest('button') || ($('image').hidden && $('playback-image').hidden)) return; drag = { x: event.clientX - panX, y: event.clientY - panY }; $('viewport').setPointerCapture(event.pointerId); };
$('viewport').onpointermove = event => { if (!drag) return; panX = event.clientX - drag.x; panY = event.clientY - drag.y; transform(); };
$('viewport').onpointerup = $('viewport').onpointercancel = () => { drag = undefined; };
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
const exportActions = attachExports({ store, selection: () => sequence, currentIndex: () => index, stop: () => { stop(); request?.abort(); revision++; $('cancel').hidden = true; } });
function updateProduct() {
  product = getProduct($('product').value);
  updateLink();
  $('image').alt = `${product.satellite} ${$('region').selectedOptions[0].textContent} ${product.name}`;
  document.querySelector('.credit a').href = product.sourceUrl;
  document.querySelector('.credit a').textContent = isJma(product) ? 'MSC/JMA' : product.rights.minimumCredit;
  $('time-description').textContent = product.timeMeaning || liveTime;
  $('source-description').textContent = isJma(product) ? liveSource : product.rights.acknowledgement;
  $('access-description').textContent = 'Images fetched directly from the provider. Nothing is uploaded.';
  $('product-description').textContent = product.description || 'B13 shows cloud patterns day and night. Brightness is not calibrated temperature.';
  $('region-description').textContent = product.coverage.regionId ? 'Australia: 110–155°E, 10–45°S. Provider raster; exact CRS unverified. Mainland and Tasmania, not all external territories.' : '';
  $('tcr-acknowledgement').hidden = product.band !== 'trm'; $('tcr-acknowledgement').textContent = product.band === 'trm' ? tcrAcknowledgement : '';
  refresh();
}
$('region').onchange = () => {
  const choices = products.filter(item => $('satellite').value === 'himawari9' ? isJma(item) && ($('region').value === 'australia' ? item.coverage.regionId : !item.coverage.regionId) : item.satelliteId === $('satellite').value);
  $('product').replaceChildren(...choices.map(item => { const option = document.createElement('option'); option.value = item.id; option.textContent = item.band === 'b13' ? 'B13 · Infrared' : item.name; return option; }));
  $('product').value = choices.find(item => item.band.toLowerCase() === product.band.toLowerCase())?.id || choices[0].id;
  updateProduct();
};
$('product').onchange = updateProduct;
$('end-at').onchange = selectWindow;
const liveTime = $('time-description').textContent, liveSource = $('source-description').textContent;
$('satellite').onchange = event => {
  if(event || $('satellite').value !== 'himawari9') $('region').value = 'full-disc';$('region').disabled = $('satellite').value !== 'himawari9';
  $('history-open').hidden = $('satellite').value !== 'himawari9';$('history-controls').hidden = true;$('history-open').setAttribute('aria-expanded','false');
  $('region').onchange();
  if(!event && requestedBand){const linked=products.find(p=>p.satelliteId===$('satellite').value && p.band===requestedBand && (p.coverage.regionId||'full-disc')===$('region').value);if(linked){$('product').value=linked.id;updateProduct();}}
};
$('satellite').onchange();

$('fullscreen').onclick = async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await $('viewer').requestFullscreen(); }
  catch { setStatus('Fullscreen is unavailable in this browser.'); }
};
document.addEventListener('fullscreenchange', () => {
  const active = Boolean(document.fullscreenElement);
  $('fullscreen').setAttribute('aria-label', active ? 'Exit fullscreen' : 'Enter fullscreen');
  $('fullscreen').setAttribute('aria-pressed', String(active));
});

let fullscreenIdleTimer;
function revealFullscreenControls() {
  clearTimeout(fullscreenIdleTimer);
  $('viewer').classList.remove('controls-idle');
  if (document.fullscreenElement === $('viewer')) fullscreenIdleTimer = setTimeout(() => $('viewer').classList.add('controls-idle'), 2000);
}
$('viewer').addEventListener('pointermove', revealFullscreenControls);
$('viewer').addEventListener('pointerdown', revealFullscreenControls);
$('viewer').addEventListener('keydown', revealFullscreenControls);
$('viewer').addEventListener('focusin', revealFullscreenControls);
document.addEventListener('fullscreenchange', revealFullscreenControls);

window.addEventListener('image-cache-warning', event => {
  $('cache-status').textContent = event.detail; $('cache-status').hidden = false;
});

const liveText = Object.fromEntries(['time-description','source-description','access-description'].map(id=>[id,$(id).textContent]));
let historyJob;
$('history-date').value = new Date(Date.now()-86400000).toISOString().slice(0,10);
$('history-open').onclick = async () => {
  const open = $('history-controls').hidden;
  $('history-controls').hidden = !open; $('history-open').setAttribute('aria-expanded',String(open));
  if (!open) return;
  try { await extensionRequest('ping');$('history-load').disabled=false;$('history-status').textContent=''; }
  catch { $('history-load').disabled=true;$('history-status').textContent='Enable the history extension, then reload this page.';$('extension-help').showModal(); }

};
$('history-cancel').onclick = () => historyJob?.abort();
$('history-controls').onsubmit = async event => {
  event.preventDefault();if(historyJob)return;
  stop(); request?.abort(); revision++;
  const controller = new AbortController(); historyJob=controller;
  const locked=['satellite','history-open','history-load','history-date','history-start','history-end','region','product','refresh','hours','hours-toggle','end-at','live','previous','next','play','timeline'];
  const states=locked.map(id=>[$(id),$(id).disabled]); states.forEach(([el])=>el.disabled=true);
  $('history-cancel').hidden=false;let installed=false;
  document.querySelectorAll('[data-export]').forEach(b=>b.disabled=true);
  try {
    const date=$('history-date').value;
    const loaded=await loadHistory(date+'T'+$('history-start').value+':00Z',date+'T'+$('history-end').value+':00Z',controller.signal,text=>$('history-status').textContent=text);
    stop(); request?.abort(); revision++; playback?.close(); playback = undefined; exportActions();
    store.clear(); for (const url of cache.values()) URL.revokeObjectURL(url); cache.clear();
    store.local = new Map(loaded.entries.map(entry=>[entry.frame.id,entry]));
    sequence = loaded.sequence; product = sequence.product;
    $('satellite').add(new Option('NICT archive','nict'));$('satellite').value='nict';$('satellite').disabled=true;
    for (const id of ['region','product','refresh','hours','hours-toggle','end-at']) $(id).disabled = true;
    hoursMenu(false);
    $('product').replaceChildren(new Option('NICT colour · 550 px', product.id));
    $('region').value = 'full-disc'; $('live').hidden = false;
    $('image').alt = 'Historical NICT full-disc colour imagery';
    const credit = document.querySelector('.credit a'); credit.textContent = product.rights.minimumCredit; credit.href = product.sourceUrl;
    $('time-description').textContent = sequence.timeMeaning;
    $('source-description').textContent = product.rights.acknowledgement;
    $('access-description').textContent = 'Retrieved through the local NICT connector. Nothing is uploaded.';
    $('product-description').textContent = 'D531106 colour · 550 × 550 px';
    $('region-description').textContent = ''; $('tcr-acknowledgement').hidden = true;
    $('duration-limit').textContent = sequence.frames.length + ' historical frames';
    fit(); await displaySequence();

    installed=true;
    $('history-status').textContent = `${loaded.entries.length} frames ready · ${loaded.sequence.missing.length} missing`;
  } catch(error) { $('history-status').textContent=error.name==='AbortError'?'Loading cancelled.':error.message; }
  finally {
    historyJob=undefined;$('history-cancel').hidden=true;states.forEach(([el,disabled])=>el.disabled=disabled);
    if(installed) {for(const id of ['satellite','region','product','refresh','hours','hours-toggle','end-at'])$(id).disabled=true;controls.forEach(id=>$(id).disabled=false);$('live').disabled=false;}
    document.querySelectorAll('[data-export]').forEach(b=>b.disabled=!sequence);
  }
};
$('live').onclick = () => {
  historyJob?.abort();$('history-controls').hidden=true;$('history-open').setAttribute('aria-expanded','false');
  for (const [id,text] of Object.entries(liveText)) $(id).textContent = text;
  $('satellite').querySelector('[value=nict]')?.remove();$('satellite').value='himawari9';$('satellite').disabled=false;
  document.querySelector('.credit a').textContent = 'MSC/JMA';
  for (const id of ['region','product','refresh']) $(id).disabled = false;
  $('live').hidden = true; product = getProduct('jma.himawari9.full-disc.trm'); $('region').onchange();
};

$('extension-help-close').onclick=()=>$('extension-help').close();
$('extension-help-open').onclick=()=>$('extension-help').showModal();
