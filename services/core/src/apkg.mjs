/**
 * Anki 卡包（.apkg）构造：schema 11 的 collection.anki2 + media + 最小 zip。
 *
 * 为什么不引依赖：
 * - genanki 是 Python 库，本项目明确不引 Python 旁挂服务；
 * - jszip 目前只是 pptxgenjs 的传递依赖，直接 import 它等于依赖未声明的包；
 * - `node:zlib` 的 deflateRawSync 足够写出标准 zip，`node:sqlite` 的 DatabaseSync
 *   就是 core 唯一的写库方式，正好用来生成 collection.anki2。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/** 笔记字段顺序即 Anki 里的 ord，导出侧必须按这个顺序填 */
export const NOTE_FIELDS = [
  'Title',
  'Summary',
  'Explanation',
  'Example',
  'Pitfalls',
  'Relations',
  'Anchor',
  'AnchorUrl',
  'Course',
  'BoardImage',
  'Evidence',
  'KpId',
  'AnchorMs',
  'CourseFingerprint',
  'FormatVersion'
];

/** 这几个字段是导出侧已经拼好的 HTML，不能再转义一次 */
const RAW_HTML_FIELDS = new Set(['BoardImage']);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosStamp(date) {
  const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((date.getSeconds() / 2) & 31);
  const day = (((date.getFullYear() - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
  return { time, day };
}

/**
 * 最小 ZIP 写入器：每个条目单独选择 store / deflate。
 * @param {{name:string,data:Buffer|string}[]} entries
 * @returns {Buffer}
 */
export function buildZip(entries, { date = new Date() } = {}) {
  const { time, day } = dosStamp(date);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }
  const localBuf = Buffer.concat(locals);
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(localBuf.length, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([localBuf, centralBuf, end]);
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 纯文本 → Anki 字段 HTML：保留换行，代码块交给 CSS 处理 */
export function textToHtml(text) {
  const body = escapeHtml(text);
  if (!body.trim()) return '';
  return body.replace(/\r\n/g, '\n').replace(/\n/g, '<br>');
}

/** Anki 的字段校验和：去掉 HTML 后的前 8 位 sha1 转整数 */
export function fieldChecksum(text) {
  const plain = String(text ?? '').replace(/<[^>]*>/g, '').trim();
  return Number.parseInt(crypto.createHash('sha1').update(plain, 'utf8').digest('hex').slice(0, 8), 16);
}

/** 稳定 GUID：课程指纹 + 知识点 id + 内容摘要；同一内容重复导入只会更新 */
export function guidOf(courseFingerprint, kpId, contentHash) {
  return crypto
    .createHash('sha1')
    .update(`${courseFingerprint}|${kpId}|${contentHash}`)
    .digest('hex')
    .slice(0, 16);
}

function idFrom(seed) {
  return Number.parseInt(crypto.createHash('sha1').update(seed).digest('hex').slice(0, 12), 16);
}

const ANKI_CSS = `
.card {
  font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  font-size: 17px;
  line-height: 1.6;
  color: #1F2933;
  background: #FFFFFF;
  text-align: left;
  padding: 2px;
}
.sm-kicker { font-size: 12px; color: #5B6B7A; letter-spacing: .04em; }
.sm-title { font-size: 24px; font-weight: 700; margin: 6px 0 18px; color: #1F2933; }
.sm-prompt { font-size: 14px; color: #5B6B7A; }
.sm-sec { margin: 14px 0; }
.sm-h { font-size: 13px; font-weight: 600; color: #2F5D8A; margin-bottom: 4px; }
.sm-code {
  font-family: Consolas, "Courier New", monospace;
  font-size: 13px;
  line-height: 1.5;
  background: #F4F6F8;
  border: 1px solid #D9E2EA;
  border-radius: 6px;
  padding: 10px;
  white-space: pre-wrap;
}
.sm-list { margin: 4px 0 0 18px; padding: 0; }
.sm-list li { margin: 2px 0; }
.sm-img img { max-width: 100%; border: 1px solid #D9E2EA; border-radius: 6px; }
.sm-anchor { margin-top: 16px; font-size: 13px; color: #5B6B7A; }
.sm-anchor a { color: #0563C1; }
hr#answer { border: none; border-top: 1px solid #D9E2EA; margin: 16px 0; }
`.trim();

const QFMT = [
  '<div class="sm-kicker">StudyMate · {{Course}}</div>',
  '<div class="sm-title">{{Title}}</div>',
  '<div class="sm-prompt">请先在心里讲一遍这个知识点，再翻到背面核对。</div>'
].join('\n');

const AFMT = [
  '{{FrontSide}}',
  '<hr id="answer">',
  '{{#Summary}}<div class="sm-sec"><div class="sm-h">一句话</div><div>{{Summary}}</div></div>{{/Summary}}',
  '{{#Explanation}}<div class="sm-sec"><div class="sm-h">讲解</div><div>{{Explanation}}</div></div>{{/Explanation}}',
  '{{#Example}}<div class="sm-sec"><div class="sm-h">例子</div><div class="sm-code">{{Example}}</div></div>{{/Example}}',
  '{{#Pitfalls}}<div class="sm-sec"><div class="sm-h">易错</div><div>{{Pitfalls}}</div></div>{{/Pitfalls}}',
  '{{#Relations}}<div class="sm-sec"><div class="sm-h">关联</div><div>{{Relations}}</div></div>{{/Relations}}',
  '{{#Evidence}}<div class="sm-sec"><div class="sm-h">证据</div><div>{{Evidence}}</div></div>{{/Evidence}}',
  '{{#Anchor}}<div class="sm-anchor">视频位置：{{#AnchorUrl}}<a href="{{AnchorUrl}}">{{Anchor}}</a>{{/AnchorUrl}}{{^AnchorUrl}}{{Anchor}}{{/AnchorUrl}}</div>{{/Anchor}}',
  '{{#BoardImage}}<div class="sm-sec sm-img">{{BoardImage}}</div>{{/BoardImage}}'
].join('\n');

const LATEX_PRE = [
  '\\documentclass[12pt]{article}',
  '\\special{papersize=3in,5in}',
  '\\usepackage[utf8]{inputenc}',
  '\\usepackage{amssymb,amsmath}',
  '\\pagestyle{empty}',
  '\\setlength{\\parindent}{0in}',
  '\\begin{document}'
].join('\n');

const SCHEMA_SQL = `
PRAGMA journal_mode = DELETE;
CREATE TABLE col (
  id integer primary key,
  crt integer not null,
  mod integer not null,
  scm integer not null,
  ver integer not null,
  dty integer not null,
  usn integer not null,
  ls integer not null,
  conf text not null,
  models text not null,
  decks text not null,
  dconf text not null,
  tags text not null
);
CREATE TABLE notes (
  id integer primary key,
  guid text not null,
  mid integer not null,
  mod integer not null,
  usn integer not null,
  tags text not null,
  flds text not null,
  sfld integer not null,
  csum integer not null,
  flags integer not null,
  data text not null
);
CREATE TABLE cards (
  id integer primary key,
  nid integer not null,
  did integer not null,
  ord integer not null,
  mod integer not null,
  usn integer not null,
  type integer not null,
  queue integer not null,
  due integer not null,
  ivl integer not null,
  factor integer not null,
  reps integer not null,
  lapses integer not null,
  left integer not null,
  odue integer not null,
  odid integer not null,
  flags integer not null,
  data text not null
);
CREATE TABLE revlog (
  id integer primary key,
  cid integer not null,
  usn integer not null,
  ease integer not null,
  ivl integer not null,
  lastIvl integer not null,
  factor integer not null,
  time integer not null,
  type integer not null
);
CREATE TABLE graves (
  usn integer not null,
  oid integer not null,
  type integer not null
);
CREATE TABLE media (
  fname text not null primary key,
  size integer not null,
  sha1 text not null,
  mtime integer not null
);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`;

function deckConfJson(deckId) {
  return {
    [String(deckId)]: {
      id: deckId,
      mod: 0,
      name: 'Default',
      usn: 0,
      maxTaken: 60,
      autoplay: true,
      timer: 0,
      replayq: true,
      dyn: false,
      new: {
        bury: false,
        delays: [1, 10],
        initialFactor: 2500,
        ints: [1, 4, 7],
        order: 1,
        perDay: 20,
        separate: true
      },
      lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
      rev: { bury: false, ease4: 1.3, fuzz: 0.05, ivlFct: 1, maxIvl: 18000, minSpace: 1, perDay: 100, hardFactor: 1.2 }
    }
  };
}

/**
 * @param {{
 *   deckName: string,
 *   modelName?: string,
 *   fields?: string[],
 *   qfmt?: string,
 *   afmt?: string,
 *   notes: {guid:string, fields:Record<string,string>, tags:string[]}[],
 *   media?: {name:string, data:Buffer, sha1:string}[],
 *   now?: number
 * }} input
 */
export function buildApkg({
  deckName,
  modelName = 'StudyMate-KP',
  fields = NOTE_FIELDS,
  qfmt = QFMT,
  afmt = AFMT,
  notes,
  media = [],
  now = Date.now()
}) {
  const deckId = idFrom(`deck|${deckName}`);
  const modelId = idFrom(`model|${modelName}`);
  const crt = Math.floor(now / 1000);
  const mod = now;
  const usedNoteIds = new Set();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studymate-apkg-'));
  const file = path.join(dir, 'collection.anki2');
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec(SCHEMA_SQL);
      const models = {
        [String(modelId)]: {
          id: modelId,
          name: modelName,
          type: 0,
          mod,
          usn: 0,
          sortf: 0,
          did: deckId,
          tmpls: [
            {
              name: 'Card 1',
              ord: 0,
              qfmt,
              afmt,
              bqfmt: '',
              bafmt: '',
              did: null,
              bfont: '',
              bsize: 0
            }
          ],
          flds: fields.map((name, ord) => ({
            name,
            ord,
            sticky: false,
            rtl: false,
            font: 'Segoe UI',
            size: 20,
            media: []
          })),
          css: ANKI_CSS,
          latexPre: LATEX_PRE,
          latexPost: '\\end{document}',
          latexsvg: false,
          req: [[0, 'any', [0]]],
          tags: [],
          vers: []
        }
      };
      const decks = {
        [String(deckId)]: {
          id: deckId,
          name: deckName,
          desc: '',
          mod,
          usn: 0,
          collapsed: false,
          browserCollapsed: false,
          newToday: [0, 0],
          revToday: [0, 0],
          lrnToday: [0, 0],
          timeToday: [0, 0],
          conf: 1,
          dyn: 0,
          extendNew: 10,
          extendRev: 50
        }
      };
      const conf = {
        activeDecks: [deckId],
        curDeck: deckId,
        newSpread: 0,
        collapseTime: 1200,
        timeLim: 0,
        estTimes: true,
        dueCounts: true,
        curModel: modelId,
        nextPos: 1,
        sortType: 'noteFld',
        sortBackwards: false,
        addToCur: true
      };
      const tagMap = {};
      for (const note of notes) for (const tag of note.tags || []) tagMap[tag] = 0;

      db.prepare(
        'INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags) VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, ?)'
      ).run(
        crt,
        mod,
        mod,
        JSON.stringify(conf),
        JSON.stringify(models),
        JSON.stringify(decks),
        JSON.stringify(deckConfJson(deckId)),
        JSON.stringify(tagMap)
      );

      const insertNote = db.prepare(
        'INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?)'
      );
      const insertCard = db.prepare(
        'INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data) VALUES (?, ?, ?, 0, ?, 0, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?)'
      );
      const insertMedia = db.prepare('INSERT INTO media (fname, size, sha1, mtime) VALUES (?, ?, ?, ?)');

      db.exec('BEGIN');
      notes.forEach((note, index) => {
        let noteId = idFrom(`note|${note.guid}`);
        while (!noteId || usedNoteIds.has(noteId)) noteId += 1;
        usedNoteIds.add(noteId);
        const values = fields.map((name) => {
          const raw = note.fields?.[name] ?? '';
          return RAW_HTML_FIELDS.has(name) ? String(raw) : textToHtml(raw);
        });
        const tagText = (note.tags || []).map((tag) => String(tag).replace(/\s+/g, '_')).join(' ');
        insertNote.run(
          noteId,
          note.guid,
          modelId,
          crt,
          tagText ? ` ${tagText} ` : '',
          values.join('\x1f'),
          values[0].replace(/<[^>]*>/g, ''),
          fieldChecksum(values[0]),
          ''
        );
        insertCard.run(idFrom(`card|${note.guid}`), noteId, deckId, crt, index + 1, '');
      });
      for (const item of media) insertMedia.run(item.name, item.data.length, item.sha1, crt);
      db.exec('COMMIT');
      db.exec('VACUUM');
    } finally {
      db.close();
    }
    const collection = fs.readFileSync(file);

    const mediaMap = {};
    // .apkg 内部：media JSON 的 key 就是 zip 条目名（数字索引），value 是导入后的文件名
    media.forEach((item, index) => {
      mediaMap[String(index)] = item.name;
    });
    const entries = [
      { name: 'collection.anki2', data: collection },
      { name: 'media', data: Buffer.from(JSON.stringify(mediaMap), 'utf8') },
      ...media.map((item, index) => ({ name: String(index), data: item.data }))
    ];
    return buildZip(entries, { date: new Date(now) });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
