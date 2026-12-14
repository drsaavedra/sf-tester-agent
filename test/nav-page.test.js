'use strict';

// nav's coded failures on a local page shaped like Lightning's, no org.

const test = require('node:test');
const assert = require('node:assert/strict');
const nav = require('../src/nav');
const { localPage } = require('./helpers');

const ORIGIN = 'https://x.lightning.force.com';
async function page(t, body) {
  const p = await localPage(t);
  await p.route(`${ORIGIN}/**`, (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${body}</body></html>` }));
  return { page: p, origin: ORIGIN };
}

test('openRecord names a page that draws no record page NO_HIGHLIGHTS, not a raw timeout', { timeout: 30_000 }, async (t) => {
  const s = await page(t, '<div role="main">a page with no highlights</div>');
  await assert.rejects(nav.openRecord(s, 'a03000000000001AAA', { timeout: 500 }), (e) => e.code === 'NO_HIGHLIGHTS' && e.evidence.recordId === 'a03000000000001AAA');
});

// F-flow-31, F-fixtures-25: a record page on a template with no panel draws its record home and nothing more.
test('openRecord opens a record page with no Highlights Panel, highlights false', { timeout: 30_000 }, async (t) => {
  const s = await page(t, '<one-record-home-flexipage2><div>region main</div></one-record-home-flexipage2>');
  const r = await nav.openRecord(s, 'a03000000000001AAA', { objectApiName: 'Thing__c', timeout: 20_000 });
  assert.deepEqual(r, { recordId: 'a03000000000001AAA', objectApiName: 'Thing__c', url: `${ORIGIN}/lightning/r/Thing__c/a03000000000001AAA/view`, highlights: false });
});

test('openRecord waits for a Highlights Panel that draws after the record home', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `<style>records-highlights2 { display: block; height: 10px }</style>
    <one-record-home-flexipage2><div>region main</div></one-record-home-flexipage2>
    <script>setTimeout(() => document.body.append(document.createElement('records-highlights2')), 1000)</script>`);
  const r = await nav.openRecord(s, 'a03000000000001AAA', { objectApiName: 'Thing__c', timeout: 20_000 });
  assert.equal(r.highlights, undefined);
});

// The record page's load-time focus move to body closes a popup opened before it (combobox@sidebar's step-1 flake).
const PANEL = '<style>records-highlights2 { display: block; height: 10px }</style><records-highlights2></records-highlights2>';
test('openRecord returns once the page has moved focus to body, not before and not at the bound', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `${PANEL}<one-record-home-flexipage2><button>Size</button></one-record-home-flexipage2>
    <script>setTimeout(() => { document.body.tabIndex = -1; document.body.focus(); window.__moved = Date.now(); }, 800)</script>`);
  await nav.openRecord(s, 'a03000000000001AAA', { objectApiName: 'Thing__c', timeout: 20_000 });
  const gap = await s.page.evaluate(() => window.__moved && Date.now() - window.__moved);
  assert.ok(gap !== undefined, 'the page moved focus to body before openRecord returned');
  assert.ok(gap < 1_000, `openRecord returned ${gap} ms after the move, not on it`);
});

test('openRecord goes on within its bound on a page that never moves focus to body', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `${PANEL}<one-record-home-flexipage2><div>region main</div></one-record-home-flexipage2>`);
  const start = Date.now();
  const r = await nav.openRecord(s, 'a03000000000001AAA', { objectApiName: 'Thing__c', timeout: 20_000 });
  assert.equal(r.highlights, undefined);
  assert.ok(Date.now() - start < 6_000, `openRecord took ${Date.now() - start} ms`);
});

test('search names a search that opens no results page SEARCH_FAILED', { timeout: 30_000 }, async (t) => {
  const s = await page(t, '<div class="forceSearchAssistantDialog"><input placeholder="Search..."></div><button>Search</button>');
  await s.page.goto(`${ORIGIN}/lightning/page/home`);
  await assert.rejects(nav.search(s, 'nothing', { timeout: 500 }), (e) => e.code === 'SEARCH_FAILED' && e.evidence.text === 'nothing');
});
