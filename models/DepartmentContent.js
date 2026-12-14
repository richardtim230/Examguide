import mongoose from "mongoose";

const DepartmentContentSchema = new mongoose.Schema({
  departmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Department", required: true, index: true },
  type: { type: String, enum: ["note", "resource", "video", "audio", "image", "past_question", "link"], required: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 220 },
  description: { type: String, default: "", maxlength: 12000 },
  courseCode: { type: String, default: "", trim: true, index: true },
  courseId: { type: mongoose.Schema.Types.ObjectId, ref: "Course", default: null, index: true },
  topic: { type: String, default: "", trim: true },
  level: { type: String, default: "", trim: true },
  semester: { type: String, default: "", trim: true },
  academicYear: { type: String, default: "", trim: true },
  url: { type: String, default: "" },
  fileUrl: { type: String, default: "" },
  fileName: { type: String, default: "" },
  fileMime: { type: String, default: "" },
  fileSize: { type: Number, default: 0 },
  mediaType: { type: String, enum: ["link", "document", "image", "audio", "video"], default: "link" },
  externalId: { type: mongoose.Schema.Types.ObjectId, default: null },
  externalModel: { type: String, enum: ["", "ExamSet", "Resource", "LectureNote", "PastQuestion"], default: "" },
  published: { type: Boolean, default: false, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" }
}, { timestamps: true });

DepartmentContentSchema.index({ departmentId:  1, type: 1, published: 1, createdAt: -1 });
export default mongoose.models.DepartmentContent || mongoose.model("DepartmentContent", DepartmentContentSchema);
