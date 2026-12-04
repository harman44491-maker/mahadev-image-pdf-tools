// ================= PASSPORT PHOTO — AI HAIR-SAFE BG REMOVAL + EDGE CLEANUP + NEW LOOKS =================
// Uses the advanced shared engine (shared.js): imgly IS-Net HD cutout -> MediaPipe -> colour fallback.
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const clamp = v => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

  // Look presets — base grades. Sliders fine-tune the selected preset.
  const LOOKS = {
    natural: { brightness: 1.04, contrast: 1.07, saturate: 1.04, sharp: 0.28, glow: 0.04, skin: 0.06, tint: [0, 0, 0] },
    studio:  { brightness: 1.11, contrast: 1.16, saturate: 1.10, sharp: 0.40, glow: 0.22, skin: 0.14, tint: [0, 0, 0] },
    soft:    { brightness: 1.07, contrast: 1.03, saturate: 1.03, sharp: 0.20, glow: 0.12, skin: 0.40, tint: [0, 0, 0] },
    crisp:   { brightness: 1.03, contrast: 1.22, saturate: 1.02, sharp: 0.58, glow: 0.02, skin: 0.04, tint: [0, 0, 0] },
    warm:    { brightness: 1.07, contrast: 1.11, saturate: 1.14, sharp: 0.30, glow: 0.12, skin: 0.10, tint: [7, 2, -4] },
    cool:    { brightness: 1.05, contrast: 1.13, saturate: 0.95, sharp: 0.34, glow: 0.10, skin: 0.08, tint: [-3, 1, 6] }
  };

  const state = {
    key: '',           // file key + mode, so look changes reuse the same AI cutout
    img: null,
    cutout: null,      // cleaned transparent subject (cached)
    sourceUrl: '',
    resultUrl: '',
    busy: false,
    relookTimer: null
  };

  function setStatus(message, isError = false) {
    const el = $('ppStatus');
    el.textContent = message;
    el.style.color = isError ? '#b91c1c' : '#0f766e';
    el.classList.remove('hidden');
  }
  function hideStatus() { $('ppStatus').classList.add('hidden'); }

  function fileKey(file) {
    return [file.name, file.size, file.lastModified].join('|');
  }

  // Border colour of the original photo — used to un-mix white/grey halo pixels.
  function sampleBackgroundRGB(img) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const scale = Math.min(1, 420 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const cw = c.width, ch = c.height;
    const points = [];
    for (let x = 2; x < cw - 2; x += Math.max(1, Math.floor(cw / 14))) {
      points.push([x, 2], [x, Math.round(ch * 0.035)]);
    }
    for (let y = 2; y < ch * 0.45; y += Math.max(1, Math.floor(ch / 18))) {
      points.push([2, y], [cw - 3, y]);
    }
    let r = 0, g = 0, b = 0, n = 0;
    for (const [x, y] of points) {
      const i = (y * cw + x) * 4;
      r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
    }
    if (!n) return [255, 255, 255];
    return [r / n, g / n, b / n];
  }

  // Fast path: MediaPipe selfie segmentation (no 88 MB model download).
  // Falls back to border-colour removal if the CDN model cannot load.
  function fastCutout(img, onProgress) {
    return new Promise(resolve => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      let settled = false;
      const fallback = () => {
        if (settled) return;
        settled = true;
        try { resolve(fallbackRemoveBackgroundByBorderColor(img, w, h)); }
        catch (_) {
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0);
          resolve(c);
        }
      };
      if (typeof SelfieSegmentation === 'undefined') { fallback(); return; }
      const finish = canvas => { if (!settled) { settled = true; resolve(canvas); } };
      const timer = setTimeout(() => { try { fallback(); } catch (_) {} }, 15000);

      try {
        const seg = new SelfieSegmentation({
          locateFile: file => `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${file}`
        });
        seg.setOptions({ modelSelection: 1 });
        if (onProgress) onProgress('AI background remove ho raha hai (fast)...');
        seg.onResults(results => {
          clearTimeout(timer);
          if (settled) return;
          try {
            if (!results || !results.segmentationMask) { fallback(); return; }
            const mask = buildAlphaMaskFromSegmentation(results.segmentationMask, w, h);
            const cut = document.createElement('canvas');
            cut.width = w; cut.height = h;
            const ctx = cut.getContext('2d');
            ctx.drawImage(results.image || img, 0, 0, w, h);
            ctx.globalCompositeOperation = 'destination-in';
            ctx.drawImage(mask, 0, 0, w, h);
            ctx.globalCompositeOperation = 'source-over';
            if (typeof stripCurtainFringeFromCutout === 'function') stripCurtainFringeFromCutout(cut);
            if (typeof widenEarsAndHair === 'function') widenEarsAndHair(cut, img);
            try { seg.close(); } catch (_) {}
            finish(cut);
          } catch (_) {
            try { seg.close(); } catch (_) {}
            fallback();
          }
        });
        seg.send({ image: img }).catch(() => { clearTimeout(timer); fallback(); });
      } catch (_) {
        clearTimeout(timer);
        fallback();
      }
    });
  }

  // Removes the white/grey halo that shows on hair strands and clothing contours.
  // 1) hard threshold on soft mask  2) un-mix background colour from edge pixels
  // 3) drop detached bright wisks  4) keep only confidently-solid edge pixels.
  function defringeCutout(src, bgRGB, enabled) {
    const w = src.width, h = src.height, total = w * h;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0);
    if (!enabled) return out;

    const image = ctx.getImageData(0, 0, w, h);
    const d = image.data;
    const a = new Uint8Array(total);
    for (let p = 0; p < total; p++) a[p] = d[p * 4 + 3];

    for (let p = 0; p < total; p++) {
      const v = a[p];
      if (v < 45) a[p] = 0;
      else if (v > 215) a[p] = 255;
      else a[p] = Math.round((v - 45) * 255 / 170);
    }

    const bg = bgRGB || [255, 255, 255];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x, av = a[p];
        if (av === 0 || av === 255) continue;
        let solid = false;
        for (let dy = -1; dy <= 1 && !solid; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            if (a[yy * w + xx] === 255) { solid = true; break; }
          }
        }
        if (!solid) { a[p] = 0; continue; }

        const i = p * 4, t = av / 255;
        // Original edge pixel = t * subject + (1 - t) * background. Reverse it.
        const fr = (d[i] - (1 - t) * bg[0]) / t;
        const fg = (d[i + 1] - (1 - t) * bg[1]) / t;
        const fb = (d[i + 2] - (1 - t) * bg[2]) / t;
        const valid = Number.isFinite(fr) && Number.isFinite(fg) && Number.isFinite(fb) &&
          fr >= -25 && fr <= 280 && fg >= -25 && fg <= 280 && fb >= -25 && fb <= 280;
        if (valid) {
          d[i] = clamp(fr); d[i + 1] = clamp(fg); d[i + 2] = clamp(fb);
          a[p] = 255;
        } else {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          const mn = Math.min(d[i], d[i + 1], d[i + 2]);
          const bright = (d[i] + d[i + 1] + d[i + 2]) / 3;
          a[p] = (bright > 168 && mx - mn < 40) ? 0 : 255;
        }
      }
    }

    // Faint detached specks (flyaways / curtain threads) with no solid neighbour.
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const p = y * w + x;
        if (a[p] === 0 || a[p] === 255) continue;
        let solid = false;
        for (let dy = -2; dy <= 2 && !solid; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            if (a[(y + dy) * w + x + dx] === 255) { solid = true; break; }
          }
        }
        if (!solid) {
          const i = p * 4;
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          const mn = Math.min(d[i], d[i + 1], d[i + 2]);
          a[p] = ((d[i] + d[i + 1] + d[i + 2]) / 3 > 150 && mx - mn < 45) ? 0 : 255;
        }
      }
    }

    for (let p = 0, i = 0; p < total; p++, i += 4) d[i + 3] = a[p];
    ctx.putImageData(image, 0, 0);
    return out;
  }

  // Applies the selected "new look" to the subject only (background stays untouched).
  function gradeCutout(src, lookKey, adj) {
    const look = LOOKS[lookKey] || LOOKS.natural;
    const brightness = look.brightness * (1 + (adj.brightness || 0) / 100);
    const contrast = look.contrast;
    const saturate = look.saturate;
    const skin = Math.min(0.8, look.skin + (adj.smooth || 0) / 100 * 0.55);
    const sharp = Math.min(0.6, Math.max(0, look.sharp + (adj.sharp || 0) / 100));
    const glow = look.glow;
    const tint = look.tint;

    const w = src.width, h = src.height;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.filter = `brightness(${brightness}) contrast(${contrast}) saturate(${saturate})`;
    ctx.drawImage(src, 0, 0);
    ctx.filter = 'none';

    const image = ctx.getImageData(0, 0, w, h);
    const d = image.data;
    const cp = new Uint8ClampedArray(d);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        if (d[i + 3] < 12) continue;
        let sr = 0, sg = 0, sb = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const j = ((y + dy) * w + x + dx) * 4;
            sr += cp[j]; sg += cp[j + 1]; sb += cp[j + 2];
          }
        }
        sr /= 9; sg /= 9; sb /= 9;
        const r = cp[i], g = cp[i + 1], b = cp[i + 2];
        const isSkin = r > 80 && g > 45 && b > 25 && r > g + 6 && g >= b - 6 && r - b < 118;
        const sm = isSkin ? skin : skin * 0.16;
        let nr = r * (1 - sm) + sr * sm;
        let ng = g * (1 - sm) + sg * sm;
        let nb = b * (1 - sm) + sb * sm;
        const k = sharp * 0.55;
        nr = nr * (1 + k) - sr * k;
        ng = ng * (1 + k) - sg * k;
        nb = nb * (1 + k) - sb * k;
        const gl = glow * 10;
        d[i] = clamp(nr + tint[0] + gl);
        d[i + 1] = clamp(ng + tint[1] + gl * 0.85);
        d[i + 2] = clamp(nb + tint[2] + gl * 0.55);
      }
    }
    ctx.putImageData(image, 0, 0);
    return c;
  }

  function composeWithBackground(subject, mode, customColor) {
    const w = subject.width, h = subject.height;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    if (mode === 'softwhite' || mode === 'blue') {
      const grad = ctx.createRadialGradient(w / 2, h * 0.38, w * 0.05, w / 2, h / 2, Math.max(w, h) * 0.72);
      if (mode === 'blue') {
        grad.addColorStop(0, '#f8fbff'); grad.addColorStop(1, '#dbeafe');
      } else {
        grad.addColorStop(0, '#ffffff'); grad.addColorStop(1, '#f1f5f9');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    } else if (mode === 'grey') {
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(0, 0, w, h);
    } else if (mode === 'custom') {
      ctx.fillStyle = customColor || '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(subject, 0, 0, w, h);
    // Final safety pass: erase any remaining mid-tone fringe touching the background.
    if (typeof window.cleanSideAndCrownEdges === 'function') {
      try { return window.cleanSideAndCrownEdges(c, { trimPx: 3 }); } catch (_) { /* keep original */ }
    }
    return c;
  }

  function fitToFrame(src, w, h, hd) {
    const outW = hd ? w * 2 : w;
    const outH = hd ? h * 2 : h;
    const c = document.createElement('canvas');
    c.width = outW; c.height = outH;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const scale = Math.max(outW / src.width, outH / src.height);
    const dw = src.width * scale, dh = src.height * scale;
    ctx.drawImage(src, (outW - dw) / 2, (outH - dh) / 2, dw, dh);

    if (hd) {
      const image = ctx.getImageData(0, 0, outW, outH);
      const d = image.data;
      const copy = new Uint8ClampedArray(d);
      const amount = 0.24;
      for (let y = 1; y < outH - 1; y++) {
        for (let x = 1; x < outW - 1; x++) {
          const idx = (y * outW + x) * 4;
          for (let ch = 0; ch < 3; ch++) {
            const center = copy[idx + ch] * 5;
            const neighbours = copy[((y - 1) * outW + x) * 4 + ch] + copy[((y + 1) * outW + x) * 4 + ch] +
              copy[(y * outW + x - 1) * 4 + ch] + copy[(y * outW + x + 1) * 4 + ch];
            d[idx + ch] = clamp(copy[idx + ch] * (1 - amount) + (center - neighbours) * amount);
          }
        }
      }
      ctx.putImageData(image, 0, 0);
    }
    return c;
  }

  function addBorder(canvas) {
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = Math.max(1, Math.round(canvas.width * 0.002));
    const inset = ctx.lineWidth / 2 + 1;
    ctx.strokeRect(inset, inset, canvas.width - inset * 2, canvas.height - inset * 2);
    return canvas;
  }

  function buildCompare(blob) {
    const box = $('ppCompare');
    box.replaceChildren();
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
    state.resultUrl = URL.createObjectURL(blob);

    const add = (title, sub, src) => {
      const fig = document.createElement('figure');
      const img = document.createElement('img');
      const cap = document.createElement('figcaption');
      const note = document.createElement('span');
      img.src = src; img.alt = title;
      cap.textContent = title;
      note.textContent = sub;
      cap.appendChild(note);
      fig.append(img, cap);
      box.appendChild(fig);
    };
    if (state.sourceUrl) add('Before / Original', 'uploaded photo', state.sourceUrl);
    add('After / New Look', 'AI cutout + edge cleanup + studio grade', state.resultUrl);
  }

  function buildOutputs(finalCanvas, sheetMode, copies, pw, ph, label) {
    const out = $('ppOutput');
    out.replaceChildren();

    // Use toBlob through the shared helper for consistent error handling.
    const eagerCard = card => {
      const img = card && card.querySelector('img');
      if (img) img.loading = 'eager'; // shared helper defaults to lazy — thumbnails must show immediately
      return card;
    };
    if (sheetMode === 'single' || sheetMode === 'both') {
      toBlob(finalCanvas, 'image/jpeg', 0.97).then(blob => {
        eagerCard(addDownloadCard(out, blob, `passport_${label}_HD.jpg`,
          `HD Passport (${finalCanvas.width}×${finalCanvas.height}px)`));
      });
    }
    if (sheetMode !== 'single') {
      const dpi = 300;
      const sheetType = sheetMode === 'a4' ? 'a4' : '4x6';
      const sCanvas = document.createElement('canvas');
      sCanvas.width = sheetType === 'a4' ? Math.round(8.27 * dpi) : Math.round(4 * dpi);
      sCanvas.height = sheetType === 'a4' ? Math.round(11.69 * dpi) : Math.round(6 * dpi);
      const sCtx = sCanvas.getContext('2d');
      sCtx.fillStyle = '#ffffff';
      sCtx.fillRect(0, 0, sCanvas.width, sCanvas.height);
      const gap = 24;
      let x = gap, y = gap, drawn = 0;
      while (drawn < copies && y + ph + gap <= sCanvas.height) {
        while (drawn < copies && x + pw + gap <= sCanvas.width) {
          sCtx.drawImage(finalCanvas, x, y, pw, ph);
          x += pw + gap; drawn++;
        }
        x = gap; y += ph + gap;
      }
      toBlob(sCanvas, 'image/jpeg', 0.96).then(blob => {
        eagerCard(addDownloadCard(out, blob, `passport_print_sheet_${sheetType}.jpg`,
          `${drawn} HD copies on ${sheetType.toUpperCase()} sheet`));
      });
    }
  }

  function getTargetSize() {
    const preset = $('ppSizePreset').value;
    const dpi = 300;
    const pw = preset === '5.1x5.1' ? Math.round(2 * dpi) : Math.round((3.5 / 2.54) * dpi);
    const ph = preset === '5.1x5.1' ? Math.round(2 * dpi)
      : preset === '3.5x3.5' ? Math.round((3.5 / 2.54) * dpi)
        : Math.round((4.5 / 2.54) * dpi);
    return { pw, ph };
  }

  async function generateWithChatGptAI(file, opts) {
    const apiBase = String(window.DOCX_API_URL || '').replace(/\/+$/, '');
    if (!apiBase) throw new Error('ChatGPT AI backend URL configured nahi hai (window.DOCX_API_URL missing).');

    const form = new FormData();
    form.append('image', file, file.name || 'photo.jpg');
    form.append('frame', opts.frameText);
    form.append('quality', 'High Resolution – 2×');
    form.append('enhance', opts.hd ? 'true' : 'false');
    form.append('background', opts.bg);
    form.append('look', opts.look);
    form.append('backgroundColor', opts.customColor || '#ffffff');

    setStatus('🚀 ChatGPT AI (OpenAI Images) photo edit kar raha hai... 10–30 sec lag sakte hain.');
    const res = await fetch(apiBase + '/api/studio-photo', {
      method: 'POST',
      body: form
    });

    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      let msg = 'ChatGPT AI request failed (' + res.status + ').';
      try {
        if (ct.includes('application/json')) msg = (await res.json()).error || msg;
        else msg = (await res.text()).slice(0, 300) || msg;
      } catch (_) {}
      throw new Error(msg);
    }

    const blob = await res.blob();
    if (!blob || !blob.size) throw new Error('ChatGPT AI ne koi image return nahi ki.');
    return await loadImg(URL.createObjectURL(blob));
  }

  async function generate(reuseCutout) {
    if (state.busy) return;
    const file = $('ppFile').files && $('ppFile').files[0];
    if (!file) { alert('Please select a photo first.'); return; }

    state.busy = true;
    $('ppGenerateBtn').disabled = true;
    $('ppRelookBtn').disabled = true;
    const useAI = $('ppAutoWhiteBg').checked;
    const edgeClean = $('ppEdgeClean').checked;
    const hdHair = $('ppHdHairAI').checked;
    const chatAI = $('ppChatAI') && $('ppChatAI').checked;
    const look = $('ppLook').value;
    const bg = $('ppBg').value;
    const customColor = $('ppBgColor').value;
    const { pw, ph } = getTargetSize();
    const hd = $('ppHdRetouch').checked;
    const key = [fileKey(file), chatAI ? 'chatai' : useAI ? (hdHair ? 'hdai' : 'fast') : 'plain', edgeClean ? 'clean' : 'raw'].join('|');

    try {
      // ChatGPT/OpenAI Images engine: best quality background+edges+look in one AI pass.
      if (chatAI) {
        setStatus('Loading photo...');
        const url = URL.createObjectURL(file);
        const img = await loadImg(url);
        state.img = img;
        if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
        state.sourceUrl = url;
        state.cutout = null;
        state.key = '';

        const aiImg = await generateWithChatGptAI(file, {
          frameText: $('ppSizePreset').selectedOptions[0].text,
          hd, bg, look, customColor
        });
        setStatus('AI result ko passport size me fit kar raha hoon...');
        const aiCanvas = document.createElement('canvas');
        aiCanvas.width = aiImg.naturalWidth || aiImg.width;
        aiCanvas.height = aiImg.naturalHeight || aiImg.height;
        aiCanvas.getContext('2d').drawImage(aiImg, 0, 0);

        let finalCanvas = fitToFrame(aiCanvas, pw, ph, hd);
        if ($('ppBorder').checked) finalCanvas = addBorder(finalCanvas);
        const singleBlob = await toBlob(finalCanvas, 'image/jpeg', 0.97);
        buildCompare(singleBlob);
        buildOutputs(finalCanvas, $('ppSheet').value,
          Math.max(1, Math.min(48, parseInt($('ppCopies').value, 10) || 8)),
          pw, ph, `chatai_${look}_${bg}`);
        hideStatus();
        return;
      }

      if (reuseCutout && state.cutout && state.key === key) {
        setStatus('AI cutout ready — applying new look...');
      } else {
        setStatus('Loading photo...');
        const url = URL.createObjectURL(file);
        const img = await loadImg(url);
        state.img = img;
        if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
        state.sourceUrl = url;

        let cutout;
        if (useAI) {
          if (hdHair && typeof runSelfieSegmentation === 'function') {
            cutout = await runSelfieSegmentation(img, 'transparent', 12, '#ffffff', msg => setStatus(msg));
          } else {
            cutout = await fastCutout(img, msg => setStatus(msg));
          }
          setStatus('Cleaning hair & clothing edges — removing white marks...');
          cutout = defringeCutout(cutout, sampleBackgroundRGB(img), edgeClean);
        } else {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth || img.width;
          c.height = img.naturalHeight || img.height;
          c.getContext('2d').drawImage(img, 0, 0);
          cutout = c;
        }
        state.cutout = cutout;
        state.key = key;
      }

      setStatus('Applying studio look & HD finishing...');
      const adj = {
        brightness: Number($('ppBrightness').value),
        smooth: Number($('ppSmooth').value),
        sharp: Number($('ppSharp').value)
      };
      const graded = gradeCutout(state.cutout, look, adj);
      const composed = composeWithBackground(graded, bg, customColor);

      let finalCanvas = fitToFrame(composed, pw, ph, hd);
      if ($('ppBorder').checked) finalCanvas = addBorder(finalCanvas);

      const singleBlob = await toBlob(finalCanvas, 'image/jpeg', 0.97);
      buildCompare(singleBlob);
      buildOutputs(finalCanvas, $('ppSheet').value,
        Math.max(1, Math.min(48, parseInt($('ppCopies').value, 10) || 8)),
        pw, ph, `${look}_${bg}`);

      hideStatus();
    } catch (err) {
      console.error(err);
      setStatus(err && err.message ? err.message : 'Could not process this photo. Please try again.', true);
    } finally {
      state.busy = false;
      $('ppGenerateBtn').disabled = false;
      $('ppRelookBtn').disabled = false;
    }
  }

  function scheduleRelook() {
    if (!state.cutout) return;
    clearTimeout(state.relookTimer);
    state.relookTimer = setTimeout(() => generate(true), 150);
  }

  function bindSlider(id, outId) {
    const el = $(id), out = $(outId);
    const update = () => { out.textContent = (Number(el.value) > 0 ? '+' : '') + el.value + '%'; };
    el.addEventListener('input', () => { update(); scheduleRelook(); });
    update();
  }

  $('ppGenerateBtn').addEventListener('click', () => generate(false));
  $('ppRelookBtn').addEventListener('click', () => generate(true));
  ['ppLook', 'ppBg', 'ppBgColor', 'ppSizePreset', 'ppSheet', 'ppCopies'].forEach(id => {
    $(id).addEventListener('change', scheduleRelook);
  });
  bindSlider('ppBrightness', 'ppBrightnessVal');
  bindSlider('ppSmooth', 'ppSmoothVal');
  bindSlider('ppSharp', 'ppSharpVal');

  $('ppFile').addEventListener('change', () => {
    state.key = '';
    state.cutout = null;
    $('ppOutput').replaceChildren();
    $('ppCompare').replaceChildren();
    hideStatus();
  });
})();
