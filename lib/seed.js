'use strict';
// First run only: adds the four sample products shown on the reference design
// so the storefront is not empty. Edit or delete them in the admin dashboard.
const fs = require('fs');
const path = require('path');
const db = require('./db');

const SAMPLES = [
  { slug: 'the-sleepy-acorn', title: 'The Sleepy Acorn', category: 'audiobook', price: 699, badge: 'Popular!', cover: 'sleepy-acorn.jpg',
    shortDescription: 'A cozy bedtime tale about a little bear and his favourite acorn.',
    description: 'Snuggle up with Bramble the bear as he searches the moonlit forest for the perfect place to tuck in his sleepy acorn. A gentle, softly narrated story made for winding down at bedtime.',
    details: 'Narrated audiobook · MP3', ageRange: '2-6' },
  { slug: 'woodland-wonders', title: 'Woodland Wonders', category: 'coloring', price: 499, badge: '', cover: 'woodland-wonders.jpg',
    shortDescription: 'Printable coloring pages full of forest friends.',
    description: 'Squirrels, foxes, mushrooms and falling leaves. A printable PDF of woodland coloring pages with bold, simple outlines that little hands can color.',
    details: 'Printable PDF', ageRange: '3-8' },
  { slug: 'pips-leaf-trip', title: "Pip's Leaf Trip", category: 'ebook', price: 599, badge: 'New!', cover: 'pips-leaf-trip.jpg',
    shortDescription: 'An illustrated adventure with Pip the little sprout.',
    description: 'Pip the sprout sets off on a leafy adventure through the garden and makes new friends along the way. A fully illustrated eBook for tablets, phones and computers.',
    details: 'Illustrated eBook · PDF', ageRange: '3-7' },
  { slug: 'starter-pack', title: 'Starter Pack', category: 'bundle', price: 1299, badge: '', cover: 'starter-pack.jpg',
    shortDescription: 'One audiobook, one eBook and one coloring book.',
    description: 'The perfect first bundle: The Sleepy Acorn audiobook, Pip\'s Leaf Trip eBook and Woodland Wonders coloring book, together for less.',
    details: 'Bundle · 3 items', ageRange: '2-8', bundle: ['the-sleepy-acorn', 'woodland-wonders', 'pips-leaf-trip'] }
];

// One-time updates for stores created by an earlier version.
function migrate() {
  const data = db.data;
  if (data.meta.v2) return;
  if (!data.settings) data.settings = { comingSoon: ['audiobook', 'ebook'] };
  const starter = data.products.find(p => p.slug === 'starter-pack' && p.category === 'bundle');
  if (starter && starter.newMemberGift === undefined) starter.newMemberGift = true;
  data.meta.v2 = true;
  db.saveNow();
}

function run() {
  const data = db.data;
  if (data.meta.seeded) return migrate();
  const coverDir = require('./paths').COVERS;
  fs.mkdirSync(coverDir, { recursive: true });
  const now = new Date().toISOString();
  const bySlug = {};
  for (const s of SAMPLES) {
    const src = path.join(__dirname, '..', 'seed', 'covers', s.cover);
    let cover = null;
    if (fs.existsSync(src)) {
      cover = 'sample-' + s.cover;
      fs.copyFileSync(src, path.join(coverDir, cover));
    }
    const p = {
      id: db.id('prd'), slug: s.slug, title: s.title, category: s.category, price: s.price,
      compareAtPrice: 0, badge: s.badge, shortDescription: s.shortDescription, description: s.description,
      details: s.details, ageRange: s.ageRange, cover, preview: null, files: [], bundleItems: [],
      featured: true, active: true, sortOrder: SAMPLES.indexOf(s), createdAt: now, updatedAt: now
    };
    bySlug[s.slug] = p;
    data.products.push(p);
  }
  for (const s of SAMPLES) if (s.bundle) bySlug[s.slug].bundleItems = s.bundle.map(sl => bySlug[sl].id);
  bySlug['starter-pack'].newMemberGift = true;
  data.meta.seeded = true;
  db.saveNow();
  migrate();
}

module.exports = { run };
