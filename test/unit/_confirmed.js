// For suites about something else: act as if every dangerous action was just confirmed. The rules themselves are tested in
// hardening_round3.test.js. Load it before src/app.
require('../../src/services/confirmService').missing = () => false;
