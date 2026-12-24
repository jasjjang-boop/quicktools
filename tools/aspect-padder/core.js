/*!
 * Image Aspect Ratio Padder core engine v1.0.0
 * Pure functions only: no DOM, no network, no storage. Everything runs on the user's device.
 *
 * Works out the geometry for padding (or filling) a photo to a target aspect ratio:
 *  - parse and simplify ratios ("16:9", "1.91:1", 1080x1350 -> "4:5")
 *  - target canvas size: keep original pixels, a max long edge, or an exact size
 *  - placement: fit inside with background padding, or cover + centre crop
 *  - output format / background resolution (transparent -> PNG)
 *  - safe file names and human-readable warnings
 *
 * This is an independent tool. It is not affiliated with, endorsed by or sponsored by
 * Instagram, Etsy, Amazon, YouTube, TikTok, Pinterest or any other platform.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AspectPadderCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.0.0';

  // Browser canvas guard rails (most desktop browsers cap a canvas at 16384 px / 268 MP;
  // phones are far stricter, so warn above 16 MP and stop above 32 MP or 8192 px per side).
  var MAX_DIMENSION = 8192;
  var WARN_AREA = 16777216;
  var MAX_AREA = 33554432;

  var RATIO_PRESETS = [
    { id: '1:1', label: 'Square 1:1', w: 1, h: 1, note: 'Etsy · Amazon · Instagram feed' },
    { id: '4:5', label: 'Portrait 4:5', w: 4, h: 5, note: 'Instagram feed · Etsy listing' },
    { id: '9:16', label: 'Vertical 9:16', w: 9, h: 16, note: 'Shorts · Reels · TikTok · Stories' },
    { id: '16:9', label: 'Landscape 16:9', w: 16, h: 9, note: 'YouTube · thumbnails · slides' },
    { id: '2:3', label: 'Portrait 2:3', w: 2, h: 3, note: 'Pinterest · prints' },
    { id: '3:4', label: 'Portrait 3:4', w: 3, h: 4, note: 'Photos · book covers' },
    { id: '1.91:1', label: 'Link preview 1.91:1', w: 1.91, h: 1, note: 'Open Graph · LinkedIn · Facebook' }
  ];

  // ---------------------------------------------------------------- numbers

  function isPosNum(n) {
    return typeof n === 'number' && isFinite(n) && n > 0;
  }

  function gcd(a, b) {
    a = Math.abs(Math.round(a));
    b = Math.abs(Math.round(b));
    while (b) {
      var t = a % b;
      a = b;
      b = t;
    }
    return a || 1;
  }

  function fmtNum(n) {
    var s = String(Math.round(Number(n) || 0));
    var neg = s.charAt(0) === '-';
    if (neg) s = s.slice(1);
    s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }

  function round1(n) {
    return Math.round((Number(n) || 0) * 10) / 10;
  }

  // ---------------------------------------------------------------- ratios

  /**
   * Parse "16:9", "16/9", "16x9", "1.91:1" or a single number "1.5" (=> 1.5:1).
   * Also accepts { w, h }. Returns { w, h } or null when invalid.
   */
  function parseRatio(input) {
    if (input == null) return null;
    if (typeof input === 'object') {
      var ow = Number(input.w), oh = Number(input.h);
      return (isPosNum(ow) && isPosNum(oh)) ? { w: ow, h: oh } : null;
    }
    var s = String(input).trim().replace(/\s+/g, '');
    if (!s) return null;
    var m = /^(\d+(?:\.\d+)?)(?:[:/xX×](\d+(?:\.\d+)?))?$/.exec(s);
    if (!m) return null;
    var w = parseFloat(m[1]);
    var h = m[2] != null ? parseFloat(m[2]) : 1;
    if (!isPosNum(w) || !isPosNum(h)) return null;
    return { w: w, h: h };
  }

  /** Simplify pixel dimensions to the smallest whole-number ratio, e.g. 1080x1350 -> "4:5". */
  function simplifyRatio(width, height) {
    var w = Number(width), h = Number(height);
    if (!isPosNum(w) || !isPosNum(h)) return '';
    if (w === h) return '1:1';
    var scale = 1000;
    var a = Math.round(w * scale);
    var b = Math.round(h * scale);
    var g = gcd(a, b);
    a = a / g;
    b = b / g;
    while (a % 10 === 0 && b % 10 === 0) {
      a = a / 10;
      b = b / 10;
    }
    return a + ':' + b;
  }

  /** Decimal value of a ratio (width / height), rounded to 3 places. */
  function ratioValue(w, h) {
    if (!isPosNum(Number(w)) || !isPosNum(Number(h))) return 0;
    return Math.round((Number(w) / Number(h)) * 1000) / 1000;
  }

  function presetById(id) {
    for (var i = 0; i < RATIO_PRESETS.length; i++) {
      if (RATIO_PRESETS[i].id === id) return RATIO_PRESETS[i];
    }
    return null;
  }

  // ---------------------------------------------------------------- target size

  /**
   * Work out the output canvas size.
   * opts: { ratioW, ratioH, sizeMode: 'original' | 'longEdge' | 'exact', longEdge, exactW, exactH }
   *  - original: keep the photo's own pixels on its tighter side and expand the other axis
   *  - longEdge: fixed longest side; the other side follows the ratio
   *  - exact:    explicit width and height
   * Returns { width, height } or null.
   */
  function computeOutput(srcW, srcH, opts) {
    opts = opts || {};
    srcW = Number(srcW); srcH = Number(srcH);
    var rw = Number(opts.ratioW), rh = Number(opts.ratioH);
    if (!isPosNum(srcW) || !isPosNum(srcH) || !isPosNum(rw) || !isPosNum(rh)) return null;
    var mode = opts.sizeMode || 'original';

    if (mode === 'longEdge') {
      var L = Math.round(Number(opts.longEdge) || 0);
      if (!(L >= 1)) return null;
      if (rw >= rh) {
        return { width: L, height: Math.max(1, Math.round(L * rh / rw)) };
      }
      return { width: Math.max(1, Math.round(L * rw / rh)), height: L };
    }

    if (mode === 'exact') {
      var ew = Math.round(Number(opts.exactW) || 0);
      var eh = Math.round(Number(opts.exactH) || 0);
      if (!(ew >= 1) || !(eh >= 1)) return null;
      return { width: ew, height: eh };
    }

    // original: keep source tight side, expand the other side to reach the ratio
    if (srcW * rh >= srcH * rw) {
      return { width: Math.max(1, Math.round(srcW)), height: Math.max(1, Math.round(srcW * rh / rw)) };
    }
    return { width: Math.max(1, Math.round(srcH * rw / rh)), height: Math.max(1, Math.round(srcH)) };
  }

  // ---------------------------------------------------------------- placement

  /**
   * Place the source photo inside the target canvas.
   * opts: { fit: 'pad' | 'crop', marginPct: 0..40 }
   *  - pad:  scale to fit fully inside (minus margin) and centre; the rest is background
   *  - crop: scale to cover the whole canvas and centre; overflowing edges are cut
   * Returns geometry in output pixels or null.
   */
  function computeLayout(srcW, srcH, targetW, targetH, opts) {
    opts = opts || {};
    srcW = Number(srcW); srcH = Number(srcH);
    targetW = Number(targetW); targetH = Number(targetH);
    if (!isPosNum(srcW) || !isPosNum(srcH) || !isPosNum(targetW) || !isPosNum(targetH)) return null;

    var fit = opts.fit === 'crop' ? 'crop' : 'pad';
    var margin = Math.max(0, Math.min(40, Number(opts.marginPct) || 0));
    var scale, dw, dh;

    if (fit === 'crop') {
      scale = Math.max(targetW / srcW, targetH / srcH);
      dw = Math.max(1, Math.round(srcW * scale));
      dh = Math.max(1, Math.round(srcH * scale));
      if (dw < targetW) dw = targetW;
      if (dh < targetH) dh = targetH;
    } else {
      var availW = targetW * (1 - margin / 100);
      var availH = targetH * (1 - margin / 100);
      scale = Math.min(availW / srcW, availH / srcH);
      dw = Math.max(1, Math.round(srcW * scale));
      dh = Math.max(1, Math.round(srcH * scale));
      if (dw > targetW) dw = targetW;
      if (dh > targetH) dh = targetH;
    }

    var dx = Math.round((targetW - dw) / 2);
    var dy = Math.round((targetH - dh) / 2);

    var overLeft = Math.max(0, -dx);
    var overTop = Math.max(0, -dy);
    var overRight = Math.max(0, dx + dw - targetW);
    var overBottom = Math.max(0, dy + dh - targetH);

    var croppedPct = 0;
    if (fit === 'crop' && dw * dh > 0) {
      croppedPct = Math.max(0, 1 - (targetW * targetH) / (dw * dh));
    }

    return {
      fit: fit,
      scale: scale,
      dx: dx,
      dy: dy,
      dw: dw,
      dh: dh,
      padLeft: Math.max(0, dx),
      padRight: Math.max(0, targetW - dx - dw),
      padTop: Math.max(0, dy),
      padBottom: Math.max(0, targetH - dy - dh),
      overLeft: overLeft,
      overTop: overTop,
      overRight: overRight,
      overBottom: overBottom,
      croppedPct: croppedPct,
      upscaled: scale > 1.005
    };
  }

  // ---------------------------------------------------------------- plan

  /**
   * Full plan: target size + placement + warnings.
   * opts: { ratio: '16:9' | ratioW, ratioH, sizeMode, longEdge, exactW, exactH, fit, marginPct }
   * Returns { ok, error?, source, target, layout, ratio, ratioLabel, ratioDecimal, warnings[], errors[] }
   */
  function plan(srcW, srcH, opts) {
    opts = opts || {};
    srcW = Number(srcW); srcH = Number(srcH);
    var warnings = [];
    var errors = [];
    var r = null;
    if (isPosNum(Number(opts.ratioW)) && isPosNum(Number(opts.ratioH))) {
      r = { w: Number(opts.ratioW), h: Number(opts.ratioH) };
    } else {
      r = parseRatio(opts.ratio);
    }
    if (!isPosNum(srcW) || !isPosNum(srcH)) {
      return { ok: false, error: 'Load an image first.', warnings: warnings, errors: errors };
    }
    if (!r) {
      return { ok: false, error: 'Enter a valid aspect ratio, such as 1:1, 4:5 or 16:9.', warnings: warnings, errors: errors };
    }

    var size = computeOutput(srcW, srcH, {
      ratioW: r.w, ratioH: r.h,
      sizeMode: opts.sizeMode,
      longEdge: opts.longEdge,
      exactW: opts.exactW,
      exactH: opts.exactH
    });
    if (!size) {
      return { ok: false, error: 'Enter a valid output size (1–' + MAX_DIMENSION + ' px).', warnings: warnings, errors: errors };
    }

    var layout = computeLayout(srcW, srcH, size.width, size.height, {
      fit: opts.fit,
      marginPct: opts.marginPct
    });
    if (!layout) {
      return { ok: false, error: 'Could not place the image on that canvas.', warnings: warnings, errors: errors };
    }

    var tw = size.width, th = size.height;
    var area = tw * th;
    if (tw > MAX_DIMENSION || th > MAX_DIMENSION) {
      errors.push('Output ' + fmtNum(tw) + ' × ' + fmtNum(th) + ' exceeds the ' + fmtNum(MAX_DIMENSION) + ' px browser canvas limit — choose a smaller size.');
    } else if (area > MAX_AREA) {
      errors.push('Output ' + fmtNum(tw) + ' × ' + fmtNum(th) + ' is too large to process safely in a browser tab — lower the max long edge.');
    } else if (area > WARN_AREA) {
      warnings.push('Very large canvas (' + fmtNum(tw) + ' × ' + fmtNum(th) + ') — it may be slow or run out of memory on phones.');
    }

    if (layout.upscaled) {
      warnings.push('Image is scaled up ' + (Math.round(layout.scale * 100) / 100) + '× — a smaller photo will look softer at this size.');
    }
    if (layout.croppedPct > 0.005) {
      warnings.push('Fill & crop trims about ' + Math.round(layout.croppedPct * 100) + '% of the photo around the edges.');
    }

    return {
      ok: true,
      error: '',
      source: { width: srcW, height: srcH },
      target: { width: tw, height: th },
      layout: layout,
      ratio: r,
      ratioLabel: simplifyRatio(tw, th),
      ratioDecimal: ratioValue(tw, th),
      sourceRatioLabel: simplifyRatio(srcW, srcH),
      warnings: warnings,
      errors: errors
    };
  }

  // ---------------------------------------------------------------- output format

  /** Normalise a CSS hex colour or "transparent". Returns null when invalid. */
  function normalizeColor(input) {
    var s = String(input == null ? '' : input).trim().toLowerCase();
    if (s === 'transparent') return 'transparent';
    if (/^#[0-9a-f]{3}$/.test(s)) {
      return '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) + s.charAt(3) + s.charAt(3);
    }
    if (/^#[0-9a-f]{6}$/.test(s)) return s;
    return null;
  }

  /** Clamp JPEG/WebP quality to 0.4–1.0 (default 0.9). */
  function clampQuality(q) {
    var n = Number(q);
    if (!isFinite(n) || n <= 0) return 0.9;
    if (n > 1) n = n >= 10 ? n / 100 : 1;   // 40–100 means percent; anything above 1 otherwise is full quality
    if (n < 0.4) n = 0.4;
    if (n > 1) n = 1;
    return Math.round(n * 100) / 100;
  }

  /**
   * Decide the real output format and background.
   * format: 'auto' | 'jpeg' | 'png' | 'webp'; background: '#rrggbb' | 'transparent'
   * Returns { format, mime, ext, background, notes[] }
   *  - auto: PNG for transparency, JPEG otherwise
   *  - JPEG + transparent background: switch to PNG (JPEG has no alpha)
   */
  function resolveOutput(format, background) {
    var bg = normalizeColor(background);
    var notes = [];
    if (bg === null) bg = '#ffffff';
    var fmt = String(format == null ? 'auto' : format).toLowerCase();
    if (fmt === 'jpg') fmt = 'jpeg';
    if (fmt !== 'jpeg' && fmt !== 'png' && fmt !== 'webp') fmt = 'auto';
    if (fmt === 'auto') fmt = (bg === 'transparent') ? 'png' : 'jpeg';
    if (fmt === 'jpeg' && bg === 'transparent') {
      fmt = 'png';
      notes.push('JPEG cannot store transparency, so PNG is used for a transparent background.');
    }
    var mime = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
    var ext = fmt === 'png' ? '.png' : fmt === 'webp' ? '.webp' : '.jpg';
    return { format: fmt, mime: mime, ext: ext, background: bg, notes: notes };
  }

  /** "photo.jpg", 1080, 1080, ".jpg" -> "photo-1080x1080.jpg" */
  function outputFilename(name, width, height, ext) {
    var base = String(name == null ? '' : name).replace(/^.*[\\\/]/, '').replace(/\.[^.]*$/, '');
    base = base.replace(/[\\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
    if (!base) base = 'image';
    if (base.length > 60) base = base.slice(0, 60).replace(/[-_]+$/, '');
    return base + '-' + Math.round(Number(width) || 0) + 'x' + Math.round(Number(height) || 0) + (ext || '.png');
  }

  /** "0.83×" style scale label. */
  function formatScale(scale) {
    var s = Number(scale);
    if (!isFinite(s) || s <= 0) return '—';
    return (Math.round(s * 100) / 100).toFixed(2) + '×';
  }

  /** "1200 × 800" */
  function formatDims(width, height) {
    return fmtNum(width) + ' × ' + fmtNum(height);
  }

  return {
    VERSION: VERSION,
    MAX_DIMENSION: MAX_DIMENSION,
    WARN_AREA: WARN_AREA,
    MAX_AREA: MAX_AREA,
    RATIO_PRESETS: RATIO_PRESETS,
    presetById: presetById,
    parseRatio: parseRatio,
    simplifyRatio: simplifyRatio,
    ratioValue: ratioValue,
    computeOutput: computeOutput,
    computeLayout: computeLayout,
    plan: plan,
    normalizeColor: normalizeColor,
    clampQuality: clampQuality,
    resolveOutput: resolveOutput,
    outputFilename: outputFilename,
    formatScale: formatScale,
    formatDims: formatDims,
    fmtNum: fmtNum
  };
});
