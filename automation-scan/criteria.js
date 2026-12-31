'use strict';

// criteria: a flow's entry conditions and a validation rule's formula against one record's state: true, false or UNKNOWN.
// Only plain comparisons of the record's own fields are read; anything else is UNKNOWN, never a guess (as src/rule.js).
const UNKNOWN = 'UNKNOWN';
const U = (x) => x === UNKNOWN;
const and = (x, y) => (x === false || y === false ? false : U(x) || U(y) ? UNKNOWN : true);
const or = (x, y) => (x === true || y === true ? true : U(x) || U(y) ? UNKNOWN : false);
const not = (x) => (U(x) ? UNKNOWN : !x);
const truth = (v) => (typeof v === 'boolean' ? v : UNKNOWN);

// A 15 character Id in its 18 character form: each added character tells which of five characters are upper case.
const id18 = (id) => (id.length === 18 ? id : id + id.match(/.{5}/g).map((five) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'[[...five].reduce((n, ch, i) => n + (/[A-Z]/.test(ch) ? 2 ** i : 0), 0)]).join(''));
// Two Ids in that form, for src/rule.js too; the four digits, as in src/nav.js idsIn, keep a pair of 15-letter words out.
// Two texts that differ only in case stay as they are: two Ids of 15 characters, or one text code in two cases.
const ID = /^(?=(?:\D*\d){4})[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const comparable = (a, b) => (ID.test(a) && ID.test(b) && String(a).toLowerCase() !== String(b).toLowerCase() ? [id18(String(a)), id18(String(b))] : [a, b]);

// Equality: a blank against a number depends on the field's blank-as-zero setting, null against "" is not documented;
// case-only differences are not measured; nor is a 15 against an 18 character Id of one record, which the docs do not give.
function eq(a, b) {
  if (U(a) || U(b)) return UNKNOWN;
  if (a == null || b == null) return a == null && b == null ? true : typeof (a ?? b) === 'number' || (a ?? b) === '' ? UNKNOWN : false;
  if (typeof a !== typeof b) return UNKNOWN;
  if (a === b) return true;
  const [x, y] = comparable(a, b);
  return typeof x === 'string' && x.toLowerCase() === y.toLowerCase() ? UNKNOWN : false;
}
const order = (a, b, f) => (typeof a === 'number' && typeof b === 'number' ? f(a, b) : UNKNOWN);
const CMP = {
  '=': eq, '==': eq, '!=': (a, b) => not(eq(a, b)), '<>': (a, b) => not(eq(a, b)),
  '>': (a, b) => order(a, b, (x, y) => x > y), '>=': (a, b) => order(a, b, (x, y) => x >= y),
  '<': (a, b) => order(a, b, (x, y) => x < y), '<=': (a, b) => order(a, b, (x, y) => x <= y),
};

// A formula of AND, OR, NOT, ISBLANK, &&, || and comparisons of fields and literals. Other functions are UNKNOWN;
// arithmetic, merge fields across objects and $globals are UNKNOWN; text it cannot parse is UNKNOWN.
function formula(text, get) {
  const toks = [];
  const re = /\s+|(>=|<=|<>|!=|==|&&|\|\||[=<>(),])|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\d+(?:\.\d+)?)|(\$?[A-Za-z_][\w.]*)|(.)/gy;
  for (const m of (text || '').matchAll(re)) {
    if (m[5] !== undefined) return UNKNOWN;
    if (m[1]) toks.push({ op: m[1] });
    else if (m[2]) toks.push({ value: m[2].slice(1, -1) });
    else if (m[3]) toks.push({ value: Number(m[3]) });
    else if (m[4]) toks.push({ name: m[4] });
  }
  if (!toks.length) return UNKNOWN;
  let i = 0;
  const fail = Symbol('bad');
  const take = (op) => { if (toks[i]?.op !== op) throw fail; i++; };
  const args = () => { take('('); const a = [orExpr()]; while (toks[i]?.op === ',') { i++; a.push(orExpr()); } take(')'); return a; };
  const atom = () => {
    const t = toks[i++];
    if (!t) throw fail;
    if (t.op === '(') { const v = orExpr(); take(')'); return v; }
    if ('value' in t) return t.value;
    if (!t.name) throw fail;
    const fn = t.name.toUpperCase();
    if (toks[i]?.op === '(') {
      const a = args();
      if (fn === 'AND') return a.map(truth).reduce(and, true);
      if (fn === 'OR') return a.map(truth).reduce(or, false);
      if (fn === 'NOT' && a.length === 1) return not(truth(a[0]));
      if ((fn === 'ISBLANK' || fn === 'ISNULL') && a.length === 1) return U(a[0]) ? UNKNOWN : a[0] == null || a[0] === '';
      return UNKNOWN;
    }
    if (fn === 'TRUE' || fn === 'FALSE') return fn === 'TRUE';
    if (fn === 'NULL') return null;
    return t.name.startsWith('$') || t.name.includes('.') ? UNKNOWN : get(t.name);
  };
  const cmp = () => { const a = atom(); const op = toks[i]?.op; if (!CMP[op]) return a; i++; return CMP[op](a, atom()); };
  const andExpr = () => { let v = cmp(); while (toks[i]?.op === '&&') { i++; v = and(truth(v), truth(cmp())); } return v; };
  const orExpr = () => { let v = andExpr(); while (toks[i]?.op === '||') { i++; v = or(truth(v), truth(andExpr())); } return v; };
  try { const v = orExpr(); return i === toks.length ? truth(v) : UNKNOWN; } catch (e) { if (e === fail) return UNKNOWN; throw e; }
}

// One flow filter: { field, operator, value: { stringValue | numberValue | booleanValue | elementReference } }.
const FILTER = { EqualTo: '=', NotEqualTo: '!=', GreaterThan: '>', GreaterThanOrEqualTo: '>=', LessThan: '<', LessThanOrEqualTo: '<=' };
function filterValue(v, get) {
  if (!v) return UNKNOWN;
  if ('stringValue' in v) return v.stringValue;
  if ('numberValue' in v) return Number(v.numberValue);
  if ('booleanValue' in v) return v.booleanValue === 'true';
  const m = /^\$Record\.(\w+)$/.exec(v.elementReference || '');
  return m ? get(m[1]) : UNKNOWN;
}
function filter(f, get) {
  if (!f.field || f.field.includes('.')) return UNKNOWN;
  const left = get(f.field);
  const right = filterValue(f.value, get);
  if (f.operator === 'IsNull') return U(left) || typeof right !== 'boolean' ? UNKNOWN : (left == null || left === '') === right;
  return FILTER[f.operator] ? CMP[FILTER[f.operator]](left, right) : UNKNOWN;
}

// from src/rule.js filter(): "1 AND (2 OR 3)" over the results; AND beside OR with no parentheses is UNKNOWN.
function logic(expr, results) {
  const toks = expr.match(/\(|\)|\w+/g) || [];
  if (toks.join('') !== expr.replace(/\s+/g, '')) return UNKNOWN;
  const levels = [{}];
  for (const t of toks) {
    if (t === '(') levels.push({});
    else if (t === ')') levels.pop();
    else if (/^(and|or)$/i.test(t)) {
      const lv = levels.at(-1);
      if (!lv) return UNKNOWN;
      lv[t.toLowerCase()] = true;
      if (lv.and && lv.or) return UNKNOWN;
    }
  }
  let i = 0;
  const fail = Symbol('bad');
  const atom = () => {
    const t = toks[i++];
    if (t === '(') { const v = orExpr(); if (toks[i++] !== ')') throw fail; return v; }
    if (/^\d+$/.test(t) && results[Number(t) - 1] !== undefined) return results[Number(t) - 1];
    throw fail;
  };
  const andExpr = () => { let v = atom(); while (toks[i]?.toUpperCase() === 'AND') { i++; v = and(v, atom()); } return v; };
  const orExpr = () => { let v = andExpr(); while (toks[i]?.toUpperCase() === 'OR') { i++; v = or(v, andExpr()); } return v; };
  try { const v = orExpr(); return i === toks.length ? v : UNKNOWN; } catch (e) { if (e === fail) return UNKNOWN; throw e; }
}

// "Only when updated to meet the criteria" needs the prior state, which the scan never has; it holds on an update only.
const changeOnly = (entry, event) => !!entry?.onChangeOnly && event === 'update';

// A record-triggered flow's entry (read.js `entry`) on one save. A change-only flow's true on an update is UNKNOWN.
function flowEntry(entry, get, event) {
  if (!entry) return true;
  let v;
  if (entry.formula) v = formula(entry.formula, get);
  else if (!entry.filters?.length) v = true;
  else {
    const results = entry.filters.map((f) => filter(f, get));
    const l = (entry.logic || 'and').toLowerCase();
    v = l === 'and' ? results.reduce(and, true) : l === 'or' ? results.reduce(or, false) : logic(entry.logic, results);
  }
  return changeOnly(entry, event) && v === true ? UNKNOWN : v;
}

// get(name) for one object's state: case-insensitive; a field not given, or that the caller reports as no longer readable, is UNKNOWN.
function getter(state, written = () => false) {
  return (name) => {
    if (!state || written(name)) return UNKNOWN;
    const key = Object.keys(state).find((k) => k.toLowerCase() === name.toLowerCase());
    return key === undefined ? UNKNOWN : state[key];
  };
}

module.exports = { UNKNOWN, comparable, formula, flowEntry, changeOnly, getter };
