'use strict';

const { app } = require('electron');
const { bindTestProfile } = require('./electron_test_profile.cjs');

try {
  bindTestProfile(app);
  require('../electron/main.cjs');
} catch (error) {
  console.error(error);
  app.exit(1);
}
