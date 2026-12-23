import { z } from "zod";
import { routeForStorage } from "./routes";
import { COMMENT_MAX } from "./types";

/** What the card's send action accepts. Its own file so that zod is never followed from the card into the browser (tests/perf/client-components-zod-free.test.ts). */
export const feedbackCardInputSchema = z.object({
  rating: z.number().int().min(1).max(5),
  // A browser counts a line break as one character; normalise before counting so the box and the server agree.
  comment: z
    .string()
    .transform((v) => v.replace(/\r\n?/g, "\n"))
    .pipe(z.string().max(COMMENT_MAX))
    .transform((v) => v.trim() || null),
  route: z.string().transform(routeForStorage),
  device: z.enum(["phone", "computer"]),
});
