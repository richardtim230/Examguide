import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import crypto from "crypto";

const { Schema, model } = mongoose;

const DEFAULT_INSTITUTION_ID = new mongoose.Types.ObjectId(
  "6a4ce9b3c137e30eefaa5382"
);

const socialSchema = new Schema({
  facebook: { type: String, default: "" },
  twitter: { type: String, default: "" },
  instagram: { type: String, default: "" },
  tiktok: { type: String, default: "" },
  github: { type: String, default: "" },
  behance: { type: String, default: "" },
  pinterest: { type: String, default: "" },
  dribbble: { type: String, default: "" },
  website: { type: String, default: "" }
}, { _id: false });

const UserSchema = new Schema({
  fullname: { type: String, default: "" },

  username: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    index: true
  },

  email: {
    type: String,
    default: "",
    lowercase: true,
    trim: true,
    index: true
  },

  phone: { type: String, default: "" },

  // Academic information
  studentId: { type: String, default: "" },
  level: { type: String, default: "" },
  program: { type: String, default: "" },
  religion: { type: String, default: "" },

  password: { type: String, required: true },

  emailVerified: { type: Boolean, default: true },
  emailVerificationToken: { type: String },
  resetPasswordToken: { type: String },
  resetPasswordExpires: { type: Date },
  resetPasswordCode: { type: String },
  resetPasswordCodeExpires: { type: Date },

  profilePic: { type: String, default: "" },
  ninSlip: { type: String, default: "" },

  faceImage: { type: String, default: "" },
  faceDescriptor: { type: [Number], default: [] },
  faceDescriptorEncrypted: { type: String, default: "" },
  faceVerified: { type: Boolean, default: false },
  verificationScore: { type: Number, default: 0 },
  lastFaceVerification: { type: Date },
  lastFailedFaceVerification: { type: Date },
  lastLoginWithFace: { type: Date },
  faceVerificationAttempts: { type: Number, default: 0 },

  referralCode: {
    type: String,
    unique: true,
    sparse: true,
    index: true
  },

  referredBy: {
    type: Schema.Types.ObjectId,
    ref: "User",
    default: null,
    set: v => {
      if (v === "" || v === null || typeof v === "undefined") {
        return undefined;
      }

      if (
        typeof v === "string" &&
        /^[0-9a-fA-F]{24}$/.test(v)
      ) {
        return v;
      }

      return undefined;
    }
  },

  totalReferrals: { type: Number, default: 0 },

  referrals: [{
    type: Schema.Types.ObjectId,
    ref: "User"
  }],

  faculty: {
    type: Schema.Types.Mixed,
    ref: "Faculty",
    default: null
  },

  department: {
    type: Schema.Types.Mixed,
    ref: "Department",
    default: null
  },

  userType: {
    type: String,
    enum: ["student", "post_utme", "alumni", "staff", "guest"],
    default: "student",
    index: true
  },

  // Institution reference
  institution: {
    type: Schema.Types.ObjectId,
    ref: "Institution",
    default: DEFAULT_INSTITUTION_ID,
    index: true,
    set: v => {
      if (v === "" || v === null || typeof v === "undefined") {
        return DEFAULT_INSTITUTION_ID;
      }

      if (
        typeof v === "string" &&
        /^[0-9a-fA-F]{24}$/.test(v)
      ) {
        return v;
      }

      return v;
    }
  },

  role: {
    type: String,
    enum: [
      "student",
      "tutor",
      "blogger",
      "ambassador",
      "pending_ambassador",
      "publisher",
      "pending_publisher",
      "pending_blogger",
      "pending_marketer",
      "pending_both",
      "uploader",
      "pq-uploader",
      "admin",
      "superadmin",
      "department_admin",
      "codec"
    ],
    default: "student",
    index: true
  },

  active: { type: Boolean, default: true },

  status: {
    type: String,
    enum: ["pending", "approved", "active", "banned"],
    default: "pending"
  },

  approved: { type: Boolean, default: false },

  specialties: { type: [String], default: [] },
  about: { type: String, default: "" },
  achievements: { type: [String], default: [] },

  socials: {
    type: socialSchema,
    default: {}
  },

  social: {
    facebook: { type: String, default: "" },
    twitter: { type: String, default: "" },
    instagram: { type: String, default: "" },
    tiktok: { type: String, default: "" },
    github: { type: String, default: "" },
    behance: { type: String, default: "" },
    pinterest: { type: String, default: "" },
    dribbble: { type: String, default: "" }
  },

  bank: { type: String },
  accountName: { type: String },
  accountNumber: { type: String },
  idType: { type: String },

  creditPoints: { type: Number, default: 35 },

  // One-time New Year 2027 campaign award and email delivery tracking.
  newYearGift2027: {
    awardedAt: { type: Date, default: undefined },
    reference: { type: String, default: '' },
    emailStatus: { type: String, enum: ['pending', 'sent', 'failed'], default: undefined },
    emailError: { type: String, default: '' }
  },

  completedArticles: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: "Post"
  }],

  isPremium: { type: Boolean, default: false },

  assignedActivationKey: { type: String, default: "" },

  activationKeyStatus: {
    type: String,
    enum: ["pending", "redeemed", "expired"],
    default: "pending"
  },

  location: { type: String, default: "" },

  verification: {
    idDocument: { type: String, default: "" },
    proofOfAddress: { type: String, default: "" },
    status: { type: String, default: "pending" }
  },

  dailyTasks: [{
    date: String,
    done: [String]
  }],

  verified: { type: Boolean, default: false },

  offers: [{
    type: Schema.Types.ObjectId,
    ref: "Offer"
  }],

  wishlist: [{
    type: Schema.Types.ObjectId,
    ref: "Listing"
  }],

  points: { type: Number, default: 0 },

  address: { type: String, default: "" },
  zip: { type: String, default: "" },
  bio: { type: String, default: "" },

  rewardHistory: [{
    key: String,
    type: { type: String },
    title: String,
    points: Number,
    date: { type: Date, default: Date.now },
    by: String,
    referenceId: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    status: { type: String, enum: ["pending", "credited", "cancelled"], default: "credited" }
  }],

  lastLoginAt: { type: Date },

  meta: {
    type: Schema.Types.Mixed,
    default: {}
  },

  students: [{
    type: Schema.Types.ObjectId,
    ref: "User"
  }],

  courses: [{
    _id: {
      type: Schema.Types.ObjectId,
      required: true
    },
    title: { type: String, default: "" },
    code: { type: String, default: "" },
    description: { type: String, default: "" },
    level: { type: String, default: "" },

    students: [{
      type: Schema.Types.ObjectId,
      ref: "User"
    }],

    questions: [Schema.Types.ObjectId],

    resources: [{
      _id: {
        type: Schema.Types.ObjectId,
        default: () => new mongoose.Types.ObjectId()
      },
      name: { type: String, default: "" },
      label: { type: String, default: "" },
      mimeType: { type: String, default: "" },
      size: { type: Number, default: 0 },
      url: { type: String, default: "" },

      storageType: {
        type: String,
        enum: ["gridfs", "cloudinary", "local", "other"],
        default: "gridfs"
      },

      publicId: { type: String, default: null },
      fileId: { type: String, default: null },
      uploadedAt: { type: Date, default: Date.now }
    }],

    createdAt: { type: Date, default: Date.now }
  }],

  questions: [{
    _id: Schema.Types.ObjectId,
    course: Schema.Types.ObjectId,
    question: String,
    type: String,

    options: [{
      text: { type: String, default: "" },
      image: { type: String, default: "" }
    }],

    answer: String,
    createdAt: { type: Date, default: Date.now }
  }],

  exams: [{
    _id: Schema.Types.ObjectId,
    course: Schema.Types.ObjectId,
    title: String,
    startDate: Date,
    endDate: Date,
    duration: Number,
    levels: [String],
    students: [Schema.Types.ObjectId],
    questions: [Schema.Types.ObjectId],
    status: String,
    createdAt: { type: Date, default: Date.now }
  }],

  results: [{
    _id: Schema.Types.ObjectId,
    student: Schema.Types.ObjectId,
    exam: Schema.Types.ObjectId,
    score: Number,
    grade: String,
    submittedAt: Date,
    duration: Number,
    status: String
  }],

  dailyTaskPool: {
    date: String,

    tasks: [{
      _id: String,
      title: String,
      description: String,
      activityType: String,
      status: String,
      points: Number,
      priority: Number,
      createdAt: Date,
      image: String,
      meta: mongoose.Schema.Types.Mixed
    }]
  },

  totalSubmissions: { type: Number, default: 0 },
  averageScore: { type: Number, default: 0 }

}, { timestamps: true });

UserSchema.virtual("isTutor").get(function () {
  return this.role === "tutor";
});

UserSchema.virtual("isAdmin").get(function () {
  return ["admin", "superadmin"].includes(this.role);
});

UserSchema.pre("save", function (next) {
  if (!this.referralCode) {
    this.referralCode =
      `EG${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  }

  next();
});

UserSchema.methods.toJSON = function () {
  const obj = this.toObject({ virtuals: true });

  delete obj.password;
  delete obj.emailVerificationToken;
  delete obj.resetPasswordToken;
  delete obj.resetPasswordExpires;
  delete obj.resetPasswordCode;
  delete obj.resetPasswordCodeExpires;
  delete obj.__v;

  return obj;
};

UserSchema.methods.comparePassword = function (candidate) {
  return new Promise((resolve, reject) => {
    bcrypt.compare(candidate, this.password, (err, isMatch) => {
      if (err) return reject(err);
      resolve(isMatch);
    });
  });
};

UserSchema.methods.generateEmailVerificationToken = function () {
  const token = crypto.randomBytes(24).toString("hex");
  this.emailVerificationToken = token;
  return token;
};

UserSchema.virtual("socialMerged").get(function () {
  const hasSocials =
    this.socials && Object.keys(this.socials || {}).length > 0;

  if (hasSocials) return this.socials;

  return this.social || {};
});

UserSchema.index(
  { username: 1 },
  { unique: true, background: true }
);

UserSchema.index(
  { email: 1 },
  { background: true }
);

UserSchema.index(
  { referralCode: 1 },
  { unique: true, sparse: true }
);

// One bank account may be linked to only one ExamCompass account.
UserSchema.index(
  { "meta.accountVerification.bank.accountHash": 1 },
  { unique: true, sparse: true, name: "unique_verified_bank_account_hash" }
);

export default mongoose.models.User || model("User", UserSchema);
