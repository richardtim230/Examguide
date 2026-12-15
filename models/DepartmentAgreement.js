import mongoose from "mongoose";

const DepartmentAgreementSchema = new mongoose.Schema({
  department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", required: true, index: true },
  administrator: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  version: { type: String, required: true },
  fullLegalName: { type: String, required: true, trim: true, maxlength: 180 },
  reference: { type: String, required: true, unique: true, index: true },
  acceptedAt: { type: Date, required: true },
  agreementSnapshot: { type: String, required: true },
  agreementHash: { type: String, required: true }
}, { timestamps: true });
DepartmentAgreementSchema.index({ department: 1, administrator: 1, version: 1 }, { unique: true });
export default mongoose.models.DepartmentAgreement || mongoose.model("DepartmentAgreement", DepartmentAgreementSchema);
