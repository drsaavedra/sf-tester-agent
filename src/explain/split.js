'use strict';

// 2, an api/ui split: the record held the expected value and the page showed another. gather read the page again
// after a reload; what it saw is reported as observed, never as a cause.
function apiUiSplit({ splits = [] }) {
  if (!splits.length) return undefined;
  const q = (v) => JSON.stringify(String(v ?? ''));
  const causes = splits.map((x) => {
    const name = `${x.object}.${x.field}`;
    if (x.unread) return `NOT SEARCHED: api/ui split: ${name}: ${x.unread}`;
    return x.still ? `NOT STALE: ${name} still shows ${q(x.after)} after a reload while the record holds ${q(x.api)} [verified]`
      : `STALE: ${name} showed ${q(x.ui)} until a reload, then ${q(x.api)} as the record holds [verified]`;
  });
  return { causes, searched: splits.filter((x) => !x.unread).length };
}

module.exports = { apiUiSplit };
