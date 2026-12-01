import { zipSync, strToU8 } from '../../vendor/fflate.mjs';
export const nameFor = frame => frame.productId.replaceAll('.', '-') + frame.observedAt.replace(/[:.]/g, '-');
export function schedule(entries, fps, gapPolicy, cadence = 600000) {
  const result = [];
  for (let i = 0; i < entries.length; i++) {
    const repeats = gapPolicy === 'hold' && entries[i + 1] ? Math.max(1, Math.round((Date.parse(entries[i + 1].frame.observedAt) - Date.parse(entries[i].frame.observedAt)) / cadence)) : 1;
    if (result.length + repeats > 144) throw Error('Held sequence exceeds 144 output frames. Choose skip.');
    for (let n = 0; n < repeats; n++) result.push({ entry: entries[i], timestamp: result.length / fps, duration: 1 / fps });
  }
  return result;
}
export function manifest(sequence, entries, settings) {
  return { schemaVersion: 1, product: sequence.product, requested: sequence.requested, gaps: sequence.gaps,
    grid: sequence.grid, settings, timeMeaning: sequence.timeMeaning || sequence.product.timeMeaning || 'Observation label is scan end; filename slot is scan start. Pixels are not independently timestamp-verified.',
    frames: entries.map(({ frame, sha256, acquiredAt, width, height }) => ({ ...frame, sha256, acquiredAt, width, height })) };
}
export async function render(entry, canvas, timestamps, product) {
  const bitmap = await createImageBitmap(entry.blob);
  try {
    const ctx = canvas.getContext('2d'), size = canvas.width, imageHeight = canvas.height - 56;
    ctx.fillStyle = '#080c0e'; ctx.fillRect(0, 0, size, canvas.height);
    const scale = Math.min(size / bitmap.width, imageHeight / bitmap.height);
    ctx.drawImage(bitmap, (size - bitmap.width * scale) / 2, (imageHeight - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale);
    ctx.fillStyle = '#ffffff'; ctx.font = `${Math.max(11, Math.round(size / 50))}px monospace`;
    if (timestamps) ctx.fillText((product.timeLabel ? product.timeLabel + ': ' : product.id.startsWith('nict.') ? 'Provider slot: ' : 'Scan end: ') + entry.frame.observedAt.replace('.000Z', 'Z'), 8, imageHeight + 17);
    ctx.fillText(`${product.satellite || (product.id.startsWith('nict.') ? 'NICT' : 'Himawari-9')} ${product.band.toUpperCase()} | ${product.creditLine || product.rights.minimumCredit || 'MSC/JMA'} | scaled`, 8, imageHeight + 34, size - 16);
    ctx.fillText(product.satelliteId ? (product.satelliteId === 'meteosat9' ? product.rights.acknowledgement : 'cdn.star.nesdis.noaa.gov | scaled') : product.id.startsWith('nict.') ? 'himawari8.nict.go.jp | Non-commercial use' : 'www.data.jma.go.jp/mscweb/data/himawari/', 8, imageHeight + 49, size - 16);
  } finally { bitmap.close(); }
}
export const pngBlob = canvas => new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('PNG export failed')), 'image/png'));
export async function exportMedia(kind, sequence, entries, settings, signal, progress) {
  const canvas = document.createElement('canvas'); canvas.width = settings.size; canvas.height = Math.round(settings.size * sequence.grid.height / sequence.grid.width / 2) * 2 + 56;
  const record = manifest(sequence, entries, settings);
  const metadata = new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' });
  if (kind === 'frame') { await render(entries[0], canvas, settings.timestamps, sequence.product); signal.throwIfAborted(); return { blob: await pngBlob(canvas), filename: nameFor(entries[0].frame) + '.png', metadata }; }
  if (kind === 'zip') {
    const files = { 'manifest.json': strToU8(JSON.stringify(record, null, 2)) };
    if (sequence.product.rights.acknowledgement) files['ATTRIBUTION.txt'] = strToU8(sequence.product.rights.acknowledgement); let bytes = 0;
    for (const [i, entry] of entries.entries()) {
      signal.throwIfAborted(); progress(`Rendering frame ${i + 1}/${entries.length}…`); await render(entry, canvas, settings.timestamps, sequence.product);
      const data = new Uint8Array(await (await pngBlob(canvas)).arrayBuffer()); bytes += data.length;
      if (bytes > 50000000) throw Error('Image package exceeds 50 MB. Choose fewer frames or a smaller size.');
      files[`${String(i + 1).padStart(3, '0')}-${nameFor(entry.frame)}.png`] = data;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    signal.throwIfAborted(); progress('Packaging images…');
    return { blob: new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' }), filename: (sequence.product.satelliteId || 'himawari') + '-sequence.zip', metadata };
  }
  const { Output, BufferTarget, WebMOutputFormat, CanvasSource, canEncodeVideo, Quality } = await import('../../vendor/mediabunny.mjs');
  const quality = new Quality({ bitrate: settings.bitrate });
  let codec;
  for (const candidate of ['vp9', 'vp8']) if (await canEncodeVideo(candidate, { width: canvas.width, height: canvas.height, frameRate: settings.fps, quality })) { codec = candidate; break; }
  if (!codec) throw Error('No supported WebM encoder. Download the image sequence instead.');
  record.settings = { ...settings, codec }; const target = new BufferTarget();
  const output = new Output({ format: new WebMOutputFormat(), target });
  const source = new CanvasSource(canvas, { codec, quality }); output.addVideoTrack(source, { frameRate: settings.fps });
  try {
    await output.start(); const frames = schedule(entries, settings.fps, settings.gapPolicy, sequence.product.expectedIntervalMs);
    for (const [i, frame] of frames.entries()) {
      signal.throwIfAborted(); progress(`Encoding frame ${i + 1}/${frames.length}…`);
      await render(frame.entry, canvas, settings.timestamps, sequence.product); await source.add(frame.timestamp, frame.duration);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    signal.throwIfAborted(); source.close(); progress('Finishing WebM…'); await output.finalize(); signal.throwIfAborted();
    if (target.buffer.byteLength > 50000000) throw Error('Video exceeds 50 MB output limit.');
    return { blob: new Blob([target.buffer], { type: 'video/webm' }), filename: (sequence.product.satelliteId || 'himawari') + '.webm', metadata: new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }) };
  } catch (error) { await output.cancel().catch(() => {}); throw error; }
}
