'use strict';

// A live verify test's timeout: each validate may wait VALIDATE.minutes, plus 2 min for its copy, connect and report.
// Not in helpers.js, whose load queries the org when SF_TESTER_ORG and SF_TESTER_USER are set.
const { VALIDATE } = require('../src/cascade-log');

module.exports = { liveTimeout: (validates) => validates * (VALIDATE.minutes + 2) * 60_000 };
