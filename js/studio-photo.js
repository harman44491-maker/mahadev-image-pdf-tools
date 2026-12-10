(() => {
  const fileInput = document.getElementById('studioFile');
  const preview = document.getElementById('studioPreview');
  const status = document.getElementById('studioStatus');
  const createBtn = document.getElementById('studioCreate');
  let sourceImage = null;
  let sourceUrl = null;
  let outputUrl = null;
  const aiCreateBtn = document.getElementById('studioAiCreate');
  const aiAvailability = document.getElementById('studioAiAvailability');
  const API_BASE = String(window.DOCX_API_URL || 'https://mahadev-studio-ai.onrender.com').replace(/\\/$/, '');

  function setStatus(message, isError = false) {
    status.textContent = message;
    status.classList.remove('hidden');
    status.style.color = isError ? '#b91c1c' : '#0f766e';
  }
  async function checkAiAvailability() {
    try {
      const response = await fetch(API_BASE + '/api/studio-photo/status', { cache: 'no-store' });
      if (!response.ok) throw new Error('AI service status unavailable');
      const data = await response.json();
      aiCreateBtn.disabled = !data.available;
      aiAvailability.textContent = data.available
        ? 'OpenAI AI ready · ' + (data.model || 'Image editing')
        : 'AI key not configured on backend';
      aiAvailability.style.color = data.available ? '#0f766e' : '#b45309';
    } catch (error) {
      aiCreateBtn.disabled = true;
      aiAvailability.textContent = 'AI server unavailable — Browser Fast still works';
      aiAvailability.style.color = '#b45309';
    }
  }
  checkAiAvailability();

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => resolve({ image, url });
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open this image.')); };
      image.src = url;
    });
  }
  function frameSize(frame, image, scale) {
    if (frame === 'square') return [1200 * scale, 1200 * scale];
    if (frame === 'portrait') return [1050 * scale, 1350 * scale];
    if (frame === 'original') {
      const h = 1277 * scale;
      return [Math.round(h * image.width / image.height), h];
    }
    return [1232 * scale, 1277 * scale];
  }
  function composeStudioPhoto(subjectCanvas, width, height, enhance) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const fit = Math.min(width / subjectCanvas.width, height / subjectCanvas.height);
    const drawW = subjectCanvas.width * fit;
    const drawH = subjectCanvas.height * fit;
    const dx = (width - drawW) / 2;
    const dy = (height - drawH) / 2;
    ctx.save();
    if (enhance) ctx.filter = 'brightness(1.025) contrast(1.045) saturate(1.035)';
    ctx.drawImage(subjectCanvas, dx, dy, drawW, drawH);
    ctx.restore();
    return canvas;
  }
  function addPreview(title, src, details) {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption');
    const image = document.createElement('img');
    const heading = document.createElement('strong');
    const detail = document.createElement('div');
    heading.textContent = title;
    detail.textContent = details;
    detail.style.cssText = 'font-size:.8rem;color:#64748b;margin-top:4px';
    caption.append(heading, detail);
    image.src = src;
    image.alt = title;
    figure.append(image, caption);
    preview.appendChild(figure);
    return figure;
  }
  function tidyHairEdges(subjectCanvas) {
    // Gently suppress faint detached segmentation wisps while retaining
    // the stronger hair silhouette. This is local edge cleanup, not AI hair restyling.
    const canvas = document.createElement('canvas');
    canvas.width = subjectCanvas.width;
    canvas.height = subjectCanvas.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(subjectCanvas, 0, 0);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = imageData.data;
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = pixels[i + 3];
      if (alpha < 55) pixels[i + 3] = 0;
      else if (alpha < 190) pixels[i + 3] = Math.round(((alpha - 55) / 135) * 255);
      else pixels[i + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
    return canvas;
  }

  async function runBrowserFast() {
    if (typeof window.buildReferenceStudioOutput !== 'function') {
      throw new Error('Studio processing module did not load. Please refresh the page and try again.');
    }
    const file = fileInput.files && fileInput.files[0];
    const frameSelect = document.getElementById('studioFrame');
    const qualitySelect = document.getElementById('studioScale');
    const frameText = frameSelect.options[frameSelect.selectedIndex].text;
    const qualityText = qualitySelect.options[qualitySelect.selectedIndex].text;
    const useWhiteBg = document.getElementById('studioWhiteBg').checked;
    const enhance = document.getElementById('studioEnhance').checked;
    const tidyHair = document.getElementById('studioHairTidy').checked;

    setStatus(useWhiteBg
      ? 'Removing background and refining hair edges locally...'
      : 'Preparing studio photo locally...');

    let canvas = await window.buildReferenceStudioOutput(
      file, frameText, qualityText, useWhiteBg, enhance, tidyHair
    );
    const edgeCleaner = document.getElementById('edgeCleanerToggle');
    if ((!edgeCleaner || edgeCleaner.checked) && typeof window.cleanSideAndCrownEdges === 'function') {
      canvas = window.cleanSideAndCrownEdges(canvas);
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .96));
    if (!blob) throw new Error('Could not export the studio photo. Try HD – 1× quality.');
    return { blob, width: canvas.width, height: canvas.height, engine: 'Browser Local' };
  }

  aiCreateBtn.addEventListener('click', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) { setStatus('Please upload a photo first.', true); return; }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setStatus('Please choose a JPG, PNG or WEBP photo.', true); return;
    }
    aiCreateBtn.disabled = true;
    createBtn.disabled = true;
    setStatus('OpenAI is creating your studio / passport-style photo. This may take 30–120 seconds…');
    try {
      const form = new FormData();
      form.append('image', file);
      const frame = document.getElementById('studioFrame').value;
      const frameLabel = frame === 'passport' ? 'Passport portrait, vertical 35 × 45 mm framing, head and shoulders centered with suitable headroom' :
        document.getElementById('studioFrame').selectedOptions[0].text;
      form.append('frame', frameLabel);
      form.append('quality', document.getElementById('studioScale').selectedOptions[0].text);
      form.append('background', 'white');
      form.append('look', 'natural');
      form.append('enhance', document.getElementById('studioEnhance').checked ? 'true' : 'false');
      const response = await fetch(API_BASE + '/api/studio-photo', { method: 'POST', body: form });
      const type = (response.headers.get('content-type') || '').toLowerCase();
      if (!response.ok) {
        let message = 'AI photo generation failed (HTTP ' + response.status + ').';
        if (type.includes('application/json')) {
          const error = await response.json().catch(() => ({}));
          message = error.error || message;
        } else {
          const body = await response.text().catch(() => '');
          if (body) message = body.slice(0, 220);
        }
        throw new Error(message);
      }
      if (!type.startsWith('image/')) throw new Error('AI server returned an unexpected response instead of an image.');
      const blob = await response.blob();
      if (!blob.size) throw new Error('AI returned an empty image.');
      if (outputUrl) URL.revokeObjectURL(outputUrl);
      outputUrl = URL.createObjectURL(blob);
      preview.replaceChildren();
      if (sourceUrl) addPreview('Original Photo', sourceUrl, sourceImage.width + ' × ' + sourceImage.height + ' px');
      const figure = addPreview('OpenAI AI Result', outputUrl, 'Generative AI edit • Review facial details before official use');
      const download = document.createElement('a');
      download.className = 'dl-btn';
      download.href = outputUrl;
      download.download = 'ai_passport_studio_photo.png';
      download.textContent = 'Download AI Photo (PNG)';
      figure.appendChild(download);
      setStatus('AI photo ready. Compare it with the original and verify identity details before using it for official documents.');
    } catch (error) {
      console.error(error);
      setStatus(error.message || 'AI photo generation failed. Please try again.', true);
    } finally {
      aiCreateBtn.disabled = false;
      createBtn.disabled = false;
      checkAiAvailability();
    }
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setStatus('Please choose a JPG, PNG or WEBP photo.', true);
      fileInput.value = '';
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setStatus('Photo is too large. Please choose an image smaller than 15 MB.', true);
      fileInput.value = '';
      return;
    }
    try {
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
      const loaded = await loadImage(file);
      sourceImage = loaded.image;
      sourceUrl = loaded.url;
      preview.replaceChildren();
      if (outputUrl) { URL.revokeObjectURL(outputUrl); outputUrl = null; }
      addPreview('Original Photo', sourceUrl, sourceImage.width + ' × ' + sourceImage.height + ' px');
      setStatus('Photo loaded. Click Create HD Studio Photo to process it locally.');
    } catch (error) {
      sourceImage = null;
      setStatus(error.message || 'Could not open this image.', true);
    }
  });

  createBtn.addEventListener('click', async () => {
    if (!sourceImage) {
      setStatus('Please upload a photo first.', true);
      return;
    }
    createBtn.disabled = true;
    preview.replaceChildren();
    addPreview('Original Photo', sourceUrl, sourceImage.width + ' × ' + sourceImage.height + ' px');
    try {
      const frameSelect = document.getElementById('studioFrame');
      const qualitySelect = document.getElementById('studioScale');
      const result = await runBrowserFast();

      if (outputUrl) URL.revokeObjectURL(outputUrl);
      outputUrl = URL.createObjectURL(result.blob);
      const dimensions = result.width && result.height
        ? result.width + ' × ' + result.height + ' px'
        : 'Local browser output';
      const figure = addPreview(result.engine + ' Result', outputUrl, dimensions + ' • Review identity and details before use');
      const download = document.createElement('a');
      download.className = 'dl-btn';
      download.href = outputUrl;
      download.download = 'studio_photo_local_' + result.engine.toLowerCase().replace(/[^a-z0-9]+/g, '_') + (result.width ? '_' + result.width + 'x' + result.height : '') + '.png';
      download.textContent = 'Download Studio Photo';
      figure.appendChild(download);
      setStatus('Done. Review the edited image carefully, especially the hair edges and background.');
    } catch (error) {
      console.error(error);
      setStatus(error.message || 'Photo processing failed. Please try again.', true);
    } finally {
      createBtn.disabled = false;
    }
  });

  const dropZone = document.querySelector('.studio-upload');
  ['dragenter', 'dragover'].forEach(type => dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.style.borderColor = '#0f766e';
  }));
  ['dragleave', 'drop'].forEach(type => dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.style.borderColor = '#94a3b8';
    if (type === 'drop' && event.dataTransfer.files.length) {
      fileInput.files = event.dataTransfer.files;
      fileInput.dispatchEvent(new Event('change'));
    }
  }));
})();
