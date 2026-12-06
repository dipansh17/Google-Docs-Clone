import Document from "../schema/documentSchema.js";

export const getDocument = async (id) => {
  if (!id) return null;
  return await Document.findOneAndUpdate(
    { _id: id },
    { $setOnInsert: { _id: id, data: { ops: [] } } },
    { upsert: true, new: true }
  );
};

export const updateDocument = async (id, data) => {
  if (!id) return null;
  return await Document.findByIdAndUpdate(
    id,
    { data },
    { new: true }
  );
};
