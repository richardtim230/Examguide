import dotenv from "dotenv";
import mongoose from "mongoose";
import Department from "../models/Department.js";

dotenv.config();
const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) throw new Error("Set MONGODB_URI (or MONGO_URI) before running this migration.");
const slugify = value => String(value || "").toLowerCase().normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 55).replace(/-+$/g, "");

await mongoose.connect(uri);
try {
  const departments = await Department.find({}).select("_id name slug").lean();
  const used = new Set();
  for (const department of departments) {
    const base = slugify(department.name) || `department-${String(department._id).slice(-6)}`;
    let slug = base;
    let suffix = 2;
    while (used.has(slug)) slug = `${base.slice(0, 63 - String(suffix).length - 1)}-${suffix++}`;
    used.add(slug);
    if (department.slug !== slug) await Department.updateOne({ _id: department._id }, { $set: { slug } });
  }
  console.log(`Department portal migration complete: ${departments.length} department(s) updated.`);
} finally {
  await mongoose.disconnect();
}
