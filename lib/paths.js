'use strict';
// Where the shop keeps its changing data. By default: data/, uploads/ and private/ inside
// the site folder. On a host with a mounted disk (Render, a VPS volume), set STORAGE_DIR
// to the disk's path and all three live there, so nothing is lost on redeploy.
require('./env');
const path = require('path');

const SITE = path.join(__dirname, '..');
const STORAGE = process.env.STORAGE_DIR ? path.resolve(process.env.STORAGE_DIR) : SITE;

module.exports = {
  SITE,
  STORAGE,
  DATA: path.join(STORAGE, 'data'),
  COVERS: path.join(STORAGE, 'uploads', 'covers'),
  PREVIEWS: path.join(STORAGE, 'uploads', 'previews'),
  FILES: path.join(STORAGE, 'private', 'files')
};
