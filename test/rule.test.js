'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rule = require('../src/rule');
const criteria = require('../automation-scan/criteria');

const { UNKNOWN, evaluate } = rule;

const c = (leftValue, operator, rightValue) => ({ leftValue, operator, rightValue });
const ctx = { record: { Level__c: 'High', Count__c: 5, Done__c: true, Note__c: null, Account: { Name: 'Acme' } }, user: { Department: 'Ops' }, customPermissions: { Can_See: true, Cannot: false }, standardPermissions: { ViewSetup: true }, formFactor: 'DESKTOP' };
const run = (criteria, booleanFilter) => evaluate({ criteria, booleanFilter }, ctx);

test('a visibility rule and an entry criterion share one three-valued and, one or and one UNKNOWN', () => {
  for (const k of ['and', 'or', 'UNKNOWN']) assert.ok(rule[k] && rule[k] === criteria[k], k);
});

test('a record field, a user field, both permission kinds and the form factor are read', () => {
  assert.equal(run([c('{!Record.Level__c}', 'EQUAL', 'High')]), true);
  assert.equal(run([c('{!Record.Level__c}', 'EQUAL', 'Low')]), false);
  assert.equal(run([c('{!Record.Account.Name}', 'EQUAL', 'Acme')]), true);
  assert.equal(run([c('{!$User.Department}', 'EQUAL', 'Ops')]), true);
  assert.equal(run([c('{!$Permission.CustomPermission.Can_See}', 'EQUAL', 'true')]), true);
  assert.equal(run([c('{!$Permission.CustomPermission.Cannot}', 'EQUAL', 'true')]), false);
  assert.equal(run([c('{!$Permission.StandardPermission.ViewSetup}', 'EQUAL', 'true')]), true);
  assert.equal(run([c('{!$Client.FormFactor}', 'EQUAL', 'PHONE')]), false);
});

test('operators: NE, numbers, CONTAINS and an empty right value for null', () => {
  assert.equal(run([c('{!Record.Level__c}', 'NE', 'Low')]), true);
  assert.equal(run([c('{!Record.Count__c}', 'GT', '4')]), true);
  assert.equal(run([c('{!Record.Count__c}', 'LE', '4')]), false);
  assert.equal(run([c('{!Record.Level__c}', 'CONTAINS', 'ig')]), true);
  assert.equal(run([c('{!Record.Note__c}', 'EQUAL', '')]), true);
  assert.equal(run([c('{!Record.Level__c}', 'EQUAL', '')]), false);
});

test('booleanFilter combines criteria, and no filter means AND', () => {
  const t = c('{!Record.Level__c}', 'EQUAL', 'High');
  const f = c('{!Record.Level__c}', 'EQUAL', 'Low');
  assert.equal(run([t, f], '1 AND 2'), false);
  assert.equal(run([t, f], '1 OR 2'), true);
  assert.equal(run([f, t, t], '1 AND (2 OR 3)'), false);
  assert.equal(run([t, f, t], '1 AND (2 OR 3)'), true);
  assert.equal(run([t, f]), false);
  assert.equal(evaluate(null, ctx), true);
});

test('what it cannot read is UNKNOWN, and a settled side still decides', () => {
  const t = c('{!Record.Level__c}', 'EQUAL', 'High');
  const f = c('{!Record.Level__c}', 'EQUAL', 'Low');
  const missing = c('{!Record.Absent__c}', 'EQUAL', 'x');
  assert.equal(run([missing]), UNKNOWN);
  assert.equal(run([c('{!$Permission.CustomPermission.Other}', 'EQUAL', 'true')]), UNKNOWN);
  assert.equal(run([c('{!$Label.Foo}', 'EQUAL', 'x')]), UNKNOWN);
  assert.equal(run([c('{!Record.Level__c}', 'EQUAL', 'high')]), UNKNOWN);
  assert.equal(run([c('{!Record.Level__c}', 'GT', 'A')]), UNKNOWN);
  assert.equal(run([t, c('{!Record.Level__c}', 'STARTSWITH', 'H')]), UNKNOWN);
  assert.equal(run([f, missing], '1 AND 2'), false);
  assert.equal(run([t, missing], '1 OR 2'), true);
  assert.equal(run([t, missing], '1 AND 2'), UNKNOWN);
  assert.equal(run([t, f], '1 AND 3'), UNKNOWN);
  assert.equal(run([t, f], '1 AND ('), UNKNOWN);
  assert.equal(run([t, f], '1 XOR 2'), UNKNOWN);
  assert.equal(run([t, t], '1 AND 2 &'), UNKNOWN);
  assert.equal(run([c('{!Record.Level__c}', 'CONTAINS', 'IG')]), UNKNOWN);
});

test('two strings that differ but parse to one number are UNKNOWN: a text field compares them as text', () => {
  const zip = { ...ctx, record: { Zip__c: '01234', Code__c: '16', Count__c: 5 } };
  const at = (field, op, right) => evaluate({ criteria: [c(`{!Record.${field}}`, op, right)] }, zip);
  assert.equal(at('Zip__c', 'EQUAL', '1234'), UNKNOWN);
  assert.equal(at('Zip__c', 'NE', '1234'), UNKNOWN);
  assert.equal(at('Code__c', 'EQUAL', '0x10'), UNKNOWN);
  assert.equal(at('Count__c', 'EQUAL', '5.0'), UNKNOWN);
  assert.equal(at('Zip__c', 'EQUAL', '01234'), true);
  assert.equal(at('Zip__c', 'EQUAL', '1235'), false);
  assert.equal(at('Count__c', 'EQUAL', '5'), true);
});

test('GT, GE, LT and LE refuse numeric-looking text from a field, which may compare as text', () => {
  const code = { ...ctx, record: { Code__c: '10', Count__c: 5 } };
  const at = (field, op, right) => evaluate({ criteria: [c(`{!Record.${field}}`, op, right)] }, code);
  assert.equal(at('Code__c', 'GT', '9'), UNKNOWN);
  assert.equal(at('Code__c', 'LE', '9'), UNKNOWN);
  assert.equal(at('Count__c', 'GT', '4'), true, 'a number compares with the rule\'s literal');
  assert.equal(evaluate({ criteria: [c('{!Record.Count__c}', 'LT', '{!Record.Code__c}')] }, code), UNKNOWN, 'text on the right too');
});

test('AND and OR mixed with no parentheses are UNKNOWN, as the precedence is not measured; parentheses settle it', () => {
  const t = c('{!Record.Level__c}', 'EQUAL', 'High');
  const f = c('{!Record.Level__c}', 'EQUAL', 'Low');
  assert.equal(run([t, f, t], '1 AND 2 OR 3'), UNKNOWN);
  assert.equal(run([f, f, t], '1 OR 2 AND 3'), UNKNOWN);
  assert.equal(run([f, t, t], '(1 AND 2) OR 3'), true);
  assert.equal(run([f, t, t], '1 AND (2 OR 3)'), false);
  assert.equal(run([t, t, f], '1 AND 2 AND 3'), false);
  assert.equal(run([f, f, t], '1 OR 2 OR 3'), true);
});

test('a malformed token or a missing left value is UNKNOWN, not a literal or null', () => {
  assert.equal(run([c('{!Record.Level__c} ', 'EQUAL', 'High')]), UNKNOWN);
  assert.equal(run([c(' {!Record.Level__c}', 'EQUAL', 'High')]), UNKNOWN);
  assert.equal(run([c('{!Record.Level__c}', 'EQUAL', '{!Record.Level__c} ')]), UNKNOWN);
  assert.equal(run([c(undefined, 'EQUAL', '')]), UNKNOWN);
  assert.equal(run([c(null, 'EQUAL', '')]), UNKNOWN);
  assert.equal(run([c('{!Record.Level__c}', 'EQUAL', 'High')]), true);
  assert.equal(run([c('{!Record.Note__c}', 'EQUAL', undefined)]), true, 'a blank right value is null');
});

test('a 15 and an 18 character Id of one record are equal, and two 15 character texts that differ only in case are UNKNOWN', () => {
  const at = (left, op, right) => evaluate({ criteria: [c('{!Record.Ref__c}', op, right)] }, { record: { Ref__c: left } });
  assert.equal(at('0015g00000AbCdE', 'EQUAL', '0015g00000AbCdEAAV'), true);
  assert.equal(at('0015g00000AbCdEAAV', 'EQUAL', '0015g00000AbCdE'), true);
  assert.equal(at('0015g00000AbCdE', 'NE', '0015g00000AbCdEAAV'), false);
  assert.equal(at('0015g00000AbCde', 'EQUAL', '0015g00000AbCdEAAV'), false, 'another record');
  assert.equal(at('0015g00000AbCdE', 'EQUAL', '0015g00000AbCdEAAA'), false, 'the last three characters are not of this Id');
  assert.equal(at('0015g00000AbCdE', 'EQUAL', '0015g00000AbCdF'), false);
  assert.equal(at('001e00000000000', 'EQUAL', '0001e0000000000'), false, 'both parse to one number, and are two records');
  // Two records, or one text code in two cases.
  for (const op of ['EQUAL', 'NE']) for (const [a, b] of [['0015g00000AbCdE', '0015g00000AbCde'], ['0015e0000000001', '0015E0000000001'], ['ABC123456789DEF', 'abc123456789def']]) assert.equal(at(a, op, b), UNKNOWN, `${a} ${op}`);
});

test('text that is not a pair of Ids keeps its own comparison', () => {
  const at = (left, right) => evaluate({ criteria: [c('{!Record.Ref__c}', 'EQUAL', right)] }, { record: { Ref__c: left } });
  assert.equal(at('Internationally', 'internationally'), UNKNOWN, '15 letters are a word');
  assert.equal(at('123456789012345', '123456789012345.0'), UNKNOWN, 'one side only has the shape of an Id');
  assert.equal(at('see 0015g00000AbCdE', 'see 0015g00000abcde'), UNKNOWN, 'a text that holds an Id');
  assert.equal(at('0015g00000AbCdEAAV', '0015g00000abcdeaav'), UNKNOWN, 'case rules of 18 characters are not measured');
});
