import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";
import RCCG_User from "../models/RCCG_User.js";
import Faculty from "../models/Faculty.js";
import Department from "../models/Department.js";

const JWT_SECRET = process.env.JWT_SECRET || "please_set_a_strong_secret";

function referenceId(value) {
  if (!value) return null;
  if (typeof value === "object") return value._id || value.id || null;
  return value;
}

function isObjectId(value) {
  return value && mongoose.Types.ObjectId.isValid(String(value));
}

function readableReference(value, document) {
  if (document) return { _id: document._id, name: document.name };
  if (value && typeof value === "object") {
    return value.name ? value : (value._id || value.id || null);
  }
  // Preserve a stored name, but never mistake an ObjectId for a name.
  if (typeof value === "string" && !/^[a-f0-9]{24}$/i.test(value.trim())) {
    return value;
  }
  return value || null;
}

async function resolveAcademicDetails(user) {
  if (!user) return user;

  const facultyValue = user.faculty;
  const departmentValue = user.department;
  const facultyId = referenceId(facultyValue);
  const departmentId = referenceId(departmentValue);

  const facultyPromise = isObjectId(facultyId)
    ? Faculty.findById(facultyId).select("name").lean()
    : Promise.resolve(null);
  const departmentPromise = isObjectId(departmentId)
    ? Department.findById(departmentId).select("name faculty").lean()
    : Promise.resolve(null);

  let [faculty, department] = await Promise.all([
    facultyPromise,
    departmentPromise
  ]);

  // A department knows its faculty, so use that relationship if the user's
  // faculty field is absent or no longer resolves.
  if (!faculty && department?.faculty) {
    faculty = await Faculty.findById(department.faculty)
      .select("name")
      .lean();
  }

  return {
    ...user,
    faculty: readableReference(facultyValue, faculty),
    department: readableReference(departmentValue, department)
  };
}

export default async function authMiddleware(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const cookieToken = req.cookies?.token || "";
    let token = null;

    if (authHeader.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    } else if (cookieToken) {
      token = cookieToken;
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
        code: "NO_TOKEN"
      });
    }

    let payload;
    try {
      payload = jwt.verify(token, JWT_SECRET);
    } catch (err) {
      console.error("JWT verification failed:", err.message);
      return res.status(401).json({
        success: false,
        message: "Invalid or expired token",
        code: "INVALID_TOKEN"
      });
    }

    const userId = payload.id || payload.sub;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Invalid authentication token",
        code: "INVALID_PAYLOAD"
      });
    }

    let user = await RCCG_User.findById(userId)
      .select("-password -resetPasswordCode -verificationCode")
      .lean();
    let userSource = "rccg";

    if (!user) {
      user = await User.findById(userId)
        .select("-password -resetPasswordToken -emailVerificationToken")
        .lean();
      userSource = "standard";

      if (user) {
        user = await resolveAcademicDetails(user);
      }
    }

    if (!user) {
      console.error("Authenticated user not found:", userId);
      return res.status(401).json({
        success: false,
        message: "User account not found",
        code: "USER_NOT_FOUND"
      });
    }

    if (user.deletedAt) {
      return res.status(401).json({
        success: false,
        message: "This account has been deleted",
        code: "ACCOUNT_DELETED"
      });
    }

    if (user.isActive === false) {
      return res.status(401).json({
        success: false,
        message: "This account is inactive",
        code: "ACCOUNT_INACTIVE"
      });
    }

    req.user = user;
    req.userSource = userSource;
    req.auth = payload;
    next();
  } catch (err) {
    console.error("Auth middleware error:", err);
    return res.status(500).json({
      success: false,
      message: "Authentication error"
    });
  }
}
