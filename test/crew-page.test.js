'use strict';

// The crew page's own code with no org: a member saved while the sample loads stays in the list, on the prototype and in the component.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { localPage } = require('./helpers');

const PROTOTYPE = path.join(__dirname, 'prototype', 'crew.html');
const COMPONENT = path.join(__dirname, 'fixture', 'force-app', 'main', 'default', 'lwc', 'sfUiCrew', 'sfUiCrew.js');

test('the prototype keeps a member saved while the sample loads', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.clock.install();
  await page.setContent(fs.readFileSync(PROTOTYPE, 'utf8'));
  await page.click('#load');
  await page.click('#add');
  await page.fill('#name', 'Probe Person');
  await page.click('#save');
  assert.deepEqual([await page.textContent('#said'), await page.isVisible('#loading')], ['Member added', true], 'saved before the sample is there');
  await page.clock.runFor(1_500);
  assert.equal(await page.textContent('#said'), 'Sample crew loaded');
  assert.deepEqual([await page.locator('#rows tr').count(), await page.getByRole('cell', { name: 'Probe Person' }).count()], [61, 1]);
});

test('the component keeps a member saved while the sample loads, and joins the sample as the prototype does', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const source = fs.readFileSync(COMPONENT, 'utf8').replace(/^import .*$/gm, '').replace('export default class', 'class');
  const { SfUiCrew, withSample } = new Function('LightningElement', 'maySeeMore', `${source}; return { SfUiCrew, withSample };`)(class {}, true);
  const crew = new SfUiCrew();
  const box = (value) => ({ value, reportValidity: () => true, focus() {} });
  const boxes = { name: box('Probe Person'), role: box('Captain'), add: box() };
  crew.template = { querySelector: (q) => boxes[q.match(/"(\w+)"/)[1]] };
  crew.handleLoad();
  crew.handleSave();
  assert.deepEqual([crew.said, crew.loading, crew.members.length], ['Member added', true, 1], 'saved before the sample is there');
  t.mock.timers.tick(1_500);
  assert.deepEqual([crew.said, crew.members.length, crew.members[0]], ['Sample crew loaded', 61, { name: 'Probe Person', role: 'Captain' }]);

  const drawn = fs.readFileSync(PROTOTYPE, 'utf8').match(/const FIRST = [\s\S]*?const withSample = .*$/m)[0];
  const same = new Function(`${drawn}; return withSample;`)();
  for (const members of [[], [{ name: 'Probe Person', role: '' }], [{ name: ' ada PARK', role: 'Purser' }]]) assert.deepEqual(withSample(members), same(members), JSON.stringify(members));
  assert.equal(same([{ name: ' ada PARK', role: 'Purser' }]).length, 60, 'each name once');
});
