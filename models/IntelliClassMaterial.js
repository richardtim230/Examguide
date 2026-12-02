import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const IntelliClassMaterialSchema = new Schema({
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  room: { type: Schema.Types.ObjectId, ref: 'IntelliClassRoom', required: true, index: true },
  originalName: { type: String, required: true }, mimeType: String, size: Number,
  extractedText: { type: String, required: true },
  chunks: [{ page: Number, text: String }],
  processingStatus: { type: String, enum: ['ready','failed'], default: 'ready' }
}, { timestamps: true });
IntelliClassMaterialSchema.index({ room:  1, createdAt: -1 });
export default model('IntelliClassMaterial', IntelliClassMaterialSchema);
