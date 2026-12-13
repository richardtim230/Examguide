import mongoose from "mongoose";

const FacultySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  institution: { type: mongoose.Schema.Types.ObjectId, ref: "Institution", default: null, index: true }
}, { timestamps: true });

// Faculty names are unique within an institution, not globally.
FacultySchema.index({ institution: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 }, partialFilterExpression: { institution: { $type: "objectId" } } });
export default mongoose.models.Faculty || mongoose.model("Faculty", FacultySchema);
