// Converts the channel-agnostic response envelope into LINE message objects.

const LIMITS = Object.freeze({
  text: 5000,        // text message
  altText: 400,      // Flex altText (kept conservative)
  qrItems: 13,       // quick reply buttons
  qrLabel: 20,       // quick reply label
  qrText: 300,       // text sent by a message action
  tableRows: 10,
  tableCols: 4,
  cellChars: 40,
});

export const truncate = (value, max) => {
  const s = String(value);
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
};

/** options: [{ label, text }] -> LINE quickReply object (or undefined). */
export function quickReply(options = [], prefix = '') {
  const items = options
    .filter((o) => o && o.text)
    .slice(0, LIMITS.qrItems)
    .map(({ label, text }) => ({
      type: 'action',
      action: {
        type: 'message',
        label: truncate(label || text, LIMITS.qrLabel),
        text: truncate(prefix + text, LIMITS.qrText),
      },
    }));
  return items.length > 0 ? { items } : undefined;
}

export function textMessage(text, options = [], prefix = '') {
  const message = { type: 'text', text: truncate(text || '-', LIMITS.text) };
  const qr = quickReply(options, prefix);
  if (qr) message.quickReply = qr;
  return message;
}

const humanize = (column) => column.replace(/_/g, ' ');

// Flex text components reject empty strings, so null/'' becomes '-'.
const cell = (value) =>
  value === null || value === undefined || value === '' ? '-' : truncate(value, LIMITS.cellChars);

/** Compact Flex bubble that renders query rows as a table. */
export function resultTableFlex({ columns, rows, rowCount, truncated }, altText) {
  const cols = columns.slice(0, LIMITS.tableCols);
  const shown = rows.slice(0, LIMITS.tableRows);

  const tableRow = (values, isHeader = false) => ({
    type: 'box',
    layout: 'horizontal',
    spacing: 'sm',
    contents: values.map((v) => ({
      type: 'text',
      text: v,
      size: 'xs',
      wrap: true,
      flex: 1,
      weight: isHeader ? 'bold' : 'regular',
      color: isHeader ? '#555555' : '#111111',
    })),
  });

  const notes = [
    shown.length < rowCount || truncated
      ? `แสดง ${shown.length} จาก ${rowCount}${truncated ? '+' : ''} แถว`
      : `${rowCount} แถว`,
    columns.length > cols.length ? `ซ่อนอีก ${columns.length - cols.length} คอลัมน์` : null,
  ].filter(Boolean);

  return {
    type: 'flex',
    altText: truncate(altText || 'ผลการค้นหา', LIMITS.altText),
    contents: {
      type: 'bubble',
      size: 'giga',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          tableRow(cols.map(humanize), true),
          { type: 'separator' },
          ...shown.map((row) => tableRow(cols.map((c) => cell(row[c])))),
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'text', text: notes.join(' · '), size: 'xxs', color: '#888888', wrap: true }],
      },
    },
  };
}

/** Empty-result near-match hints -> follow-up questions. */
const hintToOption = (hint) =>
  hint.kind === 'location'
    ? { label: hint.value, text: `ตำแหน่ง ${hint.value} เก็บสินค้าอะไรบ้าง` }
    : { label: hint.value, text: `${hint.value} เหลือเท่าไหร่` };

/** Envelope from chatService.answerQuestion() -> array of up to 5 LINE messages. */
export function toLineMessages(envelope, { showSql = false, prefix = '' } = {}) {
  // Clarification / out-of-scope: text, with options as quick-reply buttons
  if (envelope.type !== 'answer') {
    const options = (envelope.options ?? []).map((o) => ({ label: o, text: o }));
    return [textMessage(envelope.answer, options, prefix)];
  }

  const messages = [textMessage(envelope.answer)];
  const data = envelope.data;

  // A single row is fully covered by the text answer; tables help for 2+ rows.
  if (data && data.rowCount > 1) messages.push(resultTableFlex(data, envelope.answer));
  if (showSql && envelope.sql) messages.push(textMessage(`SQL\n${envelope.sql}`));

  // Quick replies attach to the LAST message in the batch.
  const qr = quickReply((data?.hints ?? []).map(hintToOption), prefix);
  if (qr) messages[messages.length - 1].quickReply = qr;

  return messages;
}
