import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const IntelliClassMessageSchema = new Schema({
  room: { type: Schema.Types.ObjectId, ref: 'IntelliClassRoom', required: true, index: true },
  senderType: { type: String, enum: ['student','agent','system'], required: true },
  senderId: { type: String, default: '' }, senderName: { type: String, required: true },
  content: { type: String, required: true, maxlength: 12000 },
  agentRole: { type: String, enum: ['tutor','researcher','critic','examiner','', null], default: '' },
  citations: [{ page: Number, quote: String }], tokensUsed: { type: Number, default: 0 }, model: String,
  metadata: { type: Schema.Types.Mixed, default: {} }
}, { timestamps: true });
IntelliClassMessageSchema.index({ room: 1, createdAt: 1 });
export default model('IntelliClassMessage', IntelliClassMessageSchema);
