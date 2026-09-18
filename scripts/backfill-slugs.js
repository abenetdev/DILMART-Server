/**
 * backfill-slugs.js
 *
 * One-time migration: generates public URL slugs for every product that
 * does not already have one.
 *
 * Run from the server directory:
 *   node scripts/backfill-slugs.js
 *
 * Safe to re-run: products with an existing slug are never touched.
 * Uses the same generateUniqueSlug() helper used by the Product model
 * so the output is always consistent with future products.
 */

require("dotenv").config();
const mongoose = require("mongoose");

// Import model AND the slug helper from the same file
const Product = require("../models/Product");
const { generateUniqueSlug } = require("../models/Product");

async function run() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("❌  MONGODB_URI is not set in .env");
    process.exit(1);
  }

  await mongoose.connect(uri);
  console.log("✅  Connected to MongoDB\n");

  // Only fetch products that still need a slug
  const products = await Product.find({
    $or: [{ slug: { $exists: false } }, { slug: null }, { slug: "" }],
  })
    .select("_id name title slug")
    .lean();

  console.log(`Found ${products.length} product(s) without a slug.\n`);

  if (products.length === 0) {
    console.log("Nothing to do — all products already have slugs.");
    await mongoose.disconnect();
    return;
  }

  let success = 0;
  let failed  = 0;

  for (const p of products) {
    const sourceName = p.name || p.title || "";
    try {
      const slug = await generateUniqueSlug(sourceName, p._id);

      // Use updateOne to bypass the pre-save hook (which also generates the
      // slug) — this avoids a second DB read cycle per product during bulk ops.
      await Product.updateOne({ _id: p._id }, { $set: { slug } });

      console.log(`  ✓  ${p._id}  →  "${slug}"  (from: "${sourceName}")`);
      success++;
    } catch (err) {
      console.error(`  ✗  ${p._id}  — ERROR: ${err.message}`);
      failed++;
    }
  }

  console.log(`\n─────────────────────────────────────`);
  console.log(`Done.  ✓ ${success} updated   ✗ ${failed} failed`);
  console.log(`─────────────────────────────────────\n`);

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
