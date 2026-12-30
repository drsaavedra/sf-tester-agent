'use strict';

// failed-routes.js <replay.xml>: the --only pattern of the routes a replay report says failed or errored, or nothing.
const fs = require('node:fs');
const { unxml } = require('../../src/xml');

// A route's id holds an @; the report's other cases (a cleanup, the replay itself) are no route.
const failedRoutes = (xml) => [...xml.matchAll(/<testcase [^>]*? name="([^"]*)"[^>]*>(.*?)<\/testcase>/gs)]
  .filter(([, name, body]) => /<(failure|error) /.test(body) && /^[\w~-]+@[\w~-]+$/.test(unxml(name))).map(([, name]) => unxml(name));

if (require.main === module) {
  const file = process.argv[2];
  const ids = fs.existsSync(file) ? failedRoutes(fs.readFileSync(file, 'utf8')) : [];
  if (ids.length) console.log(`^(${ids.join('|')})$`);
}

module.exports = { failedRoutes };
