import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const logSchema = z
  .object({
    id: z.string().regex(/^\d{8}T\d{6}Z-[0-9a-f]{6}$/),
    exitCode: z.number().int().nullable(),
    bytes: z.number().int().nullable(),
    lines: z.number().int().nullable(),
    finishedAt: z.string().nullable(),
    ageMs: z.number(),
  })
  .strict();

export const rpcContract = defineRpcContract({
  logs: {
    experimental_description:
      "This BB server's spill logs for one thread, newest last. Never returns log contents.",
    input: z.object({ threadId: z.string().min(1).max(100) }).strict(),
    output: z
      .object({
        count: z.number().int(),
        ttlHours: z.number(),
        latest: logSchema.nullable(),
        logs: z.array(logSchema),
      })
      .strict(),
  },
});

export type SpillLogWire = z.infer<typeof logSchema>;
