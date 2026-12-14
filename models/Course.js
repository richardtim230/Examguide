/**
 * Course model
 * Fields chosen to match the Course/Subjects page (title, description, level, faculty, department, image, booksCount, meta, rewardPoints, etc.)
 */
import mongoose from "mongoose";

const { Schema } = mongoose;

const TopicResourceSchema = new Schema({
  title: { type: String, trim: true, maxlength: 220, default: "" },
  type: { type: String, trim: true, maxlength: 40, default: "link" },
  url: { type: String, default: "" },
  description: { type: String, maxlength: 2000, default: "" },
  contentId: { type: Schema.Types.ObjectId, default: null },
  fileUrl: { type: String, default: "" },
  fileName: { type: String, default: "" },
  fileMime: { type: String, default: "" },
  fileSize: { type: Number, default: 0 },
  mediaType: { type: String, enum: ["link", "document", "image", "audio", "video"], default: "link" }
}, { _id: true });
const CourseTopicSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 220 },
  order: { type: Number, default: 1 },
  duration: { type: String, maxlength: 100, default: "" },
  description: { type: String, maxlength: 5000, default: "" },
  content: { type: String, maxlength: 50000, default: "" },
  objectives: [{ type: String, maxlength: 500 }],
  resources: { type: [TopicResourceSchema], default: [] }
}, { _id: true });

const CourseSchema = new Schema({
  title: { type: String, required: true, trim: true, index: true },
  courseCode: { type: String, trim: true, uppercase: true, default: "", index: true },
  creditUnits: { type: Number, min: 0, max: 12, default: 0 },
  topics: { type: [CourseTopicSchema], default: [] },
  slug: { type: String, trim: true, index: true },
  description: { type: String, default: "" },
  level: { type: String, default: "" }, // e.g. "100 Level", "200 Level"
  faculty: { type: String, default: "" },
  department: { type: String, default: "" },
  departmentId: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  semester: { type: String, default: "" },
  academicYear: { type: String, default: "" },
  booksCount: { type: Number, default: 0 },
  imageUrl: { type: String, default: "" },
  cover: {
    url: { type: String, default: "" },
    alt: { type: String, default: "" }
  },
  rewardPoints: { type: Number, default: 0 },
  minimumReadTime: { type: Number, default: 60 }, // seconds
  published: { type: Boolean, default: true },
  visibility: { type: String, enum: ["public", "campus", "department"], default: "public" },
  resourceType: { type: String, default: "course" },
  tags: [{ type: String }],
  meta: { type: Schema.Types.Mixed, default: {} },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: false }
}, {
  timestamps: true
});

// Optional: add text index for search
CourseSchema.index({ title: "text", description: "text", tags: "text" });
CourseSchema.index({ departmentId: 1, courseCode: 1, level: 1, semester: 1, academicYear: 1 });

const Course = mongoose.models.Course || mongoose.model("Course", CourseSchema);
export default Course;
