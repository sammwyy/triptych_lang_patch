(function () {
  'use strict';

  var T = window.Tripatch;

  var state = {
    base: null,
    languages: [],
    selectedLangCode: '',
    loadedLangs: {},
    sourceFileName: '',
    sourceBytes: null,
    sourceInfo: null,
    patchedBytes: null,
    patching: false,
  };

  var el = {
    metaSize: document.getElementById('meta-size'),
    metaCrc: document.getElementById('meta-crc'),
    offlineFallback: document.getElementById('offline-fallback'),
    manualBaseFile: document.getElementById('manual-base-file'),
    manualLangFile: document.getElementById('manual-lang-file'),
    langSelect: document.getElementById('lang-select'),
    langStatusTag: document.getElementById('lang-status-tag'),
    langCoverageBar: document.getElementById('lang-coverage-bar'),
    langCoverageText: document.getElementById('lang-coverage-text'),
    langNotes: document.getElementById('lang-notes'),
    dropZone: document.getElementById('drop-zone'),
    arcFile: document.getElementById('arc-file'),
    btnClearFile: document.getElementById('btn-clear-file'),
    fileInfoBox: document.getElementById('file-info-box'),
    btnPatch: document.getElementById('btn-patch'),
    btnSave: document.getElementById('btn-save'),
    resultBadge: document.getElementById('result-badge'),
    progressLabel: document.getElementById('progress-label'),
    progressPct: document.getElementById('progress-pct'),
    progressFill: document.getElementById('progress-fill'),
    patchLog: document.getElementById('patch-log'),
    viewerOverlay: document.getElementById('viewer-overlay'),
    viewerImg: document.getElementById('viewer-img'),
    viewerCaption: document.getElementById('viewer-caption'),
    viewerPrev: document.getElementById('viewer-prev'),
    viewerNext: document.getElementById('viewer-next'),
    viewerClose: document.getElementById('viewer-close'),
  };

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatBytes(n) {
    return Number(n).toLocaleString('en-US') + ' bytes';
  }

  function log(message, cls) {
    var now = new Date();
    var ts = '[' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds()) + '] ';
    var line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = ts + message;
    el.patchLog.appendChild(line);
    el.patchLog.scrollTop = el.patchLog.scrollHeight;
  }

  function setProgress(pct, label, mode) {
    var clamped = Math.max(0, Math.min(100, Math.round(pct)));
    el.progressFill.style.width = clamped + '%';
    el.progressPct.textContent = clamped + '%';
    if (label !== undefined) {
      el.progressLabel.textContent = label;
    }
    el.progressFill.className = 'progress-fill' +
      (mode === 'done' ? ' progress-fill-done' : mode === 'err' ? ' progress-fill-err' : '');
  }

  function setLangTag(text, kind) {
    el.langStatusTag.textContent = text;
    el.langStatusTag.className = 'status-tag' +
      (kind === 'ok' ? ' status-ok' : kind === 'err' ? ' status-err' : '');
  }

  function updateControls() {
    var langReady = !!(state.selectedLangCode && state.loadedLangs[state.selectedLangCode]);
    var fileValid = !!(state.sourceBytes && state.sourceInfo && state.sourceInfo.matchesBase);
    el.btnPatch.disabled = state.patching || !state.base || !langReady || !fileValid;
    el.btnSave.disabled = state.patching || !state.patchedBytes;
    el.langSelect.disabled = state.patching || state.languages.length === 0;
    el.arcFile.disabled = state.patching;
    el.btnClearFile.style.display = state.sourceBytes && !state.patching ? 'inline-block' : 'none';
  }

  function updateLangDisplay(entry) {
    if (!entry) {
      el.langCoverageBar.style.width = '0%';
      el.langCoverageText.textContent = '—';
      el.langNotes.textContent = '';
      return;
    }
    var pct = entry.totalUnits > 0
      ? ((entry.translatedUnits / entry.totalUnits) * 100)
      : 0;
    el.langCoverageBar.style.width = pct.toFixed(1) + '%';
    el.langCoverageText.textContent =
      entry.translatedUnits.toLocaleString('en-US') + ' / ' +
      entry.totalUnits.toLocaleString('en-US') + ' lines (' + pct.toFixed(1) + '%)';
    el.langNotes.textContent = entry.notes || '';
  }

  async function fetchJson(url) {
    var res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) {
      throw new Error('HTTP ' + res.status + ' while loading ' + url);
    }
    return await res.json();
  }

  async function selectLanguage(code) {
    state.selectedLangCode = code;
    state.patchedBytes = null;
    el.resultBadge.textContent = '';

    var entry = state.languages.find(function (l) { return l.code === code; });
    updateLangDisplay(entry);

    if (!entry) {
      setLangTag('Not selected');
      updateControls();
      return;
    }

    if (state.loadedLangs[code]) {
      setLangTag('Ready', 'ok');
      updateControls();
      return;
    }

    setLangTag('Loading...');
    updateControls();
    try {
      log('Loading language pack: langs/' + entry.file + ' ...', 'log-dim');
      var json = await fetchJson('langs/' + entry.file);
      var parsed = T.parseLanguage(json);
      state.loadedLangs[code] = parsed;
      setLangTag('Ready', 'ok');
      log('Loaded ' + entry.name + ' (' + parsed.size.toLocaleString('en-US') + ' translation entries).', 'log-ok');
    } catch (err) {
      setLangTag('Load failed', 'err');
      log('Failed to load language pack: ' + err.message, 'log-err');
      if (window.location && window.location.protocol === 'file:') {
        el.offlineFallback.style.display = 'block';
      }
    }
    updateControls();
  }

  async function initData() {
    try {
      log('Loading langs/_base.json...', 'log-dim');
      var results = await Promise.all([
        fetchJson('langs/_base.json'),
        fetchJson('langs/languages.json'),
      ]);
      state.base = results[0];
      state.languages = results[1];

      el.metaSize.textContent = Number(state.base.source_size).toLocaleString('en-US') + ' B';
      el.metaCrc.textContent = state.base.source_crc32;
      log(
        'Loaded _base.json (' + Object.keys(state.base.files).length +
        ' scripts, CRC32 ' + state.base.source_crc32 + ').',
        'log-ok'
      );

      populateLangSelect();
      if (state.languages.length > 0) {
        el.langSelect.value = state.languages[0].code;
        await selectLanguage(state.languages[0].code);
      }
    } catch (err) {
      log('Could not fetch langs/ automatically: ' + err.message, 'log-err');
      setLangTag('Load failed', 'err');
      if (window.location && window.location.protocol === 'file:') {
        el.offlineFallback.style.display = 'block';
      }
      updateControls();
    }
  }

  function populateLangSelect() {
    el.langSelect.innerHTML = '';
    for (var i = 0; i < state.languages.length; i++) {
      var l = state.languages[i];
      var opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.name + ' (' + l.code + ')' + (l.status ? ' — ' + l.status : '');
      el.langSelect.appendChild(opt);
    }
  }

  function renderFileInfo() {
    if (!state.sourceBytes) {
      el.fileInfoBox.style.display = 'none';
      return;
    }
    el.fileInfoBox.style.display = 'block';
    var info = state.sourceInfo;
    if (!info) {
      el.fileInfoBox.className = 'file-info file-info-err';
      el.fileInfoBox.innerHTML =
        '<b>[INVALID]</b> <code>' + escapeHtml(state.sourceFileName) + '</code> is not a valid AZSys <code>ARC\\x1a</code> archive.';
      return;
    }
    var statusHtml;
    if (info.matchesBase === true) {
      el.fileInfoBox.className = 'file-info file-info-ok';
      statusHtml = '<b class="log-ok">[OK] Original script.arc verified.</b> Ready to patch.';
    } else if (info.matchesBase === false) {
      el.fileInfoBox.className = 'file-info file-info-err';
      statusHtml =
        '<b class="log-err">[MISMATCH]</b> Expected size <code>' + state.base.source_size +
        '</code> and CRC32 <code>' + state.base.source_crc32 + '</code>. ' +
        'Make sure this is an unpatched original <code>script.arc</code> (not an already-patched file or a different release).';
    } else {
      el.fileInfoBox.className = 'file-info';
      statusHtml = 'Archive parsed. Waiting for <code>_base.json</code> metadata to verify fingerprint.';
    }

    el.fileInfoBox.innerHTML =
      '<b>File:</b> <code>' + escapeHtml(state.sourceFileName) + '</code> &middot; ' +
      '<b>Size:</b> ' + formatBytes(info.size) + ' &middot; ' +
      '<b>CRC32:</b> <code>' + info.crc32 + '</code> &middot; ' +
      '<b>Entries:</b> ' + info.asbCount + ' <code>.asb</code> scripts<br>' +
      statusHtml;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function handleArchiveFile(file) {
    if (!file) return;
    state.patchedBytes = null;
    el.resultBadge.textContent = '';
    setProgress(0, 'Inspecting archive...');

    try {
      var buf = await file.arrayBuffer();
      var bytes = new Uint8Array(buf);
      state.sourceFileName = file.name;
      state.sourceBytes = bytes;
      try {
        state.sourceInfo = T.inspectArchive(bytes, state.base);
        log(
          'Loaded ' + file.name + ' (' + bytes.length + ' bytes, CRC32 ' +
          state.sourceInfo.crc32 + ', ' + state.sourceInfo.asbCount + ' scripts).',
          state.sourceInfo.matchesBase ? 'log-ok' : 'log-err'
        );
      } catch (parseErr) {
        state.sourceInfo = null;
        log('Archive check failed for ' + file.name + ': ' + parseErr.message, 'log-err');
      }
    } catch (readErr) {
      state.sourceFileName = '';
      state.sourceBytes = null;
      state.sourceInfo = null;
      log('Could not read file: ' + readErr.message, 'log-err');
    }

    renderFileInfo();
    setProgress(0, state.sourceInfo && state.sourceInfo.matchesBase ? 'Archive verified. Click "Apply Patch".' : 'Ready.');
    updateControls();
  }

  async function runPatch() {
    if (state.patching) return;
    var translations = state.loadedLangs[state.selectedLangCode];
    if (!state.base || !translations || !state.sourceBytes) return;

    state.patching = true;
    state.patchedBytes = null;
    el.resultBadge.textContent = '';
    updateControls();

    var t0 = performance.now();
    log('Starting patch (' + state.selectedLangCode + ')...', 'log-dim');
    setProgress(2, 'Decrypting and patching scripts...');

    try {
      var result = await T.buildPatchedArchive(
        state.base,
        translations,
        state.sourceBytes,
        function (ev) {
          if (ev.phase === 'patch') {
            var p = 2 + (ev.current / ev.total) * 70;
            setProgress(p, 'Patching scripts (' + ev.current + '/' + ev.total + '): ' + ev.file);
          } else if (ev.phase === 'pack') {
            setProgress(75, 'Rebuilding LZSS ARC index and container...');
          } else if (ev.phase === 'verify') {
            var vp = 76 + (ev.current / ev.total) * 24;
            setProgress(vp, 'Verifying output (' + ev.current + '/' + ev.total + '): ' + ev.file);
          }
        }
      );

      var elapsed = ((performance.now() - t0) / 1000).toFixed(2);
      state.patchedBytes = result.bytes;
      setProgress(100, 'Patch complete and verified in ' + elapsed + 's.', 'done');
      el.resultBadge.textContent =
        'Ready! (' + result.patchedUnits.toLocaleString('en-US') + ' lines patched, CRC32 ' + result.outputCrc32 + ')';
      log(
        'SUCCESS: Patched ' + result.patchedUnits.toLocaleString('en-US') +
        ' text units across ' + result.modifiedScripts + '/' + result.totalScripts +
        ' scripts in ' + elapsed + 's.',
        'log-ok'
      );
      log(
        'Output script.arc: ' + formatBytes(result.bytes.length) +
        ' (CRC32 ' + result.outputCrc32 + '). Verified all 347 scripts.',
        'log-ok'
      );
    } catch (err) {
      setProgress(100, 'Patch failed.', 'err');
      log('ERROR: ' + (err && err.message ? err.message : String(err)), 'log-err');
    } finally {
      state.patching = false;
      updateControls();
    }
  }

  function savePatchedArchive() {
    if (!state.patchedBytes) return;
    var blob = new Blob([state.patchedBytes], { type: 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'script.arc';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    log('Download triggered: script.arc (' + formatBytes(state.patchedBytes.length) + ').', 'log-dim');
  }

  // Event wiring
  el.langSelect.addEventListener('change', function () {
    selectLanguage(el.langSelect.value);
  });

  el.arcFile.addEventListener('change', function () {
    if (el.arcFile.files && el.arcFile.files[0]) {
      handleArchiveFile(el.arcFile.files[0]);
    }
  });

  el.btnClearFile.addEventListener('click', function () {
    state.sourceFileName = '';
    state.sourceBytes = null;
    state.sourceInfo = null;
    state.patchedBytes = null;
    el.arcFile.value = '';
    el.resultBadge.textContent = '';
    renderFileInfo();
    setProgress(0, 'Ready.');
    updateControls();
  });

  el.dropZone.addEventListener('dragover', function (e) {
    e.preventDefault();
    if (!state.patching) el.dropZone.className = 'drop-zone drop-zone-over';
  });

  el.dropZone.addEventListener('dragleave', function () {
    el.dropZone.className = 'drop-zone';
  });

  el.dropZone.addEventListener('drop', function (e) {
    e.preventDefault();
    el.dropZone.className = 'drop-zone';
    if (state.patching) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleArchiveFile(e.dataTransfer.files[0]);
    }
  });

  el.btnPatch.addEventListener('click', runPatch);
  el.btnSave.addEventListener('click', savePatchedArchive);

  // Manual file:// fallback handlers
  el.manualBaseFile.addEventListener('change', async function () {
    var f = el.manualBaseFile.files && el.manualBaseFile.files[0];
    if (!f) return;
    try {
      state.base = JSON.parse(await f.text());
      el.metaSize.textContent = Number(state.base.source_size).toLocaleString('en-US') + ' B';
      el.metaCrc.textContent = state.base.source_crc32;
      log('Loaded local _base.json manually.', 'log-ok');
      if (state.sourceBytes) {
        state.sourceInfo = T.inspectArchive(state.sourceBytes, state.base);
        renderFileInfo();
      }
    } catch (err) {
      log('Invalid _base.json: ' + err.message, 'log-err');
    }
    updateControls();
  });

  el.manualLangFile.addEventListener('change', async function () {
    var f = el.manualLangFile.files && el.manualLangFile.files[0];
    if (!f) return;
    try {
      var code = f.name.replace(/\.json$/i, '') || 'custom';
      var parsed = T.parseLanguage(JSON.parse(await f.text()));
      var totalUnits = state.base
        ? Object.keys(state.base.files).reduce(function (acc, k) { return acc + state.base.files[k].length; }, 0)
        : parsed.size;
      state.loadedLangs[code] = parsed;
      state.languages = [{
        code: code,
        name: code.toUpperCase() + ' (Local File)',
        file: f.name,
        translatedUnits: parsed.size,
        totalUnits: totalUnits,
        notes: 'Loaded manually from ' + f.name,
      }];
      populateLangSelect();
      el.langSelect.value = code;
      state.selectedLangCode = code;
      updateLangDisplay(state.languages[0]);
      setLangTag('Ready', 'ok');
      log('Loaded local language pack ' + f.name + ' (' + parsed.size.toLocaleString('en-US') + ' entries).', 'log-ok');
    } catch (err) {
      log('Invalid language JSON: ' + err.message, 'log-err');
    }
    updateControls();
  });

  // Classic Screenshot Lightbox
  var thumbs = Array.prototype.slice.call(document.querySelectorAll('.thumb-link'));
  var viewerIdx = 0;

  function openViewer(index) {
    viewerIdx = (index + thumbs.length) % thumbs.length;
    var link = thumbs[viewerIdx];
    el.viewerImg.src = link.getAttribute('href');
    el.viewerCaption.textContent = (viewerIdx + 1) + '/' + thumbs.length + ' — ' + (link.getAttribute('data-caption') || '');
    el.viewerOverlay.style.display = 'block';
  }

  function closeViewer() {
    el.viewerOverlay.style.display = 'none';
    el.viewerImg.src = '';
  }

  thumbs.forEach(function (link, idx) {
    link.addEventListener('click', function (e) {
      e.preventDefault();
      openViewer(idx);
    });
  });

  el.viewerPrev.addEventListener('click', function () { openViewer(viewerIdx - 1); });
  el.viewerNext.addEventListener('click', function () { openViewer(viewerIdx + 1); });
  el.viewerClose.addEventListener('click', closeViewer);
  el.viewerOverlay.addEventListener('click', function (e) {
    if (e.target === el.viewerOverlay || e.target.tagName === 'TD') closeViewer();
  });
  document.addEventListener('keydown', function (e) {
    if (el.viewerOverlay.style.display === 'none') return;
    if (e.key === 'Escape') closeViewer();
    else if (e.key === 'ArrowLeft') openViewer(viewerIdx - 1);
    else if (e.key === 'ArrowRight') openViewer(viewerIdx + 1);
  });

  initData();
})();
