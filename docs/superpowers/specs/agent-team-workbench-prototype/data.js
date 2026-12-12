"use strict";

var ICONS = {
  kanban: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M9 12h6"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4H9M9 14h.01M15 14h.01"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  git: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  pr: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" y1="9" x2="6" y2="21"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  studio: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.74 0-1.25.4-1.51 1z"/>',
  sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
  workflow: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="9" y="15" width="6" height="6" rx="1"/><path d="M6 9v3a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V9"/><line x1="12" y1="14" x2="12" y2="15"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  chevronDown: '<polyline points="6 9 12 15 18 9"/>',
  chevronRight: '<polyline points="9 18 15 12 9 6"/>',
  chevronLeft: '<polyline points="15 18 9 12 15 6"/>',
  arrowUp: '<polyline points="18 15 12 9 6 15"/>',
  sendUp: '<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>',
  arrowDown: '<polyline points="6 9 12 15 18 9"/>',
  arrowRight: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  checkCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  pauseCircle: '<circle cx="12" cy="12" r="10"/><line x1="10" y1="15" x2="10" y2="9"/><line x1="14" y1="15" x2="14" y2="9"/>',
  play: '<polygon points="5 3 19 12 5 21 5 3"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  ban: '<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',
  maximize: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  kanbanView: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="4" height="11" rx="1"/><rect x="16" y="4" width="5" height="14" rx="1"/>',
  listView: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  localFile: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  fileCode: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><polyline points="10 13 8 15 10 17"/><polyline points="14 13 16 15 14 17"/>',
  scrollText: '<path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
  cornerDownRight: '<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  square: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  globe: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  moreHoriz: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'
};

function icon(name, cls) {
  return '<span class="ico ' + (cls || "") + '" aria-hidden="true"><svg viewBox="0 0 24 24">' + (ICONS[name] || ICONS.info) + "</svg></span>";
}

var AGENT_BRAND_SVGS = {
  claude: '<svg viewBox="0 0 1024 1024"><path d="M240 659.52l176-98.56 3.2-8.64-3.2-4.8h-8.64l-29.44-1.92c-90.88-1.92-181.632-5.632-272.32-10.88l-21.44-4.48-19.84-26.24 1.92-13.12 17.92-12.16 25.6 2.24c98.56 6.4 196.8 12.8 294.72 23.04h14.72l1.92-6.08-5.12-3.2-3.84-3.84-87.68-59.52C259.2 389.76 210.88 353.6 152.32 313.6l-13.76-17.28-5.76-37.76 24.32-26.88 32.96 2.24 8.32 2.24c64.96 51.2 131.2 100.48 197.44 149.12l13.76 11.52 5.44-3.84 0.64-2.88-6.4-10.24c-45.76-83.2-81.6-147.84-128-222.72l-6.4-23.04a100.224 100.224 0 0 1-4.16-27.2l27.84-37.76L314.24 64l37.12 5.12 15.68 13.44c44.8 105.92 88.32 189.76 135.36 282.56l9.28 31.04 3.2 9.6h6.08v-5.44c20.8-109.44 0-210.24 39.04-304.96l27.84-18.24 21.76 10.56 17.92 25.6-2.56 16.32c-11.84 83.84-29.44 167.04-44.8 250.24h7.68l9.28-9.28a2207.808 2207.808 0 0 1 157.12-190.08l20.48-16h38.4l28.48 42.24-12.8 43.52a1711.552 1711.552 0 0 0-149.12 207.04l2.88 4.16 7.04-0.64c76.8-18.24 154.88-31.68 232.64-44.8l31.04 14.4 3.2 14.72-11.84 30.08c-96 23.04-192 42.88-288 65.6l-1.6 1.28 1.92 2.24c86.4 8.32 179.84 9.6 255.68 15.04l29.44 19.52 17.6 24-3.2 17.92-44.8 23.36c-93.76-22.4-166.08-39.04-253.12-60.8h-7.04v4.16c69.76 67.84 147.2 136.64 209.28 194.24l4.8 21.76-12.16 16.96-12.8-1.92c-65.28-45.76-124.8-98.88-185.6-150.4h-4.8v6.4l16.64 24.32c36.48 57.28 84.48 104 91.84 171.84l-6.4 13.12-22.4 8-24.96-4.48a2335.36 2335.36 0 0 1-146.56-225.28l-5.44 2.88-24.96 270.72-11.84 13.76L488.96 960l-22.72-17.28-12.16-27.84c19.328-84.416 35.648-169.472 48.96-255.04l6.4-23.36-0.32-1.6-5.12 0.64a2464 2464 0 0 1-199.36 252.16l-15.36 6.4-26.88-14.08 2.56-24.64 15.04-22.08c66.24-82.24 113.28-149.12 177.28-224v-6.08H455.04l-236.8 153.6-41.92 5.44-18.24-16.96 2.24-27.84 8.64-8.96 71.36-48.96H240z" fill="#D97757"/></svg>',
  codex: '<svg viewBox="0 0 250 250"><defs><linearGradient id="cxG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b1a7ff"/><stop offset=".5" stop-color="#7a9dff"/><stop offset="1" stop-color="#3941ff"/></linearGradient></defs><path fill="url(#cxG)" d="m84.3 5.1q3.7-1.5 7.7-2.6 3.9-1 7.9-1.6 4-0.5 8.1-0.6 4 0 8 0.5 20.7 2.4 37.1 17.7 0.1 0.1 0.4 0.3 0.1 0 0.2 0 0 0 0.2 0 0 0 0.1 0 0 0 0.1 0 5.2-1.4 10.7-1.9 5.4-0.4 10.7 0.1 5.5 0.4 10.7 1.9 5.2 1.3 10.1 3.6l0.6 0.4 1.6 0.8q5.2 2.5 9.7 6.1 4.7 3.4 8.6 7.7 3.8 4.3 6.9 9.2 3 4.8 5.2 10.2 4.3 10.5 4.3 22.1 0.2 2.1 0 4.2-0.1 2.2-0.2 4.3-0.3 2.1-0.7 4.3-0.4 2.1-0.9 4.1 0 0.2 0 0.4 0 0.2 0 0.5 0 0.1 0.1 0.4 0.1 0.1 0.3 0.3 12.3 12.6 16.3 30 6 29.7-12.2 53.5l-1.9 2.2q-3 3.5-6.5 6.4-3.4 3.1-7.3 5.5-3.8 2.4-8.1 4.2-4.1 1.9-8.5 3.2-0.3 0-0.4 0.2-0.3 0-0.4 0.1-0.1 0.1-0.3 0.4 0 0.1-0.1 0.3c-2.7 7.7-5.3 14.2-10.2 20.7-12.5 16.5-30.8 25.5-51.5 25.5q-24.6-0.1-43.6-18.1-0.2-0.1-0.4-0.2-0.2-0.1-0.4-0.1-0.2 0-0.3 0-0.3 0-0.4 0c-5.4 1.7-10.9 1.9-16.7 1.9q-3.5 0-7-0.5-3.4-0.4-6.9-1.2-3.3-0.8-6.6-2-3.3-1.2-6.4-2.8-3.3-1.6-6.4-3.6-3-2-5.8-4.3-3-2.3-5.5-5-2.5-2.6-4.6-5.6c-2.2-2.7-4.3-5.4-5.8-8.5q-0.8-1.6-1.6-3.2-0.6-1.7-1.3-3.3-0.7-1.7-1.2-3.4-0.5-1.6-1-3.4-1.1-4-1.6-7.9-0.6-4-0.6-8 0-4 0.6-8 0.4-4 1.4-8 0 0 0-0.1 0-0.1 0-0.1 0.2-0.2 0.2-0.3 0-0.1-0.2-0.1 0-0.2 0-0.3 0-0.1-0.1-0.1 0-0.2 0-0.2-0.1-0.1-0.1-0.1-2.4-2.5-4.6-5.2-2.1-2.7-4-5.4-1.7-3-3.2-6-1.5-3.1-2.6-6.3-0.8-2-1.3-4.1-0.7-2-1.1-4-0.4-2.1-0.7-4.2-0.2-2.2-0.4-4.3-0.2-2.8-0.1-5.6 0-2.8 0.3-5.4 0.1-2.8 0.6-5.6 0.4-2.8 1.1-5.5 7-23.1 26.9-36.3 4.3-2.9 8.2-4.5 4.5-1.9 9-3.2 0.2 0 0.3-0.1 0.1-0.2 0.3-0.3 0.1 0 0.1-0.3 0.1-0.1 0.1-0.2 1-3.1 2.2-6 1-2.9 2.5-5.7 1.5-3 3.2-5.6 1.7-2.7 3.7-5.1 2.5-3.2 5.3-5.9 3-2.8 6.1-5.4 3.2-2.4 6.8-4.4 3.5-2 7.2-3.5zm48.3 146.4c-2.3 0.1-4.4 1-6 2.8-1.5 1.6-2.4 3.7-2.4 5.9 0 2.3 0.9 4.4 2.4 6.2 1.6 1.6 3.7 2.5 6 2.6h50.4c2.4 0.1 4.8-0.6 6.5-2.4 1.7-1.6 2.8-4 2.8-6.4 0-2.4-1.1-4.7-2.8-6.3-1.7-1.8-4.1-2.6-6.5-2.4zm-56.7-64.9c-1.2-1.9-3-3.4-5.3-3.9-2.2-0.5-4.5-0.3-6.5 0.9-2 1.1-3.5 3-4.1 5.2-0.7 2.2-0.4 4.6 0.6 6.5l17.7 30.9-17.5 29.5c-1.2 2-1.6 4.5-1.1 6.8 0.7 2.3 2.1 4.1 4.1 5.3 2 1.2 4.4 1.6 6.7 0.9 2.2-0.5 4.2-1.9 5.4-3.9l20.1-34.1q0.7-0.9 0.9-2.1 0.3-1.1 0.3-2.3 0-1.2-0.3-2.2-0.2-1.2-0.8-2.2z"/></svg>',
  opencode: '<svg viewBox="0 0 1024 1024"><path d="M716.8 819.2H307.2V409.6h409.6v409.6z" fill="#CFCECD"/><path d="M716.8 204.8H307.2v614.4h409.6V204.8z m204.8 819.2H102.4V0h819.2v1024z" fill="currentColor"/></svg>',
  grok: '<svg viewBox="0 0 256 256"><rect width="256" height="256" rx="48" ry="48" fill="#1f2937"/><circle cx="128" cy="128" r="84" fill="none" stroke="#9ca3af" stroke-width="14"/><text x="128" y="132" text-anchor="middle" dominant-baseline="central" font-size="118" font-weight="700" fill="#e5e7eb">G</text></svg>'
};

var EFFORT_LEVELS = [
  { value: "low", label: "低", desc: "快速响应", bars: 1, tone: "low" },
  { value: "medium", label: "中", desc: "均衡推理", bars: 2, tone: "medium" },
  { value: "high", label: "高", desc: "深度分析", bars: 3, tone: "high" },
  { value: "xhigh", label: "极高", desc: "最大推理", bars: 4, tone: "xhigh" }
];

function getEffortMeta(val) {
  return EFFORT_LEVELS.find(function (e) { return e.value === val; }) || EFFORT_LEVELS[2];
}

function renderEffortIcon(val) {
  var meta = getEffortMeta(val);
  var h = '<span class="effort-ico effort-ico--' + meta.tone + '" aria-hidden="true">';
  for (var i = 1; i <= 4; i++) {
    h += '<span class="effort-ico__bar effort-ico__bar--' + i + (i <= meta.bars ? " is-on" : "") + '"></span>';
  }
  return h + "</span>";
}

function esc(val) {
  return String(val == null ? "" : val)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function renderMd(text) {
  var lines = String(text || "").split(/\r?\n/), out = [], inUl = false;
  function inlineFmt(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  }
  lines.forEach(function (ln) {
    var t = ln.trim();
    if (t.indexOf("- ") === 0 || t.indexOf("* ") === 0) {
      if (!inUl) { out.push("<ul>"); inUl = true; }
      out.push("<li>" + inlineFmt(t.slice(2)) + "</li>");
      return;
    }
    if (inUl) { out.push("</ul>"); inUl = false; }
    if (t.indexOf("### ") === 0) out.push("<h3>" + inlineFmt(t.slice(4)) + "</h3>");
    else if (t.indexOf("## ") === 0) out.push("<h2>" + inlineFmt(t.slice(3)) + "</h2>");
    else if (t.indexOf("# ") === 0) out.push("<h1>" + inlineFmt(t.slice(2)) + "</h1>");
    else if (t.length === 0) out.push("");
    else out.push("<p>" + inlineFmt(ln) + "</p>");
  });
  if (inUl) out.push("</ul>");
  return out.join("") || '<p class="subtle">暂无内容</p>';
}

function renderMdEditor(editorKey, value, inputAction, rows, extraAttr, placeholder) {
  var mode = state.mdModes[editorKey] || "edit";
  var h = '<div class="md-editor"><div class="md-toolbar"><div class="md-toolbar__btns">';
  [["h", "H标题", "## "], ["b", "B", "**粗体**"], ["i", "I", "*斜体*"], ["c", "</>", "`代码`"], ["ul", "• 列表", "- "]].forEach(function (tool) {
    h += '<button type="button" class="md-tool" data-action="md-insert" data-md-key="' + esc(editorKey) + '" data-token="' + esc(tool[2]) + '">' + tool[1] + "</button>";
  });
  h += '</div><div class="seg-ctrl"><button type="button" class="seg-ctrl__btn" data-action="set-md-mode" data-md-key="' + esc(editorKey) + '" data-mode="edit" aria-pressed="' + (mode === "edit" ? "true" : "false") + '">编辑</button>';
  h += '<button type="button" class="seg-ctrl__btn" data-action="set-md-mode" data-md-key="' + esc(editorKey) + '" data-mode="preview" aria-pressed="' + (mode === "preview" ? "true" : "false") + '">预览</button></div></div>';
  if (mode === "preview") {
    h += '<div class="md-preview">' + renderMd(value) + "</div>";
  } else {
    h += '<textarea class="md-textarea" rows="' + (rows || 5) + '" data-md-input="' + esc(editorKey) + '" data-action="' + esc(inputAction) + '" ' + (extraAttr || "") + ' placeholder="' + esc(placeholder || "支持 Markdown 语法…") + '">' + esc(value) + "</textarea>";
  }
  return h + "</div>";
}

var ISSUE_STAGES = [
  { key: "planning", title: "待规划", optional: true },
  { key: "backlog", title: "待办", optional: false },
  { key: "running", title: "进行中", optional: false },
  { key: "review", title: "待验收", optional: false },
  { key: "blocked", title: "已阻塞", optional: true },
  { key: "completed", title: "已完成", optional: false },
  { key: "cancelled", title: "已取消", optional: true }
];

var NODE_TYPE_LABELS = {
  interactive: "交互会话",
  agent: "AI 自动",
  script: "脚本门禁",
  approval: "人工关口"
};

function createInitialData() {
  return {
    profile: { name: "yujianjia", remoteHandle: "yujianjia", email: "yujianjia@local" },
    boardStages: { planning: true, blocked: true, cancelled: true },
    syncStatus: { syncing: false, lastText: "刚刚同步" },
    general: { theme: "dark", fontSize: "13px", notifyGate: true },
    agents: [
      {
        id: "ag-claude", type: "claude", name: "Claude Code", abbr: "CC", command: "claude",
        binaryPath: "/opt/homebrew/bin/claude", version: "1.0.28", status: "ready",
        displayMode: "json", enabled: true, modelSwitchable: true,
        models: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"],
        launchArgs: ["--print", "--output-format", "stream-json", "--system-prompt-file", "<ctrl>/system.md", "--strict-mcp-config"],
        hookSupported: true, hookRegistered: true, lastTestMsg: "探测正常 · v1.0.28"
      },
      {
        id: "ag-codex", type: "codex", name: "Codex", abbr: "CX", command: "codex",
        binaryPath: "/opt/homebrew/bin/codex", version: "0.29.0", status: "ready",
        displayMode: "json", enabled: true, modelSwitchable: true,
        models: ["gpt-5.3-codex", "gpt-5.2-codex", "o4-mini"],
        launchArgs: ["exec", "--json", "-c", "developer_instructions=<file>", "-c", "skills.config=<ctrl>"],
        hookSupported: true, hookRegistered: true, lastTestMsg: "探测正常 · v0.29.0"
      },
      {
        id: "ag-opencode", type: "opencode", name: "OpenCode", abbr: "OC", command: "opencode",
        binaryPath: "/usr/local/bin/opencode", version: "0.4.12", status: "ready",
        displayMode: "tui", enabled: true, modelSwitchable: true,
        models: ["claude-opus-4-6", "gpt-5.3-codex"],
        launchArgs: ["run", "--tui"],
        hookSupported: true, hookRegistered: false, lastTestMsg: "探测正常 · TUI Hook 未注册"
      },
      {
        id: "ag-grok", type: "grok", name: "Grok CLI", abbr: "GK", command: "grok",
        binaryPath: "未找到可执行文件", version: "-", status: "missing",
        displayMode: "tui", enabled: false, modelSwitchable: false,
        models: ["CLI 默认（不支持切模型）"],
        launchArgs: [],
        hookSupported: false, hookRegistered: false, lastTestMsg: "PATH 中未找到 grok"
      }
    ],
    discoveredClis: [
      { type: "antigravity", name: "Antigravity CLI", abbr: "AG", command: "agy", binaryPath: "/usr/local/bin/agy", version: "2.1.0", displayMode: "json", modelSwitchable: true, models: ["gemini-3.5-pro", "gemini-3.5-flash"], hookSupported: false },
      { type: "deepseek", name: "DeepSeek Harness", abbr: "DS", command: "deepseek", binaryPath: "/opt/homebrew/bin/deepseek", version: "0.8.3", displayMode: "tui", modelSwitchable: false, models: ["deepseek-reasoner"], hookSupported: false }
    ],
    skills: [
      { id: "sk-grill", name: "grill-me", origin: "local", sourceLabel: "本机扫描", location: "~/.agents/skills/grill-me", hash: "-", agents: ["claude", "codex"], summary: "对模糊需求做苏格拉底式多轮追问，收敛边界与非目标。", content: "# grill-me\n\n在编码前围绕用户目标、边界条件与风险做高密度追问。\n\n## 执行规则\n- 每次只问 1-2 个最关键的阻断决策\n- 对涉及仓库结构的疑问先读源码再提问\n- 收口后输出结构化规格清单" },
      { id: "sk-proto", name: "prototype", origin: "local", sourceLabel: "本机扫描", location: "~/.claude/skills/prototype", hash: "-", agents: ["claude"], summary: "快速产出单文件或多文件可交互 HTML 原型以验证布局与交互流。", content: "# prototype\n\n面向布局与流转拍板的轻量交互原型生成规范。\n\n## 要求\n- 遵循项目设计规范（黑白灰、13px、紧凑）\n- 零构建依赖，可直接浏览器打开" },
      { id: "sk-tdd", name: "tdd", origin: "local", sourceLabel: "本机扫描", location: "~/.agents/skills/tdd", hash: "-", agents: ["claude", "codex", "opencode"], summary: "强制红-绿-重构循环：先写失败测试，再实现最小代码通过。", content: "# tdd\n\n## 红-绿-重构节奏\n1. 先写出直接命中目标缺陷的失败单测（红）\n2. 只写通过测试所需的最小实现（绿）\n3. 消除重复并重跑门禁" },
      { id: "sk-cr", name: "code-review", origin: "local", sourceLabel: "本机扫描", location: "~/.claude/skills/code-review", hash: "-", agents: ["claude"], summary: "按工程规范与需求 Spec 双轴审计代码变更。", content: "# code-review\n\n## 审计维度\n1. **Standards**：是否符合 `docs/agents/review-standards.md`\n2. **Spec**：是否逐条覆盖目标需求与边界处理\n\n发现阻塞项必须指出精确文件路径与行号。" },
      { id: "sk-view", name: "design-review", origin: "managed", sourceLabel: "仓库地址", location: "~/.redwhisk/skills/design-review", hash: "sha256:9f2a4c18", agents: ["全部类型"], summary: "核对暗亮双主题对比度、卡片密度、截断保护与可访问性。", content: "# design-review\n\n## 走查清单\n- 检查 Light / Dark 主题文本与边框对比度\n- 禁止原生 `<select>` 与营销风格装饰阴影\n- 核对长标题截断、空态与表单校验反馈" },
      { id: "sk-sec", name: "security-audit", origin: "managed", sourceLabel: "ZIP 上传", location: "~/.redwhisk/skills/security-audit", hash: "sha256:3b81d07e", agents: ["全部类型"], summary: "审计命令注入、路径穿越、凭据泄露与权限绕过。", content: "# security-audit\n\n## 审计重点\n- 禁止把 PAT / Token 注入到 Agent 环境变量\n- 校验 ZIP 解压路径穿越与软链逃逸\n- 检查 SQL 参数化与 Tauri command 权限边界" },
      { id: "sk-e2e", name: "e2e-check", origin: "local", sourceLabel: "本机扫描", location: "~/.codex/skills/e2e-check", hash: "-", agents: ["codex"], summary: "运行前后端全量门禁与浏览器端到端冒烟验证。", content: "# e2e-check\n\n运行 `bash scripts/check-frontend-gates.sh` 与 Rust 门禁，确保提交前零跳过、零报错。" }
    ],
    localSkillCatalog: [
      { name: "matt-dev-workflow", location: "~/.agents/skills/matt-dev-workflow", agents: ["claude", "codex"], summary: "半无人闭环开发工作流：澄清→Spec→TDD→双轴评审。" },
      { name: "frontend-design", location: "~/.claude/skills/frontend-design", agents: ["claude"], summary: "高信息密度生产级前端页面设计规范。" },
      { name: "release-tag", location: "~/.agents/skills/release-tag", agents: ["claude", "codex"], summary: "自动升级版本号、打 Tag 并推送触发发版流水线。" },
      { name: "diagnosing-bugs", location: "~/.codex/skills/diagnosing-bugs", agents: ["codex"], summary: "复杂缺陷与性能回归根因定位闭环。" },
      { name: "sql-migration-guard", location: "~/.claude/skills/sql-migration-guard", agents: ["claude"], summary: "SQLite 迁移脚本锁定窗口与回填幂等性检查。" }
    ],
    teams: [
      {
        id: "team-fullstack",
        name: "全栈研发标准小队",
        isDefault: true,
        useLeader: true,
        leaderMemberId: "m-clarify",
        maxDispatchRounds: 6,
        description: "## 适用场景\n面向个人本地中大型功能交付，覆盖需求澄清、交互原型、TDD 编码与双轴评审。\n\n## 协作约定\n- 涉及 UI/布局调整时启用 `原型设计` 与 `View 走查`\n- 评审打回上限默认 **1 轮**，超限挂起待人工仲裁\n- 代码提交前必须跑通前端与 Rust 门禁",
        members: [
          { id: "m-clarify", name: "需求澄清", abbr: "澄", avatarColor: "#2563eb", summary: "多轮交互对齐需求边界与待决项", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-grill"], availableSkillIds: [], instructions: "扮演需求架构师，逐条收敛模糊假设：\n- 明确成功标准与非目标\n- 输出结构化规格摘要供下游编码使用" },
          { id: "m-proto", name: "原型设计", abbr: "原", avatarColor: "#7c3aed", summary: "产出可交互单文件 HTML 原型", agentId: "ag-claude", model: "claude-opus-4-6", permission: "读写", requiredSkillIds: ["sk-proto"], availableSkillIds: ["sk-view"], instructions: "严格遵循 `docs/architecture-design/design-guide.md` 产出黑白灰、紧凑、零冗余文案的可交互 HTML 原型。" },
          { id: "m-dev", name: "开发实现", abbr: "开", avatarColor: "#0f766e", summary: "在独立 worktree 中按 TDD 完成编码", agentId: "ag-codex", model: "gpt-5.3-codex", permission: "读写", requiredSkillIds: ["sk-tdd"], availableSkillIds: ["sk-e2e"], instructions: "## 开发规范\n- 先写失败红测，再做最小实现\n- 不得引入未经确认的外部依赖\n- 完成后调用 `submit_gate_result(decision=\"pass\")`" },
          { id: "m-cr", name: "Code Review", abbr: "审", avatarColor: "#b45309", summary: "对照规范与 Spec 双轴只读审计", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-cr"], availableSkillIds: [], instructions: "仅读取变更 diff 与 `docs/agents/review-standards.md`，发现阻塞缺陷时提交 `rework` 并附具体文件路径与行号证据。" },
          { id: "m-view", name: "View 走查", abbr: "走", avatarColor: "#1681d9", summary: "核对暗亮主题、边界态与交互一致性", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-view"], availableSkillIds: [], instructions: "核对暗色与亮色对比度、长文本截断、零原生 `<select>` 与可访问性。" },
          { id: "m-test", name: "集成测试", abbr: "测", avatarColor: "#4b5563", summary: "执行全量前后端门禁与浏览器验证", agentId: "ag-codex", model: "gpt-5.3-codex", permission: "读写", requiredSkillIds: ["sk-e2e"], availableSkillIds: [], instructions: "执行全量静态与测试门禁，记录实测输出。" }
        ]
      },
      {
        id: "team-bugfix",
        name: "轻量修复小队",
        isDefault: false,
        useLeader: false,
        leaderMemberId: "",
        maxDispatchRounds: 4,
        description: "## 适用场景\n面向缺陷定位与最小化回归修复，跳过原型与走查环节。",
        members: [
          { id: "mb-fix", name: "定位修复", abbr: "修", avatarColor: "#0f766e", summary: "先补复现红测再做最小修复", agentId: "ag-codex", model: "gpt-5.3-codex", permission: "读写", requiredSkillIds: ["sk-tdd"], availableSkillIds: [], instructions: "先写最小复现测试并确认失败，再定位根因并修复。" },
          { id: "mb-cr", name: "回归评审", abbr: "审", avatarColor: "#b45309", summary: "核查边界条件与副作用", agentId: "ag-claude", model: "claude-sonnet-4-6", permission: "只读", requiredSkillIds: ["sk-cr"], availableSkillIds: [], instructions: "检查是否存在回归风险及未覆盖分支。" }
        ]
      }
    ],
    workflowTemplates: [
      {
        id: "tpl-fullstack",
        name: "标准研发交付流水线",
        steps: [
          { id: "nd-clarify", name: "需求澄清", nodeType: "interactive", enabled: true, optional: false, teamMemberId: "m-clarify", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 1, reportMode: "comment", instruction: "与我多轮对话对齐范围与边界，完成后点击「完成本阶段」自动推进。" },
          { id: "nd-proto", name: "原型设计", nodeType: "agent", enabled: true, optional: true, teamMemberId: "m-proto", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: true, rejectToNodeId: "nd-clarify", maxReworks: 1, reportMode: "card", instruction: "生成交互原型供确认，纯后端任务可在启动时跳过。" },
          { id: "nd-dev", name: "开发实现", nodeType: "agent", enabled: true, optional: false, teamMemberId: "m-dev", modelOverride: "", command: "", timeoutSec: 600, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-clarify", maxReworks: 1, reportMode: "card", instruction: "在独立 worktree 中按 TDD 完成实现并自跑单测，通过 `submit_gate_result` 交卷。" },
          { id: "nd-cr", name: "Code Review", nodeType: "agent", enabled: true, optional: false, teamMemberId: "m-cr", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-dev", maxReworks: 1, reportMode: "comment", instruction: "对照 `docs/agents/review-standards.md` 双轴审计变更；不通过提交 `rework` 自动打回「开发实现」。" },
          { id: "nd-view", name: "View 走查", nodeType: "agent", enabled: true, optional: true, teamMemberId: "m-view", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-dev", maxReworks: 1, reportMode: "card", instruction: "核对暗亮主题渲染、信息密度与交互边界。" },
          { id: "nd-test", name: "集成测试", nodeType: "script", enabled: true, optional: false, teamMemberId: "", modelOverride: "", command: "bash scripts/check-frontend-gates.sh", timeoutSec: 600, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "nd-dev", maxReworks: 1, reportMode: "card", instruction: "退出码非 0 时自动将错误摘要回传「开发实现」修复；全部通过则流转至 Issue「待验收」。" }
        ]
      },
      {
        id: "tpl-bugfix",
        name: "Bug 快速修复流水线",
        steps: [
          { id: "bf-fix", name: "定位修复", nodeType: "agent", enabled: true, optional: false, teamMemberId: "mb-fix", modelOverride: "", command: "", timeoutSec: 450, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 1, reportMode: "card", instruction: "先落复现红测，再修复。" },
          { id: "bf-cr", name: "回归评审", nodeType: "agent", enabled: true, optional: false, teamMemberId: "mb-cr", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "bf-fix", maxReworks: 1, reportMode: "comment", instruction: "核查修复边界，不通过打回「定位修复」。" },
          { id: "bf-test", name: "门禁验证", nodeType: "script", enabled: true, optional: false, teamMemberId: "", modelOverride: "", command: "pnpm test", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "bf-fix", maxReworks: 1, reportMode: "card", instruction: "退出码 0 通过后流转至「待验收」。" }
        ]
      },
      {
        id: "tpl-single",
        name: "单步直出流水线",
        steps: [
          { id: "sg-dev", name: "实现与自测", nodeType: "agent", enabled: true, optional: false, teamMemberId: "m-dev", modelOverride: "", command: "", timeoutSec: 600, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 1, reportMode: "card", instruction: "直接完成改动并验证后流转至「待验收」。" }
        ]
      }
    ],
    workflows: [],
    labels: [
      { id: "lbl-feature", name: "feature", color: "#2563eb", workflowIds: ["wf-fullstack", "wf-single"], skillIds: ["sk-tdd", "sk-grill"] },
      { id: "lbl-bug", name: "bug", color: "#b42318", workflowIds: ["wf-bugfix"], skillIds: ["sk-tdd", "sk-cr"] },
      { id: "lbl-ui", name: "ui-polish", color: "#16a34a", workflowIds: ["wf-fullstack"], skillIds: ["sk-view", "sk-proto"] },
      { id: "lbl-docs", name: "docs", color: "#757b86", workflowIds: [], skillIds: [] }
    ],
    projects: [
      { id: "p-redwhisk", name: "redwhisk", color: "#2563eb", path: "~/workspace/kafka/redwhisk", worktreeLocation: ".worktrees", setupCmd: "pnpm install", workflowId: "wf-fullstack", sources: [{ id: "src-gh", kind: "github", scope: "kafka0102/redwhisk" }, { id: "src-mul", kind: "multica", scope: "ws-core / redwhisk" }] },
      { id: "p-itsm", name: "itsm-risk", color: "#16a34a", path: "~/workspace/eos-itscm-system-risk-fed", worktreeLocation: ".worktrees", setupCmd: "pnpm install", workflowId: "wf-bugfix", sources: [{ id: "src-gl", kind: "gitlab", scope: "eos/itsm-risk" }] },
      { id: "p-docs", name: "docs-portal", color: "#7c3aed", path: "~/workspace/docs-portal", worktreeLocation: ".worktrees", setupCmd: "", workflowId: "", sources: [] }
    ],
    pullRequests: [
      { id: "pr-45", projectId: "p-redwhisk", provider: "github", number: 45, title: "feat: issue_links 多关联表与 Outbox 进展管道", branch: "wt/issue-128", base: "main", state: "draft", checks: "3/4 通过", linkedIssueId: "iss-128", updatedAt: "8 分钟前", summary: "包含 0065 迁移脚本、Outbox 重试队列与 `IssueDetailSideCards` 多链接渲染。" },
      { id: "pr-48", projectId: "p-redwhisk", provider: "github", number: 48, title: "fix: Fork 只读仓库写回降级兼容", branch: "wt/issue-204", base: "main", state: "open", checks: "全部通过", linkedIssueId: "iss-204", updatedAt: "32 分钟前", summary: "探测到无评论/关闭写权限时保留本地完成态，并记录只读降级事件。" },
      { id: "pr-42", projectId: "p-redwhisk", provider: "github", number: 42, title: "feat: 松绑 Issue 1:1 Session 索引限制", branch: "wt/issue-115", base: "main", state: "merged", checks: "全部通过", linkedIssueId: "iss-115", updatedAt: "昨天", summary: "移除 active_issue 唯一索引限制，为工作流节点独立 Session 铺路。" }
    ],
    issues: [
      {
        id: "iss-45", projectId: "p-redwhisk", localNumber: 45, displayKey: "#45", source: "local",
        title: "支持本地 MCP 工具配置热重载",
        body: "当前新增 MCP server 后必须重启整个工作流才能生效。\n\n## 初步想法\n- 监听 `~/.redwhisk/mcp.json` 变更事件\n- 新启动的节点会话自动读取最新配置，运行中会话保持冻结快照",
        status: "planning", executionMode: "direct", teamId: null, labels: ["lbl-feature"], updatedAt: "2 小时前",
        links: [], linkedExecId: null, linkedPrId: null, runs: [], roomEvents: [],
        comments: [
          { id: "c45-1", kind: "comment", author: "yujianjia", sourceLabel: "本地", time: "2 小时前", body: "先放到待规划，等工作流 4 原语定稿后再拆验收标准。" }
        ]
      },
      {
        id: "iss-42", projectId: "p-redwhisk", localNumber: 42, displayKey: "#42", source: "local",
        title: "技能包 URL 安装与 SHA-256 冲突策略",
        body: "支持从 GitHub 仓库地址或 `.skill.zip` 压缩包安装技能至 `~/.redwhisk/skills/`，支持覆盖、自动重命名、跳过三种冲突策略。\n\n## 验收标准\n- 解压阶段拦截路径穿越与软链接逃逸\n- 托管技能支持全部已启用的智能体类型",
        status: "backlog", executionMode: "direct", teamId: "team-fullstack", labels: ["lbl-feature"], updatedAt: "35 分钟前",
        links: [], linkedExecId: null, linkedPrId: null, runs: [], roomEvents: [],
        comments: [
          { id: "c42-1", kind: "event", author: "RedWhisk", sourceLabel: "本地", time: "35 分钟前", body: "创建本地 Issue，默认绑定小队「全栈研发标准小队」。" }
        ]
      },
      {
        id: "iss-128", projectId: "p-redwhisk", localNumber: 128, displayKey: "GH #128", source: "remote",
        title: "统一 IssueLink 与 Outbox 进展回写管道",
        body: "将原有 `issue_external_refs` 单外键泛化为多角色 `issue_links`（`origin / published / mirror`），并落地先本地落库、后异步 Outbox 投递的进展同步架构。\n\n## 关键要求\n- 网络故障或无权限时绝不阻塞本地工作流\n- 同步进度卡优先更新同一条评论，避免刷屏",
        status: "running", executionMode: "workflow", teamId: "team-fullstack", labels: ["lbl-feature"], updatedAt: "6 分钟前",
        links: [{ id: "l1", kind: "github", key: "GH #128", role: "origin", syncStatus: "synced" }, { id: "l2", kind: "multica", key: "MUL-24", role: "mirror", syncStatus: "synced" }],
        linkedExecId: "ex-128", linkedPrId: "pr-45",
        runs: [
          {
            id: "run-128", workflowId: "wf-fullstack", teamId: "team-fullstack", version: 1,
            nodes: [
              { id: "nd-clarify", name: "需求澄清", nodeType: "interactive", memberId: "m-clarify", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: "s-128-clarify", startedAt: "14:40", duration: "11m 20s", summary: "已对齐多链接与 Outbox 边界。" },
              { id: "nd-proto", name: "原型设计", nodeType: "agent", memberId: "m-proto", agentId: "ag-claude", model: "claude-opus-4-6", status: "skipped", sessionId: null, startedAt: "-", duration: "-", summary: "纯后端改造，启动时跳过" },
              { id: "nd-dev", name: "开发实现", nodeType: "agent", memberId: "m-dev", agentId: "ag-codex", model: "gpt-5.3-codex", status: "succeeded", sessionId: "s-128-dev", startedAt: "14:52", duration: "24m 15s", summary: "第 2 次尝试：TDD 实现与单测全部通过。" },
              { id: "nd-cr", name: "Code Review", nodeType: "agent", memberId: "m-cr", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "waiting_approval", sessionId: "s-128-cr", rejectToNodeId: "nd-dev", startedAt: "15:18", duration: "6m 12s", summary: "规范检查通过；请确认 0065 回填迁移锁窗口后继续流向 View 走查。" },
              { id: "nd-view", name: "View 走查", nodeType: "agent", memberId: "m-view", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "pending", sessionId: null, startedAt: "-", duration: "-", summary: "" },
              { id: "nd-test", name: "集成测试", nodeType: "script", memberId: "", agentId: "", model: "", status: "pending", sessionId: null, startedAt: "-", duration: "-", summary: "" }
            ]
          }
        ],
        roomEvents: [
          {
            id: "ev128-u1", kind: "user", time: "14:40", author: "yujianjia",
            body: "请按 `全栈研发标准小队` 推进 GH #128，注意兼容 `issue_external_refs` 存量数据与只读仓库降级。"
          },
          {
            id: "ev128-clarify", kind: "agent", nodeId: "nd-clarify", memberId: "m-clarify", agentId: "ag-claude",
            sessionId: "s-128-clarify", author: "需求澄清", stageLabel: "需求澄清", time: "14:51",
            phase: "settled", elapsed: "11m 20s",
            steps: [
              { kind: "thinking", label: "梳理远端关联表迁移边界与多角色链接约束", time: "14:41" },
              { kind: "tool", label: "读取 src-tauri/migrations/0042_issue_external_refs.sql", time: "14:43" },
              { kind: "tool", label: "检索 IssueLink 引用点 (14 处匹配)", time: "14:46" },
              { kind: "thinking", label: "确认网络失败与无权限时只写 outbox_pending 队列", time: "14:49" }
            ],
            conclusion: "已对齐范围与非目标：\n- `issue_links` 支持 `origin / published / mirror` 三角色并保留外键追溯\n- 同步统一经 SQLite Outbox 异步冲刷，网络离线绝不阻塞工作流切换\n- 纯后端链路不涉及布局变更，跳过「原型设计」直接进入「开发实现」"
          },
          {
            id: "ev128-eng1", kind: "engine", time: "14:52",
            title: "开发实现启动 · 跳过「原型设计」并接手规格摘要"
          },
          {
            id: "ev128-dev", kind: "agent", nodeId: "nd-dev", memberId: "m-dev", agentId: "ag-codex",
            sessionId: "s-128-dev", author: "开发实现", stageLabel: "开发实现", time: "15:16",
            phase: "settled", elapsed: "24m 15s",
            steps: [
              { kind: "thinking", label: "按 TDD 先补充 issue_links 约束与 Outbox 幂等单测", time: "14:53" },
              { kind: "tool", label: "写入 src-tauri/migrations/0065_issue_links.sql", time: "14:57" },
              { kind: "tool", label: "编辑 src-tauri/src/features/issue/outbox.rs", time: "15:04" },
              { kind: "tool", label: "编辑 src/features/issues/issue-detail/issue-detail-side-cards.tsx", time: "15:09" },
              { kind: "tool", label: "运行 cargo test issue::outbox --lib (12 passed)", time: "15:13" },
              { kind: "tool", label: "运行 bash scripts/check-frontend-gates.sh (全部通过)", time: "15:15" }
            ],
            conclusion: "第 2 次尝试交付完毕，已通过前后门禁与回归测试：\n- 新增迁移 `0065_issue_links.sql` 完成 `issue_external_refs` 幂等回填\n- Outbox 冲刷失败自动退避重试并更新统一进度评论，不刷屏\n- 已提交草稿 PR #45 等待下游双轴评审",
            artifacts: [
              { kind: "diff", label: "outbox.rs (+64 / -12)", meta: "变更 Diff", targetId: "src-tauri/src/features/issue/outbox.rs" },
              { kind: "pr", label: "PR #45 · Draft", meta: "3/4 Checks", targetId: "pr-45" }
            ]
          },
          {
            id: "ev128-u2", kind: "user", time: "15:21", author: "yujianjia",
            steerTo: "Code Review", steerMemberId: "m-cr",
            receiptStatus: "delivered", receiptText: "Code Review 已读取",
            body: "重点核查 `0065` 回填迁移在超大存量库下的 WAL 锁表窗口，必要时拆成显式事务。"
          },
          {
            id: "ev128-cr", kind: "agent", nodeId: "nd-cr", memberId: "m-cr", agentId: "ag-claude",
            sessionId: "s-128-cr", author: "Code Review", stageLabel: "Code Review", time: "15:24",
            phase: "gate", elapsed: "6m 12s",
            steps: [
              { kind: "thinking", label: "按 Standards + Spec 双轴审计 PR #45 全部变更", time: "15:18" },
              { kind: "tool", label: "检查 src-tauri/migrations/0065_issue_links.sql", time: "15:19" },
              { kind: "tool", label: "检查 src-tauri/src/features/issue/outbox.rs", time: "15:20" },
              { kind: "steer", label: "已读取用户插话 · 转入核查 0065 迁移 WAL 锁表窗口", detail: "重点核查 0065 回填迁移在超大存量库下的 WAL 锁表窗口，必要时拆成显式事务。", time: "15:21" },
              { kind: "tool", label: "复核 src-tauri/src/db/mod.rs 事务边界与 busy_timeout=5000", time: "15:22" },
              { kind: "thinking", label: "规范项全部通过；迁移锁窗口需由人工确认是否拆批", time: "15:23" }
            ],
            conclusion: "双轴审查结论（已针对你的插话补充核查）：\n- **Standards / Spec**：结构与单测覆盖符合 `docs/agents/review-standards.md`，未发现越权写回或回归\n- **0065 锁表窗口复核**：当前单事务回填在万级以内耗时 `< 30ms`；若需保守降险可在此关口打回「开发实现」拆批，否则可批准推进「View 走查」",
            artifacts: [
              { kind: "file", label: "0065_issue_links.sql", meta: "迁移脚本", targetId: "src-tauri/migrations/0065_issue_links.sql" }
            ]
          }
        ],
        comments: [
          { id: "c128-1", kind: "comment", author: "kafka0102", sourceLabel: "GitHub", time: "1 小时前", body: "远端背景补充：`issue_external_refs` 已有存量数据需要无缝升级到 `issue_links`。" },
          { id: "c128-2", kind: "progress", author: "工作流引擎", sourceLabel: "自动进度", time: "15 分钟前", body: "已完成「开发实现」并创建草稿 PR #45，当前全部 TDD 单元测试通过。" },
          { id: "c128-3", kind: "progress", author: "Code Review", sourceLabel: "待确认", time: "6 分钟前", body: "双轴审查通过，已暂停在人工关口等待确认 0065 回填迁移锁窗口策略。" }
        ]
      },
      {
        id: "iss-131", projectId: "p-redwhisk", localNumber: 131, displayKey: "#131", source: "local",
        title: "暗色主题下看板标签对比度优化",
        body: "提升暗色模式下小尺寸标签与分隔线的视觉层次，确保对比度满足 WCAG AA。",
        status: "running", executionMode: "workflow", teamId: "team-fullstack", labels: ["lbl-ui"], updatedAt: "刚刚",
        links: [], linkedExecId: "ex-131", linkedPrId: null,
        runs: [
          {
            id: "run-131", workflowId: "wf-fullstack", teamId: "team-fullstack", version: 1,
            nodes: [
              { id: "nd-clarify", name: "需求澄清", nodeType: "interactive", memberId: "m-clarify", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: "s-131-clarify", startedAt: "15:10", duration: "4m 30s", summary: "确认对比度标准。" },
              { id: "nd-dev", name: "开发实现", nodeType: "agent", memberId: "m-dev", agentId: "ag-codex", model: "gpt-5.3-codex", status: "succeeded", sessionId: "s-131-dev", startedAt: "15:15", duration: "9m 10s", summary: "完成 token 调整。" },
              { id: "nd-cr", name: "Code Review", nodeType: "agent", memberId: "m-cr", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: "s-131-cr", startedAt: "15:25", duration: "3m 45s", summary: "通过。" },
              { id: "nd-view", name: "View 走查", nodeType: "agent", memberId: "m-view", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "running", sessionId: "s-131-view", startedAt: "15:30", duration: "2m 08s", summary: "正在核查暗色主题截图。" },
              { id: "nd-test", name: "集成测试", nodeType: "script", memberId: "", agentId: "", model: "", status: "pending", sessionId: null, startedAt: "-", duration: "-", summary: "" }
            ]
          }
        ],
        roomEvents: [
          {
            id: "ev131-clarify", kind: "agent", nodeId: "nd-clarify", memberId: "m-clarify", agentId: "ag-claude",
            sessionId: "s-131-clarify", author: "需求澄清", stageLabel: "需求澄清", time: "15:14",
            phase: "settled", elapsed: "4m 30s",
            steps: [
              { kind: "thinking", label: "对齐暗色背景下标签与边框的最低 WCAG AA 对比度", time: "15:11" },
              { kind: "tool", label: "读取 src/shared/styles/tokens.css", time: "15:13" }
            ],
            conclusion: "已确定暗色模式次级文字对比度提升至 >= 4.5:1，分隔线维持柔和中性灰。"
          },
          {
            id: "ev131-dev", kind: "agent", nodeId: "nd-dev", memberId: "m-dev", agentId: "ag-codex",
            sessionId: "s-131-dev", author: "开发实现", stageLabel: "开发实现", time: "15:24",
            phase: "settled", elapsed: "9m 10s",
            steps: [
              { kind: "tool", label: "编辑 src/shared/styles/tokens.css (--color-text-muted / --color-border)", time: "15:18" },
              { kind: "tool", label: "运行 pnpm test:browser 通过", time: "15:23" }
            ],
            conclusion: "已更新暗色主题对比度 token，全量前端门禁与组件测试通过。",
            artifacts: [
              { kind: "diff", label: "tokens.css (+14 / -6)", meta: "变更 Diff", targetId: "src/shared/styles/tokens.css" }
            ]
          },
          {
            id: "ev131-cr", kind: "agent", nodeId: "nd-cr", memberId: "m-cr", agentId: "ag-claude",
            sessionId: "s-131-cr", author: "Code Review", stageLabel: "Code Review", time: "15:29",
            phase: "settled", elapsed: "3m 45s",
            steps: [
              { kind: "tool", label: "审计 tokens.css 变更 diff", time: "15:27" }
            ],
            conclusion: "双轴审计通过，未破坏亮色模式变量继承，已自动推进至「View 走查」。"
          },
          {
            id: "ev131-eng", kind: "engine", time: "15:30",
            title: "Code Review → View 走查 · 自动派发"
          },
          {
            id: "ev131-view", kind: "agent", nodeId: "nd-view", memberId: "m-view", agentId: "ag-claude",
            sessionId: "s-131-view", author: "View 走查", stageLabel: "View 走查", time: "刚刚",
            phase: "streaming", elapsed: "2m 08s",
            liveStatus: "正在对比暗亮双主题看板卡片标签渲染与焦点环…",
            steps: [
              { kind: "thinking", label: "对照 design-guide 核对暗色模式小标签与细分割线对比度", time: "15:30" },
              { kind: "tool", label: "读取 src/shared/styles/tokens.css (校验 --color-text-muted)", time: "15:31" },
              { kind: "tool", label: "截取 Dark/Light 看板与执行列表快照对比", time: "15:32" },
              { kind: "output", label: "初步核查：`--color-text-muted` 提升后标签正文对比度达 5.2:1，正在继续核对右侧栏图标态…", time: "刚刚" }
            ],
            streamDraft: "初步核查：`--color-text-muted` 提升后看板小标签在 `#1e2024` 背景下达到 `5.2:1`，正在校验交互悬浮与激活态…"
          }
        ],
        comments: [
          { id: "c131-1", kind: "progress", author: "工作流引擎", sourceLabel: "自动进度", time: "刚刚", body: "已进入「View 走查」(4/5)，正在检查暗亮双主题渲染截图。" }
        ]
      },
      {
        id: "iss-204", projectId: "p-redwhisk", localNumber: 204, displayKey: "GH #204", source: "remote",
        title: "外部贡献者 Fork 仓库只读权限兼容",
        body: "无写权限时降级为仅本地保存并提示，工作流/单会话已跑完，等待人工验收 PR #48 后合并。",
        status: "review", executionMode: "direct", teamId: null, labels: ["lbl-bug"], updatedAt: "32 分钟前",
        links: [{ id: "l204", kind: "github", key: "GH #204", role: "origin", syncStatus: "read_only" }],
        linkedExecId: "ex-204", linkedPrId: "pr-48", runs: [], roomEvents: [],
        comments: [
          { id: "c204-1", kind: "progress", author: "Codex", sourceLabel: "单会话完成", time: "32 分钟前", body: "已完成 Fork 降级保护并提交 PR #48；检测到原仓库只读，关闭远端时将仅更新本地状态。" }
        ]
      },
      {
        id: "iss-139", projectId: "p-itsm", localNumber: 139, displayKey: "GL #139", source: "remote",
        title: "接入企业内部 GitLab Webhook 签名校验",
        body: "对接内网 GitLab Push / Issue 事件实时推送，减少 60s 轮询开销。\n\n## 当前阻塞原因\n运维团队尚未签发测试环境内网自签证书与 `X-Gitlab-Token` 密钥，暂移入「已阻塞」挂起。",
        status: "blocked", executionMode: "direct", teamId: null, labels: ["lbl-feature"], updatedAt: "4 小时前",
        links: [{ id: "l139", kind: "gitlab", key: "GL #139", role: "origin", syncStatus: "synced" }],
        linkedExecId: null, linkedPrId: null, runs: [], roomEvents: [],
        comments: [
          { id: "c139-1", kind: "event", author: "yujianjia", sourceLabel: "状态变更", time: "4 小时前", body: "等待内网运维提供签名密钥与测试沙箱地址，移至「已阻塞」。" }
        ]
      },
      {
        id: "iss-115", projectId: "p-redwhisk", localNumber: 115, displayKey: "GH #115", source: "remote",
        title: "松绑 Issue 1:1 Session 索引与 Worktree 引用计数",
        body: "允许一个 Issue 绑定多个工作流节点会话，PR #42 已合并。",
        status: "completed", executionMode: "workflow", teamId: "team-fullstack", labels: ["lbl-feature"], updatedAt: "昨天",
        links: [{ id: "l115", kind: "github", key: "GH #115", role: "origin", syncStatus: "synced" }],
        linkedExecId: "ex-115", linkedPrId: "pr-42",
        runs: [
          {
            id: "run-115", workflowId: "wf-fullstack", teamId: "team-fullstack", version: 1,
            nodes: [
              { id: "nd-clarify", name: "需求澄清", nodeType: "interactive", memberId: "m-clarify", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: "s-115-clarify", startedAt: "昨天 10:05", duration: "6m 40s", summary: "边界已定。" },
              { id: "nd-dev", name: "开发实现", nodeType: "agent", memberId: "m-dev", agentId: "ag-codex", model: "gpt-5.3-codex", status: "succeeded", sessionId: "s-115-dev", startedAt: "昨天 10:12", duration: "19m 50s", summary: "移除唯一索引并补齐引用计数。" },
              { id: "nd-cr", name: "Code Review", nodeType: "agent", memberId: "m-cr", agentId: "ag-claude", model: "claude-sonnet-4-6", status: "succeeded", sessionId: "s-115-cr", startedAt: "昨天 10:33", duration: "5m 10s", summary: "双轴评审通过。" }
            ]
          }
        ],
        roomEvents: [
          {
            id: "ev115-clarify", kind: "agent", nodeId: "nd-clarify", memberId: "m-clarify", agentId: "ag-claude",
            sessionId: "s-115-clarify", author: "需求澄清", stageLabel: "需求澄清", time: "昨天 10:11",
            phase: "settled", elapsed: "6m 40s",
            steps: [{ kind: "thinking", label: "确认多 Session 绑定不破坏单会话兼容入口", time: "昨天 10:07" }],
            conclusion: "已确定保留兼容视图并引入节点独立 Session 映射。"
          },
          {
            id: "ev115-dev", kind: "agent", nodeId: "nd-dev", memberId: "m-dev", agentId: "ag-codex",
            sessionId: "s-115-dev", author: "开发实现", stageLabel: "开发实现", time: "昨天 10:31",
            phase: "settled", elapsed: "19m 50s",
            steps: [
              { kind: "tool", label: "移除 active_issue 唯一索引约束", time: "昨天 10:18" },
              { kind: "tool", label: "运行全量 Rust & 前端门禁通过", time: "昨天 10:29" }
            ],
            conclusion: "已完成唯一索引迁移并提交 PR #42（已合并）。"
          },
          {
            id: "ev115-cr", kind: "agent", nodeId: "nd-cr", memberId: "m-cr", agentId: "ag-claude",
            sessionId: "s-115-cr", author: "Code Review", stageLabel: "Code Review", time: "昨天 10:38",
            phase: "settled", elapsed: "5m 10s",
            steps: [{ kind: "tool", label: "完成迁移回滚与引用计数评审", time: "昨天 10:35" }],
            conclusion: "双轴评审通过，全部节点已交付并合入 `main`。"
          }
        ],
        comments: [
          { id: "c115-1", kind: "progress", author: "工作流引擎", sourceLabel: "已交付", time: "昨天", body: "PR #42 已合并至 main，Issue 自动关闭。" }
        ]
      },
      {
        id: "iss-40", projectId: "p-redwhisk", localNumber: 40, displayKey: "#40", source: "local",
        title: "旧版轮询兼容适配器",
        body: "已确定采用 Tauri 事件推送方案，本任务取消。",
        status: "cancelled", executionMode: "direct", teamId: null, labels: ["lbl-docs"], updatedAt: "2 天前",
        links: [], linkedExecId: null, linkedPrId: null, runs: [], roomEvents: [], comments: []
      }
    ],
    executions: [
      {
        id: "ex-128", kind: "team", execStatus: "waiting_confirm", needsAttention: true,
        projectId: "p-redwhisk", issueId: "iss-128", teamId: "team-fullstack", effort: "high", contextUsagePct: 42,
        title: "统一 IssueLink 与 Outbox 进展回写管道",
        updated: "6 分钟前", startedAt: "14:40", duration: "44m", worktree: "wt/issue-128",
        confirmReason: "Code Review 等待确认",
        files: [
          { path: "src-tauri/migrations/0065_issue_links.sql", name: "0065_issue_links.sql", dir: "src-tauri/migrations", changeKind: "added", content: "CREATE TABLE issue_links (\n  id INTEGER PRIMARY KEY,\n  issue_id INTEGER NOT NULL,\n  tracker_kind TEXT NOT NULL,\n  role TEXT NOT NULL\n);" },
          { path: "src-tauri/src/features/issue/outbox.rs", name: "outbox.rs", dir: "src-tauri/src/features/issue", changeKind: "modified", content: "pub async fn flush_outbox(conn: &Connection) -> Result<usize> {\n  // 本地落库后异步幂等回写\n  Ok(0)\n}" },
          { path: "src/features/issues/issue-detail/issue-detail-side-cards.tsx", name: "issue-detail-side-cards.tsx", dir: "src/features/issues/issue-detail", changeKind: "modified", content: "export function IssueDetailSideCards() {\n  return <aside>/* multi-link */</aside>;\n}" }
        ],
        changes: [
          { path: "src-tauri/migrations/0065_issue_links.sql", status: "A", added: 38, removed: 0, diff: "+ CREATE TABLE issue_links (\n+   id INTEGER PRIMARY KEY,\n+   issue_id INTEGER NOT NULL,\n+   tracker_kind TEXT NOT NULL\n+ );" },
          { path: "src-tauri/src/features/issue/outbox.rs", status: "M", added: 64, removed: 12, diff: "- pub fn sync_comment() {}\n+ pub async fn flush_outbox(conn: &Connection) -> Result<usize> {\n+   // idempotent retry\n+   Ok(0)\n+ }" },
          { path: "src/features/issues/issue-detail/issue-detail-side-cards.tsx", status: "M", added: 28, removed: 9, diff: "- {projection ? <SingleHostCard /> : null}\n+ {links.map((link) => <HostLinkCard key={link.id} link={link} />)}" }
        ],
        subagents: []
      },
      {
        id: "ex-204", kind: "agent", execStatus: "waiting_confirm", needsAttention: true,
        projectId: "p-redwhisk", issueId: "iss-204",
        agentId: "ag-codex", model: "gpt-5.3-codex", skillId: "sk-tdd", effort: "high", contextUsagePct: 31,
        title: "外部贡献者 Fork 仓库只读权限兼容",
        updated: "32 分钟前", startedAt: "14:12", duration: "18m", worktree: "wt/issue-204",
        confirmReason: "已完成改动，待确认收尾",
        displayMode: "json",
        messages: [
          { who: "user", text: "请处理 Fork 仓库无远端写权限时的完成与评论写回降级。" },
          { who: "agent", text: "已修改 `completion/writeback.rs` 与 `IssueDetailSideCards`，补充 4 条单测并已创建 PR #48，等待你确认收尾。" }
        ],
        tuiLines: ["codex · wt/issue-204", "tests: 4 passed, PR #48 ready"],
        files: [
          { path: "src-tauri/src/features/issue/completion/writeback.rs", name: "writeback.rs", dir: "src-tauri/src/features/issue/completion", changeKind: "modified", content: "if err.is_read_only() {\n  return WritebackResult::KeptLocal;\n}" },
          { path: "src/features/issues/issue-detail/issue-readonly-session-panel.tsx", name: "issue-readonly-session-panel.tsx", dir: "src/features/issues/issue-detail", changeKind: "none", content: "export function IssueReadonlySessionPanel() {}" }
        ],
        changes: [
          { path: "src-tauri/src/features/issue/completion/writeback.rs", status: "M", added: 42, removed: 7, diff: "+ if err.is_read_only() {\n+   return WritebackResult::KeptLocal;\n+ }" }
        ],
        subagents: [
          {
            id: "sub-204-1", title: "Explore · 权限写回链路排查", status: "completed", startedAt: "14:13", duration: "1m 42s",
            summary: "定位 3 处 GitHub Fork 403 处理点", agentId: "ag-claude", displayMode: "json",
            messages: [{ who: "agent", text: "已检索 `writeback.rs` 与 `unavailable_recovery.rs`，定位 3 处写回入口。" }],
            tuiLines: ["explore: 3 matches"]
          },
          {
            id: "sub-204-2", title: "Runner · 回归测试验证", status: "completed", startedAt: "14:26", duration: "2m 15s",
            summary: "运行 completion_tests 4/4 通过", agentId: "ag-codex", displayMode: "json",
            messages: [{ who: "agent", text: "cargo test completion --lib: 4 passed, 0 failed." }],
            tuiLines: ["cargo test: 4 passed"]
          }
        ]
      },
      {
        id: "ex-131", kind: "team", execStatus: "running", needsAttention: false,
        projectId: "p-redwhisk", issueId: "iss-131", teamId: "team-fullstack", effort: "medium", contextUsagePct: 24,
        title: "暗色主题下看板标签对比度优化",
        updated: "刚刚", startedAt: "15:10", duration: "21m", worktree: "wt/issue-131",
        confirmReason: "",
        files: [
          { path: "src/shared/styles/tokens.css", name: "tokens.css", dir: "src/shared/styles", changeKind: "modified", content: "[data-theme=\"dark\"] {\n  --color-border: #46494f;\n}" }
        ],
        changes: [
          { path: "src/shared/styles/tokens.css", status: "M", added: 14, removed: 6, diff: "- --color-text-muted: #9aa0aa;\n+ --color-text-muted: #b8bdc7;" }
        ],
        subagents: []
      },
      {
        id: "ex-chat-1", kind: "chat", execStatus: "running", needsAttention: false,
        projectId: "p-redwhisk", issueId: null,
        agentId: "ag-claude", model: "claude-opus-4-6", effort: "xhigh", contextUsagePct: 58,
        title: "重构日志脱敏管线与正则规则",
        updated: "2 分钟前", startedAt: "15:22", duration: "9m", worktree: "wt/log-redact",
        confirmReason: "",
        displayMode: "json",
        messages: [
          { who: "user", text: "日志落盘前需要脱敏 GitHub PAT、GitLab Token 与 Multica Key。" },
          { who: "agent", text: "已梳理 `src-tauri/src/logging/`，正在并行扫描已有日志格式并起草脱敏中间件。" }
        ],
        tuiLines: ["claude · wt/log-redact", "scanning src-tauri/src/logging/..."],
        files: [
          { path: "src-tauri/src/logging/redact.rs", name: "redact.rs", dir: "src-tauri/src/logging", changeKind: "modified", content: "pub fn redact_secret(input: &str) -> String {\n  // mask ghp_ / glpat- / mul_\n  input.to_string()\n}" }
        ],
        changes: [
          { path: "src-tauri/src/logging/redact.rs", status: "M", added: 31, removed: 4, diff: "+ const TOKEN_PREFIXES: &[&str] = &[\"ghp_\", \"glpat-\", \"mul_\"];" }
        ],
        subagents: [
          {
            id: "sub-chat-1", title: "Audit · 全仓 Secret 正则扫描", status: "running", startedAt: "15:25", duration: "4m 18s",
            summary: "正在扫描 tracing 宏调用点", agentId: "ag-claude", displayMode: "json",
            messages: [{ who: "agent", text: "已检查 18 个日志输出模块，发现 2 处需补脱敏字段。" }],
            tuiLines: ["scanning 18 logging modules..."]
          }
        ]
      },
      {
        id: "ex-115", kind: "team", execStatus: "completed", needsAttention: false,
        projectId: "p-redwhisk", issueId: "iss-115", teamId: "team-fullstack",
        title: "松绑 Issue 1:1 Session 索引与 Worktree 引用计数",
        updated: "昨天", startedAt: "昨天 10:05", duration: "34m", worktree: "wt/issue-115",
        confirmReason: "", files: [], changes: [], subagents: []
      },
      {
        id: "ex-chat-2", kind: "chat", execStatus: "completed", needsAttention: false,
        projectId: "p-redwhisk", issueId: null,
        agentId: "ag-claude", model: "claude-sonnet-4-6",
        title: "排查 SQLite WAL 模式并发读写超时",
        updated: "2 天前", startedAt: "2 天前 16:00", duration: "12m", worktree: "main",
        confirmReason: "",
        displayMode: "json",
        messages: [
          { who: "user", text: "为什么多 Session 并发写事件时偶尔触发 SQLITE_BUSY？" },
          { who: "agent", text: "已在连接初始化补上 `PRAGMA busy_timeout = 5000` 并合并写事务批次。" }
        ],
        tuiLines: ["claude · solved"],
        files: [], changes: [], subagents: []
      }
    ],
    nodeSessions: [
      { id: "s-128-clarify", projectId: "p-redwhisk", issueId: "iss-128", runNodeId: "nd-clarify", title: "需求澄清", status: "completed", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-128", updated: "28 分钟前", displayMode: "json", messages: [{ who: "user", text: "确认 IssueLink 保留一对多，UI 先开一条主关联 + 一条 Multica 镜像。" }, { who: "agent", text: "已固化需求摘要，推进至下一阶段。" }], tuiLines: ["claude · clarify done"] },
      { id: "s-128-dev", projectId: "p-redwhisk", issueId: "iss-128", runNodeId: "nd-dev", title: "开发实现", status: "completed", agentId: "ag-codex", model: "gpt-5.3-codex", worktree: "wt/issue-128", updated: "15 分钟前", displayMode: "json", messages: [{ who: "agent", text: "已完成 TDD 实现与门禁检查，submit_gate_result(pass) 已交卷。" }], tuiLines: ["codex · all tests passed"] },
      { id: "s-128-cr", projectId: "p-redwhisk", issueId: "iss-128", runNodeId: "nd-cr", title: "Code Review", status: "waiting_approval", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-128", updated: "6 分钟前", displayMode: "json", messages: [{ who: "agent", text: "双轴评审通过，已提交 decision=human，等待你确认 0065 锁表策略后自动流向 View 走查。" }], tuiLines: ["claude · waiting human confirm"] },
      { id: "s-131-clarify", projectId: "p-redwhisk", issueId: "iss-131", runNodeId: "nd-clarify", title: "需求澄清", status: "completed", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-131", updated: "20 分钟前", displayMode: "json", messages: [{ who: "agent", text: "已确认对比度标准。" }], tuiLines: ["claude · clarify done"] },
      { id: "s-131-dev", projectId: "p-redwhisk", issueId: "iss-131", runNodeId: "nd-dev", title: "开发实现", status: "completed", agentId: "ag-codex", model: "gpt-5.3-codex", worktree: "wt/issue-131", updated: "10 分钟前", displayMode: "json", messages: [{ who: "agent", text: "完成 token 调整。" }], tuiLines: ["codex · dev done"] },
      { id: "s-131-cr", projectId: "p-redwhisk", issueId: "iss-131", runNodeId: "nd-cr", title: "Code Review", status: "completed", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-131", updated: "5 分钟前", displayMode: "json", messages: [{ who: "agent", text: "评审通过。" }], tuiLines: ["claude · cr passed"] },
      { id: "s-131-view", projectId: "p-redwhisk", issueId: "iss-131", runNodeId: "nd-view", title: "View 走查", status: "running", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-131", updated: "刚刚", displayMode: "json", messages: [{ who: "agent", text: "正在检查暗色主题下看板卡片和按钮的对比度。" }], tuiLines: ["claude · inspecting UI contrast"] },
      { id: "s-115-clarify", projectId: "p-redwhisk", issueId: "iss-115", runNodeId: "nd-clarify", title: "需求澄清", status: "completed", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-115", updated: "昨天", displayMode: "json", messages: [{ who: "agent", text: "边界已定。" }], tuiLines: ["claude · completed"] },
      { id: "s-115-dev", projectId: "p-redwhisk", issueId: "iss-115", runNodeId: "nd-dev", title: "开发实现", status: "completed", agentId: "ag-codex", model: "gpt-5.3-codex", worktree: "wt/issue-115", updated: "昨天", displayMode: "json", messages: [{ who: "agent", text: "已完成唯一索引迁移并提交 PR #42。" }], tuiLines: ["codex · completed"] },
      { id: "s-115-cr", projectId: "p-redwhisk", issueId: "iss-115", runNodeId: "nd-cr", title: "Code Review", status: "completed", agentId: "ag-claude", model: "claude-sonnet-4-6", worktree: "wt/issue-115", updated: "昨天", displayMode: "json", messages: [{ who: "agent", text: "双轴评审通过。" }], tuiLines: ["claude · completed"] }
    ]
  };
}

function hydrateWorkflows(data) {
  data.workflows = [
    { id: "wf-fullstack", name: "全栈研发交付流程", teamId: "team-fullstack", templateId: "tpl-fullstack", isDefault: true, projectIds: ["p-redwhisk"], steps: JSON.parse(JSON.stringify(data.workflowTemplates[0].steps)) },
    { id: "wf-bugfix", name: "Bug 快速修复流程", teamId: "team-bugfix", templateId: "tpl-bugfix", isDefault: false, projectIds: ["p-itsm"], steps: JSON.parse(JSON.stringify(data.workflowTemplates[1].steps)) },
    { id: "wf-single", name: "单步直出流程", teamId: "team-fullstack", templateId: "tpl-single", isDefault: false, projectIds: [], steps: JSON.parse(JSON.stringify(data.workflowTemplates[2].steps)) }
  ];
}

var state = {
  theme: "dark",
  activeView: "executions",   // 默认停在「执行」页，便于直接检视本次改版
  studioSection: "workflows", // agents | skills | teams | workflows | labels
  settingsSection: "board",   // general | profile | board | projects | proj-general | proj-issues | about
  settingsProjectId: "p-redwhisk",

  projectScope: "p-redwhisk",
  issuesSubPage: "board",     // board | prs | detail
  prViewMode: "list",         // list | detail
  issuesViewMode: "kanban",   // kanban | list
  issuesListBucket: "open",   // open | closed
  issueSearchQuery: "",
  selectedIssueId: "iss-128",
  selectedPrId: "pr-45",
  dragIssueId: null,

  execPanelFocus: "active",   // active | completed (T3 Code 上下双面板焦点)
  execActiveTab: "all",       // all | confirm | running
  selectedExecId: "ex-128",
  execTabsByExecId: {},       // { [execId]: { activeTabId: "main", tabs: [...] } }
  rightRailTab: "agents",     // null | info | files | changes | agents

  selectedAgentId: "ag-claude",
  agentArgsPopoverId: null,
  discoveredExpanded: true,
  selectedSkillId: "sk-view",
  skillOriginFilter: "all",
  skillSearch: "",
  teamViewMode: "list",       // list | detail
  teamDetailTab: "overview",  // overview | members
  selectedTeamId: "team-fullstack",
  selectedTeamMemberId: "m-dev",
  workflowViewMode: "list",   // list | detail
  selectedWorkflowId: "wf-fullstack",
  selectedWorkflowStepId: "nd-cr",
  dragWfStepIdx: null,
  mdModes: {},
  expandedTraces: {},
  liveDemoTimers: [],
  liveDemoActive: false,
  composerDrafts: {},
  composerAttachments: {},
  labelPickerSearch: { wf: "", skill: "" },

  openDropdownId: null,
  agentModal: null,
  deleteAgentModal: null,
  newTeamModal: null,
  deleteTeamModal: null,
  deleteMemberModal: null,
  newWorkflowModal: null,
  deleteWorkflowModal: null,
  deleteWfStepModal: null,
  labelModal: null,
  deleteLabelModal: null,
  newSkillModal: null,
  deleteSkillModal: null,
  stageDisableModal: null,
  newIssueModal: null,
  renameExecModal: null,
  launchModal: null,
  promoteModal: null,
  publishModal: null,
  rerunModal: null,
  directiveDraft: "",

  data: null
};
state.data = createInitialData();
hydrateWorkflows(state.data);
