import { Schema, model } from 'mongoose';

const counterSchema = new Schema(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0 },
  },
  { collection: 'counters', versionKey: false },
);

export const Counter = model('Counter', counterSchema);

/**
 * Hands out the next sequence number for a key. The $inc runs inside a single
 * findOneAndUpdate, so two concurrent callers can never receive the same number.
 */
export async function nextSeq(key: string): Promise<number> {
  const doc = await Counter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();
  return doc?.seq ?? 1;
}

export async function peekSeq(key: string): Promise<number> {
  const doc = await Counter.findById(key).lean();
  return doc?.seq ?? 0;
}
