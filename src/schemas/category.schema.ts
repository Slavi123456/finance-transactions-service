import { z } from "zod";

const categoryNameMaxLen = 50;

export const categorySchema = z.object({ name: z.string().trim().min(1).max(categoryNameMaxLen) });
export type CategoryInput = z.infer<typeof categorySchema>;
