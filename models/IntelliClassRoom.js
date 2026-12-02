import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const IntelliClassRoomSchema = new Schema({
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 180 },
  status: { type: String, enum: ['active','archived'], default: 'active' },
  materials: [{ type: Schema.Types.ObjectId, ref: 'IntelliClassMaterial' }],
  lastMessageAt: { type: Date, default: Date.now, index: true },
  settings: { model: { type: String, default: process.env.INTELLICLASS_GEMINI_MODEL || 'gemini-2.5-flash' }, maxAgentTurns: { type: Number, default: 3 } }
}, { timestamps: true });
IntelliClassRoomSchema.index({ owner: 1, updatedAt: -1 });
export default model('IntelliClassRoom', IntelliClassRoomSchema);
