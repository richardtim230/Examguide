import mongoose from "mongoose";

const DepartmentStaffSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  role: { type: String, enum: ["department_admin", "lecturer", "editor"], required: true },
  addedAt: { type: Date, default: Date.now }
}, { _id: false });

const DepartmentAnnouncementSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 180 },
  body: { type: String, required: true, maxlength: 12000 },
  pinned: { type: Boolean, default: false },
  published: { type: Boolean, default: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

const DepartmentExecutiveSchema = new mongoose.Schema({
  name: { type: String, trim: true, maxlength: 120, default: "" },
  position: { type: String, trim: true, maxlength: 120, default: "" },
  email: { type: String, trim: true, lowercase: true, maxlength: 180, default: "" },
  phone: { type: String, trim: true, maxlength: 50, default: "" },
  photo: { type: String, trim: true, maxlength: 1000, default: "" },
  linkedin: { type: String, trim: true, maxlength: 500, default: "" },
  instagram: { type: String, trim: true, maxlength: 500, default: "" },
  facebook: { type: String, trim: true, maxlength: 500, default: "" },
  twitter: { type: String, trim: true, maxlength: 500, default: "" },
  tiktok: { type: String, trim: true, maxlength: 500, default: "" },
  website: { type: String, trim: true, maxlength: 500, default: "" },
  detail: { type: String, trim: true, maxlength: 180, default: "" },
  about: { type: String, trim: true, maxlength: 3000, default: "" }
}, { _id: false });

const DepartmentSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  slug: { type: String, trim: true, lowercase: true, index: true },
  faculty: { type: mongoose.Schema.Types.ObjectId, ref: "Faculty", required: true },
  institution: { type: mongoose.Schema.Types.ObjectId, ref: "Institution", default: null, index: true },
  backgroundImage: { type: String, default: "" },
  subtitle: { type: String, default: "" },
  courses: { type: [String], default: [] },
  executives: { type: [DepartmentExecutiveSchema], default: [] },
  description: { type: String, default: "" },
  welcomeMessage: { type: String, default: "" },
  logo: { type: String, default: "" },
  accentColor: { type: String, default: "#5145e5" },
  contactEmail: { type: String, default: "" },
  contactPhone: { type: String, default: "" },
  website: { type: String, default: "" },
  socialLinks: {
    instagram: { type: String, trim: true, maxlength: 500, default: "" },
    facebook: { type: String, trim: true, maxlength: 500, default: "" },
    x: { type: String, trim: true, maxlength: 500, default: "" },
    linkedin: { type: String, trim: true, maxlength: 500, default: "" },
    tiktok: { type: String, trim: true, maxlength: 500, default: "" },
    youtube: { type: String, trim: true, maxlength: 500, default: "" },
    telegram: { type: String, trim: true, maxlength: 500, default: "" },
    whatsapp: { type: String, trim: true, maxlength: 500, default: "" }
  },
  published: { type: Boolean, default: true, index: true },
  // Platform-level account state is independent of public website publishing.
  accountStatus: { type: String, enum: ["active", "suspended"], default: "active", index: true },
  accountStatusReason: { type: String, default: "" },
  accountStatusChangedAt: { type: Date, default: null },
  accountStatusChangedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  // One-time department activation fee; legacy departments default to unpaid.
  activationFeePaid: { type: Boolean, default: false, index: true },
  activationFeeAmountNaira: { type: Number, default: 10000 },
  activationFeePaymentReference: { type: String, default: "", index: true },
  activationFeePaymentStatus: { type: String, enum: ["unpaid", "pending", "failed", "paid"], default: "unpaid" },
  activationFeeAuthorizationUrl: { type: String, default: "" },
  activationFeePaidAt: { type: Date, default: null },
  activationFeePaidBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  activationFeeWaived: { type: Boolean, default: false, index: true },
  activationFeeWaiverReason: { type: String, default: "" },
  activationFeeWaivedAt: { type: Date, default: null },
  activationFeeWaivedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  staff: { type: [DepartmentStaffSchema], default: [] },
  pendingStaffInvitations: [{
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: ["department_admin", "lecturer", "editor"], required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    globalAdminBypass: { type: Boolean, default: false }
  }],
  pendingAdminInvitation: {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    tokenHash: { type: String, default: "" },
    expiresAt: { type: Date, default: null },
    requestedAt: { type: Date, default: null }
  },
  announcements: { type: [DepartmentAnnouncementSchema], default: [] }
}, { timestamps: true });

DepartmentSchema.pre("validate", function(next) {
  if (!this.slug && this.name) {
    this.slug = this.name.toLowerCase().normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "").slice(0, 63).replace(/-+$/g, "");
  }
  next();
});

DepartmentSchema.index({ slug: 1 }, { unique: true, sparse: true });
export default mongoose.models.Department || mongoose.model("Department", DepartmentSchema);
