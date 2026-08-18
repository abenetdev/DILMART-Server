/**
 * seedCategories.js
 * Migrates the existing hard-coded categories into the Category collection.
 * Safe to run multiple times — uses upsert on slug.
 *
 * Usage:  node server/scripts/seedCategories.js
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const mongoose = require("mongoose");
const Category = require("../models/Category");

const SEED_CATEGORIES = [
  { name: "Mobile & Accessories",        slug: "mobile-accessories",  color: "#eff6ff", displayOrder: 1,  isFeatured: true  },
  { name: "Computers & Laptops",         slug: "computers-laptops",   color: "#eef2ff", displayOrder: 2,  isFeatured: true  },
  { name: "Audio & Entertainment",       slug: "audio-entertainment", color: "#f5f3ff", displayOrder: 3,  isFeatured: true  },
  { name: "Smart Devices & Wearables",   slug: "smart-devices",       color: "#fdf2f8", displayOrder: 4,  isFeatured: true  },
  { name: "Gaming & Accessories",        slug: "gaming",              color: "#fff1f2", displayOrder: 5,  isFeatured: true  },
  { name: "Networking & Internet",       slug: "networking",          color: "#f0fdf4", displayOrder: 6,  isFeatured: true  },
  { name: "TV & Home Entertainment",     slug: "tv-entertainment",    color: "#fefce8", displayOrder: 7,  isFeatured: true  },
  { name: "Power & Electrical",          slug: "power-electrical",    color: "#f8fafc", displayOrder: 8,  isFeatured: true  },
  { name: "Cameras & Photography",       slug: "cameras",             color: "#fff7ed", displayOrder: 9,  isFeatured: true  },
  { name: "Printers & Office Equipment", slug: "printers",            color: "#f0f9ff", displayOrder: 10, isFeatured: false },
  { name: "Storage Devices",             slug: "storage",             color: "#f0fdf4", displayOrder: 11, isFeatured: false },
  { name: "Computer Components",         slug: "components",          color: "#fafaf9", displayOrder: 12, isFeatured: false },
  { name: "Electronic Accessories",      slug: "accessories",         color: "#f9fafb", displayOrder: 13, isFeatured: false },
  { name: "Other Electronics",           slug: "other",               color: "#f9fafb", displayOrder: 14, isFeatured: false },
];

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  console.log("Connected to MongoDB");

  let created = 0;
  let skipped = 0;

  for (const cat of SEED_CATEGORIES) {
    const result = await Category.findOneAndUpdate(
      { slug: cat.slug },
      {
        $setOnInsert: {
          name:         cat.name,
          slug:         cat.slug,
          color:        cat.color,
          displayOrder: cat.displayOrder,
          isFeatured:   cat.isFeatured,
          isActive:     true,
        },
      },
      { upsert: true, new: false }
    );
    if (!result) {
      created++;
      console.log(`  ✓ Created: ${cat.name}`);
    } else {
      skipped++;
      console.log(`  — Exists:  ${cat.name}`);
    }
  }

  console.log(`\nDone. Created: ${created}, Already existed: ${skipped}`);
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
