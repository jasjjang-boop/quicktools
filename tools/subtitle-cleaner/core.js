/*!
 * Subtitle Cleaner core engine v1.0.0
 * Pure functions only: no DOM, no network, no storage. Everything runs on the user's device.
 *
 * Handles SRT and WebVTT subtitles (plus plain text):
 *  - parse cues (tolerant of BOM, CRLF, missing index numbers, missing blank lines,
 *    SRT-style coordinates after the timing line, VTT cue settings, NOTE/STYLE/REGION blocks)
 *  - clean caption text: strip HTML/WebVTT/ASS styling tags, decode HTML entities,
 *    optionally remove [sound cues] such as [Music] or (applause)
 *  - export plain text (with optional line merging into paragraphs), clean SRT or clean VTT
 *  - count words (Latin + CJK aware) and estimate reading time
 *
 * This is an independent tool. It is not affiliated with, endorsed by or sponsored by
 * YouTube, Netflix, Amazon or any other video platform.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SubtitleCleanerCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.0.0';

  var DEFAULT_OPTIONS = {
    outputFormat: 'auto',      // 'auto' (plain text) | 'txt' | 'srt' | 'vtt'
    stripTags: true,           // remove <i>, <b>, <font ...>, <v Name>, <c.x>, {\an8} ...
    removeSoundCues: false,    // remove [Music], (applause), ♪ ... ♪
    mergeLines: true,          // for plain text: merge wrapped lines/cues into flowing paragraphs
    wordsPerMinute: 200        // reading speed used for the reading-time estimate
  };

  // ---------------------------------------------------------------- timestamps

  // Hours are optional (WebVTT allows MM:SS.mmm); the decimal separator may be "," (SRT) or "." (VTT).
  var TS_PART = '(?:(\\d{1,3}):)?(\\d{1,2}):(\\d{2})[,.](\\d{1,3})';
  var TIMING_RE = new RegExp('^\\s*' + TS_PART + '\\s*-->\\s*' + TS_PART + '(?:\\s+.*)?$');
  var TS_ONLY_RE = new RegExp('^\\s*' + TS_PART + '\\s*$');

  function pad(n, w) {
    var s = String(n);
    while (s.length < w) s = '0' + s;
    return s;
  }

  function tsToMs(h, m, s, frac) {
    var ms = frac || '';
    while (ms.length < 3) ms += '0';
    ms = ms.slice(0, 3);
    var total = (parseInt(h || '0', 10) * 3600) + (parseInt(m || '0', 10) * 60) + parseInt(s || '0', 10);
    return total * 1000 + parseInt(ms, 10);
  }

  /** Parse one timestamp string ("00:01:02,500", "01:02.500", "0:00:01.5") to milliseconds. Returns null if invalid. */
  function parseTimestamp(str) {
    if (str == null) return null;
    var m = TS_ONLY_RE.exec(String(str));
    if (!m) return null;
    return tsToMs(m[1], m[2], m[3], m[4]);
  }

  function matchTiming(line) {
    var m = TIMING_RE.exec(line);
    if (!m) return null;
    return {
      startMs: tsToMs(m[1], m[2], m[3], m[4]),
      endMs: tsToMs(m[5], m[6], m[7], m[8])
    };
  }

  /** Format milliseconds as HH:MM:SS,mmm (SRT, decimal ",") or HH:MM:SS.mmm (VTT, decimal "."). */
  function formatTimestamp(ms, decimal) {
    var dec = decimal === '.' ? '.' : ',';
    var total = Math.max(0, Math.round(Number(ms) || 0));
    var h = Math.floor(total / 3600000); total -= h * 3600000;
    var m = Math.floor(total / 60000); total -= m * 60000;
    var s = Math.floor(total / 1000);
    var f = total - s * 1000;
    return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(s, 2) + dec + pad(f, 3);
  }

  // ---------------------------------------------------------------- text helpers

  function normalizeNewlines(s) {
    return String(s == null ? '' : s).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  }

  // Caption styling tags only, so ordinary text like "1 < 2 and 3 > 2" survives untouched.
  var TAG_RE = /<\/?(?:i|b|u|s|em|strong|font|c|v|lang|ruby|rt|rp|span|div|p|a|sub|sup|small|big|strike|tt)\b[^>\n]*>/gi;
  var BR_RE = /<br\s*\/?>/gi;
  var VTT_TS_RE = /<(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}>/g;   // WebVTT karaoke timestamps <00:00:15.500>
  var ASS_TAG_RE = /\{[^{}]*\\[^{}]*\}/g;                          // ASS/SSA overrides like {\an8}

  var SOUND_WORDS_SRC = '\\b(?:music|musical|applause|applauding|laughter|laughing|laughs?|chuckles?|chuckling|cheering|cheers|sighs?|sighing|gasps?|gasping|groans?|groaning|coughs?|coughing|clears? throat|snorts?|snorting|scoffs?|scoffing|inaudible|indistinct|crosstalk|silence|pause|beeps?|beeping|ringing|rings?|doorbell|footsteps?|knocks?|knocking|sings?|singing|humming|whistles?|whistling|screams?|screaming|sobs?|sobbing|crying|cries|sniffles?|sniffing|yawns?|gulps?|clicks?|static|noise|no audio)\\b';
  var SOUND_CUE_RE = new RegExp(
    '(?:\\[[^\\]\\n]*' + SOUND_WORDS_SRC + '[^\\]\\n]*\\]' +
    '|\\([^\\)\\n]*' + SOUND_WORDS_SRC + '[^\\)\\n]*\\)' +
    '|♪[^♪\\n]*♪)', 'gi');

  function decodeEntities(s) {
    return s.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, function (m) {
      var low = m.toLowerCase();
      if (low === '&amp;') return '&';
      if (low === '&lt;') return '<';
      if (low === '&gt;') return '>';
      if (low === '&quot;') return '"';
      if (low === '&apos;' || low === '&#39;' || low === '&#x27;') return "'";
      if (low === '&nbsp;') return ' ';
      var dec = /^&#(\d+);$/.exec(low);
      if (dec) return String.fromCharCode(parseInt(dec[1], 10));
      var hex = /^&#x([0-9a-f]+);$/.exec(low);
      if (hex) return String.fromCharCode(parseInt(hex[1], 16));
      return m;
    });
  }

  function cleanInline(text, opts) {
    var s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    if (opts.stripTags) {
      s = s.replace(BR_RE, '\n');
      s = s.replace(TAG_RE, '');
      s = s.replace(VTT_TS_RE, '');
      s = s.replace(ASS_TAG_RE, '');
    }
    s = decodeEntities(s);
    if (opts.removeSoundCues) s = s.replace(SOUND_CUE_RE, ' ');
    return s;
  }

  function tidyLines(s) {
    return s.split('\n')
      .map(function (line) { return line.replace(/[ \t\u00a0\u3000]+/g, ' ').trim(); })
      .filter(function (line) { return line.length > 0; });
  }

  function fixSpacing(s) {
    return String(s)
      .replace(/[ \t\u00a0\u3000]+/g, ' ')
      .replace(/\s+([,.!?;:\u2026\u3002\uff01\uff1f\u3001\uff0c\uff1b\uff1a])/g, '$1')
      .replace(/\.{4,}/g, '...')
      .trim();
  }

  // ---------------------------------------------------------------- format detection & parsing

  function detectFormat(input) {
    var text = normalizeNewlines(input);
    if (!text.trim()) return 'text';
    if (/^\s*WEBVTT(?:[ \t\n]|$)/i.test(text)) return 'vtt';
    var lines = text.split('\n');
    var timing = 0, comma = 0, dot = 0, indexBefore = 0;
    for (var i = 0; i < lines.length; i++) {
      if (!matchTiming(lines[i])) continue;
      timing++;
      if (/,/.test(lines[i])) comma++; else if (/\./.test(lines[i])) dot++;
      var prev = i > 0 ? lines[i - 1].trim() : '';
      if (/^\d{1,6}$/.test(prev)) indexBefore++;
    }
    if (!timing) return 'text';
    if (comma > 0 && comma >= dot) return 'srt';
    if (dot > 0) return indexBefore >= timing ? 'srt' : 'vtt';
    return 'srt';
  }

  function isMetaBlockStart(line) {
    return /^(?:WEBVTT|NOTE|STYLE|REGION)(?:[ \t]|$)/.test(line);
  }

  /**
   * Parse SRT / VTT text into cues.
   * Returns { format: 'srt'|'vtt'|'text', cues: [{ number, id, startMs, endMs, start, end, text }], warnings, ignoredBlocks }.
   */
  function parse(input) {
    var text = normalizeNewlines(input);
    var format = detectFormat(text);
    var out = { format: format, cues: [], warnings: [], ignoredBlocks: 0 };
    if (format === 'text') return out;

    var lines = text.split('\n');
    var blocks = [];
    var cur = [];
    for (var i = 0; i < lines.length; i++) {
      if (/^\s*$/.test(lines[i])) {
        if (cur.length) { blocks.push(cur); cur = []; }
      } else {
        cur.push(lines[i]);
      }
    }
    if (cur.length) blocks.push(cur);

    for (var b = 0; b < blocks.length; b++) {
      var block = blocks[b];
      if (isMetaBlockStart(block[0].trim())) continue;   // WEBVTT header, NOTE comment, STYLE/REGION block

      var tIdx = [];
      for (var li = 0; li < block.length; li++) {
        if (matchTiming(block[li])) tIdx.push(li);
      }
      if (!tIdx.length) { out.ignoredBlocks++; continue; }

      for (var k = 0; k < tIdx.length; k++) {
        var startLine = tIdx[k];
        var endLine = (k + 1 < tIdx.length) ? tIdx[k + 1] : block.length;
        var tm = matchTiming(block[startLine]);

        var id = (k === 0 && startLine > 0) ? block[startLine - 1].trim() : null;
        var textLines = block.slice(startLine + 1, endLine);

        // Malformed file without blank lines between cues: a numeric index line directly above the
        // next timing line belongs to that next cue, not to this cue's text.
        if (k + 1 < tIdx.length && textLines.length > 1) {
          var lastT = textLines[textLines.length - 1].trim();
          if (/^\d{1,6}$/.test(lastT)) textLines = textLines.slice(0, -1);
        }

        var cueText = textLines.join('\n').replace(/^\s+|\s+$/g, '');
        var seq = out.cues.length + 1;
        var num = (id && /^\d{1,6}$/.test(id)) ? parseInt(id, 10) : seq;

        if (tm.endMs < tm.startMs) {
          out.warnings.push('Cue ' + seq + ' ends before it starts (' + formatTimestamp(tm.startMs) + ' \u2192 ' + formatTimestamp(tm.endMs) + ').');
        }

        out.cues.push({
          number: num,
          id: id,
          startMs: tm.startMs,
          endMs: tm.endMs,
          start: formatTimestamp(tm.startMs, format === 'vtt' ? '.' : ','),
          end: formatTimestamp(tm.endMs, format === 'vtt' ? '.' : ','),
          text: cueText
        });
      }
    }

    if (out.ignoredBlocks > 0) {
      out.warnings.push(out.ignoredBlocks + ' non-cue block' + (out.ignoredBlocks === 1 ? '' : 's') +
        ' skipped (headers, notes, styles or stray text).');
    }
    return out;
  }

  // ---------------------------------------------------------------- plain-text building

  var TERMINAL_RE = /[.!?\u2026\u3002\uff01\uff1f]["'\u201d\u2019)\]]?$/;

  function cleanPlainText(input, opts) {
    var paras = normalizeNewlines(input).split(/\n[ \t]*\n+/);
    var out = [];
    for (var i = 0; i < paras.length; i++) {
      var lines = tidyLines(cleanInline(paras[i], opts));
      if (!lines.length) continue;
      out.push(opts.mergeLines ? fixSpacing(lines.join(' ')) : lines.join('\n'));
    }
    return out.join('\n\n');
  }

  function buildPlainFromCues(cues, opts) {
    if (!cues.length) return '';
    if (!opts.mergeLines) {
      return cues.map(function (c) { return c.flatText; }).join('\n');
    }
    var paras = [];
    var buf = '';
    for (var i = 0; i < cues.length; i++) {
      var c = cues[i];
      var t = c.flatText;
      buf = buf ? (buf + ' ' + t) : t;
      var next = cues[i + 1];
      var gapAfter = next ? next.startMs - c.endMs : 0;
      var nextDash = next ? /^[-\u2013\u2014]\s/.test(next.flatText) : false;
      var endNow = !next || gapAfter >= 5000 || nextDash || buf.length >= 900 ||
        (TERMINAL_RE.test(t) && buf.length >= 240);
      if (endNow) { paras.push(fixSpacing(buf)); buf = ''; }
    }
    if (buf) paras.push(fixSpacing(buf));
    return paras.join('\n\n');
  }

  // ---------------------------------------------------------------- exports

  function buildSrt(cues) {
    var parts = [];
    for (var i = 0; i < cues.length; i++) {
      parts.push((i + 1) + '\n' +
        formatTimestamp(cues[i].startMs, ',') + ' --> ' + formatTimestamp(cues[i].endMs, ',') + '\n' +
        cues[i].exportText + '\n');
    }
    return parts.join('\n');
  }

  function buildVtt(cues) {
    var parts = ['WEBVTT\n'];
    for (var i = 0; i < cues.length; i++) {
      parts.push(formatTimestamp(cues[i].startMs, '.') + ' --> ' + formatTimestamp(cues[i].endMs, '.') + '\n' +
        cues[i].exportText + '\n');
    }
    return parts.join('\n');
  }

  // ---------------------------------------------------------------- stats

  var WORD_RE;
  try {
    WORD_RE = new RegExp("[\\p{L}\\p{N}]+(?:['\u2019\\-][\\p{L}\\p{N}]+)*", 'gu');
    WORD_RE.exec('a');
  } catch (e) {
    WORD_RE = /[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u06FF\u0900-\u097F\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+(?:['\u2019\-][A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u06FF\u0900-\u097F\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+)*/g;
  }
  var CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g;

  /** Count words: Latin words count as one each; CJK characters count as one each. */
  function countWords(text) {
    if (!text) return 0;
    var tokens = String(text).match(WORD_RE) || [];
    var count = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      var cjk = tk.match(CJK_RE);
      if (cjk) {
        var latin = tk.replace(CJK_RE, ' ').trim();
        count += cjk.length + (latin ? latin.split(/\s+/).filter(Boolean).length : 0);
      } else {
        count += 1;
      }
    }
    return count;
  }

  function formatReading(seconds) {
    var s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s === 0) return '0 sec';
    if (s < 60) return s + ' sec';
    var m = Math.floor(s / 60), r = s % 60;
    return r ? m + ' min ' + r + ' sec' : m + ' min';
  }

  function formatClock(ms) {
    var total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    var h = Math.floor(total / 3600); total -= h * 3600;
    var m = Math.floor(total / 60), s = total % 60;
    if (h > 0) return h + ':' + pad(m, 2) + ':' + pad(s, 2);
    return m + ':' + pad(s, 2);
  }

  function outputMeta(format) {
    if (format === 'srt') return { format: 'srt', ext: '.srt', mime: 'application/x-subrip;charset=utf-8', label: 'SRT' };
    if (format === 'vtt') return { format: 'vtt', ext: '.vtt', mime: 'text/vtt;charset=utf-8', label: 'VTT' };
    return { format: 'txt', ext: '.txt', mime: 'text/plain;charset=utf-8', label: 'Plain text' };
  }

  function normalizeOptions(options) {
    var o = {};
    for (var k in DEFAULT_OPTIONS) o[k] = DEFAULT_OPTIONS[k];
    if (options) {
      for (var k2 in options) {
        if (Object.prototype.hasOwnProperty.call(options, k2) && options[k2] !== undefined) o[k2] = options[k2];
      }
    }
    o.outputFormat = (o.outputFormat === 'srt' || o.outputFormat === 'vtt' || o.outputFormat === 'txt') ? o.outputFormat : 'txt';
    o.stripTags = !!o.stripTags;
    o.removeSoundCues = !!o.removeSoundCues;
    o.mergeLines = !!o.mergeLines;
    var wpm = Number(o.wordsPerMinute);
    o.wordsPerMinute = (isFinite(wpm) && wpm > 0) ? wpm : 200;
    return o;
  }

  /**
   * Convert subtitle text.
   * Returns { format, outputFormat, output, stats, warnings, blank }.
   */
  function convert(input, options) {
    var opts = normalizeOptions(options);
    var raw = normalizeNewlines(input);
    var parsed = parse(raw);
    var warnings = parsed.warnings.slice();
    var outFormat = opts.outputFormat;
    var output = '';
    var statsText = '';
    var cleanCues = [];
    var removedEmpty = 0;
    var durationMs = 0;

    if (parsed.cues.length > 0) {
      for (var i = 0; i < parsed.cues.length; i++) {
        var c = parsed.cues[i];
        var lines = tidyLines(cleanInline(c.text, opts));
        if (!lines.length) { removedEmpty++; continue; }
        cleanCues.push({
          startMs: c.startMs,
          endMs: c.endMs,
          exportText: lines.join('\n'),
          flatText: fixSpacing(lines.join(' '))
        });
      }
      if (removedEmpty > 0) {
        warnings.push(removedEmpty + ' empty cue' + (removedEmpty === 1 ? '' : 's') + ' removed.');
      }
      if (cleanCues.length) {
        var minStart = Infinity, maxEnd = -Infinity;
        for (var j = 0; j < cleanCues.length; j++) {
          if (cleanCues[j].startMs < minStart) minStart = cleanCues[j].startMs;
          if (cleanCues[j].endMs > maxEnd) maxEnd = cleanCues[j].endMs;
        }
        durationMs = Math.max(0, maxEnd - minStart);
      }
      statsText = buildPlainFromCues(cleanCues, { mergeLines: true });

      if (outFormat === 'srt' || outFormat === 'vtt') {
        if (!cleanCues.length) {
          warnings.push('No usable subtitle cues are left to export as ' + outFormat.toUpperCase() + '.');
          output = '';
        } else {
          output = outFormat === 'srt' ? buildSrt(cleanCues) : buildVtt(cleanCues);
        }
      } else {
        output = buildPlainFromCues(cleanCues, opts);
      }
    } else {
      if (outFormat !== 'txt') {
        if (raw.trim()) {
          warnings.push('No subtitle timestamps were found, so SRT/VTT export is not available \u2014 showing cleaned plain text instead.');
        }
        outFormat = 'txt';
      }
      output = cleanPlainText(raw, opts);
      statsText = output;
    }

    var words = countWords(statsText);
    var readingSeconds = words > 0 ? Math.ceil(words / opts.wordsPerMinute * 60) : 0;

    return {
      format: parsed.format,          // detected input format: 'srt' | 'vtt' | 'text'
      outputFormat: outFormat,        // effective output format: 'txt' | 'srt' | 'vtt'
      output: output,
      stats: {
        cues: parsed.cues.length,
        exportedCues: cleanCues.length,
        removedCues: removedEmpty,
        words: words,
        characters: output.length,
        charactersNoSpaces: output.replace(/\s+/g, '').length,
        readingSeconds: readingSeconds,
        durationMs: durationMs
      },
      warnings: warnings,
      blank: !raw.trim()
    };
  }

  return {
    VERSION: VERSION,
    DEFAULT_OPTIONS: DEFAULT_OPTIONS,
    detectFormat: detectFormat,
    parse: parse,
    parseTimestamp: parseTimestamp,
    formatTimestamp: formatTimestamp,
    convert: convert,
    countWords: countWords,
    formatReading: formatReading,
    formatClock: formatClock,
    outputMeta: outputMeta
  };
});
