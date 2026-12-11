// The examples commands: the notebooks shipped with the app, the tutorial's lessons first, then the examples, listed
// and copied into the workspace (Home's Tutorial and Examples). The shipped files are only ever read.
import { z } from "zod";

import { defineCommand } from "./define.js";

/** The name examples.copy takes for every lesson of the tutorial at once. */
export const tutorialName = "tutorial";

/** How far this workspace went in one lesson: its copy at tutorial/<lesson>.nimbo.ts opened or run in ("started"), every
 * code cell of the lesson run there at least once, whatever the run ended with ("done"). */
export const LessonProgress = z
  .object({
    state: z.enum(["new", "started", "done"]),
    /** The lesson's code cells that finished a run in the copy, of `of`. */
    ran: z.number().int().nonnegative(),
    of: z.number().int().nonnegative(),
    /** When the copy was last opened or run in; null before that. */
    lastActive: z.string().nullable(),
  })
  .readonly();
export type LessonProgress = z.infer<typeof LessonProgress>;

export const examplesList = defineCommand({
  name: "examples.list",
  description:
    'List the tutorial lessons and example notebooks shipped with the app. The tutorial\'s lessons first (kind "tutorial", named tutorial/<lesson>), then the examples (kind "example"): each one\'s name, kind, title, what it is for in one line, how many cells it has and the minutes its introduction says it takes. A lesson also says how far this workspace went in it (progress: new, started once its copy at tutorial/<lesson>.nimbo.ts is opened or run in, done once every code cell of the lesson ran there). Read-only; examples.copy puts one, or the whole tutorial, in the workspace.',
  input: z.object({}),
  output: z.object({
    examples: z
      .array(
        z
          .object({
            /** The file's path under the shipped folder without .nimbo.ts, which examples.copy takes. */
            name: z.string(),
            kind: z.enum(["tutorial", "example"]),
            title: z.string(),
            /** The first sentence of its introduction. */
            purpose: z.string(),
            cells: z.number().int().nonnegative(),
            /** "About N minutes" in its introduction; null when it says none. */
            minutes: z.number().int().positive().nullable(),
            /** A lesson's, in this workspace. */
            progress: LessonProgress.optional(),
          })
          .readonly(),
      )
      .readonly(),
  }),
});

export const examplesCopy = defineCommand({
  name: "examples.copy",
  description:
    "Copy a shipped example or lesson into the workspace. At its name: an example as <name>.nimbo.ts, a lesson as tutorial/<lesson>.nimbo.ts, or every lesson with the name \"tutorial\". A name already taken gets the next free number (<name>-2.nimbo.ts and so on), so no file is ever written over; the shipped files are left as they are. Answers the first copy's path, which notebook.open opens, and every copy's path.",
  input: z.object({ name: z.string().min(1) }),
  output: z.object({ path: z.string(), paths: z.array(z.string()).readonly() }),
  tags: { mutating: true },
});
