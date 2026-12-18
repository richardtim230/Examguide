import mongoose from 'mongoose';
import '../models/User.js';
import dotenv from 'dotenv';
dotenv.config();
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
await mongoose.connect(process.env.MONGODB_URI);
const collection = mongoose.connection.collection('users');
await collection.createIndex(
  { 'meta.accountVerification.bank.accountHash': 1 },
  { unique: true, sparse: true, name: 'unique_verified_bank_account_hash' }
);
console.log('Verified-bank-account uniqueness index is ready.');
await mongoose.disconnect();
